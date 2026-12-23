package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/alexedwards/scs/v2"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wichert/minicrm/internal/audit"
	"github.com/wichert/minicrm/internal/auth"
	"github.com/wichert/minicrm/internal/db/sqlc"
	"github.com/wichert/minicrm/internal/mail"
	"github.com/wichert/minicrm/internal/storage"
	"github.com/wichert/minicrm/internal/web/views"
	"github.com/wichert/minicrm/internal/workflow"
)

// AccountConfig describes a configured mail account for display and option lists.
type AccountConfig struct {
	ID          string
	Name        string
	FromAddress string
}

// AppBranding holds per-instance PWA / application branding strings.
type AppBranding struct {
	Name        string
	ShortName   string
	Description string
}

func defaultAppBranding() AppBranding {
	return AppBranding{
		Name:        "MiniCRM",
		ShortName:   "MiniCRM",
		Description: "Lightweight multi-account email CRM",
	}
}

// HandlerStore defines the persistence operations required by the web Server handlers.
type HandlerStore interface {
	ListThreads(ctx context.Context, f sqlc.ListThreadsFilter) ([]sqlc.Thread, error)
	CountThreadsByTab(ctx context.Context, f sqlc.CountThreadsFilter) (sqlc.ThreadCounts, error)
	ListCustomerHistory(ctx context.Context, accounts []string, email string, exclude uuid.UUID, limit int) ([]sqlc.Thread, error)
	GetThreadByID(ctx context.Context, id uuid.UUID) (sqlc.Thread, error)
	GetReplyDraft(ctx context.Context, threadID uuid.UUID) (sqlc.ReplyDraft, error)
	SaveReplyDraft(ctx context.Context, threadID uuid.UUID, expected uuid.UUID, body, formatting, session string, discard bool, actor *uuid.UUID) (sqlc.ReplyDraft, error)
	ListEmailsByThread(ctx context.Context, threadID uuid.UUID) ([]sqlc.Email, error)
	GetEmailByID(ctx context.Context, id uuid.UUID) (sqlc.Email, error)
	ListUndeliveredByThread(ctx context.Context, threadID uuid.UUID) ([]sqlc.OutboxEmail, error)
	ListAttachmentsByEmail(ctx context.Context, emailID uuid.UUID) ([]sqlc.Attachment, error)
	GetAttachmentByID(ctx context.Context, id uuid.UUID) (sqlc.Attachment, error)
	ListThreadEvents(ctx context.Context, threadID uuid.UUID) ([]sqlc.ThreadEvent, error)
	ListUsers(ctx context.Context) ([]sqlc.User, error)
	GetUserByID(ctx context.Context, id uuid.UUID) (sqlc.User, error)
	GetSystemSettings(ctx context.Context) (sqlc.SystemSettings, error)
	UpsertSystemSettings(ctx context.Context, s sqlc.SystemSettings) (sqlc.SystemSettings, error)
	ListAuditLogs(ctx context.Context, limit int) ([]sqlc.AuditLog, error)
	ListAuditLogsPage(ctx context.Context, limit, offset int) ([]sqlc.AuditLog, error)
	GetAccountSettings(ctx context.Context, accountID string) (sqlc.AccountSettings, error)
	ListAccountSettings(ctx context.Context) ([]sqlc.AccountSettings, error)
	UpsertAccountSettings(ctx context.Context, s sqlc.AccountSettings) (sqlc.AccountSettings, error)
}

// ErrThreadNotFound is returned when a thread does not exist or is not accessible to the user.
var ErrThreadNotFound = errors.New("thread not found")

const (
	flashSessionKey        = "minicrm_flash"
	lastInboxURLSessionKey = "minicrm_last_inbox_url"
	threadListLimit        = 100
	flashKindSuccess       = "success"
	flashKindError         = "error"
)

// Server holds dependencies for MiniCRM HTTP handlers.
type Server struct {
	store       HandlerStore
	auth        *auth.Service
	workflow    *workflow.Service
	outbox      *mail.OutboxWorker
	attachments *storage.Store
	audit       *audit.Logger
	sessions    *scs.SessionManager
	accounts    []AccountConfig
	branding    AppBranding
	pageSize    int
	healthCheck HealthCheck
}

// NewServer constructs a web Server.
func NewServer(
	store HandlerStore,
	authSvc *auth.Service,
	wfSvc *workflow.Service,
	outbox *mail.OutboxWorker,
	attachments *storage.Store,
	auditLogger *audit.Logger,
	sessions *scs.SessionManager,
	accounts []AccountConfig,
) *Server {
	return &Server{
		store:       store,
		auth:        authSvc,
		workflow:    wfSvc,
		outbox:      outbox,
		attachments: attachments,
		audit:       auditLogger,
		sessions:    sessions,
		accounts:    accounts,
		branding:    defaultAppBranding(),
		pageSize:    threadListLimit,
	}
}

// WithInboxPageSize sets the maximum number of inbox rows shown per page.
func (s *Server) WithInboxPageSize(size int) *Server {
	if size > 0 && size <= 500 {
		s.pageSize = size
	}
	return s
}

// WithHealthCheck registers the dependency probe used by the /healthz endpoint.
//
// Production deployments (container orchestrators, load balancers) use the endpoint to
// decide whether the process may serve traffic, so the probe should verify that the
// process can actually reach its backing services.
func (s *Server) WithHealthCheck(check HealthCheck) *Server {
	s.healthCheck = check
	return s
}

// WithBranding sets per-instance PWA branding on the Server.
func (s *Server) WithBranding(b AppBranding) *Server {
	def := defaultAppBranding()
	if strings.TrimSpace(b.Name) == "" {
		b.Name = def.Name
	}
	if strings.TrimSpace(b.ShortName) == "" {
		b.ShortName = b.Name
	}
	if strings.TrimSpace(b.Description) == "" {
		b.Description = def.Description
	}
	s.branding = AppBranding{
		Name:        strings.TrimSpace(b.Name),
		ShortName:   strings.TrimSpace(b.ShortName),
		Description: strings.TrimSpace(b.Description),
	}
	return s
}

type manifestIcon struct {
	Src     string `json:"src"`
	Sizes   string `json:"sizes"`
	Type    string `json:"type"`
	Purpose string `json:"purpose"`
}

type webAppManifest struct {
	ID              string         `json:"id"`
	Name            string         `json:"name"`
	ShortName       string         `json:"short_name"`
	Description     string         `json:"description"`
	StartURL        string         `json:"start_url"`
	Scope           string         `json:"scope"`
	Display         string         `json:"display"`
	BackgroundColor string         `json:"background_color"`
	ThemeColor      string         `json:"theme_color"`
	Icons           []manifestIcon `json:"icons"`
}

