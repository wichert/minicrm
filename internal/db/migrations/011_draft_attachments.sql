-- +goose Up
-- Files uploaded for a reply that is not sent yet. Only Reopen & Merge changes rows (thread_id).
-- Each draft revision lists the files that belong to it, in the order in which they are shown.
CREATE TABLE reply_draft_attachments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    thread_id UUID NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size_bytes BIGINT NOT NULL,
    sha256_hex CHAR(64) NOT NULL,
    storage_relpath TEXT NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX reply_draft_attachments_thread_idx ON reply_draft_attachments (thread_id);
ALTER TABLE reply_drafts ADD COLUMN attachment_ids UUID[] NOT NULL DEFAULT '{}';

-- +goose Down
ALTER TABLE reply_drafts DROP COLUMN attachment_ids;
DROP TABLE reply_draft_attachments;
