package sqlc

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// ErrDraftConflict indicates that a shared draft has changed since it was read.
var ErrDraftConflict = errors.New("draft changed in another session")

// ReplyDraft is an immutable version of a shared draft.
type ReplyDraft struct {
	ThreadID   uuid.UUID `json:"thread_id"`
	AccountID  string    `json:"-"`
	Revision   uuid.UUID `json:"revision"`
	Body       string    `json:"body"`
	Formatting string    `json:"formatting"`
	// AttachmentIDs lists the draft attachments of this version in display order.
	AttachmentIDs []uuid.UUID `json:"attachment_ids"`
	SessionID     string      `json:"-"`
	OccurredAt    time.Time   `json:"occurred_at"`
	Discarded     bool        `json:"discarded"`
}

// active reports whether the draft holds anything that could still be sent.
func (d ReplyDraft) active() bool {
	return !d.Discarded && (d.Body != "" || len(d.AttachmentIDs) > 0)
}

// GetReplyDraft returns the most recent version including discard tombstones.
func (q *Queries) GetReplyDraft(ctx context.Context, threadID uuid.UUID) (ReplyDraft, error) {
	var d ReplyDraft
	err := q.db.QueryRow(ctx, `SELECT thread_id, account_id, revision, body, formatting, attachment_ids, session_id, occurred_at, discarded FROM reply_drafts WHERE thread_id=$1 ORDER BY id DESC LIMIT 1`, threadID).
		Scan(&d.ThreadID, &d.AccountID, &d.Revision, &d.Body, &d.Formatting, &d.AttachmentIDs, &d.SessionID, &d.OccurredAt, &d.Discarded)
	return d, err
}

// AppendReplyDraft appends a revision; caller must hold the thread row lock.
func (q *Queries) AppendReplyDraft(ctx context.Context, thread Thread, body, formatting string, attachments []uuid.UUID, session string, discard bool) (ReplyDraft, error) {
	if attachments == nil {
		attachments = []uuid.UUID{} // The column is NOT NULL.
	}
	d := ReplyDraft{ThreadID: thread.ID, AccountID: thread.AccountID, Revision: uuid.New(), Body: body, Formatting: formatting, AttachmentIDs: attachments, SessionID: session, Discarded: discard}
	err := q.db.QueryRow(ctx, `INSERT INTO reply_drafts (thread_id,account_id,revision,body,formatting,attachment_ids,session_id,discarded) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING occurred_at`, d.ThreadID, d.AccountID, d.Revision, d.Body, d.Formatting, d.AttachmentIDs, d.SessionID, d.Discarded).Scan(&d.OccurredAt)
	return d, err
}

// ClearReplyDraft appends a tombstone and records a discard event. Caller holds the thread lock.
func (q *Queries) ClearReplyDraft(ctx context.Context, thread Thread, actor *uuid.UUID, reason string) error {
	d, err := q.CurrentReplyDraft(ctx, thread.ID)
	if err != nil {
		return err
	}
	if _, err := q.AppendReplyDraft(ctx, thread, "", "", nil, "system", true); err != nil {
		return err
	}
	if !d.active() {
		return nil
	}
	value, err := json.Marshal(map[string]string{"reason": reason})
	if err != nil {
		return err
	}
	if err := q.InsertThreadEvent(ctx, ThreadEvent{ThreadID: thread.ID, ActorUserID: actor, EventType: "draft_discarded", NewValue: value}); err != nil {
		return err
	}
	slog.InfoContext(ctx, "data_change", "event_category", "data_change", "resource_type", "thread", "resource_id", thread.ID.String(), "event_type", "draft_discarded")
	return nil
}

// MergeReplyDrafts preserves both revision histories and the current draft under the
// surviving thread. Both thread rows must be locked by the caller.
func (q *Queries) MergeReplyDrafts(ctx context.Context, source, target Thread) error {
	from, err := q.CurrentReplyDraft(ctx, source.ID)
	if err != nil {
		return err
	}
	to, err := q.CurrentReplyDraft(ctx, target.ID)
	if err != nil {
		return err
	}
	fromActive, toActive := from.active(), to.active()
	if fromActive && toActive && (from.Body != to.Body || from.Formatting != to.Formatting || !slices.Equal(from.AttachmentIDs, to.AttachmentIDs)) {
		return errors.New("both conversations have different reply drafts; resolve them before merging")
	}
	if _, err := q.db.Exec(ctx, `UPDATE reply_drafts SET thread_id=$1 WHERE thread_id=$2`, target.ID, source.ID); err != nil {
		return err
	}
	if _, err := q.db.Exec(ctx, `UPDATE reply_draft_attachments SET thread_id=$1 WHERE thread_id=$2`, target.ID, source.ID); err != nil {
		return err
	}
	chosen := to
	if fromActive {
		chosen = from
	}
	_, err = q.AppendReplyDraft(ctx, target, chosen.Body, chosen.Formatting, chosen.AttachmentIDs, chosen.SessionID, !fromActive && !toActive)
	return err
}

// CurrentReplyDraft returns a zero-revision empty draft when none has been saved.
func (q *Queries) CurrentReplyDraft(ctx context.Context, threadID uuid.UUID) (ReplyDraft, error) {
	d, err := q.GetReplyDraft(ctx, threadID)
	if errors.Is(err, pgx.ErrNoRows) {
		return ReplyDraft{ThreadID: threadID}, nil
	}
	return d, err
}

// CreateDraftAttachment records a file uploaded for the thread's next reply. The file belongs
// to the draft once a draft version lists its ID.
func (q *Queries) CreateDraftAttachment(ctx context.Context, thread Thread, a Attachment) (Attachment, error) {
	err := q.db.QueryRow(ctx, `INSERT INTO reply_draft_attachments (thread_id,account_id,filename,content_type,size_bytes,sha256_hex,storage_relpath) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
		thread.ID, thread.AccountID, a.Filename, a.ContentType, a.SizeBytes, a.SHA256Hex, a.StorageRelPath).Scan(&a.ID)
	if err != nil {
		return Attachment{}, err
	}
	slog.InfoContext(ctx, "data_change", "event_category", "data_change", "resource_type", "reply_draft_attachment", "resource_id", a.ID.String(), "thread_id", thread.ID.String(), "actor_user_id", ActorFromContext(ctx))
	return a, nil
}

// ListDraftAttachments returns the thread's draft attachments with the given IDs, in that order.
// IDs that do not exist or belong to another thread are left out.
func (q *Queries) ListDraftAttachments(ctx context.Context, threadID uuid.UUID, ids []uuid.UUID) ([]Attachment, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	rows, err := q.db.Query(ctx, `SELECT id, filename, content_type, size_bytes, sha256_hex, storage_relpath FROM reply_draft_attachments WHERE thread_id=$1 AND id=ANY($2) ORDER BY array_position($2, id)`, threadID, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []Attachment
	for rows.Next() {
		var a Attachment
		if err := rows.Scan(&a.ID, &a.Filename, &a.ContentType, &a.SizeBytes, &a.SHA256Hex, &a.StorageRelPath); err != nil {
			return nil, err
		}
		list = append(list, a)
	}
	return list, rows.Err()
}
