package web_test

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/wichert/minicrm/internal/auth"
	sqlc "github.com/wichert/minicrm/internal/db/sqlc"
	web "github.com/wichert/minicrm/internal/web"
)

// Spec W4 §4: row links in the pane must carry the current inbox query so a
// filtered queue survives opening a thread, and must address the thread by PATH
// (/threads/{id}). Addressing it as /threads?thread=<id> matched GET /threads
// instead of GET /threads/{id}, so a pane row click re-rendered the list and the
// pane never opened the thread.
func TestRowLinksNextToThreadCarryInboxQuery(t *testing.T) {
	_, store, router, admin, _ := buildAccountTestServer(t)
	threadID := uuid.New()
	otherID := uuid.New()
	agentID := store.adminUser.ID
	store.threads[threadID] = sqlc.Thread{
		ID: threadID, AccountID: "support", SubjectDisplay: "Anchor thread",
		Status: sqlc.ThreadStatusNew, AssigneeID: &agentID, CustomerEmail: "customer@example.com",
		LastMessageAt: time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC),
	}
	store.threads[otherID] = sqlc.Thread{
		ID: otherID, AccountID: "support", SubjectDisplay: "Linked row thread",
		Status: sqlc.ThreadStatusNew, CustomerEmail: "other@example.com",
		LastMessageAt: time.Date(2026, 1, 15, 9, 0, 0, 0, time.UTC),
	}
	store.emails[uuid.New()] = sqlc.Email{
		ID: uuid.New(), ThreadID: threadID, AccountID: "support", FromAddress: "customer@example.com",
		Subject: "Anchor thread", BodyText: "hi", SentAt: time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC),
	}
	store.emails[uuid.New()] = sqlc.Email{
		ID: uuid.New(), ThreadID: otherID, AccountID: "support", FromAddress: "other@example.com",
		Subject: "Linked row thread", BodyText: "hi", SentAt: time.Date(2026, 1, 15, 9, 0, 0, 0, time.UTC),
	}

	// Open the anchor thread from a filtered queue (the query mirrors what a row
	// link appends).
	req := httptest.NewRequest(http.MethodGet, "/threads/"+threadID.String()+"?status=new", nil)
	req = req.WithContext(auth.WithUser(req.Context(), admin))
	req = web.WithChiParam(req, "id", threadID.String())
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET detail with query status = %d, want 200", rec.Code)
	}
	body := rec.Body.String()
	wantHref := `href="/threads/` + otherID.String() + `?status=new"`
	if !strings.Contains(body, wantHref) {
		t.Errorf("pane row links must address the thread by path and carry the inbox query; missing %s in detail page", wantHref)
	}
	// The row's data-row-href (the click target in app.js) must use the same form.
	if !strings.Contains(body, `data-row-href="/threads/`+otherID.String()+`?status=new"`) {
		t.Error("pane row data-row-href must address the thread by path and carry the inbox query")
	}
	// The broken addressing mechanism must never come back: /threads?thread=<id>
	// matched the list route, so clicking a pane row reloaded the inbox.
	if strings.Contains(body, "/threads?status=new&amp;thread="+otherID.String()) {
		t.Error("pane row links must not address the thread as /threads?...&thread=<id>")
	}
	if strings.Contains(body, "thread="+otherID.String()) {
		t.Errorf("pane row links must not put the thread id in the query: %s", body)
	}

	// The emitted link must round-trip: following it renders the OTHER thread's
	// detail and keeps the filter in the pane (same path-addressed shape again).
	req2 := httptest.NewRequest(http.MethodGet, "/threads/"+otherID.String()+"?status=new", nil)
	req2 = req2.WithContext(auth.WithUser(req2.Context(), admin))
	req2 = web.WithChiParam(req2, "id", threadID.String())
	rec2 := httptest.NewRecorder()
	router.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("GET pane row link status = %d, want 200", rec2.Code)
	}
	body2 := rec2.Body.String()
	if !strings.Contains(body2, `data-thread-heading>Linked row thread`) {
		t.Error("following a pane row link must render that thread's detail")
	}
	// Round-trip: the pane on the new page still shows status=new and the anchor
	// thread is linkable from it (with the filter preserved).
	if !strings.Contains(body2, `href="/threads/`+threadID.String()+`?status=new"`) {
		t.Error("pane row links must keep the inbox filters across a round trip")
	}
	if !strings.Contains(body2, `aria-current="true"`) {
		t.Error("the newly opened thread's row must be the marked current row after the round trip")
	}
}

