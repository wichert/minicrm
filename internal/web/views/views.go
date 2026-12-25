// Package views provides type-safe server-rendered HTML templates and timezone formatting for MiniCRM.
package views

import (
	"encoding/json"
	"fmt"
	"html"
	"html/template"
	"io"
	"mime"
	"net/url"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/wichert/minicrm/internal/db/sqlc"
	"github.com/wichert/minicrm/internal/web/static"
)

// AccountOption is a mail account selectable or displayable in the UI.
type AccountOption struct {
	ID   string
	Name string
}

// Flash is a one-shot notice rendered at the top of the main content area.
type Flash struct {
	Kind    string
	Message string
}

// ThreadSummaryItem holds display fields for a single row in the inbox list.
type ThreadSummaryItem struct {
	Thread            sqlc.Thread
	AssigneeName      string
	AccountName       string
	FormattedTime     string
	FullTime          string
	WaitSinceFullTime string
	RelativeTime      string
	WaitLabel         string
	WaitUrgency       string
	LatestSnippet     string
	LatestDirection   string
	MessageCount      int
	CanAssignToMe     bool
	// IsCurrent marks the row of the open thread.
	IsCurrent bool
}

// InboxViewData holds data for rendering the threads inbox view.
type InboxViewData struct {
	Title          string
	AppName        string
	AppShortName   string
	Flash          Flash
	ActiveNav      string
	ThreadsURL     string
	CurrentUser    sqlc.User
	Threads        []ThreadSummaryItem
	Counts         sqlc.ThreadCounts
	StatusFilter   string
	AssigneeFilter string
	Users          []sqlc.User
	DisplayTZ      string
	// ShowAccountUI is true when the current user can access more than one mail account.
	ShowAccountUI bool
	AccountFilter string
	Accounts      []AccountOption
	Search        string
	NextURL       string
	RefreshURL    string
	// PartialURL is the list URL with the current filters. The results region polls it.
	PartialURL string
	// ShowAssigneeUI is true when more than one team member can be assigned, so the
	// assignee filter is only rendered when it can change the result.
	ShowAssigneeUI bool
	// ClearSearchURL is the current inbox URL with the search term removed.
	ClearSearchURL string
	// WideLayout marks the pages that show the workspace, which uses the whole window.
	Platform   string // See PlatformFor.
	WideLayout bool
	// AssignableUsers maps thread UUID (string) to the users who may be assigned
	// that thread: only active users with access to the thread's account. The row
	// menu renders "Assign to…" entries from this server-filtered list; filtering
	// by account access always happens server-side (AGENTS.md invariant 5).
	AssignableUsers map[string][]sqlc.User
	// Sort is the allow-listed sort key of the current list ("newest" or
	// "longest_waiting"); unknown query values collapse to "newest".
	Sort string
	// SortTruncated is true when the longest_waiting sort was capped at the page
	// limit without cursor pagination; the view renders a truncation notice.
	SortTruncated bool
	// TotalCount, when > 0, is the total number of matching threads known to the
	// handler; the pagination footer shows "N Threads · Load older". Zero means
	// the total is unknown and the footer falls back to "More threads".
	TotalCount int
	// PaneLinksBaseURL is the list URL whose filters every row link carries, so that
	// opening a thread keeps showing the same list next to it.
	PaneLinksBaseURL string
}

// EmailItemView holds an email, its formatted timestamp, and its attachments.
type EmailItemView struct {
	Email           sqlc.Email
	SentDate        string
	SentClock       string // " 15:04"; older messages on a phone only show the date.
	FullSent        string
	Snippet         string
	Attachments     []sqlc.Attachment
	HasRemoteImages bool
	IsLatest        bool
	// Delivery is set for replies that the mail server has not accepted.
	Delivery *DeliveryView
}

// DeliveryView describes why an outbound reply has not been delivered.
type DeliveryView struct {
	Label      string
	BadgeClass string
	// Detail explains the problem; it is empty while a new reply is simply waiting to be sent.
	Detail string
	// Failed is set when MiniCRM will not try again by itself.
	Failed   bool
	CanRetry bool
}

