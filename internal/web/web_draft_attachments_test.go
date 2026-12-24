package web_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/wichert/minicrm/internal/db/sqlc"
)

// draftClient sends the requests the reply form makes for one thread.
type draftClient struct {
	t        *testing.T
	router   http.Handler
	threadID uuid.UUID
}

func newDraftClient(t *testing.T, account string) (draftClient, *testWebStore) {
	t.Helper()
	_, store, router, _, _ := buildAccountTestServer(t)
	id := uuid.New()
	store.threads[id] = sqlc.Thread{
		ID: id, AccountID: account, Status: sqlc.ThreadStatusInProgress,
		CustomerEmail: "bob@customer.example", LastMessageAt: time.Now().UTC(),
	}
	return draftClient{t: t, router: router, threadID: id}, store
}

func (c draftClient) do(method, path, contentType string, body []byte) *httptest.ResponseRecorder {
	c.t.Helper()
	req := httptest.NewRequest(method, "/threads/"+c.threadID.String()+path, bytes.NewReader(body))
	req.Header.Set("Content-Type", contentType)
	rec := httptest.NewRecorder()
	c.router.ServeHTTP(rec, req)
	return rec
}

func (c draftClient) tryUpload(query, name string, data []byte) *httptest.ResponseRecorder {
	c.t.Helper()
	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	part, err := writer.CreateFormFile("attachment", name)
	if err != nil {
		c.t.Fatal(err)
	}
	if _, err := part.Write(data); err != nil {
		c.t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		c.t.Fatal(err)
	}
	return c.do(http.MethodPost, "/draft/attachments"+query, writer.FormDataContentType(), buf.Bytes())
}

func (c draftClient) upload(name string, data []byte) uuid.UUID {
	c.t.Helper()
	rec := c.tryUpload("", name, data)
	var saved struct{ ID uuid.UUID }
	if err := json.Unmarshal(rec.Body.Bytes(), &saved); rec.Code != http.StatusCreated || err != nil {
		c.t.Fatalf("upload %s: %d %s", name, rec.Code, rec.Body.String())
	}
	return saved.ID
}

func (c draftClient) save(revision uuid.UUID, body string, ids ...uuid.UUID) (sqlc.ReplyDraft, *httptest.ResponseRecorder) {
	c.t.Helper()
	payload, err := json.Marshal(map[string]any{"revision": revision, "body": body, "attachment_ids": ids})
	if err != nil {
		c.t.Fatal(err)
	}
	rec := c.do(http.MethodPut, "/draft", "application/json", payload)
	var draft sqlc.ReplyDraft
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &draft); err != nil {
			c.t.Fatal(err)
		}
	}
	return draft, rec
}

func (c draftClient) reply(form url.Values) *httptest.ResponseRecorder {
	c.t.Helper()
	return c.do(http.MethodPost, "/reply", "application/x-www-form-urlencoded", []byte(form.Encode()))
}

func attachmentField(id uuid.UUID) string {
	return fmt.Sprintf(`name="draft_attachment" value="%s" checked`, id)
}

func TestDraftKeepsAttachmentsUntilSent(t *testing.T) {
	c, store := newDraftClient(t, "support")
	first, second := c.upload("offer.pdf", []byte("offer")), c.upload("photo.png", []byte("photo"))
	draft, rec := c.save(uuid.Nil, "See attached", first, second)
	if rec.Code != http.StatusOK {
		t.Fatalf("save: %d %s", rec.Code, rec.Body.String())
	}

	page := c.do(http.MethodGet, "", "", nil).Body.String()
	for _, want := range []string{attachmentField(first), attachmentField(second), "offer.pdf", `<img class="attachment-preview-img" src="/threads/` + c.threadID.String() + `/draft/attachments/` + second.String()} {
		if !strings.Contains(page, want) {
			t.Errorf("draft page misses %s", want)
		}
	}
	file := c.do(http.MethodGet, "/draft/attachments/"+second.String(), "", nil)
	if file.Code != http.StatusOK || file.Body.String() != "photo" || file.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("view file: %d %q %v", file.Code, file.Body.String(), file.Header())
	}

	draft, _ = c.save(draft.Revision, "Only the photo", second)

	form := url.Values{"body_text": {"Only the photo"}, "draft_revision": {draft.Revision.String()}, "draft_attachment": {second.String()}}
	rec = c.reply(form)
	if rec.Code != http.StatusUnprocessableEntity || !strings.Contains(rec.Body.String(), attachmentField(second)) || strings.Contains(rec.Body.String(), attachmentField(first)) {
		t.Fatalf("reply without recipient must keep the selected file: %d %s", rec.Code, rec.Body.String())
	}
	form.Set("recipient", "bob@customer.example")
	if rec = c.reply(form); rec.Code != http.StatusSeeOther {
		t.Fatalf("send: %d %s", rec.Code, rec.Body.String())
	}
	if len(store.attachments) != 1 {
		t.Fatalf("sent attachments: %+v", store.attachments)
	}
	for _, att := range store.attachments {
		if att.Filename != "photo.png" || att.SizeBytes != 5 || att.EmailID == uuid.Nil || att.ID == second {
			t.Errorf("sent attachment: %+v", att)
		}
	}
}

