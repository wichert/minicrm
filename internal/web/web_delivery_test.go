package web_test

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/wichert/minicrm/internal/db/sqlc"
)

// addUndeliveredReply stores a thread whose newest message is an outbound reply in the given state.
func addUndeliveredReply(store *testWebStore, accountID string, outbox sqlc.OutboxEmail) (threadID, emailID uuid.UUID) {
	threadID, emailID = uuid.New(), uuid.New()
	now := time.Now().UTC()
	store.threads[threadID] = sqlc.Thread{ID: threadID, AccountID: accountID, SubjectDisplay: "Help", Status: sqlc.ThreadStatusInProgress, CustomerEmail: "c@client.example", LastMessageAt: now}
	store.emails[emailID] = sqlc.Email{ID: emailID, ThreadID: threadID, AccountID: accountID, Direction: "outbound", FromAddress: "support@example.com", BodyText: "Our answer", SentAt: now}
	outbox.ID, outbox.EmailID = uuid.New(), emailID
	store.outbox = append(store.outbox, outbox)
	return threadID, emailID
}

func getThreadPage(t *testing.T, router http.Handler, threadID uuid.UUID) string {
	t.Helper()
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/threads/"+threadID.String()+"?nolist=1", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("thread page status %d: %s", rec.Code, rec.Body.String())
	}
	return rec.Body.String()
}

func TestThreadPageShowsDeliveryState(t *testing.T) {
	reason := "The mail server refused <b>bad@client.example</b> (550 5.1.1)."
	rawError := `smtp send via server mx.internal:587 (user "secret-login"): 550 visit http://evil.example`
	future, past := time.Now().Add(time.Hour), time.Now().Add(-time.Hour)
	const escapedReason = "The mail server refused &lt;b&gt;bad@client.example&lt;/b&gt; (550 5.1.1)."
	tests := []struct {
		name    string
		outbox  sqlc.OutboxEmail
		status  sqlc.ThreadStatus
		want    []string
		notWant []string
	}{
		{"queued", sqlc.OutboxEmail{Status: "pending"}, "", []string{">Sending<"}, []string{"delivery-notice", "retry-delivery"}},
		{"delayed", sqlc.OutboxEmail{Status: "pending", Attempts: 2, NextRunAt: future, LastError: &rawError, FailureReason: &reason}, "", []string{">Delivery delayed<", escapedReason, "keeps trying"}, []string{"retry-delivery"}},
		{"failed", sqlc.OutboxEmail{Status: "failed", Attempts: 1, LastError: &rawError, FailureReason: &reason}, "", []string{">Not delivered<", escapedReason, "stopped trying", "/retry-delivery"}, nil},
		{"failed before reasons were recorded", sqlc.OutboxEmail{Status: "failed", Attempts: 10, LastError: &rawError}, "", []string{">Not delivered<", "stopped trying", "/retry-delivery"}, nil},
		{"failed on completed thread", sqlc.OutboxEmail{Status: "failed", FailureReason: &reason}, sqlc.ThreadStatusCompleted, []string{">Not delivered<", "/retry-delivery"}, nil},
		{"failed on spam thread", sqlc.OutboxEmail{Status: "failed", FailureReason: &reason}, sqlc.ThreadStatusSpam, []string{">Not delivered<"}, []string{"retry-delivery"}},
		{"interrupted", sqlc.OutboxEmail{Status: "sending", Attempts: 1, NextRunAt: past}, "", []string{">Delivery unknown<", "may or may not have arrived", "/retry-delivery"}, nil},
		{"sent", sqlc.OutboxEmail{Status: "sent"}, "", nil, []string{"badge-delivery", "delivery-notice", "retry-delivery"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, store, router, _, _ := buildAccountTestServer(t)
			threadID, _ := addUndeliveredReply(store, "support", tt.outbox)
			if tt.status != "" {
				thread := store.threads[threadID]
				thread.Status = tt.status
				store.threads[threadID] = thread
			}
			body := getThreadPage(t, router, threadID)
			for _, want := range tt.want {
				if !strings.Contains(body, want) {
					t.Errorf("missing %q in thread page", want)
				}
			}
			for _, notWant := range append(tt.notWant, "secret-login", "mx.internal", "evil.example") {
				if strings.Contains(body, notWant) {
					t.Errorf("unexpected %q in thread page", notWant)
				}
			}
		})
	}
}

func TestFailedReplyStaysExpandedBelowNewerMessages(t *testing.T) {
	_, store, router, _, _ := buildAccountTestServer(t)
	threadID, failedID := addUndeliveredReply(store, "support", sqlc.OutboxEmail{Status: "failed"})
	newer := uuid.New()
	store.emails[newer] = sqlc.Email{ID: newer, ThreadID: threadID, AccountID: "support", Direction: "inbound", FromAddress: "c@client.example", SentAt: time.Now().Add(time.Hour)}
	body := getThreadPage(t, router, threadID)
	if !strings.Contains(body, `<details class="message message-outbound" data-email="`+failedID.String()+`" open>`) {
		t.Fatalf("failed reply %s is collapsed", failedID)
	}
}

func TestRetryDeliveryEndpoint(t *testing.T) {
	_, store, router, admin, _ := buildAccountTestServer(t)
	retry := func(emailID, query string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/emails/"+emailID+"/retry-delivery"+query, nil))
		return rec
	}
	threadID, emailID := addUndeliveredReply(store, "support", sqlc.OutboxEmail{Status: "failed", Attempts: 10})
	_, salesEmailID := addUndeliveredReply(store, "sales", sqlc.OutboxEmail{Status: "failed", Attempts: 10})

	if rec := retry("nonsense", ""); rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid ID: status %d", rec.Code)
	}
	if rec := retry(uuid.NewString(), ""); rec.Code != http.StatusNotFound {
		t.Fatalf("unknown email: status %d", rec.Code)
	}
	if rec := retry(salesEmailID.String(), "?as=single"); rec.Code != http.StatusNotFound || store.outbox[1].Status != "failed" {
		t.Fatalf("other account: status %d, outbox %s", rec.Code, store.outbox[1].Status)
	}
	if len(store.threadEvents) != 0 {
		t.Fatalf("rejected retries were audited: %+v", store.threadEvents)
	}

	rec := retry(emailID.String(), "")
	if rec.Code != http.StatusSeeOther || rec.Header().Get("Location") != "/threads/"+threadID.String() {
		t.Fatalf("retry: status %d, location %q", rec.Code, rec.Header().Get("Location"))
	}
	if store.outbox[0].Status != "pending" || store.outbox[0].Attempts != 0 {
		t.Fatalf("reply was not queued again: %+v", store.outbox[0])
	}
	if len(store.threadEvents) != 1 || store.threadEvents[0].EventType != "reply_delivery_retried" || *store.threadEvents[0].ActorUserID != admin.ID {
		t.Fatalf("retry was not audited: %+v", store.threadEvents)
	}

	// Submitting the same form twice only reports the current state.
	if rec := retry(emailID.String(), ""); rec.Code != http.StatusSeeOther || len(store.threadEvents) != 1 {
		t.Fatalf("second retry: status %d, events %d", rec.Code, len(store.threadEvents))
	}
}