// workspaceStore returns a store with an open thread ("Open thread"), a second new thread
// ("Other thread", which has a draft) and a completed one.
func workspaceStore(t *testing.T) (router http.Handler, openID, otherID, doneID uuid.UUID) {
	t.Helper()
	_, store, router, _, _ := buildAccountTestServer(t)
	openID, otherID, doneID = uuid.New(), uuid.New(), uuid.New()
	at := time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC)
	store.threads[openID] = sqlc.Thread{
		ID: openID, AccountID: "support", SubjectDisplay: "Open thread", Status: sqlc.ThreadStatusNew,
		CustomerName: "Ann Lee", CustomerEmail: "ann@example.com", LastMessageAt: at, LatestBodyText: "Hello from Ann",
	}
	store.threads[otherID] = sqlc.Thread{
		ID: otherID, AccountID: "support", SubjectDisplay: "Other thread", Status: sqlc.ThreadStatusNew,
		CustomerEmail: "other@example.com", LastMessageAt: at.Add(-time.Hour), MessageCount: 3, HasDraft: true,
		LatestBodyText: "We are on it", LatestDirection: "outbound",
	}
	store.threads[doneID] = sqlc.Thread{
		ID: doneID, AccountID: "support", SubjectDisplay: "Done thread", Status: sqlc.ThreadStatusCompleted,
		CustomerEmail: "done@example.com", LastMessageAt: at.Add(-2 * time.Hour), LatestBodyText: "Thanks",
	}
	return router, openID, otherID, doneID
}

// getPage requests path and fails the test unless it answers 200.
func getPage(t *testing.T, router http.Handler, path string, header ...string) string {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	for i := 0; i+1 < len(header); i += 2 {
		req.Header.Set(header[i], header[i+1])
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET %s: status = %d, want 200", path, rec.Code)
	}
	return rec.Body.String()
}

// listSection returns the bar and the list of a workspace page: all that comes before the
// open thread.
func listSection(t *testing.T, body string) string {
	t.Helper()
	start, end := strings.Index(body, `<div class="ws-bar">`), strings.Index(body, `<section class="ws-thread"`)
	if start < 0 || end < start {
		t.Fatalf("page has no list next to the thread: %s", body)
	}
	return body[start:end]
}

func wantAll(t *testing.T, what, body string, wants ...string) {
	t.Helper()
	for _, want := range wants {
		if !strings.Contains(body, want) {
			t.Errorf("%s is missing %s", what, want)
		}
	}
}

func wantNone(t *testing.T, what, body string, unwanted ...string) {
	t.Helper()
	for _, text := range unwanted {
		if strings.Contains(body, text) {
			t.Errorf("%s must not contain %s", what, text)
		}
	}
}

// The list page and the thread page are one document in two views.
func TestWorkspaceShowsListAndThread(t *testing.T) {
	router, openID, otherID, _ := workspaceStore(t)

	list := getPage(t, router, "/threads")
	wantAll(t, "list page", list, `data-workspace data-view="list"`, `<body class="workspace-page">`,
		`<section class="ws-thread" id="thread-panel" aria-label="Thread"></section>`)

	thread := getPage(t, router, "/threads/"+openID.String())
	wantAll(t, "thread page", thread, `data-workspace data-view="thread"`, `<body class="workspace-page">`,
		`id="thread-panel" aria-label="Thread" data-thread-id="`+openID.String()+`"`, `data-thread-heading>Open thread</h1>`,
		`href="/threads/`+otherID.String()+`"`,
		`data-row-href="/threads/`+openID.String()+`" aria-current="true"`)
	for tag, want := range map[string]int{"<h1": 2, `class="filter-inline"`: 1, `id="inbox-results-region"`: 1, `id="inbox-tabs"`: 1} {
		if got := strings.Count(thread, tag); got != want {
			t.Errorf("thread page has %d of %s, want %d", got, tag, want)
		}
	}
	// CSS decides when the back link shows; it must never be hidden from assistive technology.
	_, back, _ := strings.Cut(thread, `class="back-link"`)
	back, _, _ = strings.Cut(back, ">")
	wantNone(t, "back link", back, "aria-hidden", "tabindex")
}