// NewDeliveryView describes the outbox state of an undelivered reply on a thread with the given
// status. It never uses OutboxEmail.LastError, which is not safe to show to operators.
func NewDeliveryView(o sqlc.OutboxEmail, threadStatus sqlc.ThreadStatus, now time.Time) *DeliveryView {
	reason := ""
	if o.FailureReason != nil {
		reason = *o.FailureReason + " "
	}
	canRetry := threadStatus != sqlc.ThreadStatusSpam
	switch {
	case o.Status == "sent":
		return nil
	case o.Status == "failed":
		return &DeliveryView{
			Label: "Not delivered", BadgeClass: "badge badge-delivery-failed", Failed: true, CanRetry: canRetry,
			Detail: reason + "MiniCRM has stopped trying to send this reply.",
		}
	case o.Interrupted(now):
		return &DeliveryView{
			Label: "Delivery unknown", BadgeClass: "badge badge-delivery-failed", Failed: true, CanRetry: canRetry,
			Detail: "MiniCRM was interrupted while sending this reply, so it may or may not have arrived. Trying again can deliver it twice.",
		}
	case reason != "":
		return &DeliveryView{
			Label: "Delivery delayed", BadgeClass: "badge badge-delivery-delayed",
			Detail: reason + "This reply has not been delivered yet; MiniCRM keeps trying.",
		}
	default:
		return &DeliveryView{Label: "Sending", BadgeClass: "badge badge-delivery-sending"}
	}
}

// EventItemView holds a formatted thread audit event sentence.
type EventItemView struct {
	Event         sqlc.ThreadEvent
	FormattedTime string
	FullTime      string
	Summary       string
	// Section, when set, renders a subheading before this event to distinguish merged history.
	Section string
}

// ReplyRecipientView is an address the operator can send the reply to.
type ReplyRecipientView struct {
	Name     string
	Email    string
	CC       bool
	Selected bool
}

// ThreadDetailViewData holds data for rendering a single conversation thread.
type ThreadDetailViewData struct {
	Platform     string // See PlatformFor.
	WideLayout   bool
	Title        string
	AppName      string
	AppShortName string
	Flash        Flash
	ActiveNav    string
	ThreadsURL   string
	CurrentUser  sqlc.User
	BackURL      string
	Thread       sqlc.Thread
	AssigneeName string
	// AssigneeUnavailable is set when the assignee cannot be chosen any more: no longer active,
	// or without access to the thread's account.
	AssigneeUnavailable bool
	WaitLabel           string
	WaitUrgency         string
	ReopensThread       *sqlc.Thread
	// ReopenCompletedAt and ReopenCompletedBy describe when/by whom the referenced thread was completed.
	ReopenCompletedAt string
	ReopenCompletedBy string
	Emails            []EmailItemView
	Events            []EventItemView
	Users             []sqlc.User
	DisplayTZ         string
	// ShowAccountUI is true when the current user can access more than one mail account.
	ShowAccountUI      bool
	AccountName        string
	AccountFromAddress string
	ReplyAllowed       bool
	ReplyDraft         string
	// DraftSnippet is the start of the draft, for the button that opens the reply.
	DraftSnippet string
	// DraftAttachments are the files already stored with the shared draft.
	DraftAttachments []sqlc.Attachment
	// MaxAttachmentBytes is the limit for all attachments of one reply together.
	MaxAttachmentBytes int64
	ReplyRecipients    []ReplyRecipientView
	DraftRevision      string
	DraftFormatting    string
	PreviousThreads    []ThreadSummaryItem
	// Errors are transition, assignment, or merge errors rendered in the thread header.
	Errors []string
	// ReplyErrors are reply-composition errors rendered next to the reply field only.
	ReplyErrors []string
	// List is the thread list next to the thread. It is nil with ?nolist=1 or when the
	// list could not be loaded.
	List *InboxViewData
}

// AccountSettingsView pairs a configured mail account with its current settings.
type AccountSettingsView struct {
	Account AccountOption
	// DefaultAssigneeValue is the currently selected user UUID as a form value ("" for none).
	DefaultAssigneeValue string
}

// NewUserForm holds typed values for the add-team-member form so validation errors do not lose input.
type NewUserForm struct {
	Email           string
	DisplayName     string
	Role            string
	AllowedAccounts []string
}

// AuditEntryView is a human-readable row for the settings activity table.
type AuditEntryView struct {
	FormattedTime string
	FullTime      string
	ActorName     string
	TargetName    string
	Label         string
}

// SettingsViewData holds data for the admin settings and user management page.
type SettingsViewData struct {
	Platform        string // See PlatformFor.
	WideLayout      bool
	Title           string
	AppName         string
	AppShortName    string
	Flash           Flash
	ActiveNav       string
	ThreadsURL      string
	CurrentUser     sqlc.User
	Settings        sqlc.SystemSettings
	Users           []sqlc.User
	AuditLogs       []AuditEntryView
	Accounts        []AccountOption
	AccountSettings []AccountSettingsView
	AccountNames    map[string]string
	NewUser         NewUserForm
	Errors          []string
}