func TestDraftAttachmentLimits(t *testing.T) {
	c, store := newDraftClient(t, "support")
	if rec := c.tryUpload("", "empty.txt", nil); rec.Code != http.StatusUnprocessableEntity {
		t.Errorf("empty upload: %d", rec.Code)
	}
	if rec := c.tryUpload("", "huge.bin", make([]byte, 22<<20)); rec.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("huge upload: %d", rec.Code)
	}
	first, second := c.upload("a.bin", make([]byte, 11<<20)), c.upload("b.bin", make([]byte, 11<<20))
	if _, rec := c.save(uuid.Nil, "text", first, second); rec.Code != http.StatusUnprocessableEntity || !strings.Contains(rec.Body.String(), "at most 20 MB") {
		t.Errorf("draft over the limit: %d %s", rec.Code, rec.Body.String())
	}
	rec := c.reply(url.Values{"body_text": {"text"}, "recipient": {"bob@customer.example"}, "draft_attachment": {first.String(), second.String()}})
	if rec.Code != http.StatusUnprocessableEntity || !strings.Contains(rec.Body.String(), "at most 20 MB") || len(store.emails) != 0 {
		t.Errorf("reply over the limit: %d", rec.Code)
	}

	thread := store.threads[c.threadID]
	thread.Status = sqlc.ThreadStatusCompleted
	store.threads[c.threadID] = thread
	if rec := c.tryUpload("", "late.txt", []byte("x")); rec.Code != http.StatusUnprocessableEntity {
		t.Errorf("upload to a completed thread: %d", rec.Code)
	}
}

func TestDraftAttachmentIsolation(t *testing.T) {
	sales, store := newDraftClient(t, "sales")
	id := sales.upload("secret.txt", []byte("secret"))
	if rec := sales.tryUpload("?as=single", "x.txt", []byte("x")); rec.Code != http.StatusNotFound {
		t.Errorf("upload without account access: %d", rec.Code)
	}
	if rec := sales.do(http.MethodGet, "/draft/attachments/"+id.String()+"?as=single", "", nil); rec.Code != http.StatusNotFound {
		t.Errorf("view without account access: %d", rec.Code)
	}

	// Knowing the ID does not help through a thread the operator can access.
	support := sales
	support.threadID = uuid.New()
	store.threads[support.threadID] = sqlc.Thread{ID: support.threadID, AccountID: "support", Status: sqlc.ThreadStatusInProgress, CustomerEmail: "bob@customer.example"}
	if rec := support.do(http.MethodGet, "/draft/attachments/"+id.String()+"?as=single", "", nil); rec.Code != http.StatusNotFound {
		t.Errorf("view through another thread: %d", rec.Code)
	}
	if _, rec := support.save(uuid.Nil, "text", id); rec.Code != http.StatusUnprocessableEntity {
		t.Errorf("draft with a file of another thread: %d", rec.Code)
	}
	for _, value := range []string{id.String(), "not-an-id"} {
		rec := support.reply(url.Values{"body_text": {"text"}, "recipient": {"bob@customer.example"}, "draft_attachment": {value}})
		if rec.Code != http.StatusUnprocessableEntity || strings.Contains(rec.Body.String(), "secret.txt") || len(store.emails) != 0 {
			t.Errorf("reply with foreign file %s: %d", value, rec.Code)
		}
	}
}
