package mail_test

import (
	"bufio"
	"context"
	"errors"
	"net"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wichert/minicrm/internal/audit"
	"github.com/wichert/minicrm/internal/db/sqlc"
	"github.com/wichert/minicrm/internal/mail"
	"github.com/wichert/minicrm/internal/storage"
	gomail "github.com/wneessen/go-mail"
)

// fakeSMTPServer speaks just enough SMTP for go-mail. A reply configured for a command prefix
// replaces the default answer; "drop" closes the connection instead.
type fakeSMTPServer struct {
	mu        sync.Mutex
	replies   map[string]string
	delivered int
	// recipients and message belong to the last delivery.
	recipients []string
	message    string
	port       int
}

func newFakeSMTPServer(t *testing.T, replies map[string]string) *fakeSMTPServer {
	t.Helper()
	ln, err := (&net.ListenConfig{}).Listen(context.Background(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	srv := &fakeSMTPServer{replies: replies, port: ln.Addr().(*net.TCPAddr).Port}
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go srv.serve(conn)
		}
	}()
	return srv
}

func (s *fakeSMTPServer) setReplies(replies map[string]string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.replies = replies
}

func (s *fakeSMTPServer) deliveredCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.delivered
}

func (s *fakeSMTPServer) serve(conn net.Conn) {
	defer func() { _ = conn.Close() }()
	r := bufio.NewReader(conn)
	send := func(line string) { _, _ = conn.Write([]byte(line + "\r\n")) }
	send("220 fake ESMTP")
	delivered := false
	var recipients []string
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return
		}
		line = strings.TrimSpace(line)
		s.mu.Lock()
		custom := ""
		for prefix, reply := range s.replies {
			// RSET is only overridden after a delivery; go-mail also sends it after a refusal.
			if strings.HasPrefix(line, prefix) && (prefix != "RSET" || delivered) {
				custom = reply
			}
		}
		s.mu.Unlock()
		switch {
		case custom == "drop":
			return
		case custom != "":
			send(custom)
		case strings.HasPrefix(line, "EHLO"):
			send("250-fake\r\n250-8BITMIME\r\n250-ENHANCEDSTATUSCODES\r\n250 AUTH PLAIN")
		case strings.HasPrefix(line, "AUTH"):
			send("235 2.7.0 ok")
		case strings.HasPrefix(line, "RCPT TO:"):
			recipients = append(recipients, strings.Trim(strings.TrimPrefix(line, "RCPT TO:"), "<>"))
			send("250 2.1.5 ok")
		case line == "DATA":
			send("354 go ahead")
			var message strings.Builder
			for {
				data, err := r.ReadString('\n')
				if err != nil {
					return
				}
				if data == ".\r\n" {
					break
				}
				message.WriteString(data)
			}
			s.mu.Lock()
			s.delivered++
			s.recipients, s.message = recipients, message.String()
			s.mu.Unlock()
			delivered = true
			send("250 2.0.0 queued")
		case line == "QUIT":
			send("221 bye")
			return
		default:
			send("250 2.0.0 ok")
		}
	}
}

type deliveryFixture struct {
	store  *memOutboxStore
	worker *mail.OutboxWorker
	email  sqlc.Email
}

// newDeliveryFixture queues one reply to a valid and an invalid customer address.
func newDeliveryFixture(t *testing.T, transport mail.SMTPTransport) *deliveryFixture {
	t.Helper()
	ctx := context.Background()
	store := &memOutboxStore{memCRMStore: newMemCRMStore()}
	attStore, err := storage.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	thread, _ := store.CreateThread(ctx, sqlc.Thread{AccountID: "support", Status: sqlc.ThreadStatusInProgress, CustomerEmail: "good@client.example"})
	email, _ := store.CreateEmail(ctx, sqlc.Email{
		ThreadID:    thread.ID,
		AccountID:   "support",
		Direction:   "outbound",
		MessageID:   "reply-1@company.example",
		FromAddress: "support@company.example",
		ToAddresses: []sqlc.Address{{Email: "good@client.example"}, {Email: "Bad@client.example"}},
		Subject:     "Re: Help",
		BodyText:    "Hello",
		SentAt:      time.Now().UTC(),
	})
	if _, err := store.EnqueueOutboxEmail(ctx, email.ID, store.defaultUser.ID); err != nil {
		t.Fatal(err)
	}
	worker := mail.NewOutboxWorker(store, attStore, []mail.AccountSenderConfig{{
		AccountID: "support", FromAddress: "support@company.example", Transport: transport,
	}}, audit.NewLogger(store, nil), "company.example", nil, nil)
	return &deliveryFixture{store: store, worker: worker, email: email}
}