// ErrorViewData holds data for the styled error page.
type ErrorViewData struct {
	Platform     string // See PlatformFor.
	WideLayout   bool
	Title        string
	AppName      string
	AppShortName string
	Flash        Flash
	ActiveNav    string
	ThreadsURL   string
	CurrentUser  sqlc.User
	StatusCode   int
	Heading      string
	Message      string
}

// PlatformFor returns the look that phones get for a User-Agent: "ios" for Apple devices, and
// otherwise "android". iPads, and iPhones that ask for the desktop website, say they are a Mac.
// Only these two values reach the page; the look is CSS for narrow windows (phone.css).
func PlatformFor(userAgent string) string {
	for _, device := range []string{"iPhone", "iPad", "iPod", "Macintosh"} {
		if strings.Contains(userAgent, device) {
			return "ios"
		}
	}
	return "android"
}

// FormatTimestamp converts t into the configured IANA displayTimezone without repeating
// the timezone suffix or seconds (the active timezone is configured and shown in Settings).
func FormatTimestamp(t time.Time, displayTimezone string) string {
	loc, err := time.LoadLocation(displayTimezone)
	if err != nil {
		loc = time.UTC
	}
	return t.In(loc).Format("2006-01-02 15:04")
}

// FormatDateOnly converts t into the configured IANA displayTimezone and renders
// just the calendar date (no clock time). Compact lists use it where the exact
// time is noise and the relative ordering is already obvious from the order.
func FormatDateOnly(t time.Time, displayTimezone string) string {
	if t.IsZero() {
		return ""
	}
	loc, err := time.LoadLocation(displayTimezone)
	if err != nil {
		loc = time.UTC
	}
	return t.In(loc).Format("2006-01-02")
}

// FormatTimestampFull converts t into the configured IANA displayTimezone with full seconds
// and timezone abbreviation for hover tooltips.
func FormatTimestampFull(t time.Time, displayTimezone string) string {
	loc, err := time.LoadLocation(displayTimezone)
	if err != nil {
		loc = time.UTC
	}
	return t.In(loc).Format("2006-01-02 15:04:05 MST")
}

// FormatRelativeTime returns a compact relative age string (e.g. "2h ago", "14d ago").
func FormatRelativeTime(t, now time.Time) string {
	if t.IsZero() {
		return ""
	}
	d := now.Sub(t)
	if d < time.Minute {
		return "Just now"
	}
	if d < time.Hour {
		return fmt.Sprintf("%dm ago", int(d.Minutes()))
	}
	if d < 24*time.Hour {
		return fmt.Sprintf("%dh ago", int(d.Hours()))
	}
	days := int(d.Hours() / 24)
	if days == 1 {
		return "1d ago"
	}
	return fmt.Sprintf("%dd ago", days)
}

// FormatWaitDuration computes how long a New thread has been waiting for attention
// and returns a human label plus an urgency tier ("fresh", "warning", "urgent").
func FormatWaitDuration(since, now time.Time) (string, string) {
	if since.IsZero() {
		return "Waiting", "fresh"
	}
	d := now.Sub(since)
	if d < time.Minute {
		return "Waiting <1m", "fresh"
	}
	if d < time.Hour {
		return fmt.Sprintf("Waiting %dm", int(d.Minutes())), "fresh"
	}
	if d < 4*time.Hour {
		return fmt.Sprintf("Waiting %dh", int(d.Hours())), "fresh"
	}
	if d < 24*time.Hour {
		return fmt.Sprintf("Waiting %dh", int(d.Hours())), "warning"
	}
	days := int(d.Hours() / 24)
	return fmt.Sprintf("Waiting %dd", days), "urgent"
}