// HandleManifest serves the per-instance Web App Manifest at /manifest.webmanifest.
func (s *Server) HandleManifest(w http.ResponseWriter, _ *http.Request) {
	branding := defaultAppBranding()
	if s != nil && s.branding.Name != "" {
		branding = s.branding
	}
	manifest := webAppManifest{
		ID:              "/threads",
		Name:            branding.Name,
		ShortName:       branding.ShortName,
		Description:     branding.Description,
		StartURL:        "/threads",
		Scope:           "/",
		Display:         "standalone",
		BackgroundColor: "#f5f6fa",
		ThemeColor:      "#14142b",
		Icons: []manifestIcon{
			{
				Src:     "/static/icon-192.png",
				Sizes:   "192x192",
				Type:    "image/png",
				Purpose: "any",
			},
			{
				Src:     "/static/icon-512.png",
				Sizes:   "512x512",
				Type:    "image/png",
				Purpose: "any",
			},
			{
				Src:     "/static/icon-maskable-512.png",
				Sizes:   "512x512",
				Type:    "image/png",
				Purpose: "maskable",
			},
		},
	}

	w.Header().Set("Content-Type", "application/manifest+json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	_ = enc.Encode(manifest)
}

// setFlash stores a one-shot notice in the SCS session for the next rendered page.
func (s *Server) setFlash(r *http.Request, kind, message string) {
	if s.sessions == nil || strings.TrimSpace(message) == "" {
		return
	}
	s.sessions.Put(r.Context(), flashSessionKey, kind+"\n"+message)
}

// popFlash consumes and returns the pending session notice.
func (s *Server) popFlash(r *http.Request) views.Flash {
	if s.sessions == nil {
		return views.Flash{}
	}
	raw := s.sessions.PopString(r.Context(), flashSessionKey)
	if raw == "" {
		return views.Flash{}
	}
	kind, message, ok := strings.Cut(raw, "\n")
	if !ok {
		return views.Flash{Kind: flashKindSuccess, Message: raw}
	}
	if kind == "" {
		kind = flashKindSuccess
	}
	return views.Flash{Kind: kind, Message: message}
}

// appBranding returns the configured branding or the default MiniCRM branding.
func (s *Server) appBranding() AppBranding {
	if s == nil || s.branding.Name == "" {
		return defaultAppBranding()
	}
	return s.branding
}

// resolveInboxBackURL returns the most recent /threads filter URL from Referer or session,
// falling back to "/threads".
func (s *Server) resolveInboxBackURL(r *http.Request) string {
	if inboxFilterQuery(r.URL.RawQuery) != "" {
		if current := sanitizeInboxBackURL(r.URL.RequestURI(), r.Host); current != "" && current != "/threads" {
			return current
		}
	}
	if ref := sanitizeInboxBackURL(r.Header.Get("Referer"), r.Host); ref != "" {
		return ref
	}
	if s.sessions != nil {
		if saved := sanitizeInboxBackURL(s.sessions.GetString(r.Context(), lastInboxURLSessionKey), r.Host); saved != "" {
			return saved
		}
	}
	return "/threads"
}

// rememberInboxQueue stores a filtered queue URL from a thread detail or pane
// request. Bare deep links must not replace the user's last useful inbox queue.
func (s *Server) rememberInboxQueue(r *http.Request) {
	if s.sessions == nil || inboxFilterQuery(r.URL.RawQuery) == "" {
		return
	}
	if currentInbox := sanitizeInboxBackURL(r.URL.RequestURI(), r.Host); currentInbox != "" && currentInbox != "/threads" {
		s.sessions.Put(r.Context(), lastInboxURLSessionKey, currentInbox)
	}
}

func sanitizeInboxBackURL(raw, requestHost string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	if u.Scheme != "" || u.Host != "" {
		if requestHost == "" || !strings.EqualFold(u.Host, requestHost) {
			return ""
		}
	}
	if u.Path != "/threads" && !strings.HasPrefix(u.Path, "/threads/") {
		return ""
	}
	u.Path = "/threads" // detail links keep only the query (?thread= identifies the thread)
	u.Fragment = ""
	u.RawQuery = inboxFilterQuery(u.RawQuery)
	if u.RawQuery == "" {
		return "/threads"
	}
	return "/threads?" + u.RawQuery
}

// inboxFilterQuery reduces a raw query string to the known inbox filter params
// (including the before/id pagination cursor); every other key is dropped. In
// particular it never carries nolist=1 into pane row links (it would hide the
// pane on the next click) or a stray thread= (the link's own ?thread= must win).
// Filtering keeps the original parameter order so round-tripped URLs stay stable.
// The result is assembled from an allowlist of parameter names, never from the
// caller's path, so callers can safely use it to build local URLs.
func inboxFilterQuery(rawQuery string) string {
	allowed := map[string]bool{"status": true, "assignee": true, "account": true, "q": true, "sort": true, "before": true, "id": true}
	var kept []string
	for _, pair := range strings.Split(rawQuery, "&") {
		key := pair
		if i := strings.IndexByte(key, '='); i >= 0 {
			key = key[:i]
		}
		if decoded, err := url.QueryUnescape(key); err == nil {
			key = decoded
		}
		if allowed[key] {
			kept = append(kept, pair)
		}
	}
	return strings.Join(kept, "&")
}

// threadPathWithoutSearch builds the split pane's clear-search link: the thread
// detail path carrying the pane queue's filters with the search term (and any
// pagination cursor) removed, so clearing the search re-renders the split view
// with the remaining filters instead of navigating to the plain inbox.
func threadPathWithoutSearch(paneBase string, threadID uuid.UUID) string {
	base := views.ThreadDetailURL(paneBase, threadID)
	u, err := url.Parse(base)
	if err != nil {
		return base
	}
	q := u.Query()
	q.Del("q")
	q.Del("before")
	q.Del("id")
	u.RawQuery = q.Encode()
	return u.String()
}

// renderError renders the styled application error page with the given status code.
func (s *Server) renderError(w http.ResponseWriter, r *http.Request, status int, heading, message string) {
	user, _ := auth.UserFromContext(r.Context())
	b := s.appBranding()
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	_ = views.RenderError(w, views.ErrorViewData{
		Title:        heading,
		AppName:      b.Name,
		AppShortName: b.ShortName,
		ActiveNav:    "",
		CurrentUser:  user,
		StatusCode:   status,
		Heading:      heading,
		Message:      message,
	})
}

// requireAdmin renders a styled 403 instead of a bare plain-text response.
func (s *Server) requireAdmin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, ok := auth.UserFromContext(r.Context())
		if !ok || user.Role != "admin" {
			s.renderError(w, r, http.StatusForbidden, "Access denied", "You need administrator rights to view this page.")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// accountName returns the display name of a configured mail account.
func (s *Server) accountName(accountID string) string {
	for _, a := range s.accounts {
		if a.ID == accountID {
			return a.Name
		}
	}
	return accountID
}

// accountFromAddress returns the outbound from address of a configured mail account.
func (s *Server) accountFromAddress(accountID string) string {
	for _, a := range s.accounts {
		if a.ID == accountID {
			return a.FromAddress
		}
	}
	return ""
}

// accessibleAccounts returns the configured accounts the user may access.
func (s *Server) accessibleAccounts(user sqlc.User) []views.AccountOption {
	out := make([]views.AccountOption, 0, len(s.accounts))
	for _, a := range s.accounts {
		if user.HasAccountAccess(a.ID) {
			out = append(out, views.AccountOption{ID: a.ID, Name: a.Name})
		}
	}
	return out
}

// loadAuthorizedThread loads a thread and verifies the user may access its mail account.
func (s *Server) loadAuthorizedThread(ctx context.Context, user sqlc.User, threadID uuid.UUID) (sqlc.Thread, error) {
	thread, err := s.store.GetThreadByID(ctx, threadID)
	if err != nil {
		return sqlc.Thread{}, ErrThreadNotFound
	}
	if !user.HasAccountAccess(thread.AccountID) {
		return sqlc.Thread{}, ErrThreadNotFound
	}
	return thread, nil
}

// inboxSortKeys is the closed allow-list of supported sort orders; anything
// else falls back to "newest" so an unknown value can never reach SQL.
const (
	inboxSortNewest = "newest"
	// inboxSortLongestWaiting orders by the thread's last activity ascending:
	// the time of the last email received on or sent to the thread, whichever
	// is more recent. It answers "who has been waiting on us the longest?"
	// without ignoring conversations we already replied to.
	inboxSortLongestWaiting = "longest_waiting"
)

// assigneeFilterForUser returns the active users that may be offered as an inbox assignee filter.
func assigneeFilterUsers(allUsers []sqlc.User, current sqlc.User) []sqlc.User {
	out := make([]sqlc.User, 0, len(allUsers))
	for _, u := range allUsers {
		if !u.IsActive {
			continue
		}
		for _, accountID := range current.AllowedAccounts {
			if u.HasAccountAccess(accountID) {
				out = append(out, u)
				break
			}
		}
	}
	return out
}

// Sentinel errors for malformed inbox query strings; both render styled 400 pages.
var (
	errInboxInvalidSearch = errors.New("invalid search")
	errInboxInvalidPage   = errors.New("invalid page")
)

// inboxListFilters holds the parsed inbox filter query shared by the inbox page
// and the split-pane list rendered inside the thread detail (W4).
type inboxListFilters struct {
	statusStr      string
	statusFilter   *sqlc.ThreadStatus
	openOnly       bool
	needsAttention bool
	accountFilter  string
	accountID      *string
	assigneeFilter string
	assigneeID     *uuid.UUID
	unassigned     bool
	search         string
	sort           string
	beforeTime     *time.Time
	beforeID       *uuid.UUID
}

// parseInboxListFilters parses the /threads query-string filters (status, assignee,
// account, q, before/id cursor). Unknown status values fall back to the default
// open queue instead of reaching PostgreSQL.
func parseInboxListFilters(r *http.Request, user sqlc.User) (inboxListFilters, error) {
	rawStatus := strings.TrimSpace(r.URL.Query().Get("status"))
	var f inboxListFilters
	switch rawStatus {
	case "", "open":
		f.statusStr = "open"
		f.openOnly = true
	case "attention":
		f.statusStr = "attention"
		f.needsAttention = true
	case "all":
		f.statusStr = "all"
	case string(sqlc.ThreadStatusNew), string(sqlc.ThreadStatusInProgress), string(sqlc.ThreadStatusCompleted), string(sqlc.ThreadStatusSpam):
		st := sqlc.ThreadStatus(rawStatus)
		f.statusFilter = &st
		f.statusStr = rawStatus
	default:
		f.statusStr = "open"
		f.openOnly = true
	}

	accountFilter := strings.TrimSpace(r.URL.Query().Get("account"))
	if accountFilter != "" && user.HasAccountAccess(accountFilter) {
		f.accountID = &accountFilter
	} else {
		accountFilter = ""
	}
	f.accountFilter = accountFilter

	assigneeFilter := strings.TrimSpace(r.URL.Query().Get("assignee"))
	switch assigneeFilter {
	case "":
	case "me":
		id := user.ID
		f.assigneeID = &id
	case "unassigned":
		f.unassigned = true
	default:
		if parsed, err := uuid.Parse(assigneeFilter); err == nil {
			f.assigneeID = &parsed
		} else {
			assigneeFilter = ""
		}
	}
	f.assigneeFilter = assigneeFilter

	search := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(search) > 200 {
		return f, errInboxInvalidSearch
	}
	f.search = search

	switch sortParam := strings.TrimSpace(r.URL.Query().Get("sort")); sortParam {
	case "":
		f.sort = inboxSortNewest
	case inboxSortNewest, inboxSortLongestWaiting:
		f.sort = sortParam
	default:
		f.sort = inboxSortNewest
	}

	before, id := r.URL.Query().Get("before"), r.URL.Query().Get("id")
	if before != "" || id != "" {
		parsedTime, timeErr := time.Parse(time.RFC3339Nano, before)
		parsedID, idErr := uuid.Parse(id)
		if timeErr != nil || idErr != nil {
			return f, errInboxInvalidPage
		}
		f.beforeTime, f.beforeID = &parsedTime, &parsedID
	}
	return f, nil
}

// loadInboxList loads the inbox list (filters, threads, counts) using the same
// query-string semantics as the inbox page. HandleListThreads and the split-pane
// list on the thread detail share this one code path; page chrome (title, flash,
// navigation) is filled in by the caller.
// loadInboxList loads the inbox list for the current request's filters. The list is
// the page's primary content on /threads, so it audits the read; the W4 split pane
// passes auditRead=false to avoid logging a second data-access entry for the same
// detail page load.
func (s *Server) loadInboxList(ctx context.Context, user sqlc.User, r *http.Request, auditRead bool) (views.InboxViewData, error) {
	filters, err := parseInboxListFilters(r, user)
	if err != nil {
		return views.InboxViewData{}, err
	}

	displayTZ := s.currentDisplayTimezone(ctx)
	attentionAgeDays := s.attentionAgeDays(ctx)
	now := time.Now().UTC()
	attentionCutoff := now.Add(-time.Duration(attentionAgeDays) * 24 * time.Hour)

	var data views.InboxViewData
	var threads []sqlc.Thread
	if len(user.AllowedAccounts) > 0 {
		threads, err = s.store.ListThreads(ctx, sqlc.ListThreadsFilter{
			Status:          filters.statusFilter,
			OpenOnly:        filters.openOnly,
			NeedsAttention:  filters.needsAttention,
			AttentionCutoff: attentionCutoff,
			AssigneeID:      filters.assigneeID,
			Unassigned:      filters.unassigned,
			AccountID:       filters.accountID,
			AllowedAccounts: user.AllowedAccounts,
			Search:          filters.search,
			Sort:            filters.sort,
			BeforeTime:      filters.beforeTime,
			BeforeID:        filters.beforeID,
			Limit:           s.pageSize + 1,
		})
		if err != nil {
			return views.InboxViewData{}, err
		}
		counts, countErr := s.store.CountThreadsByTab(ctx, sqlc.CountThreadsFilter{
			AllowedAccounts: user.AllowedAccounts,
			AccountID:       filters.accountID,
			UserID:          user.ID,
			AttentionCutoff: attentionCutoff,
		})
		if countErr != nil {
			// The thread list still renders; only the tab count pills degrade to 0.
			slog.ErrorContext(ctx, "count_threads_by_tab_failed", slog.String("error", countErr.Error()))
		}
		data.Counts = counts
	}
	nextURL := ""
	var totalKnown int
	// W7: the longest_waiting sort has no cursor pagination because its ORDER BY
	// is not carried by the cursor (which keys on last_message_at and id). The
	// query fetches pageSize+1 rows; when it returns more than a full page, cap
	// it and flag the truncation instead of paging. Exactly pageSize results fit
	// on the page without a truncation notice.
	sortTruncated := filters.sort == inboxSortLongestWaiting && len(threads) > s.pageSize
	if sortTruncated {
		threads = threads[:s.pageSize]
	}
	if len(threads) > s.pageSize && !sortTruncated {
		threads = threads[:s.pageSize]
		last := threads[len(threads)-1]
		query := url.Values{"status": {filters.statusStr}, "assignee": {filters.assigneeFilter}, "account": {filters.accountFilter}, "q": {filters.search}, "sort": {filters.sort},
			"before": {last.LastMessageAt.UTC().Format(time.RFC3339Nano)}, "id": {last.ID.String()}}
		nextURL = "/threads?" + query.Encode()
		totalKnown = 0
	} else {
		totalKnown = len(threads)
	}
	users, _ := s.store.ListUsers(ctx)
	userNames := make(map[uuid.UUID]string, len(users))
	for _, u := range users {
		userNames[u.ID] = u.DisplayName
	}

	assignableUsers := assigneeFilterUsers(users, user)

	// W7: per-thread "Assign to" lists — only active users with access to the
	// thread's own account, filtered server-side (never client-side).
	assignableByThread := make(map[string][]sqlc.User, len(threads))
	for _, th := range threads {
		for _, u := range users {
			if u.IsActive && u.HasAccountAccess(th.AccountID) {
				assignableByThread[th.ID.String()] = append(assignableByThread[th.ID.String()], u)
			}
		}
	}

	items := make([]views.ThreadSummaryItem, 0, len(threads))
	for _, th := range threads {
		assigneeName := ""
		if th.AssigneeID != nil {
			assigneeName = userNames[*th.AssigneeID]
		}
		waitSince := th.WaitSince
		if waitSince.IsZero() {
			waitSince = th.LastMessageAt
		}
		waitLabel, waitUrgency := views.ThreadAgeBadge(th.Status, waitSince, now, displayTZ)
		items = append(items, views.ThreadSummaryItem{
			Thread:            th,
			AssigneeName:      assigneeName,
			AccountName:       s.accountName(th.AccountID),
			FormattedTime:     views.FormatTimestamp(th.LastMessageAt, displayTZ),
			FullTime:          views.FormatTimestampFull(th.LastMessageAt, displayTZ),
			WaitSinceFullTime: views.FormatTimestampFull(waitSince, displayTZ),
			RelativeTime:      views.FormatRelativeTime(th.LastMessageAt, now),
			WaitLabel:         waitLabel,
			WaitUrgency:       waitUrgency,
			LatestSnippet:     views.ExtractEmailSnippet(th.LatestBodyText, th.LatestBodyHTML, 130),
			LatestDirection:   th.LatestDirection,
			MessageCount:      th.MessageCount,
			CanAssignToMe:     (th.Status == sqlc.ThreadStatusNew || th.Status == sqlc.ThreadStatusInProgress) && th.AssigneeID == nil,
		})
	}

	if auditRead {
		s.audit.LogDataAccess(ctx, "thread_list", "inbox")
	}

	// Clearing the search keeps the active tab and other filters.
	clearSearchQuery := r.URL.Query()
	clearSearchQuery.Del("q")
	// W7: the ClearSearch link keeps the current sort; rebuild it with sort added.
	clearSearchQuery.Set("sort", filters.sort)
	clearSearchQuery.Del("before")
	clearSearchQuery.Del("id")
	clearSearchQuery.Set("status", filters.statusStr)

	data.Threads = items
	data.StatusFilter = filters.statusStr
	data.AssigneeFilter = filters.assigneeFilter
	data.Users = assignableUsers
	data.AssignableUsers = assignableByThread
	data.DisplayTZ = displayTZ
	data.ShowAccountUI = user.HasMultipleAccounts()
	data.ShowAssigneeUI = len(assignableUsers) > 1
	data.AccountFilter = filters.accountFilter
	data.Accounts = s.accessibleAccounts(user)
	data.Search = filters.search
	data.Sort = filters.sort
	data.SortTruncated = sortTruncated
	data.TotalCount = totalKnown
	data.ClearSearchURL = "/threads?" + clearSearchQuery.Encode()
	data.NextURL = nextURL
	data.RefreshURL = r.URL.RequestURI()
	// The htmx endpoints default to the current URL: HandleListThreads returns the
	// results fragment for it, so a poll or a filter change re-runs exactly the
	// query the page was rendered from. The split pane overrides both with its own
	// endpoint (see renderThreadDetail), which returns the pane's region.
	data.PartialURL = r.URL.RequestURI()
	data.FilterURL = r.URL.Path
	return data, nil
}

// HandleListThreads renders the filterable thread inbox.
func (s *Server) HandleListThreads(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, _ := auth.UserFromContext(ctx)

	list, listErr := s.loadInboxList(ctx, user, r, true)
	if listErr != nil {
		switch {
		case errors.Is(listErr, errInboxInvalidSearch):
			s.renderError(w, r, http.StatusBadRequest, "Invalid search", "Search terms must be at most 200 bytes.")
		case errors.Is(listErr, errInboxInvalidPage):
			s.renderError(w, r, http.StatusBadRequest, "Invalid page", "That inbox page link is not valid.")
		default:
			s.renderError(w, r, http.StatusInternalServerError, "Inbox unavailable", "We could not load the conversation threads. Please try again.")
		}
		return
	}

	if s.sessions != nil {
		if currentInbox := sanitizeInboxBackURL(r.URL.RequestURI(), r.Host); currentInbox != "" {
			s.sessions.Put(ctx, lastInboxURLSessionKey, currentInbox)
		}
	}

	b := s.appBranding()
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	list.Title = "Threads"
	list.AppName = b.Name
	list.AppShortName = b.ShortName
	list.Flash = s.popFlash(r)
	list.ActiveNav = "threads"
	list.CurrentUser = user
	list.WideLayout = true
	// Row links carry the queue's filters onto the detail URL: opening a thread
	// from a filtered list renders the split view with the same filters instead
	// of falling back to the default open inbox. The value is the sanitized
	// current inbox URL (same allowlist as the session copy above), and
	// threadDetailURL appends only its query string to /threads/{id}.
	list.PaneLinksBaseURL = sanitizeInboxBackURL(r.URL.RequestURI(), r.Host)
	// A request from htmx asks for the results region only (poll or filter change);
	// a normal navigation gets the whole page. The fragment carries the region plus
	// out-of-band results-count and tab-strip updates.
	if r.Header.Get("HX-Request") == "true" {
		if err := views.RenderInboxResults(w, list); err != nil {
			s.renderError(w, r, http.StatusInternalServerError, "Inbox unavailable", "We could not render the conversation threads.")
		}
		return
	}
	if err := views.RenderInbox(w, list); err != nil {
		s.renderError(w, r, http.StatusInternalServerError, "Inbox unavailable", "We could not render the conversation threads.")
	}
}

// HandleViewThread renders a single conversation thread and its messages.
func (s *Server) HandleViewThread(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, _ := auth.UserFromContext(ctx)
	// Legacy deep links and pre-W4 split-pane links addressed the thread as
	// ?thread=<id> on /threads/{id}. Pane rows now use the path segment instead,
	// but the override still identifies the thread when it is present.
	id := chi.URLParam(r, "id")
	if t := r.URL.Query().Get("thread"); t != "" {
		id = t
	}
	threadID, err := uuid.Parse(id)
	if err != nil {
		s.renderError(w, r, http.StatusBadRequest, "Invalid thread", "That conversation link is not valid.")
		return
	}

	thread, err := s.loadAuthorizedThread(ctx, user, threadID)
	if err != nil {
		s.renderError(w, r, http.StatusNotFound, "Thread not found", "This conversation does not exist or you do not have access to its mail account.")
		return
	}

	s.audit.LogDataAccess(ctx, "thread", thread.ID.String())
	s.renderThreadDetail(w, r, user, thread, http.StatusOK, nil, nil, "")
}

// loadSplitPaneList loads the queue shown in the split view's list pane for an
// already-authorized thread. It returns nil when the pane is suppressed
// (?nolist=1) or when the list cannot be loaded at all — a list failure must
// never take down the thread page, so the detail view then degrades to a single
// pane.
//
// The pane's filter semantics: this request's own filter query wins; a deep link
// or a bare /threads/{id} falls back to the last-visited inbox queue from the
// session, so the pane shows a useful queue instead of the bare default. The
// pane's URLs (refresh, clear-search, load-older) are rewritten onto the thread
// path so a no-JS refresh or filter change re-renders detail+pane in place.
func (s *Server) loadSplitPaneList(ctx context.Context, user sqlc.User, r *http.Request, thread sqlc.Thread) *views.InboxViewData {
	paneBase := sanitizeInboxBackURL(r.URL.RequestURI(), r.Host)
	filtersFromSession := false
	if (paneBase == "" || paneBase == "/threads") && s.sessions != nil {
		if saved := sanitizeInboxBackURL(s.sessions.GetString(ctx, lastInboxURLSessionKey), r.Host); saved != "" && saved != "/threads" {
			paneBase = saved
			filtersFromSession = true
		}
	}
	if r.URL.Query().Get("nolist") == "1" {
		return nil
	}
	// Deep-link fallback: the queue is loaded from the saved inbox URL's query
	// when this request has no filter params of its own. The synthetic request is
	// used only to parse filters; page chrome is derived from the original request.
	listReq := r
	if filtersFromSession {
		if u, err := url.Parse(paneBase); err == nil {
			synthetic := *r
			synthetic.URL = u
			listReq = &synthetic
		}
	}
	list, listErr := s.loadInboxList(ctx, user, listReq, false)
	if listErr != nil {
		if !errors.Is(listErr, errInboxInvalidSearch) && !errors.Is(listErr, errInboxInvalidPage) {
			slog.ErrorContext(ctx, "split_list_load_failed", slog.String("error", listErr.Error()))
		}
		return nil
	}
	list.WideLayout = false // pane chrome only; the page container is driven by the detail view
	// Row links address the thread by path and carry the current inbox query, so
	// the pane keeps the queue's filters across detail loads.
	list.PaneLinksBaseURL = paneBase
	// Pane rendering: no bulk-select/status/age columns, and the open thread is
	// marked as the current row.
	list.PaneMode = true
	// Refresh and clear-search stay on the split view: point them at this thread's
	// path with the queue's filters, so a no-JS refresh or search-clear re-renders
	// detail+pane instead of navigating to the list.
	list.RefreshURL = views.ThreadDetailURL(paneBase, thread.ID)
	list.ClearSearchURL = threadPathWithoutSearch(paneBase, thread.ID)
	// The pane's htmx endpoint is its own route, addressed by thread path with the
	// queue's filters: a poll swaps the pane region without re-rendering the whole
	// conversation, and a filter change re-runs the same query server-side. The
	// fragment URL uses this request's filters (or the saved queue for deep links)
	// so refreshes preserve the visible pane state.
	list.FilterURL = "/threads/" + thread.ID.String() + "/list"
	list.PartialURL = list.FilterURL
	paneQuery := r.URL.RawQuery
	if paneQuery == "" {
		if queryStart := strings.IndexByte(paneBase, '?'); queryStart >= 0 {
			paneQuery = paneBase[queryStart+1:]
		}
	}
	if query := inboxFilterQuery(paneQuery); query != "" {
		list.PartialURL += "?" + query
	}
	// "Load older" pages the pane in place instead of jumping to the plain inbox:
	// same cursor query, addressed by the thread path. No-JS keeps working because
	// it is an ordinary link.
	if list.NextURL != "" {
		list.NextURL = views.ThreadDetailURL(list.NextURL, thread.ID)
	}
	for i := range list.Threads {
		if list.Threads[i].Thread.ID == thread.ID {
			list.Threads[i].IsCurrent = true
		}
	}
	return &list
}

// HandleThreadList renders just the split view's thread-list pane for htmx, so
// the pane can poll and take filter changes in place instead of re-rendering the
// whole conversation document.
//
// Access is the same check as the detail page: the thread must exist and the
// user must have access to its mail account (404 otherwise), because the pane
// leaks the queue around that thread. Any other request (a plain navigation to
// this URL) is redirected to the thread page so the endpoint never becomes a
// second, divergent way to read a list.
func (s *Server) HandleThreadList(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, _ := auth.UserFromContext(ctx)
	threadID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		s.renderError(w, r, http.StatusBadRequest, "Invalid thread", "That conversation link is not valid.")
		return
	}
	thread, err := s.loadAuthorizedThread(ctx, user, threadID)
	if err != nil {
		s.renderError(w, r, http.StatusNotFound, "Thread not found", "This conversation does not exist or you do not have access to its mail account.")
		return
	}
	if r.Header.Get("HX-Request") != "true" {
		// Rebuild the target from the route parameter plus allowlisted filter
		// params instead of redirecting to the raw request URI: a request line such
		// as `GET //other.example/...` parses as protocol-relative, so echoing the
		// URI would make this an open redirect.
		target := "/threads/" + thread.ID.String()
		if q := inboxFilterQuery(r.URL.RawQuery); q != "" {
			target += "?" + q
		}
		http.Redirect(w, r, target, http.StatusSeeOther) // #nosec G710 -- target is built from the uuid route param and a query allowlist.
		return
	}
	listData := s.loadSplitPaneList(ctx, user, r, thread)
	if listData == nil {
		// The pane is suppressed or unloadable: answer with an empty region so htmx
		// leaves the current DOM alone rather than swapping in an error page.
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusNoContent)
		return
	}
	s.rememberInboxQueue(r)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if err := views.RenderInboxResults(w, *listData); err != nil {
		slog.ErrorContext(ctx, "render_split_pane_failed", slog.String("error", err.Error()))
	}
}