// A row has the same markup in both views; only the marker for the open thread differs.
func TestListRowsAreTheSameNextToThread(t *testing.T) {
	router, openID, otherID, _ := workspaceStore(t)
	row := func(body string) string {
		_, body, _ = strings.Cut(body, `data-thread-row="`+otherID.String()+`"`)
		body, _, _ = strings.Cut(body, "</tr>")
		return strings.ReplaceAll(body, "/threads/"+openID.String()+"?status=new", "/threads?status=new")
	}
	// The test store returns users in random order, so leave out the "Assign to" menu.
	withoutMenu := func(row string) string { return strings.Split(row, "row-menu-submenu")[0] }
	list := row(getPage(t, router, "/threads?status=new"))
	if next := row(getPage(t, router, "/threads/"+openID.String()+"?status=new")); withoutMenu(next) != withoutMenu(list) {
		t.Errorf("row next to a thread differs from the row in the list:\n%s\n---\n%s", next, list)
	}
	wantAll(t, "row", list, "Other thread", `>Draft<`, `title="3 messages">3<`, `<span class="snippet-you">You:</span> We are on it`,
		`>other@example.com</span>`, "Unassigned", `>New<`, `<span class="age-long">Waiting `, `<span class="age-short" aria-hidden="true">`,
		`data-select-thread`, `data-row-menu`, `role="cell"`)
}

func TestThreadPageWithoutList(t *testing.T) {
	router, openID, otherID, _ := workspaceStore(t)
	body := getPage(t, router, "/threads/"+openID.String()+"?nolist=1")
	wantAll(t, "page without list", body, "ws-solo", `data-thread-heading>Open thread</h1>`, `class="back-link"`)
	wantNone(t, "page without list", body, "ws-list", "ws-bar", otherID.String(), "workspace-page")
}

// All list controls load the list from /threads, whether or not a thread is open.
// route.js updates the address bar.
func TestListControlsNextToThread(t *testing.T) {
	router, openID, _, _ := workspaceStore(t)
	const query = "?status=new&account=support&q=thread&sort=longest_waiting"
	const escaped = "?status=new&amp;account=support&amp;q=thread&amp;sort=longest_waiting"
	const tab = "/threads?status=in_progress&amp;account=support&amp;q=thread&amp;sort=longest_waiting"
	for _, path := range []string{"/threads", "/threads/" + openID.String()} {
		list := listSection(t, getPage(t, router, path+query))
		wantAll(t, path, list,
			`action="/threads"`, `name="q" value="thread"`, `value="longest_waiting" selected`,
			`<option value="support" selected>Customer Support</option>`,
			`name="status" id="inbox-status" value="new"`,
			`hx-get="/threads`+escaped+`"`,
			`href="`+path+escaped+`" data-refresh-link`,
			`href="`+tab+`" hx-get="`+tab+`" hx-target="#inbox-results-region" hx-swap="outerHTML" hx-sync="#inbox-results-region:replace"`,
			`class="search-clear" href="/threads?account=support&amp;sort=longest_waiting&amp;status=new"`)
		wantNone(t, path, list, "hx-swap-oob")
	}
}

// Changing a filter also updates what is outside the swapped list.
func TestListFragmentUpdatesTabsCountAndStatus(t *testing.T) {
	router, _, _, doneID := workspaceStore(t)
	body := getPage(t, router, "/threads?status=completed", "HX-Request", "true")
	wantAll(t, "fragment", body, doneID.String(), `data-no-select`,
		`id="inbox-tabs" aria-label="Thread status" hx-swap-oob="true"`,
		`id="inbox-results-count" hx-swap-oob="true">1 thread<`,
		`id="inbox-status" value="completed" hx-swap-oob="true"`,
		`<summary class="tab tab-more-trigger">Completed`)
	wantNone(t, "fragment", body, "<html", "bulk-spam-form", "data-select-thread")
}