// ThreadAgeBadge derives a waiting-time label and urgency tier for an open thread
// (new or in_progress) from when the customer last started waiting. Day counts use
// calendar dates in the configured display timezone so they advance at local midnight.
func ThreadAgeBadge(status sqlc.ThreadStatus, waitSince, now time.Time, displayTimezone string) (string, string) {
	if status != sqlc.ThreadStatusNew && status != sqlc.ThreadStatusInProgress {
		return "", ""
	}
	if waitSince.IsZero() {
		return "Waiting", "fresh"
	}
	elapsed := now.Sub(waitSince)
	if elapsed < time.Hour {
		label, _ := FormatWaitDuration(waitSince, now)
		return label, "fresh"
	}
	loc, err := time.LoadLocation(displayTimezone)
	if err != nil {
		loc = time.UTC
	}
	waitLocal, nowLocal := waitSince.In(loc), now.In(loc)
	waitDay := time.Date(waitLocal.Year(), waitLocal.Month(), waitLocal.Day(), 0, 0, 0, 0, time.UTC)
	nowDay := time.Date(nowLocal.Year(), nowLocal.Month(), nowLocal.Day(), 0, 0, 0, 0, time.UTC)
	days := int(nowDay.Sub(waitDay) / (24 * time.Hour))
	if days > 0 {
		return fmt.Sprintf("Waiting %dd", days), "urgent"
	}
	if elapsed < 24*time.Hour {
		return fmt.Sprintf("Waiting %dh", int(elapsed.Hours())), "warning"
	}
	return "Waiting 1d", "urgent"
}

// ShortAge shortens an age label for narrow list rows: "Waiting 3d" and "3d ago" both
// become "3d". It derives from the full label, so the two can never disagree.
func ShortAge(label string) string {
	if label == "Just now" {
		return "now"
	}
	return strings.TrimSuffix(strings.TrimPrefix(label, "Waiting "), " ago")
}

var htmlTagRe = regexp.MustCompile(`<[^>]+>`)

// ExtractEmailSnippet extracts a clean single-line preview blurb from an email's plain text
// or sanitized HTML fallback.
func ExtractEmailSnippet(bodyText, bodyHTML string, maxRunes int) string {
	raw := strings.TrimSpace(bodyText)
	if raw == "" && strings.TrimSpace(bodyHTML) != "" {
		raw = html.UnescapeString(htmlTagRe.ReplaceAllString(bodyHTML, " "))
	}
	if raw == "" {
		return ""
	}
	// Prefer non-quoted lines when present.
	lines := strings.Split(raw, "\n")
	var kept []string
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, ">") {
			continue
		}
		kept = append(kept, trimmed)
	}
	if len(kept) == 0 {
		kept = lines
	}
	joined := strings.Join(kept, " ")
	collapsed := strings.Join(strings.Fields(joined), " ")
	if maxRunes <= 0 || utf8.RuneCountInString(collapsed) <= maxRunes {
		return collapsed
	}
	runes := []rune(collapsed)
	return strings.TrimSpace(string(runes[:maxRunes])) + "…"
}

// FormatStatus returns the single human-readable label for a workflow status.
func FormatStatus(status sqlc.ThreadStatus) string {
	switch status {
	case sqlc.ThreadStatusNew:
		return "New"
	case sqlc.ThreadStatusInProgress:
		return "In progress"
	case sqlc.ThreadStatusCompleted:
		return "Completed"
	case sqlc.ThreadStatusSpam:
		return "Spam"
	default:
		return strings.TrimSpace(strings.ReplaceAll(string(status), "_", " "))
	}
}

// FormatRole returns the human-readable label for a user role.
func FormatRole(role string) string {
	if role == "admin" {
		return "Admin"
	}
	return "Agent"
}

// FormatAuditEvent returns a human-readable label for a system audit event type.
func FormatAuditEvent(eventType string) string {
	switch eventType {
	case "settings_updated":
		return "Settings updated"
	case "user_precreated":
		return "User pre-created"
	case "user_created":
		return "User created"
	case "user_updated":
		return "User updated"
	case "user_login":
		return "Signed in"
	case "user_logout":
		return "Signed out"
	case "user_login_failed":
		return "Sign-in failed"
	default:
		return humanizeEvent(eventType)
	}
}

// FormatFileSize renders a byte count as a human-readable size.
func FormatFileSize(size int64) string {
	switch {
	case size < 1024:
		return fmt.Sprintf("%d B", size)
	case size < 1024*1024:
		return fmt.Sprintf("%.0f KB", float64(size)/1024)
	default:
		return strings.TrimSuffix(fmt.Sprintf("%.1f", float64(size)/(1024*1024)), ".0") + " MB"
	}
}

