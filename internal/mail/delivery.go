package mail

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wichert/minicrm/internal/audit"
	"github.com/wichert/minicrm/internal/db/sqlc"
	gomail "github.com/wneessen/go-mail"
)

const (
	// maxDeliveryAttempts is how often a reply is tried before MiniCRM gives up. With the
	// exponential backoff in recordDeliveryFailure this covers an outage of about 13 minutes.
	maxDeliveryAttempts = 10
	// deliveryBookkeepingTimeout bounds the database work that must also finish during shutdown.
	deliveryBookkeepingTimeout = 10 * time.Second
)

// ErrDeliveryNotRetryable is returned when a reply is not in a state in which it can be sent again.
var ErrDeliveryNotRetryable = errors.New("reply delivery cannot be retried")

// transportError marks an error returned by the SMTP transport, as opposed to a problem with
// preparing the message.
type transportError struct{ err error }

func (e *transportError) Error() string { return e.err.Error() }
func (e *transportError) Unwrap() error { return e.err }

// invalidRecipientError is returned when a stored recipient is not a valid email address.
type invalidRecipientError struct {
	address string
	err     error
}

func (e *invalidRecipientError) Error() string {
	return fmt.Sprintf("invalid recipient %q: %v", e.address, e.err)
}
func (e *invalidRecipientError) Unwrap() error { return e.err }

// deliveryFailure is the operator-facing interpretation of a failed delivery attempt.
type deliveryFailure struct {
	// reason never contains server names, logins or text chosen by the remote server.
	reason string
	// permanent is set when trying again would give the same result.
	permanent bool
}

// classifyDeliveryError decides whether a failed attempt is worth repeating and how to explain it.
// Only a 5xx answer to the message itself is permanent. A failed connection or login affects every
// reply of the account and is usually repaired by an administrator, so it is tried again.
func classifyDeliveryError(err error, email sqlc.Email) deliveryFailure {
	var invalid *invalidRecipientError
	if errors.As(err, &invalid) {
		return deliveryFailure{reason: fmt.Sprintf("%s is not a valid email address.", invalid.address), permanent: true}
	}
	var transport *transportError
	if !errors.As(err, &transport) {
		return deliveryFailure{reason: "MiniCRM could not prepare the message for sending."}
	}
	var sendErr *gomail.SendError
	if !errors.As(err, &sendErr) || sendErr.ErrorCode() == 0 {
		return deliveryFailure{reason: "MiniCRM could not connect or log in to the mail server, or lost the connection."}
	}

	permanent := sendErr.ErrorCode() >= 500
	refused := "refused"
	if !permanent {
		refused = "temporarily refused"
	}
	object := "the message"
	switch sendErr.Reason {
	case gomail.ErrSMTPMailFrom:
		object = "the sender address"
	case gomail.ErrSMTPRcptTo:
		object = "a recipient"
		if addresses := refusedRecipients(sendErr, email); len(addresses) > 0 {
			object = strings.Join(addresses, ", ")
		}
	}
	code := fmt.Sprint(sendErr.ErrorCode())
	if enhanced := sendErr.EnhancedStatusCode(); enhanced != "" {
		code += " " + enhanced
	}
	reason := fmt.Sprintf("The mail server %s %s (%s)", refused, object, code)
	if sendErr.Reason == gomail.ErrSMTPRcptTo && len(email.ToAddresses)+len(email.CCAddresses) > 1 {
		reason += ", so nobody received this reply"
	}
	return deliveryFailure{reason: reason + ".", permanent: permanent}
}

// refusedRecipients returns the recipients of email that the server refused. go-mail only exposes
// them in its error text, which also contains server-supplied text, so nothing but the email's own
// recipients is ever returned.
func refusedRecipients(sendErr *gomail.SendError, email sqlc.Email) []string {
	const marker = "affected recipient(s): "
	text := sendErr.Error()
	listed := make(map[string]bool)
	if i := strings.LastIndex(text, marker); i >= 0 {
		list, _, _ := strings.Cut(text[i+len(marker):], ", affected message ID: ")
		for _, address := range strings.Split(list, ", ") {
			listed[strings.ToLower(strings.Trim(address, "<>"))] = true
		}
	}
	var out []string
	for _, addresses := range [][]sqlc.Address{email.ToAddresses, email.CCAddresses} {
		for _, address := range addresses {
			if key := strings.ToLower(strings.TrimSpace(address.Email)); listed[key] {
				out = append(out, address.Email)
				delete(listed, key)
			}
		}
	}
	return out
}

