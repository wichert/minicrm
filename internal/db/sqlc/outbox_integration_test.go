package sqlc_test

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/wichert/minicrm/internal/db/migrations"
	"github.com/wichert/minicrm/internal/db/sqlc"
)

// This test requires a disposable database: TEST_DATABASE_URL.
func TestOutboxDeliveryStates(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set TEST_DATABASE_URL to a disposable PostgreSQL database")
	}
	ctx := context.Background()
	config, err := pgxpool.ParseConfig(url)
	if err != nil {
		t.Fatal(err)
	}
	admin, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	schema := "outbox_test_" + uuid.NewString()[:8]
	if _, err := admin.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	defer func() { _, _ = admin.Exec(ctx, "DROP SCHEMA "+schema+" CASCADE") }()
	config.ConnConfig.RuntimeParams["search_path"] = schema + ",public"
	db := stdlib.OpenDB(*config.ConnConfig)
	defer db.Close()
	if err := migrations.Up(ctx, db, "support"); err != nil {
		t.Fatal(err)
	}
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	q := sqlc.New(pool)

	userID := uuid.New()
	if _, err := pool.Exec(ctx, `INSERT INTO users (id, email, display_name) VALUES ($1, 'agent@example.com', 'Agent')`, userID); err != nil {
		t.Fatal(err)
	}
	newReply := func() (threadID, emailID uuid.UUID) {
		t.Helper()
		thread, err := q.CreateThread(ctx, sqlc.Thread{AccountID: "support", SubjectNormalized: "outbox", SubjectDisplay: "Outbox", Status: sqlc.ThreadStatusInProgress, CustomerEmail: "customer@example.com"})
		if err != nil {
			t.Fatal(err)
		}
		email, err := q.CreateEmail(ctx, sqlc.Email{ThreadID: thread.ID, AccountID: "support", Direction: "outbound", MessageID: uuid.NewString(), FromAddress: "support@example.com", Subject: "Outbox", SubjectNormalized: "outbox", SentAt: time.Now().UTC(), ReceivedAt: time.Now().UTC()})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := q.EnqueueOutboxEmail(ctx, email.ID, userID); err != nil {
			t.Fatal(err)
		}
		return thread.ID, email.ID
	}
	// only returns the thread's single undelivered reply.
	only := func(threadID uuid.UUID) sqlc.OutboxEmail {
		t.Helper()
		items, err := q.ListUndeliveredByThread(ctx, threadID)
		if err != nil || len(items) != 1 {
			t.Fatalf("ListUndeliveredByThread: %+v %v", items, err)
		}
		return items[0]
	}
	claim := func(emailID uuid.UUID) sqlc.OutboxEmail {
		t.Helper()
		item, err := q.ClaimNextOutboxEmail(ctx)
		if err != nil || item.EmailID != emailID {
			t.Fatalf("claimed %+v, %v; want email %s", item, err, emailID)
		}
		return item
	}
	notRetryable := func(emailID uuid.UUID, state string) {
		t.Helper()
		if _, err := q.RetryOutboxEmail(ctx, emailID); !errors.Is(err, pgx.ErrNoRows) {
			t.Fatalf("a %s email must not be retried: %v", state, err)
		}
	}

	threadID, emailID := newReply()
	if got := only(threadID); got.Status != "pending" || got.EmailID != emailID || got.FailureReason != nil {
		t.Fatalf("queued reply: %+v", got)
	}
	notRetryable(emailID, "pending")

	// A temporary failure is listed with its reason and is not claimed before it is due.
	item := claim(emailID)
	if got := only(threadID); got.Status != "sending" || got.Interrupted(time.Now()) {
		t.Fatalf("reply being sent: %+v", got)
	}
	notRetryable(emailID, "sending")
	if err := q.FailOutboxEmail(ctx, item.ID, false, "raw error", "safe reason", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if got := only(threadID); got.Status != "pending" || got.Attempts != 1 || *got.LastError != "raw error" || *got.FailureReason != "safe reason" {
		t.Fatalf("delayed reply: %+v", got)
	}
	if _, err := q.ClaimNextOutboxEmail(ctx); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("claimed a reply before its next attempt was due: %v", err)
	}

	// A final failure is never claimed again until an operator retries it.
	if err := q.FailOutboxEmail(ctx, item.ID, true, "raw error", "safe reason", time.Now().Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	if got := only(threadID); got.Status != "failed" {
		t.Fatalf("failed reply: %+v", got)
	}
	if _, err := q.ClaimNextOutboxEmail(ctx); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("claimed a failed reply: %v", err)
	}
	retried, err := q.RetryOutboxEmail(ctx, emailID)
	if err != nil || retried.Status != "pending" || retried.Attempts != 0 || retried.LastError != nil || retried.FailureReason != nil {
		t.Fatalf("RetryOutboxEmail: %+v %v", retried, err)
	}
	notRetryable(emailID, "retried")

	// An attempt that never finished can be retried once it counts as interrupted.
	item = claim(emailID)
	if _, err := pool.Exec(ctx, `UPDATE outbox_emails SET next_run_at = now() - interval '1 second' WHERE id = $1`, item.ID); err != nil {
		t.Fatal(err)
	}
	if got := only(threadID); !got.Interrupted(time.Now()) {
		t.Fatalf("interrupted reply: %+v", got)
	}
	if _, err := q.RetryOutboxEmail(ctx, emailID); err != nil {
		t.Fatalf("retry interrupted reply: %v", err)
	}

	// A sent reply is not listed, and neither are replies from other threads.
	item = claim(emailID)
	if err := q.CompleteOutboxEmail(ctx, item.ID); err != nil {
		t.Fatal(err)
	}
	otherThreadID, otherEmailID := newReply()
	if items, err := q.ListUndeliveredByThread(ctx, threadID); err != nil || len(items) != 0 {
		t.Fatalf("sent reply is still listed: %+v %v", items, err)
	}
	notRetryable(emailID, "sent")

	// The state follows the message when its thread is merged into another one.
	if err := q.ReparentThreadEmailsAndEvents(ctx, otherThreadID, threadID); err != nil {
		t.Fatal(err)
	}
	if got := only(threadID); got.EmailID != otherEmailID {
		t.Fatalf("merged reply: %+v", got)
	}

	for _, eventType := range []string{"reply_delivery_failed", "reply_delivery_retried", "draft_discarded"} {
		if err := q.InsertThreadEvent(ctx, sqlc.ThreadEvent{ThreadID: threadID, EventType: eventType}); err != nil {
			t.Fatalf("thread event %s: %v", eventType, err)
		}
	}
}