// FormatThreadEventSummary turns a raw thread event into a human-readable sentence.
func FormatThreadEventSummary(ev sqlc.ThreadEvent, actorName string, userNames map[uuid.UUID]string) string {
	if strings.TrimSpace(actorName) == "" {
		actorName = "System"
	}
	oldValues := decodeEventValues(ev.OldValue)
	newValues := decodeEventValues(ev.NewValue)
	statusName := func(raw any) string {
		text, _ := raw.(string)
		if text == "" {
			return ""
		}
		return FormatStatus(sqlc.ThreadStatus(text))
	}
	// assigneeTarget returns the assignee name and whether the actor assigned the thread to themselves.
	assigneeTarget := func(raw any) (string, bool) {
		text, _ := raw.(string)
		id, err := uuid.Parse(text)
		if err != nil {
			return "", false
		}
		if ev.ActorUserID != nil && *ev.ActorUserID == id {
			return "", true
		}
		if name, ok := userNames[id]; ok && name != "" {
			return name, false
		}
		return "another operator", false
	}

	switch ev.EventType {
	case "created":
		if origin, _ := newValues["origin"].(string); origin == "outbound" {
			return "A message sent from another mail client opened this thread."
		}
		if actorName == "System" {
			return "The customer opened this thread."
		}
		return fmt.Sprintf("%s opened this thread.", actorName)
	case "status_changed":
		from, to := statusName(oldValues["status"]), statusName(newValues["status"])
		if from != "" && to != "" {
			return fmt.Sprintf("%s changed status from %s to %s.", actorName, from, to)
		}
		return fmt.Sprintf("%s changed the status.", actorName)
	case "assigned", "reassigned":
		name, toSelf := assigneeTarget(newValues["assignee_id"])
		switch {
		case toSelf:
			name = "themselves"
		case name == "":
			name = "another operator"
		}
		switch source, _ := newValues["source"].(string); source {
		case "reply":
			return fmt.Sprintf("%s assigned this thread to %s when replying.", actorName, name)
		case "default":
			return fmt.Sprintf("%s auto-assigned this thread to %s.", actorName, name)
		default:
			return fmt.Sprintf("%s assigned this thread to %s.", actorName, name)
		}
	case "reply_sent":
		return fmt.Sprintf("%s sent a reply.", actorName)
	case "reply_delivery_failed":
		if reason, _ := newValues["reason"].(string); reason != "" {
			return "A reply could not be delivered. " + reason
		}
		return "A reply could not be delivered."
	case "reply_delivery_retried":
		return fmt.Sprintf("%s tried an undelivered reply again.", actorName)
	case "reply_sent_external":
		return "A reply was sent from another mail client."
	case "reply_received":
		return "The customer replied."
	case "reopen_merged":
		return fmt.Sprintf("%s reopened and merged a follow-up reply.", actorName)
	default:
		return fmt.Sprintf("%s: %s.", actorName, humanizeEvent(ev.EventType))
	}
}

func decodeEventValues(raw json.RawMessage) map[string]any {
	values := make(map[string]any)
	if len(raw) == 0 {
		return values
	}
	_ = json.Unmarshal(raw, &values)
	return values
}

func humanizeEvent(eventType string) string {
	text := strings.TrimSpace(strings.ReplaceAll(eventType, "_", " "))
	if text == "" {
		return "Event"
	}
	return strings.ToUpper(text[:1]) + text[1:]
}

func statusBadgeClass(status sqlc.ThreadStatus) string {
	switch status {
	case sqlc.ThreadStatusNew:
		return "badge badge-new"
	case sqlc.ThreadStatusInProgress:
		return "badge badge-in-progress"
	case sqlc.ThreadStatusCompleted:
		return "badge badge-completed"
	case sqlc.ThreadStatusSpam:
		return "badge badge-spam"
	default:
		return "badge"
	}
}

func directionClass(direction string) string {
	switch direction {
	case "inbound":
		return "inbound"
	case "outbound":
		return "outbound"
	default:
		return "other"
	}
}

func directionLabel(direction string) string {
	switch direction {
	case "inbound":
		return "Customer"
	case "outbound":
		return "Team reply"
	default:
		return "Message"
	}
}

func directionBadgeClass(direction string) string {
	switch direction {
	case "inbound":
		return "badge badge-inbound"
	case "outbound":
		return "badge badge-outbound"
	default:
		return "badge"
	}
}

func hasAccount(accounts []string, accountID string) bool {
	for _, id := range accounts {
		if id == accountID {
			return true
		}
	}
	return false
}

func assignmentLabel(source string) string {
	switch source {
	case "reply":
		return "assigned via reply"
	case "default":
		return "auto-assigned"
	case "manual":
		return ""
	default:
		return ""
	}
}