// inTransaction runs fn in a transaction when the store supports it.
func (w *OutboxWorker) inTransaction(ctx context.Context, fn func(OutboxStore, *audit.Logger) error) error {
	if atomic, ok := w.store.(AtomicOutboxStore); ok {
		return atomic.InOutboxTransaction(ctx, func(store OutboxStore, auditStore audit.Store) error {
			return fn(store, w.audit.WithStore(auditStore))
		})
	}
	return fn(w.store, w.audit)
}

// recordDeliveryFailure schedules the next attempt, or gives up and records that on the thread.
func (w *OutboxWorker) recordDeliveryFailure(ctx context.Context, item sqlc.OutboxEmail, final bool, reason string, sendErr error) {
	// A send that is cut off by a shutdown must still be scheduled again.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), deliveryBookkeepingTimeout)
	defer cancel()
	backoff := time.Duration(1<<min(item.Attempts, 8)) * time.Second
	err := w.inTransaction(ctx, func(store OutboxStore, auditLogger *audit.Logger) error {
		if err := store.FailOutboxEmail(ctx, item.ID, final, sendErr.Error(), reason, time.Now().UTC().Add(backoff)); err != nil {
			return fmt.Errorf("record failed delivery: %w", err)
		}
		if !final {
			return nil
		}
		// Load the email again: its thread may have been merged into another one while sending.
		email, err := store.GetEmailByID(ctx, item.EmailID)
		if err != nil {
			return fmt.Errorf("load undelivered email: %w", err)
		}
		return auditLogger.LogThreadEvent(ctx, audit.ThreadEventParams{
			ThreadID:  email.ThreadID,
			EventType: "reply_delivery_failed",
			NewValue:  map[string]string{"email_id": email.ID.String(), "message_id": email.MessageID, "reason": reason},
		})
	})
	if err != nil {
		w.logger.ErrorContext(ctx, "outbox_bookkeeping_failed",
			slog.String("outbox_id", item.ID.String()),
			slog.String("email_id", item.EmailID.String()),
			slog.String("error", err.Error()),
		)
	}
}

// RetryDelivery queues an undelivered reply again on behalf of an operator. The caller must have
// verified that the operator may access the email's account. The reply keeps its Message-ID, so a
// copy that did arrive earlier can be recognized as a duplicate. Completed threads are allowed:
// the reply was written before the thread was completed, and its status does not change.
func (w *OutboxWorker) RetryDelivery(ctx context.Context, emailID, actorUserID uuid.UUID) error {
	err := w.inTransaction(ctx, func(store OutboxStore, auditLogger *audit.Logger) error {
		email, err := store.GetEmailByID(ctx, emailID)
		if err != nil {
			return fmt.Errorf("load undelivered email: %w", err)
		}
		thread, err := store.GetThreadByID(ctx, email.ThreadID)
		if err != nil {
			return fmt.Errorf("load thread: %w", err)
		}
		if thread.Status == sqlc.ThreadStatusSpam {
			return ErrDeliveryNotRetryable
		}
		if _, err := store.RetryOutboxEmail(ctx, emailID); errors.Is(err, pgx.ErrNoRows) {
			return ErrDeliveryNotRetryable
		} else if err != nil {
			return fmt.Errorf("retry outbox email: %w", err)
		}
		return auditLogger.LogThreadEvent(ctx, audit.ThreadEventParams{
			ThreadID:    thread.ID,
			ActorUserID: &actorUserID,
			EventType:   "reply_delivery_retried",
			NewValue:    map[string]string{"email_id": email.ID.String(), "message_id": email.MessageID},
		})
	})
	if err == nil {
		w.wakeOutbox()
	}
	return err
}