// renderThreadDetail loads a thread's messages and activity and renders the detail page.
// headerErrors render in the thread header card (transition/assign/merge failures); replyErrors
// render next to the reply field so a reply failure is never shown twice.
func (s *Server) renderThreadDetail(w http.ResponseWriter, r *http.Request, user sqlc.User, thread sqlc.Thread, status int, headerErrors, replyErrors []string, replyDraft string) {
	ctx := r.Context()

	// W4 split layout: the same document also renders the inbox list pane.
	// `?nolist=1` is the only escape hatch (never set by JS); without it the
	// detail request's own filter params (status/assignee/account/q) select the
	// queue shown in the pane. When the request carries no filter query (a deep
	// link, a bookmark, or a Back reload of a bare /threads/{id}), the pane falls
	// back to the last-visited inbox queue from the session (same source as the
	// back link) so it shows a useful queue instead of the bare default.
	// The pane's row links address the thread by path (/threads/{id}) and carry
	// this inbox URL's query, so opening a thread from a filtered queue re-renders
	// the pane with the same filters.
	listData := s.loadSplitPaneList(ctx, user, r, thread)
	s.rememberInboxQueue(r)
	var reopensThread *sqlc.Thread
	reopenCompletedAt := ""
	reopenCompletedBy := ""
	if thread.ReopensThreadID != nil {
		if prev, err := s.store.GetThreadByID(ctx, *thread.ReopensThreadID); err == nil {
			reopensThread = &prev
		}
	}

	emails, err := s.store.ListEmailsByThread(ctx, thread.ID)
	if err != nil {
		s.renderError(w, r, http.StatusInternalServerError, "Thread unavailable", "We could not load this conversation's messages.")
		return
	}
	undelivered, err := s.store.ListUndeliveredByThread(ctx, thread.ID)
	if err != nil {
		// Without this the page would present undelivered replies as sent.
		s.renderError(w, r, http.StatusInternalServerError, "Thread unavailable", "We could not load the delivery status of this conversation's replies.")
		return
	}
	displayTZ := s.currentDisplayTimezone(ctx)
	now := time.Now().UTC()
	deliveries := make(map[uuid.UUID]*views.DeliveryView, len(undelivered))
	for _, o := range undelivered {
		deliveries[o.EmailID] = views.NewDeliveryView(o, thread.Status, now)
	}
	emailViews := make([]views.EmailItemView, 0, len(emails))
	for i, em := range emails {
		atts, _ := s.store.ListAttachmentsByEmail(ctx, em.ID)
		listedAtts := views.FilterListedAttachments(em.BodyHTMLSanitized, atts)
		emailViews = append(emailViews, views.EmailItemView{
			Email:           em,
			FormattedSent:   views.FormatTimestamp(em.SentAt, displayTZ),
			FullSent:        views.FormatTimestampFull(em.SentAt, displayTZ),
			Snippet:         views.ExtractEmailSnippet(em.BodyText, em.BodyHTMLSanitized, 110),
			Attachments:     listedAtts,
			HasRemoteImages: len(blockedImageURLs(em.BodyHTMLSanitized)) > 0,
			IsLatest:        i == len(emails)-1,
			Delivery:        deliveries[em.ID],
		})
	}

	allUsers, _ := s.store.ListUsers(ctx)
	userNames := make(map[uuid.UUID]string, len(allUsers))
	for _, u := range allUsers {
		userNames[u.ID] = u.DisplayName
	}
	// Only users with access to the thread's account may be offered as assignees.
	users := make([]sqlc.User, 0, len(allUsers))
	for _, u := range allUsers {
		if u.IsActive && u.HasAccountAccess(thread.AccountID) {
			users = append(users, u)
		}
	}
	assigneeName := ""
	if thread.AssigneeID != nil {
		assigneeName = userNames[*thread.AssigneeID]
	}

	rawEvents, _ := s.store.ListThreadEvents(ctx, thread.ID)
	eventViews := make([]views.EventItemView, 0, len(rawEvents))
	for _, ev := range rawEvents {
		actorName := ""
		if ev.ActorUserID != nil {
			actorName = userNames[*ev.ActorUserID]
		}
		eventViews = append(eventViews, views.EventItemView{
			Event:         ev,
			FormattedTime: views.FormatTimestamp(ev.OccurredAt, displayTZ),
			FullTime:      views.FormatTimestampFull(ev.OccurredAt, displayTZ),
			Summary:       views.FormatThreadEventSummary(ev, actorName, userNames),
		})
	}

	// A reopened thread carries both its own "created" event and the reparented follow-up thread's
	// events. Label that merged block so the duplicated "opened this thread" line reads as history.
	if sectionIndex := mergedFollowUpEventIndex(rawEvents); sectionIndex >= 0 {
		eventViews[sectionIndex].Section = "Follow-up thread"
	}

	if reopensThread != nil {
		prevEvents, _ := s.store.ListThreadEvents(ctx, reopensThread.ID)
		for _, ev := range prevEvents {
			if ev.EventType != "status_changed" || !eventTargetsStatus(ev.NewValue, string(sqlc.ThreadStatusCompleted)) {
				continue
			}
			reopenCompletedAt = views.FormatTimestamp(ev.OccurredAt, displayTZ)
			if ev.ActorUserID != nil {
				reopenCompletedBy = userNames[*ev.ActorUserID]
			}
		}
	}

	// GetThreadByID returns the current waiting start; the emails[0] fallback
	// only covers legacy callers that select threads without wait_since.
	waitSince := thread.WaitSince
	if waitSince.IsZero() && len(emails) > 0 && !emails[0].SentAt.IsZero() {
		waitSince = emails[0].SentAt
	}
	if waitSince.IsZero() {
		waitSince = thread.LastMessageAt
	}
	waitLabel, waitUrgency := views.ThreadAgeBadge(thread.Status, waitSince, now, displayTZ)

	var history []views.ThreadSummaryItem
	if strings.TrimSpace(thread.CustomerEmail) != "" && len(user.AllowedAccounts) > 0 {
		previous, historyErr := s.store.ListCustomerHistory(ctx, user.AllowedAccounts, thread.CustomerEmail, thread.ID, 100)
		if historyErr != nil {
			s.renderError(w, r, http.StatusInternalServerError, "Thread unavailable", "We could not load previous conversations.")
			return
		}
		for _, previousThread := range previous {
			if previousThread.ID == thread.ID || !user.HasAccountAccess(previousThread.AccountID) || !strings.EqualFold(previousThread.CustomerEmail, thread.CustomerEmail) {
				continue
			}
			history = append(history, views.ThreadSummaryItem{
				Thread:      previousThread,
				AccountName: s.accountName(previousThread.AccountID),
				// Date only: this list is ordered by recency, so the clock time adds
				// noise without adding order. The full timestamp stays in the title.
				FormattedTime:   views.FormatDateOnly(previousThread.LastMessageAt, displayTZ),
				FullTime:        views.FormatTimestampFull(previousThread.LastMessageAt, displayTZ),
				LatestSnippet:   views.ExtractEmailSnippet(previousThread.LatestBodyText, previousThread.LatestBodyHTML, 130),
				LatestDirection: previousThread.LatestDirection,
				MessageCount:    previousThread.MessageCount,
			})
		}
		s.audit.LogDataAccess(ctx, "thread_history", thread.ID.String())
	}
	replyAllowed := thread.Status != sqlc.ThreadStatusSpam && thread.Status != sqlc.ThreadStatusCompleted
	draft, draftErr := s.store.GetReplyDraft(ctx, thread.ID)
	if draftErr != nil && !errors.Is(draftErr, pgx.ErrNoRows) {
		s.renderError(w, r, http.StatusInternalServerError, "Thread unavailable", "We could not load the reply draft.")
		return
	}
	// A rejected reply shows the text that was submitted. When the request could not be
	// parsed there is no submitted text, so fall back to the saved draft.
	_, replySubmitted := r.PostForm["body_text"]
	if (len(replyErrors) == 0 || !replySubmitted) && !draft.Discarded {
		replyDraft = draft.Body
	}
	if status != http.StatusOK && len(replyErrors) > 0 && replySubmitted {
		draft.Formatting = r.FormValue("body_formatting")
		if submittedRevision, err := uuid.Parse(r.FormValue("draft_revision")); err == nil {
			draft.Revision = submittedRevision
		}
	}
	// A rejected reply keeps the operator's selection, including an empty one.
	keepSelection := len(replyErrors) > 0 && replySubmitted
	var recipients []views.ReplyRecipientView
	for _, rcpt := range s.outbox.ReplyRecipients(thread, emails) {
		selected := rcpt.Default
		if keepSelection {
			selected = slices.Contains(r.PostForm["recipient"], rcpt.Email)
		}
		recipients = append(recipients, views.ReplyRecipientView{Name: rcpt.Name, Email: rcpt.Email, CC: rcpt.CC, Selected: selected})
	}
	b := s.appBranding()
	backURL := s.resolveInboxBackURL(r)

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if status != http.StatusOK {
		w.WriteHeader(status)
	}
	if err := views.RenderThreadDetail(w, views.ThreadDetailViewData{
		WideLayout:         listData != nil, // the split layout needs the wide container
		Title:              thread.SubjectDisplay,
		AppName:            b.Name,
		AppShortName:       b.ShortName,
		Flash:              s.popFlash(r),
		ActiveNav:          "threads",
		ThreadsURL:         backURL,
		CurrentUser:        user,
		BackURL:            backURL,
		Thread:             thread,
		AssigneeName:       assigneeName,
		WaitLabel:          waitLabel,
		WaitUrgency:        waitUrgency,
		ReopensThread:      reopensThread,
		ReopenCompletedAt:  reopenCompletedAt,
		ReopenCompletedBy:  reopenCompletedBy,
		Emails:             emailViews,
		Events:             eventViews,
		Users:              users,
		DisplayTZ:          displayTZ,
		ShowAccountUI:      user.HasMultipleAccounts(),
		AccountName:        s.accountName(thread.AccountID),
		AccountFromAddress: s.accountFromAddress(thread.AccountID),
		ReplyAllowed:       replyAllowed,
		ReplyDraft:         replyDraft,
		MaxAttachmentBytes: maxReplyAttachmentBytes,
		ReplyRecipients:    recipients,
		DraftRevision:      draft.Revision.String(),
		DraftFormatting:    draft.Formatting,
		PreviousThreads:    history,
		List:               listData,
		Errors:             headerErrors,
		ReplyErrors:        replyErrors,
	}); err != nil && status == http.StatusOK {
		s.renderError(w, r, http.StatusInternalServerError, "Thread unavailable", "We could not render this conversation.")
	}
}