// A page that already has the list asks for the thread alone.
func TestThreadPanelFragment(t *testing.T) {
	router, openID, otherID, _ := workspaceStore(t)
	body := getPage(t, router, "/threads/"+openID.String()+"?status=new", "HX-Request", "true")
	wantAll(t, "panel", body, "<title>Open thread — ", `id="thread-panel" aria-label="Thread" data-thread-id="`+openID.String()+`"`,
		`<div id="flash-region">`, `class="back-link" href="/threads?status=new"`, `data-draft-url="/threads/`+openID.String()+`/draft"`)
	wantNone(t, "panel", body, "<html", "ws-list", "ws-bar", otherID.String())
}

// The panel request has the same access rule as the page (AGENTS.md invariant 5), and
// answers with an error that fits in the panel.
func TestThreadPanelFragmentEnforcesAccountAccess(t *testing.T) {
	_, store, router, _, _ := buildAccountTestServer(t)
	hidden := uuid.New()
	store.threads[hidden] = sqlc.Thread{
		ID: hidden, AccountID: "billing", SubjectDisplay: "Billing secret", Status: sqlc.ThreadStatusNew,
		CustomerEmail: "billing@client.example", LastMessageAt: time.Now().UTC(),
	}
	for _, id := range []uuid.UUID{hidden, uuid.New()} {
		req := httptest.NewRequest(http.MethodGet, "/threads/"+id.String(), nil)
		req.Header.Set("HX-Request", "true")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Errorf("status = %d, want 404", rec.Code)
		}
		wantAll(t, "error", rec.Body.String(), `id="thread-panel"`, "Thread not found")
		wantNone(t, "error", rec.Body.String(), "<html", "Billing secret", "data-thread-id")
	}
}

func TestLoadOlderReplacesList(t *testing.T) {
	srv, store, router, _, _ := buildAccountTestServer(t)
	srv.WithInboxPageSize(1)
	for i, subject := range []string{"Newest thread", "Older thread"} {
		id := uuid.New()
		store.threads[id] = sqlc.Thread{
			ID: id, AccountID: "support", SubjectDisplay: subject, Status: sqlc.ThreadStatusNew, CustomerEmail: "c@example.com",
			LastMessageAt: time.Date(2026, 1, 15, 10-i, 0, 0, 0, time.UTC),
		}
	}
	body := getPage(t, router, "/threads?status=new")
	wantAll(t, "first page", body, "data-has-more", `id="inbox-results-count">1+ threads<`, `hx-get="/threads?account=`)
}

// Legacy deep links that still address the thread as ?thread=<id> keep working:
// the override is no longer how row links work, but old URLs must not break.
func TestViewThreadKeepsThreadQueryOverride(t *testing.T) {
	_, store, router, admin, _ := buildAccountTestServer(t)
	pathID := uuid.New()
	queryID := uuid.New()
	for id, subject := range map[uuid.UUID]string{pathID: "Path thread", queryID: "Query thread"} {
		store.threads[id] = sqlc.Thread{
			ID: id, AccountID: "support", SubjectDisplay: subject,
			Status: sqlc.ThreadStatusNew, CustomerEmail: "c@example.com",
			LastMessageAt: time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC),
		}
	}
	req := httptest.NewRequest(http.MethodGet, "/threads/"+pathID.String()+"?thread="+queryID.String(), nil)
	req = req.WithContext(auth.WithUser(req.Context(), admin))
	req = web.WithChiParam(req, "id", pathID.String())
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET with ?thread= override status = %d, want 200", rec.Code)
	}
	if body := rec.Body.String(); !strings.Contains(body, `data-thread-heading>Query thread`) {
		t.Error("the legacy ?thread= override must still identify the rendered thread")
	}
}

