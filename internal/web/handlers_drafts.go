package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"mime/multipart"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wichert/minicrm/internal/auth"
	"github.com/wichert/minicrm/internal/db/sqlc"
	"github.com/wichert/minicrm/internal/web/views"
)

// HandleDraft reads or saves an account-authorized shared draft.
func (s *Server) HandleDraft(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if _, err := s.loadAuthorizedThread(r.Context(), user, id); err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Content-Type", "application/json")
	if r.Method == http.MethodGet {
		d, err := s.store.GetReplyDraft(r.Context(), id)
		if errors.Is(err, pgx.ErrNoRows) {
			d = sqlc.ReplyDraft{ThreadID: id}
		} else if err != nil {
			http.Error(w, "draft unavailable", http.StatusInternalServerError)
			return
		}
		s.audit.LogDataAccess(r.Context(), "reply_draft", id.String())
		_ = json.NewEncoder(w).Encode(d)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	var input struct {
		Revision   uuid.UUID `json:"revision"`
		Body       string    `json:"body"`
		Formatting string    `json:"formatting"`
		// AttachmentIDs are the files of this version, uploaded before with HandleUploadDraftAttachment.
		AttachmentIDs []uuid.UUID `json:"attachment_ids"`
		Discard       bool        `json:"discard"`
	}
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		http.Error(w, "invalid draft", http.StatusBadRequest)
		return
	}
	if !input.Discard {
		if _, problem := s.loadDraftAttachments(r.Context(), id, input.AttachmentIDs); problem != "" {
			http.Error(w, problem, http.StatusUnprocessableEntity)
			return
		}
	}
	session := ""
	if s.sessions != nil {
		session = s.sessions.GetString(r.Context(), auth.SessionKeySessionID)
	}
	d, err := s.store.SaveReplyDraft(r.Context(), id, input.Revision, input.Body, input.Formatting, input.AttachmentIDs, session, input.Discard, &user.ID)
	if errors.Is(err, sqlc.ErrDraftConflict) {
		http.Error(w, "Draft changed in another session. Copy your text before reloading.", http.StatusConflict)
		return
	}
	if err != nil {
		http.Error(w, "Could not save draft", http.StatusInternalServerError)
		return
	}
	_ = json.NewEncoder(w).Encode(d)
}