// ClassifyAttachment determines whether an attachment is safe to render inline in the browser
// and returns its canonical MIME type, whether it is an inline-renderable image, and whether
// it is safe to view in a browser tab. Non-allowlisted types (including HTML and SVG) return
// isViewable = false so they are only ever served as downloads.
func ClassifyAttachment(contentType, filename string) (safeContentType string, isImage bool, isViewable bool) {
	mediaType, _, err := mime.ParseMediaType(strings.TrimSpace(contentType))
	if err != nil || mediaType == "" {
		mediaType = strings.ToLower(strings.TrimSpace(strings.Split(contentType, ";")[0]))
	} else {
		mediaType = strings.ToLower(mediaType)
	}
	if mediaType == "" || mediaType == "application/octet-stream" {
		switch strings.ToLower(filepath.Ext(filename)) {
		case ".png":
			mediaType = "image/png"
		case ".jpg", ".jpeg":
			mediaType = "image/jpeg"
		case ".gif":
			mediaType = "image/gif"
		case ".webp":
			mediaType = "image/webp"
		case ".pdf":
			mediaType = "application/pdf"
		case ".txt", ".log", ".csv":
			mediaType = "text/plain"
		}
	}
	switch mediaType {
	case "image/png":
		return "image/png", true, true
	case "image/jpeg", "image/jpg":
		return "image/jpeg", true, true
	case "image/gif":
		return "image/gif", true, true
	case "image/webp":
		return "image/webp", true, true
	case "application/pdf":
		return "application/pdf", false, true
	case "text/plain", "text/csv":
		return "text/plain; charset=utf-8", false, true
	default:
		return "", false, false
	}
}

// IsImageAttachment reports whether att is a safe raster image that can be previewed inline.
func IsImageAttachment(att sqlc.Attachment) bool {
	_, isImage, _ := ClassifyAttachment(att.ContentType, att.Filename)
	return isImage
}

// IsViewableAttachment reports whether att can be safely opened inline in a browser tab.
func IsViewableAttachment(att sqlc.Attachment) bool {
	_, _, isViewable := ClassifyAttachment(att.ContentType, att.Filename)
	return isViewable
}

// HasImageAttachments reports whether atts contains at least one safe inline-previewable image.
func HasImageAttachments(atts []sqlc.Attachment) bool {
	for _, att := range atts {
		if IsImageAttachment(att) {
			return true
		}
	}
	return false
}

// AttachmentKindLabel returns a user-friendly label for an attachment's file type.
func AttachmentKindLabel(att sqlc.Attachment) string {
	safeType, isImage, _ := ClassifyAttachment(att.ContentType, att.Filename)
	if isImage {
		return "Image"
	}
	switch safeType {
	case "application/pdf":
		return "PDF document"
	case "text/plain; charset=utf-8":
		return "Text file"
	default:
		return "File"
	}
}

func attachmentInlineTokens(att sqlc.Attachment) []string {
	var tokens []string
	if att.ContentID != "" {
		tokens = append(tokens, "cid:"+att.ContentID)
	}
	if att.Filename != "" {
		tokens = append(tokens, "cid:"+att.Filename, att.Filename)
	}
	return tokens
}

func resolveAndFilterInlineImages(sanitizedHTML string, atts []sqlc.Attachment) (string, []sqlc.Attachment) {
	if sanitizedHTML == "" || len(atts) == 0 {
		return sanitizedHTML, atts
	}
	out := sanitizedHTML
	listed := make([]sqlc.Attachment, 0, len(atts))

	for _, att := range atts {
		if !IsImageAttachment(att) {
			listed = append(listed, att)
			continue
		}
		viewURL := "/attachments/" + att.ID.String() + "/view"
		used := false
		for _, token := range attachmentInlineTokens(att) {
			doubleAttr := `src="` + token + `"`
			singleAttr := `src='` + token + `'`
			if strings.Contains(out, doubleAttr) || strings.Contains(out, singleAttr) {
				out = strings.ReplaceAll(out, doubleAttr, `src="`+viewURL+`"`)
				out = strings.ReplaceAll(out, singleAttr, `src='`+viewURL+`'`)
				used = true
			}
		}
		if !used {
			listed = append(listed, att)
		}
	}
	return out, listed
}

// FilterListedAttachments returns only the attachments that should be shown in the message's
// attachment list, omitting image attachments that are already rendered inline via an <img>
// element in sanitizedHTML.
func FilterListedAttachments(sanitizedHTML string, atts []sqlc.Attachment) []sqlc.Attachment {
	_, listed := resolveAndFilterInlineImages(sanitizedHTML, atts)
	return listed
}

// ResolveInlineCIDImages rewrites cid:<ContentID> (or inline filename) image sources in
// sanitizedHTML to point at /attachments/<id>/view for matching image attachments belonging
// to the same email.
func ResolveInlineCIDImages(sanitizedHTML string, atts []sqlc.Attachment) string {
	resolved, _ := resolveAndFilterInlineImages(sanitizedHTML, atts)
	return resolved
}