// Regression guard: restructuring the detail template must not lose the Reopen &
// Merge banner, the reply composer, or attachment markup.
func TestThreadPageKeepsReopenComposerAndAttachments(t *testing.T) {
	_, store, router, _, _ := buildAccountTestServer(t)
	completedID := uuid.New()
	followUpID := uuid.New()
	emailID := uuid.New()
	attachmentID := uuid.New()
	agentID := store.adminUser.ID
	store.threads[completedID] = sqlc.Thread{
		ID:             completedID,
		AccountID:      "support",
		SubjectDisplay: "Previous Ticket",
		Status:         sqlc.ThreadStatusCompleted,
		AssigneeID:     &agentID,
		CustomerEmail:  "client@example.com",
		LastMessageAt:  time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC),
	}
	store.threads[followUpID] = sqlc.Thread{
		ID:              followUpID,
		AccountID:       "support",
		SubjectDisplay:  "Re: Previous Ticket",
		Status:          sqlc.ThreadStatusNew,
		AssigneeID:      &agentID,
		CustomerEmail:   "client@example.com",
		ReopensThreadID: &completedID,
		LastMessageAt:   time.Date(2026, 1, 15, 12, 0, 0, 0, time.UTC),
	}
	store.emails[emailID] = sqlc.Email{
		ID:                emailID,
		ThreadID:          followUpID,
		AccountID:         "support",
		Direction:         "inbound",
		FromAddress:       "client@example.com",
		Subject:           "Re: Previous Ticket",
		BodyHTMLSanitized: "<p>Safe sanitized paragraph</p>",
		SentAt:            time.Date(2026, 1, 15, 12, 0, 0, 0, time.UTC),
	}
	store.attachments[attachmentID] = sqlc.Attachment{
		ID:             attachmentID,
		EmailID:        emailID,
		Filename:       "invoice.pdf",
		ContentType:    "application/pdf",
		SizeBytes:      128,
		SHA256Hex:      "abc",
		StorageRelPath: "ab/abc",
	}

	req := httptest.NewRequest(http.MethodGet, "/threads/"+followUpID.String(), nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET detail status = %d, want 200", rec.Code)
	}
	body := rec.Body.String()
	if !strings.Contains(body, "Reopen &amp; merge") {
		t.Error("split detail page lost the Reopen & Merge banner")
	}
	if !strings.Contains(body, "reply-card") || !strings.Contains(body, `name="body_text"`) {
		t.Error("split detail page lost the reply composer")
	}
	if !strings.Contains(body, "/attachments/"+attachmentID.String()) {
		t.Error("split detail page lost attachment markup")
	}
	if !strings.Contains(body, `sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"`) {
		t.Error("split detail page lost the sandboxed email iframe")
	}
}

// The retired "Oldest open" sort is replaced by "Longest waiting": the select
// offers only the new key and no longer mentions the old label anywhere.
func TestSortSelectOffersLongestWaiting(t *testing.T) {
	_, _, router, _, _ := buildAccountTestServer(t)

	for _, path := range []string{"/threads?status=new", "/threads?status=new&sort=longest_waiting"} {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: status = %d", path, rec.Code)
		}
		body := rec.Body.String()
		if !strings.Contains(body, "Longest waiting") {
			t.Errorf("%s: sort control must offer Longest waiting", path)
		}
		if strings.Contains(body, "Oldest open") || strings.Contains(body, `value="oldest_open"`) {
			t.Errorf("%s: the retired Oldest open sort must be gone", path)
		}
	}

	// The default stays newest, and the new key round-trips.
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/threads?status=new", nil))
	if !strings.Contains(rec.Body.String(), `value="newest" selected`) {
		t.Error("the default sort must stay Newest")
	}
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/threads?status=new&sort=longest_waiting", nil))
	if !strings.Contains(rec.Body.String(), `value="longest_waiting" selected`) {
		t.Error("sort=longest_waiting must select the new option")
	}
}