// mergedFollowUpEventIndex returns the index of the reparented follow-up thread's "created" event
// in a merged thread's event list, or -1 when the thread was never reopened and merged.
func mergedFollowUpEventIndex(events []sqlc.ThreadEvent) int {
	followUpStart := -1
	created := 0
	for i, ev := range events {
		if ev.EventType != "created" {
			continue
		}
		created++
		if created == 2 {
			followUpStart = i
			break
		}
	}
	if followUpStart < 0 {
		return -1
	}
	for i := followUpStart + 1; i < len(events); i++ {
		if events[i].EventType == "reopen_merged" {
			return followUpStart
		}
	}
	return -1
}

// eventTargetsStatus reports whether a status_changed event's new_value contains status.
func eventTargetsStatus(raw json.RawMessage, status string) bool {
	values := make(map[string]string)
	if err := json.Unmarshal(raw, &values); err != nil {
		return false
	}
	return values["status"] == status
}

// HandleIsolatedEmailBody serves the sanitized email body inside a sandboxed iframe with strict CSP.
func (s *Server) HandleIsolatedEmailBody(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	emailID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		http.Error(w, "invalid email id", http.StatusBadRequest)
		return
	}
	user, _ := auth.UserFromContext(ctx)
	emailRec, err := s.store.GetEmailByID(ctx, emailID)
	if err != nil || !user.HasAccountAccess(emailRec.AccountID) {
		http.Error(w, "email not found", http.StatusNotFound)
		return
	}

	if emailRec.BodyHTMLSanitized != "" && strings.Contains(strings.ToLower(emailRec.BodyHTMLSanitized), "<img") {
		if atts, err := s.store.ListAttachmentsByEmail(ctx, emailRec.ID); err == nil {
			emailRec.BodyHTMLSanitized = views.ResolveInlineCIDImages(emailRec.BodyHTMLSanitized, atts)
		}
	}

	s.audit.LogDataAccess(ctx, "email_body", emailRec.ID.String())
	SetIsolatedEmailBodyHeaders(w)
	if err := views.RenderIsolatedEmailBody(w, emailRec); err != nil {
		http.Error(w, "render email body failed", http.StatusInternalServerError)
	}
}

