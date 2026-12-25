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

// inBrowser keeps the session cookie between requests, as notices live in the session.
type inBrowser struct {
	router http.Handler
	cookie string
}

func (b *inBrowser) send(method, path string, form url.Values, htmx bool) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if htmx {
		req.Header.Set("HX-Request", "true")
	}
	if b.cookie != "" {
		req.Header.Set("Cookie", b.cookie)
	}
	rec := httptest.NewRecorder()
	b.router.ServeHTTP(rec, req)
	if cookies := rec.Result().Cookies(); len(cookies) > 0 {
		b.cookie = cookies[0].Name + "=" + cookies[0].Value
	}
	return rec
}

// Handling a thread moves on to the next one in the list. The browser says which one that
// is, so it only opens when the user may see it (AGENTS.md invariant 5).
func TestTransitionMovesOnToNextThread(t *testing.T) {
	const completed = "Thread marked as Completed; moves to Archive have been queued."
	tests := []struct {
		name   string
		status string
		next   string // "" posts no thread ID; "none" leaves the field out.
		want   string // The thread that opens next; "closed" when none does.
		notice string
	}{
		{"next thread", "completed", "next", "next", completed + " Showing the next thread."},
		{"spam moves on too", "spam", "next", "next", "Thread marked as spam; moves to Junk have been queued. Showing the next thread."},
		{"last thread", "completed", "", "closed", completed},
		{"thread in another account", "completed", "hidden", "closed", completed},
		{"unknown thread", "completed", uuid.NewString(), "closed", completed},
		{"invalid ID", "completed", "../settings", "closed", completed},
		{"the same thread", "completed", "open", "closed", completed},
		{"without the field", "completed", "none", "open", completed},
	}
	for _, tt := range tests {
		for _, htmx := range []bool{true, false} {
			name := tt.name + " as page"
			if htmx {
				name = tt.name + " in panel"
			}
			t.Run(name, func(t *testing.T) {
				_, store, router, _, _ := buildAccountTestServer(t)
				ids := map[string]string{}
				for key, account := range map[string]string{"open": "support", "next": "sales", "hidden": "billing"} {
					id := uuid.New()
					ids[key] = id.String()
					store.threads[id] = sqlc.Thread{
						ID: id, AccountID: account, SubjectDisplay: "Subject " + key, Status: sqlc.ThreadStatusInProgress,
						CustomerEmail: key + "@client.example", LastMessageAt: time.Now().UTC(),
					}
				}
				form := url.Values{"status": {tt.status}}
				if tt.next != "none" {
					next := tt.next
					if id, ok := ids[next]; ok {
						next = id
					}
					form.Set("next_thread_id", next)
				}
				browser := &inBrowser{router: router}
				rec := browser.send(http.MethodPost, "/threads/"+ids["open"]+"/transition", form, htmx)

				if tt.want == "closed" && htmx {
					if rec.Code != http.StatusOK {
						t.Fatalf("status = %d, want 200", rec.Code)
					}
					wantAll(t, "closed panel", rec.Body.String(), "<title>Threads — ", `id="thread-panel" aria-label="Thread"></section>`, tt.notice)
					wantNone(t, "closed panel", rec.Body.String(), "data-thread-id", "Subject hidden", "<html")
					return
				}
				location := "/threads"
				if tt.want != "closed" {
					location += "/" + ids[tt.want]
				}
				if rec.Code != http.StatusSeeOther || rec.Header().Get("Location") != location {
					t.Fatalf("got %d to %q, want 303 to %q", rec.Code, rec.Header().Get("Location"), location)
				}
				body := browser.send(http.MethodGet, location, nil, htmx).Body.String()
				wantAll(t, "page after", body, tt.notice)
				if tt.want != "closed" {
					wantAll(t, "page after", body, `data-thread-id="`+ids[tt.want]+`"`)
				}
			})
		}
	}
}

// A thread that is not allowed to change keeps its place, and says why.
func TestRefusedTransitionDoesNotMoveOn(t *testing.T) {
	_, store, router, _, _ := buildAccountTestServer(t)
	done, next := uuid.New(), uuid.New()
	for id, status := range map[uuid.UUID]sqlc.ThreadStatus{done: sqlc.ThreadStatusCompleted, next: sqlc.ThreadStatusNew} {
		store.threads[id] = sqlc.Thread{ID: id, AccountID: "support", SubjectDisplay: "Thread", Status: status, CustomerEmail: "c@client.example", LastMessageAt: time.Now().UTC()}
	}
	browser := &inBrowser{router: router}
	rec := browser.send(http.MethodPost, "/threads/"+done.String()+"/transition", url.Values{"status": {"completed"}, "next_thread_id": {next.String()}}, true)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, want 422", rec.Code)
	}
	wantAll(t, "panel", rec.Body.String(), `data-thread-id="`+done.String()+`"`, `role="alert"`, "not allowed")
}

// A refresh of the list must not take a notice away before the page can show it.
func TestListRefreshLeavesNotice(t *testing.T) {
	_, _, router, _, _ := buildAccountTestServer(t)
	browser := &inBrowser{router: router}
	browser.send(http.MethodPost, "/threads/bulk-spam", nil, false)
	wantNone(t, "refresh", browser.send(http.MethodGet, "/threads", nil, true).Body.String(), "Select at least one")
	wantAll(t, "page", browser.send(http.MethodGet, "/threads", nil, false).Body.String(), "Select at least one")
}

// Forms send empty fields and links do not. Both name the same list, so the session is not
// written again and again while two pages take turns.
func TestSameFiltersDoNotWriteSession(t *testing.T) {
	_, _, router, _, _ := buildAccountTestServer(t)
	browser := &inBrowser{router: router}
	browser.send(http.MethodGet, "/threads?q=ann&status=new&assignee=&sort=newest", nil, true)
	if rec := browser.send(http.MethodGet, "/threads?status=new&q=ann", nil, true); len(rec.Result().Cookies()) > 0 {
		t.Error("the same filters in another order were saved again")
	}
	if rec := browser.send(http.MethodGet, "/threads?status=new&q=bob", nil, true); len(rec.Result().Cookies()) == 0 {
		t.Error("other filters were not saved")
	}
}

func TestTabsKeepSearchForNewest(t *testing.T) {
	_, _, router, _, _ := buildAccountTestServer(t)
	wantAll(t, "list", getPage(t, router, "/threads?q=newest"), `href="/threads?status=new&amp;q=newest"`)
}