// Filter-navigation consistency (plans/filter-navigation-consistency.md): row
// links on the filtered inbox list must carry the queue's query string onto the
// detail URL, so the list next to the thread keeps the same filtered queue instead of
// falling back to the default open inbox.
func TestListRowLinksCarryInboxQueryIntoDetailURL(t *testing.T) {
	_, store, router, _, _ := buildAccountTestServer(t)
	mineID := uuid.New()
	otherID := uuid.New()
	store.threads[mineID] = sqlc.Thread{
		ID: mineID, AccountID: "support", SubjectDisplay: "Queue match",
		Status: sqlc.ThreadStatusNew, CustomerEmail: "queue@example.com",
		LastMessageAt:  time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC),
		LatestBodyText: "Latest inbound text",
	}
	store.threads[otherID] = sqlc.Thread{
		ID: otherID, AccountID: "support", SubjectDisplay: "Queue neighbour",
		Status: sqlc.ThreadStatusNew, CustomerEmail: "neighbour@example.com",
		LastMessageAt:  time.Date(2026, 1, 15, 9, 0, 0, 0, time.UTC),
		LatestBodyText: "Neighbour text",
	}

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/threads?status=new&q=Queue", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /threads?status=new&q=Queue status = %d, want 200", rec.Code)
	}
	body := rec.Body.String()
	// The href is HTML-escaped (& -> &amp;) but must keep the queue's filters.
	for _, want := range []string{
		`href="/threads/` + mineID.String() + `?status=new&amp;q=Queue"`,
		`href="/threads/` + otherID.String() + `?status=new&amp;q=Queue"`,
		`data-row-href="/threads/` + mineID.String() + `?status=new&amp;q=Queue"`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("list row links must carry the queue query onto the detail path; missing %s", want)
		}
	}
}

// Deep-link fallback: a detail URL without any filter query (bookmark, Back
// reload, legacy ?thread= link) must populate the pane from the session's
// last-visited inbox queue instead of the bare default open inbox.
func TestDetailDeepLinkUsesSessionInboxFilters(t *testing.T) {
	_, store, router, _, _ := buildAccountTestServer(t)
	newID := uuid.New()
	completedID := uuid.New()
	store.threads[newID] = sqlc.Thread{
		ID: newID, AccountID: "support", SubjectDisplay: "Fresh thread",
		Status: sqlc.ThreadStatusNew, CustomerEmail: "fresh@example.com",
		LastMessageAt:  time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC),
		LatestBodyText: "Fresh text",
	}
	store.threads[completedID] = sqlc.Thread{
		ID: completedID, AccountID: "support", SubjectDisplay: "Archived thread",
		Status: sqlc.ThreadStatusCompleted, CustomerEmail: "archived@example.com",
		LastMessageAt:  time.Date(2026, 1, 15, 9, 0, 0, 0, time.UTC),
		LatestBodyText: "Archived text",
	}

	// Visit a filtered queue so the handler records it as the last inbox URL.
	first := httptest.NewRequest(http.MethodGet, "/threads?status=completed&sort=longest_waiting", nil)
	firstRec := httptest.NewRecorder()
	router.ServeHTTP(firstRec, first)
	if firstRec.Code != http.StatusOK {
		t.Fatalf("GET filtered inbox status = %d, want 200", firstRec.Code)
	}

	// Then open a thread deep link without a query, carrying the session cookie.
	req := httptest.NewRequest(http.MethodGet, "/threads/"+newID.String(), nil)
	for _, cookie := range firstRec.Result().Cookies() {
		req.AddCookie(cookie)
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET deep-linked detail status = %d, want 200", rec.Code)
	}
	body := rec.Body.String()
	pane := listSection(t, body)

	// The pane queue comes from the session's last inbox URL, not the default.
	if !strings.Contains(pane, `href="/threads/`+completedID.String()+`?status=completed&amp;sort=longest_waiting"`) {
		t.Errorf("deep-linked pane must show the session's completed queue with carried filters: %s", pane)
	}
	if strings.Contains(pane, `<a class="thread-link" href="/threads/`+newID.String()) {
		t.Errorf("deep-linked pane must not fall back to the default open queue: %s", pane)
	}
	for _, want := range []string{
		`class="back-link" href="/threads?status=completed&amp;sort=longest_waiting"`,
		`class="nav-links"`,
		`href="/threads?status=completed&amp;sort=longest_waiting" aria-current="page">Threads</a>`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("deep-linked page must preserve saved queue in back/breadcrumb links; missing %s", want)
		}
	}
	// The carried filters show in the pane's controls and hidden status field.
	for _, want := range []string{
		`id="inbox-status" value="completed"`,
		`value="longest_waiting" selected`,
	} {
		if !strings.Contains(pane, want) {
			t.Errorf("deep-linked pane controls must reflect the session filters; missing %s", want)
		}
	}
	// The refresh link stays on the thread with the restored queue.
	if !strings.Contains(pane, `href="/threads/`+newID.String()+`?status=completed&amp;sort=longest_waiting"`) {
		t.Error("deep-linked pane refresh link must carry the restored filters")
	}
}

