package web_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/wichert/minicrm/internal/db/sqlc"
)

// The results region is the unit of the htmx swap: the poll and the filter
// selects both replace it (hx-swap="outerHTML"), so the fragment must return the
// element itself plus out-of-band updates for the toolbar pieces outside it.
func TestInboxFragmentReturnsRegionAndOOBToolbar(t *testing.T) {
	_, store, router, multiUser, _ := buildAccountTestServer(t)
	threadID := uuid.New()
	store.threads[threadID] = sqlc.Thread{
		ID: threadID, AccountID: "support", SubjectDisplay: "Fragment thread", Status: sqlc.ThreadStatusNew,
		AssigneeID: &multiUser.ID, CustomerEmail: "frag@client.example", LastMessageAt: time.Now().UTC(),
	}

	req := httptest.NewRequest(http.MethodGet, "/threads?q=fragment", nil)
	req.Header.Set("HX-Request", "true")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("fragment status = %d, want 200", rec.Code)
	}
	frag := rec.Body.String()

	for _, want := range []string{
		`data-inbox-results`,
		`id="inbox-results-region"`,
		`hx-get="/threads?q=fragment"`,
		`class="thread-link"`,
		`id="inbox-results-count" hx-swap-oob="true"`,
		`id="inbox-tabs" aria-label="Thread status" hx-swap-oob="true"`,
	} {
		if !strings.Contains(frag, want) {
			t.Errorf("fragment is missing %q: %s", want, frag)
		}
	}
	// A fragment must never re-render page chrome: htmx would splice it into the
	// results region.
	for _, unwanted := range []string{"<!DOCTYPE html>", `class="ws-bar"`, "data-pull-indicator", `class="filter-inline"`} {
		if strings.Contains(frag, unwanted) {
			t.Errorf("fragment must not contain %q: %s", unwanted, frag)
		}
	}
}

// Filter selects drive the same swap; without JS the form must still submit.
func TestInboxFilterSelectsAreProgressive(t *testing.T) {
	_, _, router, _, _ := buildAccountTestServer(t)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/threads", nil))
	body := rec.Body.String()

	for _, want := range []string{
		`hx-get="/threads"`,
		`hx-target="#inbox-results-region"`,
		`hx-swap="outerHTML"`,
		`hx-sync="#inbox-results-region:replace"`,
		`form="inbox-filters" hx-include="#inbox-filters"`,
		`data-filter-select`,
		`<form method="get" action="/threads" class="filter-inline"`,
		`<noscript><button type="submit"`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("inbox filter markup is missing %q", want)
		}
	}
	// The poll contract lives on the region element itself.
	for _, want := range []string{`hx-trigger="every 60s, refresh from:body"`, `hx-sync="this:drop"`} {
		if !strings.Contains(body, want) {
			t.Errorf("results region is missing %q", want)
		}
	}
	// htmx must be loaded before app.js uses window.htmx.
	htmxIdx := strings.Index(body, `/static/htmx.min.js`)
	appIdx := strings.Index(body, `/static/app.js`)
	if htmxIdx < 0 || appIdx < 0 || htmxIdx > appIdx {
		t.Errorf("htmx.min.js must be loaded before app.js (htmx at %d, app at %d)", htmxIdx, appIdx)
	}
}

// htmx also sends HX-Request when it restores a page from the browser history, and then
// replaces the whole document with the answer.
func TestHistoryRestoreGetsWholePage(t *testing.T) {
	_, _, router, _, _ := buildAccountTestServer(t)
	req := httptest.NewRequest(http.MethodGet, "/threads", nil)
	req.Header.Set("HX-Request", "true")
	req.Header.Set("HX-History-Restore-Request", "true")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if !strings.Contains(rec.Body.String(), "<!DOCTYPE html>") {
		t.Fatal("a history restore must get the whole page, not a fragment")
	}
}

// Pages contain customer data and must not be copied to the browser's localStorage, where
// they would outlive the session.
func TestPagesDisableHTMXHistoryCache(t *testing.T) {
	_, _, router, _, _ := buildAccountTestServer(t)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/threads", nil))
	_, config, found := strings.Cut(rec.Body.String(), `<meta name="htmx-config" content='`)
	if !found {
		t.Fatal("page has no htmx-config")
	}
	config, _, _ = strings.Cut(config, `'`)
	var got struct {
		HistoryEnabled   *bool `json:"historyEnabled"`
		HistoryCacheSize *int  `json:"historyCacheSize"`
		AllowEval        *bool `json:"allowEval"`
	}
	if err := json.Unmarshal([]byte(config), &got); err != nil {
		t.Fatalf("htmx-config is not valid JSON: %v", err)
	}
	if got.HistoryCacheSize == nil || *got.HistoryCacheSize != 0 || got.HistoryEnabled == nil || *got.HistoryEnabled {
		t.Errorf("htmx must not cache pages or handle the browser history, got %s", config)
	}
	if got.AllowEval == nil || *got.AllowEval {
		t.Errorf("htmx eval must be off, got %s", config)
	}
}