// HandleTransitionThread transitions a thread's workflow status.
func (s *Server) HandleTransitionThread(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, _ := auth.UserFromContext(ctx)
	threadID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		s.renderError(w, r, http.StatusBadRequest, "Invalid thread", "That conversation link is not valid.")
		return
	}
	if err := parseBoundedForm(w, r, 64<<10); err != nil {
		s.renderError(w, r, http.StatusBadRequest, "Invalid request", "The submitted form could not be read.")
		return
	}
	thread, err := s.loadAuthorizedThread(ctx, user, threadID)
	if err != nil {
		s.renderError(w, r, http.StatusNotFound, "Thread not found", "This conversation does not exist or you do not have access to its mail account.")
		return
	}
	targetStatus := sqlc.ThreadStatus(strings.TrimSpace(r.FormValue("status")))
	if r.FormValue("complete_from_new") == "1" && targetStatus != sqlc.ThreadStatusCompleted {
		s.renderError(w, r, http.StatusBadRequest, "Invalid request", "The completion request is invalid.")
		return
	}
	if r.FormValue("recover_spam") == "1" && targetStatus != sqlc.ThreadStatusInProgress {
		s.renderError(w, r, http.StatusBadRequest, "Invalid request", "The recovery request is invalid.")
		return
	}
	switch {
	case r.FormValue("recover_spam") == "1":
		err = s.workflow.RecoverSpam(ctx, threadID, &user.ID)
	case r.FormValue("complete_from_new") == "1":
		err = s.workflow.CompleteFromNew(ctx, threadID, &user.ID)
	default:
		err = s.workflow.Transition(ctx, threadID, targetStatus, &user.ID)
	}
	if err != nil {
		if errors.Is(err, workflow.ErrInvalidTransition) {
			s.renderThreadDetail(w, r, user, thread, http.StatusUnprocessableEntity,
				[]string{"That status change is not allowed from the thread's current state."}, nil, "")
			return
		}
		s.renderError(w, r, http.StatusInternalServerError, "Update failed", "The status change could not be saved. Please try again.")
		return
	}
	switch {
	case r.FormValue("recover_spam") == "1":
		s.setFlash(r, flashKindSuccess, "Thread restored to In progress; recovery from Junk has been queued.")
	case targetStatus == sqlc.ThreadStatusSpam:
		s.setFlash(r, flashKindSuccess, "Thread marked as spam; moves to Junk have been queued.")
	case targetStatus == sqlc.ThreadStatusCompleted:
		s.setFlash(r, flashKindSuccess, "Thread marked as Completed; moves to Archive have been queued.")
	default:
		s.setFlash(r, flashKindSuccess, fmt.Sprintf("Thread marked as %s.", views.FormatStatus(targetStatus)))
	}
	if returnTo := sanitizeInboxBackURL(r.FormValue("return_to"), r.Host); returnTo != "" {
		// #nosec G710 -- sanitizeInboxBackURL permits only the local /threads path.
		http.Redirect(w, r, returnTo, http.StatusSeeOther)
		return
	}
	redirectToThread(w, r, threadID)
}

