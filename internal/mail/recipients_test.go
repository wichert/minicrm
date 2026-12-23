package mail_test

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/wichert/minicrm/internal/audit"
	"github.com/wichert/minicrm/internal/db/sqlc"
	"github.com/wichert/minicrm/internal/mail"
	"github.com/wichert/minicrm/internal/storage"
)

func addrs(emails ...string) []sqlc.Address {
	out := make([]sqlc.Address, 0, len(emails))
	for _, e := range emails {
		out = append(out, sqlc.Address{Email: e})
	}
	return out
}

func newRecipientWorker(t *testing.T, store mail.OutboxStore, auditLogger *audit.Logger) *mail.OutboxWorker {
	t.Helper()
	attStore, err := storage.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	return mail.NewOutboxWorker(store, attStore, []mail.AccountSenderConfig{
		{AccountID: "support", FromAddress: "Support@company.com", SMTPUsername: "smtp@company.com", OwnAddresses: []string{"imap@company.com"}, Transport: &fakeSMTPTransport{}},
		{AccountID: "sales", FromAddress: "sales@company.com", Transport: &fakeSMTPTransport{}},
	}, auditLogger, "company.com", nil, nil)
}

func TestReplyRecipients(t *testing.T) {
	worker := newRecipientWorker(t, nil, nil)
	inbound := func(from string, to, cc []sqlc.Address) sqlc.Email {
		return sqlc.Email{Direction: "inbound", FromAddress: from, ToAddresses: to, CCAddresses: cc}
	}
	outbound := func(from string, to ...string) sqlc.Email {
		return sqlc.Email{Direction: "outbound", FromAddress: from, ToAddresses: addrs(to...)}
	}
	day := func(n int) time.Time { return time.Date(2026, 1, n, 0, 0, 0, 0, time.UTC) }
	for _, tc := range []struct {
		name     string
		customer string
		emails   []sqlc.Email
		want     string // "*" marks a default, "/cc" an address that stays in Cc
	}{
		{"no emails", "ann@client.com", nil, "ann@client.com*"},
		{"single customer", "ann@client.com",
			[]sqlc.Email{inbound("ann@client.com", addrs("support@company.com"), nil)}, "ann@client.com*"},
		{"sender and recipients without any own address", "ann@client.com",
			[]sqlc.Email{inbound("ann@client.com", addrs("support@company.com", "bob@client.com", "sales@company.com"), addrs("carl@client.com", "IMAP@company.com", "smtp@company.com"))},
			"ann@client.com* bob@client.com* carl@client.com*/cc"},
		{"somebody else sent the last customer email", "ann@client.com",
			[]sqlc.Email{
				inbound("ann@client.com", addrs("support@company.com"), addrs("carl@client.com")),
				inbound("bob@client.com", addrs("support@company.com"), nil),
				outbound("support@company.com", "ann@client.com"),
			}, "bob@client.com* ann@client.com carl@client.com"},
		{"only outbound email", "ann@client.com",
			[]sqlc.Email{outbound("alias@company.com", "bob@client.com", "ann@client.com")}, "ann@client.com* bob@client.com"},
		{"sender alias of outbound email is ours", "ann@client.com",
			[]sqlc.Email{outbound("alias@company.com", "ann@client.com"), inbound("ann@client.com", addrs("alias@company.com"), nil)}, "ann@client.com*"},
		{"bounces and auto-replies are not customer email", "ann@client.com",
			[]sqlc.Email{
				inbound("ann@client.com", addrs("support@company.com", "bob@client.com"), nil),
				inbound("mailer-daemon@mx.com", addrs("support@company.com"), nil),
				{Direction: "inbound", FromAddress: "bounce@mx.com", RawHeaders: map[string]string{"content-type": "multipart/report; report-type=delivery-status"}},
				{Direction: "inbound", FromAddress: "bob@client.com", RawHeaders: map[string]string{"auto-submitted": "auto-replied"}},
			}, "ann@client.com* bob@client.com* bounce@mx.com mailer-daemon@mx.com"},
		{"date in the future", "ann@client.com",
			[]sqlc.Email{
				{Direction: "inbound", FromAddress: "ann@client.com", SentAt: day(3), ReceivedAt: day(3), RawHeaders: map[string]string{"auto-submitted": "no"}},
				{Direction: "inbound", FromAddress: "eve@client.com", SentAt: day(900), ReceivedAt: day(2)},
			}, "ann@client.com* eve@client.com"},
		{"other account is the customer", "sales@company.com",
			[]sqlc.Email{inbound("sales@company.com", addrs("support@company.com"), nil)}, "sales@company.com*"},
		{"duplicates and malformed addresses", "ann@client.com",
			[]sqlc.Email{inbound("Ann@client.com", addrs("ANN@client.com", "bob@client.com", "not an address", "a@b.com, c@d.com", ""), addrs("Bob@client.com"))},
			"ann@client.com* bob@client.com*"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var got []string
			for _, r := range worker.ReplyRecipients(sqlc.Thread{AccountID: "support", CustomerEmail: tc.customer}, tc.emails) {
				s := r.Email
				if r.Default {
					s += "*"
				}
				if r.CC {
					s += "/cc"
				}
				got = append(got, s)
			}
			if strings.Join(got, " ") != tc.want {
				t.Fatalf("got  %v\nwant %v", got, tc.want)
			}
		})
	}
}