var templateFuncs = template.FuncMap{
	"asset":             static.URL,
	"statusLabel":       FormatStatus,
	"statusBadgeClass":  statusBadgeClass,
	"directionLabel":    directionLabel,
	"directionClass":    directionClass,
	"directionBadge":    directionBadgeClass,
	"formatSize":        FormatFileSize,
	"assignmentLabel":   assignmentLabel,
	"roleLabel":         FormatRole,
	"auditEventLabel":   FormatAuditEvent,
	"hasAccount":        hasAccount,
	"isImageAttachment": IsImageAttachment,

	"isViewableAttachment": IsViewableAttachment,
	"hasImageAttachments":  HasImageAttachments,
	"attachmentKind":       AttachmentKindLabel,
	"shortAge":             ShortAge,
	"threadDetailURL":      ThreadDetailURL,
}

// ThreadDetailURL builds a thread detail link from a base inbox URL (whose query
// string carries the pane's filters) and the thread id. The thread is always
// addressed by path — /threads/{id} is the only route that renders the detail
// (GET /threads/{id} -> HandleViewThread); addressing it as /threads?thread={id}
// matched GET /threads instead, which re-rendered the list and made pane rows
// dead links. With an empty base the link is the bare /threads/{id}; otherwise
// the base's query string (never its path) is carried along, so opening a thread
// from a filtered queue keeps the queue's filters.
func ThreadDetailURL(base string, threadID fmt.Stringer) string {
	link := "/threads/" + threadID.String()
	query := ""
	if i := strings.IndexByte(base, '?'); i >= 0 {
		query = base[i+1:]
	} else if base != "" {
		// Base without a query (a bare "/threads"): nothing to carry.
		return link
	}
	if query == "" {
		return link
	}
	return link + "?" + query
}

// InboxTab is one status tab above the thread list.
type InboxTab struct {
	Label   string
	URL     string
	Count   int
	Current bool
}

func (d InboxViewData) tab(label, status, assignee string, count int) InboxTab {
	var query strings.Builder
	query.WriteString("/threads?status=" + url.QueryEscape(status))
	for _, param := range [][2]string{{"assignee", assignee}, {"account", d.AccountFilter}, {"q", d.Search}, {"sort", d.Sort}} {
		if param[1] != "" && param != [2]string{"sort", "newest"} {
			query.WriteString("&" + param[0] + "=" + url.QueryEscape(param[1]))
		}
	}
	return InboxTab{
		Label: label, URL: query.String(), Count: count,
		Current: d.StatusFilter == status && (status != "open" || d.AssigneeFilter == assignee),
	}
}

// MainTabs returns the tabs that are always visible.
func (d InboxViewData) MainTabs() []InboxTab {
	return []InboxTab{
		d.tab("Needs attention", "attention", d.AssigneeFilter, d.Counts.NeedsAttention),
		d.tab("New", "new", d.AssigneeFilter, d.Counts.New),
		d.tab("Mine", "open", "me", d.Counts.Mine),
	}
}

// MoreTabs returns the tabs in the More menu.
func (d InboxViewData) MoreTabs() []InboxTab {
	return []InboxTab{
		d.tab("In progress", "in_progress", d.AssigneeFilter, d.Counts.InProgress),
		d.tab("Completed", "completed", d.AssigneeFilter, d.Counts.Completed),
		d.tab("Spam", "spam", d.AssigneeFilter, d.Counts.Spam),
		d.tab("All", "all", d.AssigneeFilter, d.Counts.All),
	}
}

// ActiveMoreTab returns the current tab when it is in the More menu, otherwise nil.
func (d InboxViewData) ActiveMoreTab() *InboxTab {
	for _, tab := range d.MoreTabs() {
		if tab.Current {
			return &tab
		}
	}
	return nil
}

// CanSelect reports whether the list offers selection and row actions. Completed and
// spam threads have neither.
func (d InboxViewData) CanSelect() bool {
	return d.StatusFilter != "completed" && d.StatusFilter != "spam"
}

// workspaceTemplates define the parts of the list and thread pages.
var workspaceTemplates = []string{"inbox_filter_form.html", "inbox_table.html", "inbox_tabs.html", "inbox_results.html", "workspace.html", "thread_panel.html"}