// HandleUploadDraftAttachment stores one file for the thread's shared draft and returns its ID.
// The file becomes part of the draft when a draft version that lists the ID is saved.
func (s *Server) HandleUploadDraftAttachment(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	thread, err := s.loadAuthorizedThread(r.Context(), user, id)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if thread.Status != sqlc.ThreadStatusNew && thread.Status != sqlc.ThreadStatusInProgress {
		http.Error(w, "This thread cannot receive a reply.", http.StatusUnprocessableEntity)
		return
	}
	parseErr := parseUploadForm(w, r)
	defer removeUploadTempFiles(r)
	if parseErr != nil {
		slog.WarnContext(r.Context(), "draft_upload_rejected", slog.String("thread_id", id.String()), slog.String("error", parseErr.Error()))
		if uploadTooLarge(r, parseErr) {
			http.Error(w, "The file is too large.", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, "The file could not be read.", http.StatusBadRequest)
		return
	}
	if r.MultipartForm == nil || len(r.MultipartForm.File["attachment"]) != 1 {
		http.Error(w, "Upload one file at a time.", http.StatusBadRequest)
		return
	}
	saved, problem := s.saveUploadedFiles(r, thread)
	if problem != "" {
		http.Error(w, problem, http.StatusUnprocessableEntity)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(map[string]uuid.UUID{"id": saved[0].ID})
}

// HandleViewDraftAttachment shows a file of the thread's draft, so that every operator who
// can send the draft can check what is attached to it.
func (s *Server) HandleViewDraftAttachment(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, _ := auth.UserFromContext(ctx)
	threadID, threadErr := uuid.Parse(chi.URLParam(r, "id"))
	attachmentID, attachmentErr := uuid.Parse(chi.URLParam(r, "attachment"))
	if threadErr != nil || attachmentErr != nil {
		http.NotFound(w, r)
		return
	}
	if _, err := s.loadAuthorizedThread(ctx, user, threadID); err != nil {
		http.NotFound(w, r)
		return
	}
	found, err := s.store.ListDraftAttachments(ctx, threadID, []uuid.UUID{attachmentID})
	if err != nil || len(found) != 1 {
		http.NotFound(w, r)
		return
	}
	f, err := s.attachments.Open(ctx, found[0].StorageRelPath)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer func() { _ = f.Close() }()
	s.audit.LogDataAccess(ctx, "reply_draft_attachment", attachmentID.String())
	writeAttachmentInline(w, found[0], f)
}

// parseUploadForm reads a form that may contain reply attachments, with size and time limits
// that fit them. The caller must call removeUploadTempFiles afterwards.
func parseUploadForm(w http.ResponseWriter, r *http.Request) error {
	// Errors are ignored: a writer without deadline support simply keeps the server defaults.
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Now().Add(replyUploadTimeout))
	_ = rc.SetWriteDeadline(time.Now().Add(replyUploadTimeout + time.Minute))
	r.Body = http.MaxBytesReader(w, r.Body, maxReplyRequestBytes)
	// #nosec G120 -- request body is bounded via http.MaxBytesReader above
	if err := r.ParseMultipartForm(16 << 20); err != nil && !errors.Is(err, http.ErrNotMultipart) {
		return err
	}
	return nil
}

// removeUploadTempFiles cleans up after parseUploadForm: net/http only does this for the
// request it created, not for the copies made by middleware.
func removeUploadTempFiles(r *http.Request) {
	if r.MultipartForm != nil {
		_ = r.MultipartForm.RemoveAll()
	}
}

// uploadTooLarge reports whether parseUploadForm failed because of the size limit.
func uploadTooLarge(r *http.Request, err error) bool {
	var tooLarge *http.MaxBytesError
	// A body cut off inside a part header surfaces as a malformed header instead.
	return errors.As(err, &tooLarge) || r.ContentLength > maxReplyRequestBytes
}

// saveUploadedFiles stores every file uploaded with r as a draft attachment of thread. A file
// that cannot be stored is reported to the operator in problem; the others are still returned.
func (s *Server) saveUploadedFiles(r *http.Request, thread sqlc.Thread) (saved []sqlc.Attachment, problem string) {
	if r.MultipartForm == nil {
		return nil, ""
	}
	for _, fh := range r.MultipartForm.File["attachment"] {
		if fh.Size == 0 {
			problem = fmt.Sprintf("The attachment %q is empty.", fh.Filename)
			continue
		}
		att, err := s.saveUploadedFile(r.Context(), thread, fh)
		if err != nil {
			slog.ErrorContext(r.Context(), "draft_attachment_not_saved", slog.String("thread_id", thread.ID.String()), slog.String("error", err.Error()))
			problem = fmt.Sprintf("The attachment %q could not be saved.", fh.Filename)
			continue
		}
		saved = append(saved, att)
	}
	return saved, problem
}

func (s *Server) saveUploadedFile(ctx context.Context, thread sqlc.Thread, fh *multipart.FileHeader) (sqlc.Attachment, error) {
	f, err := fh.Open()
	if err != nil {
		return sqlc.Attachment{}, err
	}
	defer func() { _ = f.Close() }()
	blob, err := s.attachments.Save(ctx, f)
	if err != nil {
		return sqlc.Attachment{}, err
	}
	contentType := fh.Header.Get("Content-Type")
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	return s.store.CreateDraftAttachment(ctx, thread, sqlc.Attachment{
		Filename:       fh.Filename,
		ContentType:    contentType,
		SizeBytes:      blob.SizeBytes,
		SHA256Hex:      blob.SHA256Hex,
		StorageRelPath: blob.StorageRelPath,
	})
}

// loadDraftAttachments returns the thread's draft attachments with the given IDs. When they
// cannot all be sent in one reply it returns a message for the operator instead.
func (s *Server) loadDraftAttachments(ctx context.Context, threadID uuid.UUID, ids []uuid.UUID) (attachments []sqlc.Attachment, problem string) {
	attachments, err := s.store.ListDraftAttachments(ctx, threadID, ids)
	if err != nil {
		slog.ErrorContext(ctx, "draft_attachments_unavailable", slog.String("thread_id", threadID.String()), slog.String("error", err.Error()))
		return nil, "The attachments could not be loaded."
	}
	if len(attachments) != len(ids) {
		return nil, "An attachment is no longer available. Add it again."
	}
	var total int64
	for _, att := range attachments {
		total += att.SizeBytes
	}
	if total > maxReplyAttachmentBytes {
		return nil, fmt.Sprintf("The attachments are too large. They can be at most %s in total.", views.FormatFileSize(maxReplyAttachmentBytes))
	}
	return attachments, ""
}

// parseAttachmentIDs parses submitted draft attachment IDs. An invalid value becomes the nil
// UUID, which matches no attachment and is reported by loadDraftAttachments.
func parseAttachmentIDs(raw []string) []uuid.UUID {
	ids := make([]uuid.UUID, 0, len(raw))
	for _, value := range raw {
		id, _ := uuid.Parse(value)
		ids = append(ids, id)
	}
	return ids
}