// HandleAssignThread changes the assignee of a thread.
func (s *Server) HandleAssignThread(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, _ := auth.UserFromContext(ctx)
	threadID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		s.renderError(w, r, http.StatusBadRequest, "Invalid thread", "That conversation link is not valid.")
		return
	}
	if err := parseBoundedForm(w, r, 64<<10); err != nil {
		s.renderError(w, r, http.StatusBadRequest, "Invalid request", "The submitted form could not be read.")
		return
	}
	thread, err := s.loadAuthorizedThread(ctx, user, threadID)
	if err != nil {
		s.renderError(w, r, http.StatusNotFound, "Thread not found", "This conversation does not exist or you do not have access to its mail account.")
		return
	}
	switch thread.Status {
	case sqlc.ThreadStatusSpam:
		s.renderThreadDetail(w, r, user, thread, http.StatusUnprocessableEntity,
			[]string{"Spam threads cannot be reassigned."}, nil, "")
		return
	case sqlc.ThreadStatusCompleted:
		s.renderThreadDetail(w, r, user, thread, http.StatusUnprocessableEntity,
			[]string{"Completed threads cannot be reassigned. Reopen and merge the customer's follow-up reply first."}, nil, "")
		return
	}
	assigneeID, err := uuid.Parse(strings.TrimSpace(r.FormValue("assignee_id")))
	if err != nil {
		s.setFlash(r, flashKindError, "Choose an assignee before assigning this thread.")
		redirectToThread(w, r, threadID)
		return
	}
	if err := s.workflow.Reassign(ctx, threadID, assigneeID, &user.ID); err != nil {
		message := "The thread could not be assigned. Please try again."
		if errors.Is(err, workflow.ErrAssigneeNoAccountAccess) {
			message = "That person does not have access to this thread's mail account."
		}
		s.renderThreadDetail(w, r, user, thread, http.StatusUnprocessableEntity, []string{message}, nil, "")
		return
	}
	assigneeName := ""
	if assignee, err := s.store.GetUserByID(ctx, assigneeID); err == nil {
		assigneeName = assignee.DisplayName
	}
	s.setFlash(r, flashKindSuccess, fmt.Sprintf("Thread assigned to %s.", assigneeName))
	if returnTo := sanitizeInboxBackURL(r.FormValue("return_to"), r.Host); returnTo != "" {
		// #nosec G710 -- sanitizeInboxBackURL permits only the local /threads path.
		http.Redirect(w, r, returnTo, http.StatusSeeOther)
		return
	}
	redirectToThread(w, r, threadID)
}