// Each template set is its files in page order; see mustTemplates.
var (
	inboxFullTmpl = mustTemplates("inbox", append(workspaceTemplates, "flash.html", "page_title.html", "layout_header.html", "inbox_body.html", "layout_footer.html")...)
	inboxPartTmpl = mustTemplates("inbox_partial", workspaceTemplates...)
	detailTmpl    = mustTemplates("detail", append(workspaceTemplates, "flash.html", "page_title.html", "layout_header.html", "thread_detail.html", "layout_footer.html")...)
	settingsTmpl  = mustTemplates("settings", "flash.html", "page_title.html", "layout_header.html", "settings_audit_table.html", "settings_body.html", "layout_footer.html")
	activityTmpl  = mustTemplates("activity", "flash.html", "page_title.html", "layout_header.html", "settings_audit_table.html", "activity_body.html", "layout_footer.html")
	errorTmpl     = mustTemplates("error", "flash.html", "page_title.html", "layout_header.html", "error_body.html", "layout_footer.html")
	emailBodyTmpl = mustTemplates("email_body", "email_body.html")
)

// RenderInbox renders the full inbox page.
func RenderInbox(w io.Writer, data InboxViewData) error {
	return inboxFullTmpl.Execute(w, data)
}

// RenderInboxResults renders the answer to an htmx list request: the results region,
// followed by out-of-band updates for what lives outside it (the count, the tabs and
// the status field of the filter form).
func RenderInboxResults(w io.Writer, data InboxViewData) error {
	return inboxPartTmpl.ExecuteTemplate(w, "inbox_results_fragment", data)
}

// RenderThreadDetail renders the thread detail view including sandboxed email iframes and reopen banner.
func RenderThreadDetail(w io.Writer, data ThreadDetailViewData) error {
	return detailTmpl.Execute(w, data)
}

// RenderThreadPanel renders the answer to a request for an open thread from a page that
// already shows the list: the page title, the panel and the notice.
func RenderThreadPanel(w io.Writer, data ThreadDetailViewData) error {
	return detailTmpl.ExecuteTemplate(w, "thread_panel_fragment", data)
}

// RenderClosedPanel renders the answer when a thread was handled and there is no next one:
// an empty panel and the notice.
func RenderClosedPanel(w io.Writer, data ThreadDetailViewData) error {
	return detailTmpl.ExecuteTemplate(w, "closed_panel_fragment", data)
}

// RenderSettings renders the admin settings and user management view.
func RenderSettings(w io.Writer, data SettingsViewData) error {
	return settingsTmpl.Execute(w, data)
}

// ActivityViewData holds data for the admin full-activity page.
type ActivityViewData struct {
	Platform     string // See PlatformFor.
	WideLayout   bool
	Title        string
	AppName      string
	AppShortName string
	Flash        Flash
	ActiveNav    string
	ThreadsURL   string
	CurrentUser  sqlc.User
	AuditLogs    []AuditEntryView
	// Page is the 1-based page number being shown.
	Page int
	// HasPrev/HasNext drive the pagination controls.
	HasPrev bool
	HasNext bool
	// PagePrev/PageNext are the target page numbers for the links.
	PagePrev int
	PageNext int
}

// RenderActivity renders the admin full-activity page.
func RenderActivity(w io.Writer, data ActivityViewData) error {
	return activityTmpl.Execute(w, data)
}

// RenderError renders the styled error page.
func RenderError(w io.Writer, data ErrorViewData) error {
	return errorTmpl.Execute(w, data)
}

// RenderErrorPanel renders an error in the place of an open thread.
func RenderErrorPanel(w io.Writer, data ErrorViewData) error {
	return errorTmpl.ExecuteTemplate(w, "error_panel_fragment", data)
}

// IsolatedEmailBodyData holds the sanitized HTML or plain text for the isolated iframe endpoint.
type IsolatedEmailBodyData struct {
	EmailID       uuid.UUID
	SanitizedHTML template.HTML
	PlainText     string
	HasHTML       bool
}

// RenderIsolatedEmailBody renders a single email's content for the sandboxed iframe endpoint.
func RenderIsolatedEmailBody(w io.Writer, email sqlc.Email) error {
	data := IsolatedEmailBodyData{
		EmailID:   email.ID,
		PlainText: email.BodyText,
		HasHTML:   email.BodyHTMLSanitized != "",
		// #nosec G203 -- BodyHTMLSanitized is sanitized via strict bluemonday allowlist policy and served inside a sandboxed iframe with CSP script-src 'none'
		SanitizedHTML: template.HTML(email.BodyHTMLSanitized),
	}
	return emailBodyTmpl.Execute(w, data)
}