func (f *deliveryFixture) process(t *testing.T, wantSent int) sqlc.OutboxEmail {
	t.Helper()
	sent, err := f.worker.ProcessPending(context.Background())
	if err != nil || sent != wantSent {
		t.Fatalf("ProcessPending: sent=%d err=%v, want %d", sent, err, wantSent)
	}
	return f.store.outbox[0]
}

func (f *deliveryFixture) eventCount(eventType string) int {
	n := 0
	for _, ev := range f.store.threadEvents {
		if ev.EventType == eventType {
			n++
		}
	}
	return n
}

func smtpTransport(srv *fakeSMTPServer) mail.SMTPTransport {
	return mail.NewGoMailTransport("127.0.0.1", srv.port, "secret-login", "password", "none")
}

func TestDeliveryFailureClassification(t *testing.T) {
	tests := []struct {
		name       string
		replies    map[string]string
		wantStatus string
		wantReason string
	}{
		{
			name:       "refused recipient",
			replies:    map[string]string{"RCPT TO:<Bad@": "550 5.1.1 <good@client.example>, affected recipient(s): good@client.example unknown at mx.internal"},
			wantStatus: "failed",
			wantReason: "The mail server refused Bad@client.example (550 5.1.1), so nobody received this reply.",
		},
		{
			name:       "all recipients refused",
			replies:    map[string]string{"RCPT TO:": "550 no such user"},
			wantStatus: "failed",
			wantReason: "The mail server refused good@client.example, Bad@client.example (550), so nobody received this reply.",
		},
		{
			name:       "temporarily refused recipient",
			replies:    map[string]string{"RCPT TO:<Bad@": "451 4.7.1 greylisted"},
			wantStatus: "pending",
			wantReason: "The mail server temporarily refused Bad@client.example (451 4.7.1), so nobody received this reply.",
		},
		{
			name:       "refused sender",
			replies:    map[string]string{"MAIL FROM:": "553 5.7.1 not yours"},
			wantStatus: "failed",
			wantReason: "The mail server refused the sender address (553 5.7.1).",
		},
		{
			name:       "refused content",
			replies:    map[string]string{"DATA": "554 5.7.1 spam, see http://evil.example"},
			wantStatus: "failed",
			wantReason: "The mail server refused the message (554 5.7.1).",
		},
		{
			name:       "failed login is retried",
			replies:    map[string]string{"AUTH": "535 5.7.8 bad credentials"},
			wantStatus: "pending",
			wantReason: "MiniCRM could not connect or log in to the mail server, or lost the connection.",
		},
		{
			name:       "lost connection is retried",
			replies:    map[string]string{"DATA": "drop"},
			wantStatus: "pending",
			wantReason: "MiniCRM could not connect or log in to the mail server, or lost the connection.",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			srv := newFakeSMTPServer(t, tt.replies)
			f := newDeliveryFixture(t, smtpTransport(srv))
			item := f.process(t, 0)
			if item.Status != tt.wantStatus || item.Attempts != 1 {
				t.Fatalf("status=%s attempts=%d last_error=%v, want %s after 1 attempt", item.Status, item.Attempts, *item.LastError, tt.wantStatus)
			}
			if *item.FailureReason != tt.wantReason {
				t.Fatalf("reason = %q, want %q (last_error %q)", *item.FailureReason, tt.wantReason, *item.LastError)
			}
			if !strings.Contains(*item.LastError, "secret-login") {
				t.Fatalf("last_error must keep the raw error for administrators: %q", *item.LastError)
			}
			wantEvents := 0
			if tt.wantStatus == "failed" {
				wantEvents = 1
			}
			if got := f.eventCount("reply_delivery_failed"); got != wantEvents {
				t.Fatalf("got %d reply_delivery_failed events, want %d", got, wantEvents)
			}
			if tt.wantStatus == "pending" && !item.NextRunAt.After(time.Now()) {
				t.Fatalf("next attempt is not delayed: %v", item.NextRunAt)
			}
			if srv.deliveredCount() != 0 {
				t.Fatal("nobody may receive a reply that is reported as undelivered")
			}
		})
	}
}

