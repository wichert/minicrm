package web_test

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/wichert/minicrm/internal/db/sqlc"
)

func TestReplyRecipientSelection(t *testing.T) {
	_, store, router, _, _ := buildAccountTestServer(t)
	threadID := uuid.New()
	now := time.Now().UTC()
	store.threads[threadID] = sqlc.Thread{
		ID: threadID, AccountID: "support", SubjectDisplay: "Group question", Status: sqlc.ThreadStatusInProgress,
		CustomerName: "Ann", CustomerEmail: "ann@client.example", LastMessageAt: now,
	}
	for i, em := range []sqlc.Email{
		{FromName: "Ann", FromAddress: "ann@client.example", ToAddresses: []sqlc.Address{{Email: "support@example.com"}}},
		{
			FromName: "Bob <b>", FromAddress: "bob@client.example",
			ToAddresses: []sqlc.Address{{Email: "support@example.com"}, {Email: "sales@example.com"}},
			CCAddresses: []sqlc.Address{{Email: "carl@client.example"}},
		},
	} {
		em.ID, em.ThreadID, em.AccountID, em.Direction = uuid.New(), threadID, "support", "inbound"
		em.MessageID = em.ID.String()
		em.SentAt = now.Add(time.Duration(i-5) * time.Hour)
		store.emails[em.ID] = em
	}
	path := "/threads/" + threadID.String()
	box := func(email string, checked bool) string {
		out := `<input type="checkbox" name="recipient" value="` + email + `" autocomplete="off"`
		if checked {
			out += " checked"
		}
		return out + ">"
	}
	expect := func(body string, wants ...string) {
		t.Helper()
		for _, want := range wants {
			if !strings.Contains(body, want) {
				t.Fatalf("expected %q in: %s", want, body)
			}
		}
	}
	post := func(form url.Values) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, path+"/reply", strings.NewReader(form.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
	body := rec.Body.String()
	expect(body, box("bob@client.example", true), box("carl@client.example", true), box("ann@client.example", false),
		"Bob &lt;b&gt; &lt;bob@client.example&gt;", `(Cc)`, "To: support@example.com, sales@example.com Cc: carl@client.example")
	if strings.Contains(body, `name="recipient" value="support@example.com"`) || strings.Contains(body, `name="recipient" value="sales@example.com"`) {
		t.Fatalf("own addresses must not be selectable: %s", body)
	}

	// Nothing selected: rejected without silently falling back to the default.
	rec = post(url.Values{"body_text": {"Hello"}})
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422, got %d", rec.Code)
	}
	expect(rec.Body.String(), "select at least one recipient", box("bob@client.example", false), box("carl@client.example", false), box("ann@client.example", false))

	// Another validation error keeps the selection.
	rec = post(url.Values{"body_text": {" "}, "recipient": {"ann@client.example"}})
	expect(rec.Body.String(), "reply body must not be empty", box("bob@client.example", false), box("ann@client.example", true))

	rec = post(url.Values{"body_text": {"Hello"}, "recipient": {"ann@client.example", "eve@evil.example"}})
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for an outsider, got %d", rec.Code)
	}

	rec = post(url.Values{"body_text": {"Hello"}, "recipient": {"ann@client.example"}, "draft_revision": {uuid.Nil.String()}})
	if rec.Code != http.StatusSeeOther {
		t.Fatalf("expected redirect, got %d: %s", rec.Code, rec.Body.String())
	}
	sent := 0
	for _, em := range store.emails {
		if em.Direction == "outbound" && em.ThreadID == threadID {
			sent++
			if len(em.ToAddresses) != 1 || em.ToAddresses[0].Email != "ann@client.example" || len(em.CCAddresses) != 0 {
				t.Fatalf("reply went to to=%v cc=%v", em.ToAddresses, em.CCAddresses)
			}
		}
	}
	if sent != 1 {
		t.Fatalf("expected one reply, got %d", sent)
	}
}

func TestReplySingleRecipientHasNoChoice(t *testing.T) {
	_, store, router, _, _ := buildAccountTestServer(t)
	threadID := uuid.New()
	store.threads[threadID] = sqlc.Thread{
		ID: threadID, AccountID: "support", Status: sqlc.ThreadStatusNew, CustomerName: "Ann", CustomerEmail: "ann@client.example", LastMessageAt: time.Now().UTC(),
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/threads/"+threadID.String(), nil))
	body := rec.Body.String()
	for _, want := range []string{`<input type="hidden" name="recipient" value="ann@client.example">`, `From <strong>Customer Support</strong> <span class="wide-only">&lt;support@example.com&gt;</span> to <strong>Ann</strong> <span class="wide-only">&lt;ann@client.example&gt;</span>`, `>Reply<span class="wide-only"> to Ann</span><`} {
		if !strings.Contains(body, want) {
			t.Fatalf("expected %q in: %s", want, body)
		}
	}
	if strings.Contains(body, "reply-recipients") {
		t.Fatalf("a single recipient must not render a choice: %s", body)
	}
}