// HandleReopenMerge merges a follow-up thread into its referenced completed thread and reopens it.
func (s *Server) HandleReopenMerge(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, _ := auth.UserFromContext(ctx)
	threadID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		s.renderError(w, r, http.StatusBadRequest, "Invalid thread", "That conversation link is not valid.")
		return
	}
	thread, err := s.loadAuthorizedThread(ctx, user, threadID)
	if err != nil {
		s.renderError(w, r, http.StatusNotFound, "Thread not found", "This conversation does not exist or you do not have access to its mail account.")
		return
	}
	reopenedID, err := s.workflow.ReopenAndMerge(ctx, threadID, &user.ID)
	if err != nil {
		if errors.Is(err, workflow.ErrCannotReopenMerge) {
			s.renderThreadDetail(w, r, user, thread, http.StatusUnprocessableEntity,
				[]string{"This follow-up can no longer be reopened and merged."}, nil, "")
			return
		}
		s.renderError(w, r, http.StatusInternalServerError, "Merge failed", "The thread could not be reopened and merged. Please try again.")
		return
	}
	s.setFlash(r, flashKindSuccess, "Thread reopened and merged into the original conversation.")
	redirectToThread(w, r, reopenedID)
}

const (
	// maxReplyAttachmentBytes is the limit operators see for all attachments of one reply.
	maxReplyAttachmentBytes = 20 << 20
	// maxReplyRequestBytes bounds the whole request, leaving room for the message text and
	// multipart headers so that attachments within the limit above are never rejected.
	maxReplyRequestBytes = maxReplyAttachmentBytes + 1<<20
	// replyUploadTimeout replaces the server-wide timeouts, which are too short to upload
	// large attachments over a slow connection.
	replyUploadTimeout = 5 * time.Minute
)

// readReplyAttachments reads every file uploaded with a reply. Instead of skipping a file it
// returns a message for the operator, so a reply is never sent without a selected attachment.
func readReplyAttachments(r *http.Request) (attachments []mail.OutgoingAttachmentInput, problem string) {
	if r.MultipartForm == nil {
		return nil, ""
	}
	files := r.MultipartForm.File["attachment"]
	uploaded := make([]mail.OutgoingAttachmentInput, 0, len(files))
	for _, fh := range files {
		if fh.Size == 0 {
			return nil, fmt.Sprintf("The attachment %q is empty, so the reply was not sent. Select your attachments again without it.", fh.Filename)
		}
		data, err := readUploadedFile(fh)
		if err != nil {
			return nil, fmt.Sprintf("The attachment %q could not be read, so the reply was not sent. Select your attachments again.", fh.Filename)
		}
		uploaded = append(uploaded, mail.OutgoingAttachmentInput{
			Filename:    fh.Filename,
			ContentType: fh.Header.Get("Content-Type"),
			Data:        data,
		})
	}
	return uploaded, ""
}

// readUploadedFile reads a whole uploaded file; its size is bounded by the request limit.
func readUploadedFile(fh *multipart.FileHeader) ([]byte, error) {
	f, err := fh.Open()
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	return io.ReadAll(f)
}