func TestDeliveryGivesUpAfterTenTemporaryFailures(t *testing.T) {
	srv := newFakeSMTPServer(t, map[string]string{"MAIL FROM:": "451 4.3.0 try later"})
	f := newDeliveryFixture(t, smtpTransport(srv))
	for attempt := 1; attempt <= 10; attempt++ {
		f.store.outbox[0].NextRunAt = time.Time{}
		item := f.process(t, 0)
		want := "pending"
		if attempt == 10 {
			want = "failed"
		}
		if item.Status != want || item.Attempts != attempt {
			t.Fatalf("attempt %d: status=%s attempts=%d", attempt, item.Status, item.Attempts)
		}
	}
	if got := f.eventCount("reply_delivery_failed"); got != 1 {
		t.Fatalf("got %d failure events, want 1", got)
	}
}

func TestInvalidStoredRecipientFailsAtOnce(t *testing.T) {
	good, malformed := []sqlc.Address{{Email: "good@client.example"}}, []sqlc.Address{{Email: "not an address"}}
	for name, recipients := range map[string]struct{ to, cc []sqlc.Address }{
		"To": {to: malformed, cc: good},
		"Cc": {to: good, cc: malformed},
	} {
		t.Run(name, func(t *testing.T) {
			transport := &fakeSMTPTransport{}
			f := newDeliveryFixture(t, transport)
			email := f.store.emails[f.email.ID]
			email.ToAddresses, email.CCAddresses = recipients.to, recipients.cc
			f.store.emails[email.ID] = email
			item := f.process(t, 0)
			if item.Status != "failed" || item.Attempts != 1 || *item.FailureReason != "not an address is not a valid email address." {
				t.Fatalf("unexpected outbox state: %s after %d attempts, %q", item.Status, item.Attempts, *item.FailureReason)
			}
			if len(transport.sentRaw) != 0 {
				t.Fatal("the reply was sent to its other recipient")
			}
		})
	}
}

// A refused Cc address is named, and a retry goes to the recipients that were stored with the reply.
func TestRefusedCcIsNamedAndRetryKeepsRecipients(t *testing.T) {
	ctx := context.Background()
	srv := newFakeSMTPServer(t, map[string]string{"RCPT TO:<boss@": "550 5.1.1 unknown"})
	f := newDeliveryFixture(t, smtpTransport(srv))
	f.store.outbox = nil
	if _, err := f.store.CreateEmail(ctx, sqlc.Email{
		ThreadID: f.email.ThreadID, AccountID: "support", Direction: "inbound", MessageID: "question@client.example",
		FromAddress: "good@client.example",
		ToAddresses: []sqlc.Address{{Email: "support@company.example"}},
		CCAddresses: []sqlc.Address{{Email: "boss@client.example"}, {Email: "other@client.example"}},
		SentAt:      time.Now().UTC(),
	}); err != nil {
		t.Fatal(err)
	}
	reply, err := f.worker.ComposeAndQueueReply(ctx, mail.ComposeReplyParams{
		ThreadID: f.email.ThreadID, SenderUserID: f.store.defaultUser.ID, BodyText: "Answer",
		Recipients: []string{"good@client.example", "boss@client.example"},
	})
	if err != nil {
		t.Fatalf("ComposeAndQueueReply: %v", err)
	}

	item := f.process(t, 0)
	want := "The mail server refused boss@client.example (550 5.1.1), so nobody received this reply."
	if item.Status != "failed" || item.Attempts != 1 || *item.FailureReason != want {
		t.Fatalf("unexpected outbox state: %s after %d attempts, %q", item.Status, item.Attempts, *item.FailureReason)
	}
	if srv.deliveredCount() != 0 {
		t.Fatal("a refused reply was delivered")
	}

	srv.setReplies(nil)
	if err := f.worker.RetryDelivery(ctx, reply.ID, f.store.defaultUser.ID); err != nil {
		t.Fatalf("RetryDelivery: %v", err)
	}
	f.process(t, 1)
	srv.mu.Lock()
	defer srv.mu.Unlock()
	if !slices.Equal(srv.recipients, []string{"good@client.example", "boss@client.example"}) {
		t.Fatalf("retry went to %v", srv.recipients)
	}
	for _, header := range []string{"To: <good@client.example>\r\n", "Cc: <boss@client.example>\r\n", "Message-ID: <" + reply.MessageID + ">\r\n"} {
		if !strings.Contains(srv.message, header) {
			t.Fatalf("retried message lacks %q:\n%s", header, srv.message)
		}
	}
}

