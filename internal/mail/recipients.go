package mail

import (
	"errors"
	"fmt"
	netmail "net/mail"
	"slices"
	"strings"
	"time"

	"github.com/wichert/minicrm/internal/db/sqlc"
	"github.com/wichert/minicrm/internal/threading"
)

// ReplyRecipient is an address a reply to a thread can be sent to.
type ReplyRecipient struct {
	sqlc.Address
	// CC is set when the last customer email only had this address in Cc; a reply keeps it there.
	CC bool
	// Default is set when a reply goes to this address unless the operator deselects it.
	Default bool
}

// ReplyRecipients returns everyone a reply to the thread can be sent to: all participants of the
// conversation except our own addresses. The defaults come first; they are the sender and the
// recipients of the last customer email, or the thread's customer when there is no such email.
func (w *OutboxWorker) ReplyRecipients(thread sqlc.Thread, emails []sqlc.Email) []ReplyRecipient {
	// Mail we sent from another client may use an alias that is not configured as an account address.
	aliases := make(map[string]bool)
	for _, e := range emails {
		if e.Direction == "outbound" {
			aliases[normalizeAddress(e.FromAddress)] = true
		}
	}
	isOwn := func(addr string) bool {
		addr = normalizeAddress(addr)
		return aliases[addr] || (w != nil && (w.ownAddresses[addr] || threading.InDomain(addr, w.ownDomain)))
	}

	var out []ReplyRecipient
	add := func(addr sqlc.Address, cc, isDefault bool) {
		addr.Email = normalizeAddress(addr.Email)
		// One malformed address would make the delivery of the whole reply fail.
		if parsed, err := netmail.ParseAddress(addr.Email); err != nil || parsed.Address != addr.Email {
			return
		}
		for i := range out {
			if out[i].Email == addr.Email {
				if out[i].Name == "" {
					out[i].Name = addr.Name
				}
				return
			}
		}
		out = append(out, ReplyRecipient{Address: addr, CC: cc, Default: isDefault})
	}
	addOthers := func(addrs []sqlc.Address, cc, isDefault bool) {
		for _, a := range addrs {
			if !isOwn(a.Email) {
				add(a, cc, isDefault)
			}
		}
	}
	sender := func(e sqlc.Email) []sqlc.Address {
		return []sqlc.Address{{Name: e.FromName, Email: e.FromAddress}}
	}

	if last := lastCustomerEmail(emails, isOwn); last != nil {
		addOthers(sender(*last), false, true)
		addOthers(last.ToAddresses, false, true)
		addOthers(last.CCAddresses, true, true)
	}
	// The thread's customer can always be selected, even when it is one of our own addresses.
	add(sqlc.Address{Name: thread.CustomerName, Email: thread.CustomerEmail}, false, len(out) == 0)
	for _, e := range slices.Backward(emails) {
		addOthers(sender(e), false, false)
		addOthers(e.ToAddresses, false, false)
		addOthers(e.CCAddresses, false, false)
	}
	return out
}

// lastCustomerEmail returns the newest inbound email written by a customer, or nil. Bounces and
// auto-replies do not count: the reply would go to a mail system instead of to the customer.
func lastCustomerEmail(emails []sqlc.Email, isOwn func(string) bool) *sqlc.Email {
	var last *sqlc.Email
	var lastAt time.Time
	for i, e := range emails {
		if e.Direction != "inbound" || isOwn(e.FromAddress) || isAutomatedEmail(e) {
			continue
		}
		// The sender controls sent_at; a date in the future must not keep an email the newest forever.
		at := e.SentAt
		if !e.ReceivedAt.IsZero() && e.ReceivedAt.Before(at) {
			at = e.ReceivedAt
		}
		if last == nil || !at.Before(lastAt) {
			last, lastAt = &emails[i], at
		}
	}
	return last
}

// isAutomatedEmail recognizes delivery reports and automatic replies (RFC 3834).
func isAutomatedEmail(e sqlc.Email) bool {
	auto, _, _ := strings.Cut(e.RawHeaders["auto-submitted"], ";")
	if auto = strings.ToLower(strings.TrimSpace(auto)); auto != "" && auto != "no" {
		return true
	}
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(e.RawHeaders["content-type"])), "multipart/report") {
		return true
	}
	local, _, _ := strings.Cut(normalizeAddress(e.FromAddress), "@")
	return local == "" || local == "mailer-daemon" || local == "postmaster"
}

// selectRecipients splits the selected addresses over To and Cc. Only addresses from available are
// accepted, so a reply can never be sent to somebody outside the conversation.
func selectRecipients(available []ReplyRecipient, selected []string) (to, cc []sqlc.Address, err error) {
	wanted := make(map[string]bool, len(selected))
	for _, addr := range selected {
		addr = normalizeAddress(addr)
		if !slices.ContainsFunc(available, func(r ReplyRecipient) bool { return r.Email == addr }) {
			return nil, nil, fmt.Errorf("%q is not a participant in this conversation", addr)
		}
		wanted[addr] = true
	}
	to, cc = []sqlc.Address{}, []sqlc.Address{}
	for _, r := range available {
		switch {
		case !wanted[r.Email]:
		case r.CC:
			cc = append(cc, r.Address)
		default:
			to = append(to, r.Address)
		}
	}
	if len(to) == 0 {
		to, cc = cc, to
	}
	if len(to) == 0 {
		return nil, nil, errors.New("select at least one recipient for the reply")
	}
	return to, cc, nil
}

func normalizeAddress(addr string) string {
	return strings.ToLower(strings.TrimSpace(addr))
}