// HandleReplyThread composes and queues an outbound reply via SMTP.
func (s *Server) HandleReplyThread(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, _ := auth.UserFromContext(ctx)
	threadID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		s.renderError(w, r, http.StatusBadRequest, "Invalid thread", "That conversation link is not valid.")
		return
	}
	thread, err := s.loadAuthorizedThread(ctx, user, threadID)
	if err != nil {
		s.renderError(w, r, http.StatusNotFound, "Thread not found", "This conversation does not exist or you do not have access to its mail account.")
		return
	}
	// Errors are ignored: a writer without deadline support simply keeps the server defaults.
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Now().Add(replyUploadTimeout))
	_ = rc.SetWriteDeadline(time.Now().Add(replyUploadTimeout + time.Minute))
	r.Body = http.MaxBytesReader(w, r.Body, maxReplyRequestBytes)
	// #nosec G120 -- request body is bounded via http.MaxBytesReader above
	parseErr := r.ParseMultipartForm(16 << 20)
	if errors.Is(parseErr, http.ErrNotMultipart) {
		parseErr = nil
	}
	if r.MultipartForm != nil {
		// net/http only cleans up the request it created, not the copies made by middleware.
		defer func() { _ = r.MultipartForm.RemoveAll() }()
	}
	bodyText := strings.TrimSpace(r.FormValue("body_text"))

	// Terminal threads cannot receive outbound mail: spam is a dead end, and a completed
	// thread must be reopened via Reopen & Merge before it can be discussed again.
	switch thread.Status {
	case sqlc.ThreadStatusSpam:
		s.audit.LogDataAccess(ctx, "thread", thread.ID.String())
		s.renderThreadDetail(w, r, user, thread, http.StatusUnprocessableEntity,
			nil, []string{"Replies are disabled on spam threads."}, bodyText)
		return
	case sqlc.ThreadStatusCompleted:
		s.audit.LogDataAccess(ctx, "thread", thread.ID.String())
		s.renderThreadDetail(w, r, user, thread, http.StatusUnprocessableEntity,
			nil, []string{"This thread is completed. Reopen and merge the customer's follow-up reply before sending a reply."}, bodyText)
		return
	}

	if parseErr != nil {
		slog.WarnContext(ctx, "reply_upload_rejected", slog.String("thread_id", thread.ID.String()), slog.String("error", parseErr.Error()))
		s.audit.LogDataAccess(ctx, "thread", thread.ID.String())
		status, message := http.StatusBadRequest, "The reply could not be read, so it was not sent. Please try again."
		var tooLarge *http.MaxBytesError
		// A body cut off inside a part header surfaces as a malformed header instead.
		if errors.As(parseErr, &tooLarge) || r.ContentLength > maxReplyRequestBytes {
			status = http.StatusRequestEntityTooLarge
			message = fmt.Sprintf("The attachments are too large, so the reply was not sent. They can be at most %s in total.", views.FormatFileSize(maxReplyAttachmentBytes))
		}
		s.renderThreadDetail(w, r, user, thread, status, nil, []string{message}, "")
		return
	}

	uploaded, problem := readReplyAttachments(r)
	if problem != "" {
		s.audit.LogDataAccess(ctx, "thread", thread.ID.String())
		s.renderThreadDetail(w, r, user, thread, http.StatusUnprocessableEntity, nil, []string{problem}, bodyText)
		return
	}

	revision := uuid.Nil
	if rawRevision := r.FormValue("draft_revision"); rawRevision != "" {
		revision, err = uuid.Parse(rawRevision)
	}
	if err != nil {
		s.renderThreadDetail(w, r, user, thread, http.StatusUnprocessableEntity, nil, []string{"The draft revision is invalid. Copy your reply and reload the page."}, bodyText)
		return
	}
	if _, err := s.outbox.ComposeAndQueueReply(ctx, mail.ComposeReplyParams{
		ThreadID:      threadID,
		SenderUserID:  user.ID,
		Recipients:    r.PostForm["recipient"],
		BodyText:      bodyText,
		Formatting:    r.FormValue("body_formatting"),
		Attachments:   uploaded,
		DraftRevision: &revision,
	}); err != nil {
		s.audit.LogDataAccess(ctx, "thread", thread.ID.String())
		s.renderThreadDetail(w, r, user, thread, http.StatusUnprocessableEntity, nil, []string{err.Error()}, bodyText)
		return
	}
	s.setFlash(r, flashKindSuccess, "Reply queued for delivery.")
	redirectToThread(w, r, threadID)
}

// HandleViewAttachment streams a safe attachment inline (images, PDFs, plain text) and
// falls back to download headers for non-allowlisted file types.
func (s *Server) HandleViewAttachment(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	att, f, status, msg := s.openAuthorizedAttachment(ctx, r)
	if status != 0 {
		http.Error(w, msg, status)
		return
	}
	defer func() { _ = f.Close() }()

	s.audit.LogDataAccess(ctx, "attachment", att.ID.String())
	if safeContentType, _, viewable := views.ClassifyAttachment(att.ContentType, att.Filename); viewable {
		SetAttachmentInlineHeaders(w, att.Filename, safeContentType)
	} else {
		SetAttachmentDownloadHeaders(w, att.Filename, att.ContentType)
	}
	_, _ = io.Copy(w, f)
}

// HandleRetryDelivery queues an undelivered reply for sending again.
func (s *Server) HandleRetryDelivery(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, _ := auth.UserFromContext(ctx)
	emailID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		s.renderError(w, r, http.StatusBadRequest, "Invalid message", "That message link is not valid.")
		return
	}
	emailRec, err := s.store.GetEmailByID(ctx, emailID)
	if err != nil || !user.HasAccountAccess(emailRec.AccountID) {
		s.renderError(w, r, http.StatusNotFound, "Message not found", "This message does not exist or you do not have access to its mail account.")
		return
	}
	switch err := s.outbox.RetryDelivery(ctx, emailRec.ID, user.ID); {
	case errors.Is(err, mail.ErrDeliveryNotRetryable):
		s.setFlash(r, flashKindError, "This reply cannot be sent again now. Check its delivery status below.")
	case err != nil:
		slog.ErrorContext(ctx, "retry_delivery_failed", slog.String("email_id", emailRec.ID.String()), slog.String("error", err.Error()))
		s.renderError(w, r, http.StatusInternalServerError, "Retry failed", "The reply could not be queued again. Please try again.")
		return
	default:
		s.setFlash(r, flashKindSuccess, "Reply queued for delivery again.")
	}
	redirectToThread(w, r, emailRec.ThreadID)
}

// HandleDownloadAttachment streams an attachment file from local disk with hardened download headers.
func (s *Server) HandleDownloadAttachment(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	att, f, status, msg := s.openAuthorizedAttachment(ctx, r)
	if status != 0 {
		http.Error(w, msg, status)
		return
	}
	defer func() { _ = f.Close() }()

	s.audit.LogDataAccess(ctx, "attachment", att.ID.String())
	SetAttachmentDownloadHeaders(w, att.Filename, att.ContentType)
	_, _ = io.Copy(w, f)
}

func (s *Server) openAuthorizedAttachment(ctx context.Context, r *http.Request) (sqlc.Attachment, *os.File, int, string) {
	attID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		return sqlc.Attachment{}, nil, http.StatusBadRequest, "invalid attachment id"
	}
	user, _ := auth.UserFromContext(ctx)
	att, err := s.store.GetAttachmentByID(ctx, attID)
	if err != nil {
		return sqlc.Attachment{}, nil, http.StatusNotFound, "attachment not found"
	}
	// Attachments are only served when the user has access to the mail account of the
	// email/thread the attachment belongs to, even when the blob is shared across accounts.
	ownerEmail, err := s.store.GetEmailByID(ctx, att.EmailID)
	if err != nil || !user.HasAccountAccess(ownerEmail.AccountID) {
		return sqlc.Attachment{}, nil, http.StatusNotFound, "attachment not found"
	}
	f, err := s.attachments.Open(ctx, att.StorageRelPath)
	if err != nil {
		return sqlc.Attachment{}, nil, http.StatusNotFound, "attachment file unavailable"
	}
	return att, f, 0, ""
}

func (s *Server) currentDisplayTimezone(ctx context.Context) string {
	settings, err := s.store.GetSystemSettings(ctx)
	if err != nil || settings.DisplayTimezone == "" {
		return "UTC"
	}
	return settings.DisplayTimezone
}

// attentionAgeDays returns the configured needs-attention threshold in days, falling back
// to 2 when settings are unavailable or the stored value is out of range.
func (s *Server) attentionAgeDays(ctx context.Context) int {
	settings, err := s.store.GetSystemSettings(ctx)
	if err != nil || settings.AttentionAgeDays < 1 || settings.AttentionAgeDays > 365 {
		return 2
	}
	return settings.AttentionAgeDays
}

func parseBoundedForm(w http.ResponseWriter, r *http.Request, maxBytes int64) error {
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err == nil && mediaType == "multipart/form-data" {
		// #nosec G120 -- request body is bounded via http.MaxBytesReader above
		return r.ParseMultipartForm(maxBytes)
	}
	return r.ParseForm()
}

func redirectToThread(w http.ResponseWriter, r *http.Request, threadID uuid.UUID) {
	target := fmt.Sprintf("/threads/%s", url.PathEscape(threadID.String()))
	// #nosec G710 -- target is a fixed internal route constructed from a validated uuid.UUID
	http.Redirect(w, r, target, http.StatusSeeOther)
}
