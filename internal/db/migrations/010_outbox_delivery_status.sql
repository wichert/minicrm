-- +goose Up
-- +goose StatementBegin
-- last_error holds the raw transport error (server names, logins, server-supplied text) for administrators.
-- failure_reason is composed by MiniCRM and is safe to show to operators.
ALTER TABLE outbox_emails ADD COLUMN failure_reason TEXT;

ALTER TABLE thread_events DROP CONSTRAINT thread_events_event_type_check;
ALTER TABLE thread_events ADD CONSTRAINT thread_events_event_type_check CHECK (event_type IN (
    'created', 'status_changed', 'assigned', 'reassigned',
    'reply_received', 'reply_sent', 'reply_sent_external', 'reopen_merged', 'draft_discarded',
    'reply_delivery_failed', 'reply_delivery_retried'
));
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DELETE FROM thread_events WHERE event_type IN ('reply_delivery_failed', 'reply_delivery_retried');
ALTER TABLE thread_events DROP CONSTRAINT thread_events_event_type_check;
ALTER TABLE thread_events ADD CONSTRAINT thread_events_event_type_check CHECK (event_type IN (
    'created', 'status_changed', 'assigned', 'reassigned',
    'reply_received', 'reply_sent', 'reply_sent_external', 'reopen_merged', 'draft_discarded'
));

ALTER TABLE outbox_emails DROP COLUMN failure_reason;
-- +goose StatementEnd