// A pane filter change updates the saved queue; a subsequent bare detail link
// must use that queue for both the pane and its navigation links.
func TestFilterChangeNextToThreadPersistsQueueWithoutBareLinkOverwrite(t *testing.T) {
	_, store, router, _, _ := buildAccountTestServer(t)
	threadID := uuid.New()
	completedID := uuid.New()
	store.threads[threadID] = sqlc.Thread{
		ID: threadID, AccountID: "support", SubjectDisplay: "Open anchor",
		Status: sqlc.ThreadStatusNew, CustomerEmail: "open@example.com",
		LastMessageAt: time.Date(2026, 1, 15, 10, 0, 0, 0, time.UTC),
	}
	store.threads[completedID] = sqlc.Thread{
		ID: completedID, AccountID: "support", SubjectDisplay: "Completed queue item",
		Status: sqlc.ThreadStatusCompleted, CustomerEmail: "done@example.com",
		LastMessageAt: time.Date(2026, 1, 15, 9, 0, 0, 0, time.UTC),
	}

	// Start from the ordinary inbox; the filter request is what should
	// replace the saved queue.
	inbox := httptest.NewRecorder()
	router.ServeHTTP(inbox, httptest.NewRequest(http.MethodGet, "/threads", nil))
	paneReq := httptest.NewRequest(http.MethodGet, "/threads?status=completed&sort=longest_waiting", nil)
	paneReq.Header.Set("HX-Request", "true")
	for _, cookie := range inbox.Result().Cookies() {
		paneReq.AddCookie(cookie)
	}
	paneRec := httptest.NewRecorder()
	router.ServeHTTP(paneRec, paneReq)
	if paneRec.Code != http.StatusOK {
		t.Fatalf("GET pane filter status = %d, want 200", paneRec.Code)
	}

	// A bare deep link must not overwrite the newly persisted filter queue.
	deepReq := httptest.NewRequest(http.MethodGet, "/threads/"+threadID.String(), nil)
	for _, cookie := range paneRec.Result().Cookies() {
		deepReq.AddCookie(cookie)
	}
	deepRec := httptest.NewRecorder()
	router.ServeHTTP(deepRec, deepReq)
	if deepRec.Code != http.StatusOK {
		t.Fatalf("GET bare detail status = %d, want 200", deepRec.Code)
	}
	body := deepRec.Body.String()
	pane := listSection(t, body)
	if !strings.Contains(pane, `href="/threads/`+completedID.String()+`?status=completed&amp;sort=longest_waiting"`) {
		t.Errorf("bare deep link must retain pane filter changes: %s", pane)
	}
	for _, want := range []string{
		`class="back-link" href="/threads?status=completed&amp;sort=longest_waiting"`,
		`href="/threads?status=completed&amp;sort=longest_waiting" aria-current="page">Threads</a>`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("bare deep link must use persisted queue in navigation; missing %s", want)
		}
	}
}