func TestReplyRecipientsOwnDomain(t *testing.T) {
	worker := newRecipientWorker(t, nil, nil).WithOwnDomain("company.com")
	for _, tc := range []struct {
		name     string
		customer string
		emails   []sqlc.Email
		want     string // "*" marks a default
	}{
		{"colleagues and aliases are ours", "ann@client.com",
			[]sqlc.Email{
				{Direction: "inbound", FromAddress: "ann@client.com", ToAddresses: addrs("Info@Company.com", "bob@client.com"), CCAddresses: addrs("wim@company.com", "eve@mail.company.com", "fay@notcompany.com")},
				{Direction: "inbound", FromAddress: "wim@company.com", ToAddresses: addrs("support@company.com")},
			}, "ann@client.com* bob@client.com* eve@mail.company.com* fay@notcompany.com*"},
		{"a colleague who opened the thread still gets the reply", "wim@company.com",
			[]sqlc.Email{{Direction: "inbound", FromAddress: "wim@company.com", ToAddresses: addrs("support@company.com")}}, "wim@company.com*"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var got []string
			for _, r := range worker.ReplyRecipients(sqlc.Thread{AccountID: "support", CustomerEmail: tc.customer}, tc.emails) {
				s := r.Email
				if r.Default {
					s += "*"
				}
				got = append(got, s)
			}
			if strings.Join(got, " ") != tc.want {
				t.Fatalf("got  %v\nwant %v", got, tc.want)
			}
		})
	}
}

func TestComposeReplyRecipientSelection(t *testing.T) {
	for _, tc := range []struct {
		name     string
		selected []string
		to, cc   string
		wantErr  string
	}{
		{name: "one person", selected: []string{"bob@client.com"}, to: "[bob@client.com]", cc: "[]"},
		{name: "cc is kept", selected: []string{"carl@client.com", "ann@client.com", "ann@client.com"}, to: "[ann@client.com]", cc: "[carl@client.com]"},
		{name: "only cc moves to to", selected: []string{"carl@client.com"}, to: "[carl@client.com]", cc: "[]"},
		{name: "none", wantErr: "at least one recipient"},
		{name: "outsider", selected: []string{"ann@client.com", "eve@evil.com"}, wantErr: "not a participant"},
		{name: "own address", selected: []string{"support@company.com"}, wantErr: "not a participant"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			store := newMemCRMStore()
			outbox := &memOutboxStore{memCRMStore: store}
			worker := newRecipientWorker(t, outbox, audit.NewLogger(store, nil))
			thread, _ := store.CreateThread(ctx, sqlc.Thread{
				AccountID: "support", Status: sqlc.ThreadStatusNew, SubjectDisplay: "Hi", CustomerEmail: "ann@client.com",
			})
			_, _ = store.CreateEmail(ctx, sqlc.Email{
				ThreadID: thread.ID, AccountID: "support", Direction: "inbound", MessageID: "1@client.com", SentAt: time.Now().UTC(),
				FromAddress: "ann@client.com", ToAddresses: addrs("support@company.com", "bob@client.com"), CCAddresses: addrs("carl@client.com"),
			})
			email, err := worker.ComposeAndQueueReply(ctx, mail.ComposeReplyParams{
				ThreadID: thread.ID, SenderUserID: store.defaultUser.ID, BodyText: "Hello", Recipients: tc.selected,
			})
			if tc.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
					t.Fatalf("expected error %q, got %v", tc.wantErr, err)
				}
				if len(outbox.outbox) != 0 {
					t.Fatal("a rejected reply must not be queued")
				}
				return
			}
			if err != nil {
				t.Fatalf("ComposeAndQueueReply: %v", err)
			}
			list := func(in []sqlc.Address) string {
				out := []string{}
				for _, a := range in {
					out = append(out, a.Email)
				}
				slices.Sort(out)
				return fmt.Sprint(out)
			}
			if list(email.ToAddresses) != tc.to || list(email.CCAddresses) != tc.cc {
				t.Fatalf("to=%v cc=%v, want to=%s cc=%s", email.ToAddresses, email.CCAddresses, tc.to, tc.cc)
			}
			if email.CCAddresses == nil {
				t.Fatal("cc_addresses must be stored as an empty list, not null")
			}
		})
	}
}