func TestRetryDelivery(t *testing.T) {
	ctx := context.Background()
	srv := newFakeSMTPServer(t, map[string]string{"RCPT TO:<Bad@": "550 5.1.1 unknown"})
	f := newDeliveryFixture(t, smtpTransport(srv))
	actor := f.store.defaultUser.ID
	if err := f.worker.RetryDelivery(ctx, f.email.ID, actor); !errors.Is(err, mail.ErrDeliveryNotRetryable) {
		t.Fatalf("a queued reply must not be retried: %v", err)
	}
	f.process(t, 0)

	thread := f.store.threads[f.email.ThreadID]
	thread.Status = sqlc.ThreadStatusSpam
	f.store.threads[thread.ID] = thread
	if err := f.worker.RetryDelivery(ctx, f.email.ID, actor); !errors.Is(err, mail.ErrDeliveryNotRetryable) {
		t.Fatalf("a reply on a spam thread must not be retried: %v", err)
	}
	if got := f.eventCount("reply_delivery_retried"); got != 0 {
		t.Fatalf("rejected retries were audited %d times", got)
	}

	// The thread may have been completed before the failure was known.
	thread.Status = sqlc.ThreadStatusCompleted
	f.store.threads[thread.ID] = thread
	srv.setReplies(nil)
	if err := f.worker.RetryDelivery(ctx, f.email.ID, actor); err != nil {
		t.Fatalf("RetryDelivery: %v", err)
	}
	if err := f.worker.RetryDelivery(ctx, f.email.ID, actor); !errors.Is(err, mail.ErrDeliveryNotRetryable) {
		t.Fatalf("a second click must not queue the reply twice: %v", err)
	}
	if item := f.process(t, 1); item.Status != "sent" || srv.deliveredCount() != 1 {
		t.Fatalf("status=%s delivered=%d", item.Status, srv.deliveredCount())
	}
	if f.store.threads[thread.ID].Status != sqlc.ThreadStatusCompleted {
		t.Fatal("a retry must not change the thread status")
	}
	last := f.store.threadEvents[len(f.store.threadEvents)-1]
	if last.EventType != "reply_delivery_retried" || last.ActorUserID == nil || *last.ActorUserID != actor {
		t.Fatalf("retry was not audited with its actor: %+v", last)
	}
}

// Errors after the server accepted the message must never cause a second delivery.
func TestAcceptedMessageIsNotSentAgain(t *testing.T) {
	t.Run("session fails after acceptance", func(t *testing.T) {
		srv := newFakeSMTPServer(t, map[string]string{"RSET": "drop"})
		f := newDeliveryFixture(t, smtpTransport(srv))
		if item := f.process(t, 1); item.Status != "sent" || srv.deliveredCount() != 1 {
			t.Fatalf("status=%s delivered=%d", item.Status, srv.deliveredCount())
		}
	})
	t.Run("bookkeeping fails after acceptance", func(t *testing.T) {
		transport := &fakeSMTPTransport{}
		f := newDeliveryFixture(t, transport)
		f.store.completeErr = errors.New("database unavailable")
		f.process(t, 1)
		f.process(t, 0)
		if len(transport.sentRaw) != 1 {
			t.Fatalf("message was sent %d times", len(transport.sentRaw))
		}
	})
}

type cancelingTransport struct{ cancel context.CancelFunc }

func (c *cancelingTransport) Send(ctx context.Context, _ *gomail.Msg) error {
	c.cancel()
	return ctx.Err()
}

func TestShutdownDuringSendSchedulesAnotherAttempt(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	f := newDeliveryFixture(t, &cancelingTransport{cancel: cancel})
	_, _ = f.worker.ProcessPending(ctx)
	if item := f.store.outbox[0]; item.Status != "pending" || item.FailureReason == nil {
		t.Fatalf("interrupted send was lost: %+v", item)
	}
}