// A thread can still belong to someone who lost access to its account. The page must not show
// it as assigned to the operator, whose name is the first choice in the list.
func TestThreadShowsAssigneeWithoutAccess(t *testing.T) {
	_, store, router, multiUser, _ := buildAccountTestServer(t)
	former := sqlc.User{ID: uuid.New(), DisplayName: "Former Colleague", IsActive: false, AllowedAccounts: []string{"support"}}
	store.users[former.ID] = former
	threadID := uuid.New()
	thread := sqlc.Thread{
		ID: threadID, AccountID: "support", SubjectDisplay: "Left behind", Status: sqlc.ThreadStatusInProgress,
		CustomerEmail: "ann@client.example", LastMessageAt: time.Now().UTC(), AssigneeID: &former.ID,
	}
	get := func() string {
		store.threads[threadID] = thread
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/threads/"+threadID.String(), nil))
		return rec.Body.String()
	}
	wantAll(t, "former assignee", get(), `<option value="" selected disabled>Former Colleague (no access)</option>`)

	elsewhere := sqlc.User{ID: uuid.New(), DisplayName: "Sales Colleague", IsActive: true, AllowedAccounts: []string{"sales"}}
	store.users[elsewhere.ID] = elsewhere
	thread.AssigneeID = &elsewhere.ID
	page := get()
	wantAll(t, "assignee of another account", page, `<option value="" selected disabled>Sales Colleague (no access)</option>`)
	_, panel, _ := strings.Cut(page, `id="thread-panel"`)
	wantNone(t, "assignee of another account", panel, `<option value="`+elsewhere.ID.String()+`"`)

	thread.AssigneeID = &multiUser.ID
	body := get()
	wantNone(t, "own thread", body, "(no access)")
	wantAll(t, "own thread", body, `<option value="`+multiUser.ID.String()+`" selected>`)
}

// Phones use the same page. What only they show must be there, and without JavaScript the
// ordinary navigation, filters and buttons have to do.
func TestPagesHavePhoneControls(t *testing.T) {
	_, store, router, _, _ := buildAccountTestServer(t)
	threadID := uuid.New()
	store.threads[threadID] = sqlc.Thread{
		ID: threadID, AccountID: "support", SubjectDisplay: "On the phone", Status: sqlc.ThreadStatusNew,
		CustomerEmail: "ann@client.example", LastMessageAt: time.Now().UTC(),
	}
	get := func(path string) string {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		return rec.Body.String()
	}
	list := get("/threads")
	wantAll(t, "list", list, `<nav class="navbar"`, "data-open-search", "data-open-filter", "data-open-menu", "data-stop-selecting",
		"data-filter-sheet", "data-bulk-assign-menu", `<dialog id="menu-sheet"`, `media="(max-width: 768px)"`)
	if early := strings.Index(list, "early.js"); early < 0 || early > strings.Index(list, "app.css") {
		t.Fatal("early.js must run before the page is painted")
	}
	wantAll(t, "thread", get("/threads/"+threadID.String()), "data-open-thread-menu", "data-complete-thread", "data-open-reply", "data-close-reply")
	settings := get("/settings")
	wantAll(t, "settings", settings, "data-open-menu")
	wantNone(t, "settings", settings, "data-open-search", "data-open-filter", "data-stop-selecting")
}

// Every page has to say which look a phone gets, and only one of the two known values.
func TestPagesFollowThePlatform(t *testing.T) {
	_, store, router, _, _ := buildAccountTestServer(t)
	threadID := uuid.New()
	store.threads[threadID] = sqlc.Thread{
		ID: threadID, AccountID: "support", SubjectDisplay: "On the phone", Status: sqlc.ThreadStatusNew,
		CustomerEmail: "ann@client.example", LastMessageAt: time.Now().UTC(),
	}
	const (
		iPhone  = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1"
		android = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36"
	)
	for _, path := range []string{"/threads", "/threads/" + threadID.String(), "/settings", "/threads/" + uuid.NewString()} {
		get := func(agent string) string {
			req := httptest.NewRequest(http.MethodGet, path, nil)
			req.Header.Set("User-Agent", agent)
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)
			return rec.Body.String()
		}
		light := `<meta name="theme-color" media="(max-width: 768px)" content="#ffffff">`
		page := get(iPhone)
		wantAll(t, path, page, `<html lang="en" data-platform="ios">`, light, `status-bar-style" content="default"`)
		if strings.Index(page, light) > strings.Index(page, `<meta name="theme-color" content="#14142b">`) {
			t.Fatalf("%s: the first theme color that matches wins, so the one for phones must come first", path)
		}
		page = get(android)
		wantAll(t, path, page, `<html lang="en" data-platform="android">`, `status-bar-style" content="black-translucent"`)
		wantNone(t, path, page, light)
		wantAll(t, path, get(`"><script>alert(1)</script>`), `<html lang="en" data-platform="android">`)
	}
}
