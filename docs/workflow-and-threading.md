# Workflow State Machine, Reply Threading & Assignment

This document describes how MiniCRM links incoming and outgoing replies into conversation threads, handles replies to already completed threads, enforces the workflow state machine, and assigns threads to team members.

---

## Completing new conversations

Bulk spam validates each selected thread and reports individual failures while preserving the inbox filter. Jobs are queued, not reported as already moved. Spam recovery waits for earlier jobs on each message and searches Junk for exactly one matching Message-ID before moving; ambiguous or unavailable messages fail safely and remain visible to operators via job diagnostics.

An operator may mark a new conversation complete in one action. `CompleteFromNew` locks the thread and atomically applies the existing `new → in_progress → completed` transitions, records both events and queues the Archive moves. A failed write rolls back the whole operation; this does not add a direct state-machine transition.

## Moving on to the next thread

Marking the open thread as completed or as spam opens the next one in the list, so a queue can be handled without going back to it. The browser sends `next_thread_id` with the transition: the row below the open thread, or the one above when it was the last. The server opens that thread only when the operator has access to its account; otherwise, and when nothing is left, the thread closes. The notice says both what happened and that another thread is showing. A transition that is refused stays on the thread.

Without `next_thread_id`, for example from the list or without JavaScript, the operator returns to where they were. Opening the next thread is recorded as a normal read of that thread.

## Waiting time

Inbox waiting badges and the Needs attention queue measure when the customer last began waiting for an agent, rather than when the thread was opened. If the newest email is outbound, waiting starts at that outbound reply. If the newest email is inbound, waiting starts at the first message in the uninterrupted trailing run of inbound emails. For example, `A1 C1 C2 C3` waits from `C1`, while `C1 C2 A1 A2 C3` waits from `C3`; a single inbound or outbound message starts at its own timestamp. Equal timestamps are ordered by email ID to determine which message is newest. The `opened_at` timestamp remains the original thread-open time; waiting-time labels use the display timezone for day boundaries.

## Customer history

Thread details list other conversations matching the same customer email address, across only the mail accounts accessible to the operator. This is an email-address match, not a resolved customer identity: aliases and changed addresses are not linked. History links open separately to avoid replacing the current composer. The panel shows up to 100 most recent matches; use inbox search for additional results.

## Inbox filter persistence

MiniCRM keeps the most recently visited filtered queue in the user's session. Changing filters next to an open thread updates that queue, and closing the thread and the Threads navigation link return to it. A bare thread deep link does not replace the saved queue; the plain `/threads` inbox remains the canonical unfiltered URL. Only allowlisted inbox filters are retained, empty and default values are left out, and filter changes keep the open thread on screen.

## 1. Reply Linking & Threading (`internal/threading/`)

Every email belongs to a `threads` record. When an incoming email is ingested, `threading.Matcher.ResolveThread` determines whether it belongs to an existing conversation or starts a new thread.

### Step 1: Subject Normalization (`NormalizeSubject`)
Leading reply and forward prefixes are stripped iteratively (case-insensitive):
- Supported prefixes: `Re:`, `Fw:`, `Fwd:`, `AW:`, `WG:`, `SV:`, `Antw:` (including numbered variants such as `Re[2]:`).
- Consecutive whitespace is collapsed into a single space.
- Example: `"AW: Re[2]:   Invoice #42 "` -> `"Invoice #42"`.

### Step 2: Candidate Thread Lookup
1. **Header Match (`In-Reply-To` & `References`) — Primary**:
   - Extracts normalized `Message-ID`s (without `<` and `>`) from `In-Reply-To` and `References` (ordered from most recent to oldest).
   - Queries `emails` for the most recent message matching any candidate `Message-ID` (`FindEmailByMessageIDs`).
   - If found, loads the parent email's `threads` record.
2. **Subject + Participant Match — Fallback**:
   - If no header match is found and the normalized subject is non-empty, MiniCRM queries `threads` (`FindThreadBySubjectAndParticipant`) where:
     - `lower(subject_normalized) = lower($norm_subject)`
     - `customer_email = $from_address`
     - `last_message_at >= $sent_at - ($subject_match_window_days || ' days')` (default `30` days, configurable in `/settings`)
     - `status != 'spam'`

### Step 3: Thread Resolution & Completed-Thread Handling
- **Case A: No matching thread (or matched thread is `spam`)**
  - Creates a new thread (`status = 'new'`) assigned via `assignment.Engine`.
  - Records `created` and `assigned` events in `thread_events`.
- **Case B: Matched thread is `new` or `in_progress`**
  - Links the incoming email (`parent_email_id = matched_email.id`) to the existing thread.
  - Advances `threads.last_message_at` and records `reply_received` in `thread_events`.
- **Case C: Matched thread is `completed` (`reopens_thread_id`)**
  - MiniCRM does **not** silently mutate a `completed` thread.
  - Instead, it creates a **new follow-up thread** (`status = 'new'`) with `reopens_thread_id` pointing to the matched `completed` thread.
  - When an operator views this new thread in `/threads/{id}`, a banner highlights the completed thread (`#ID`) and provides a one-click button:
    **"Reopen completed thread & merge this email into existing thread"**.

---

### Replies From Other Mail Clients (outbound threading)
Messages found in the `Sent` folder are linked with `Matcher.ResolveOutboundThread`: header match first, then subject + recipient-as-customer. It is **attach-only**: it never creates a thread, ignores `spam` threads, never changes status itself, and never reopens a `completed` thread (the reply is attached silently). The IMAP sync worker then moves a `new` thread to `in_progress` via `workflow.Service.Transition` (no new transitions are introduced). `Matcher.CreateThreadFromOutbound` creates a thread only when a customer replies to an externally sent message that no thread contains (see [`docs/imap.md`](./imap.md)). External replies never assign the thread.

### Reply Recipients
Several people can take part in one thread. The reply form lists every sender and recipient in the thread, except our own addresses, and the operator selects who receives the reply:

- **Default**: the sender and the `To` and `Cc` recipients of the last customer email. Somebody who was in `Cc` there also gets the reply in `Cc`. Bounces and automatic replies do not count as customer email. If the thread has no customer email, the default is the thread's customer (`threads.customer_email`).
- **Our own addresses** are the from address, IMAP username, SMTP username of every configured mail account, all addresses in `MINICRM_OUR_EMAIL_DOMAIN`, and the sender of any outbound email in the thread. The thread's customer can always be selected, even if it is one of these addresses.
- The server only accepts addresses from this list and requires at least one. The selection is not part of the saved draft: opening the thread again shows the default.
- With a single possible recipient, the form shows the address without a choice.

Who a message was sent to is stored in `emails.to_addresses` and `emails.cc_addresses` and shown above the message. Changing the recipients does not change the thread's customer.

### Reply Drafts and Attachments
A thread has one draft, shared by everybody with access to its mail account. It holds the text, the formatting and the attached files:

- A file is uploaded as soon as it is added (`POST /threads/{id}/draft/attachments`) and becomes part of the draft with the next save (`PUT /threads/{id}/draft`, which lists the file IDs in `attachment_ids`). Everybody who can open the thread can view it (`GET /threads/{id}/draft/attachments/{attachment}`).
- A file that could not be uploaded stays in the form's file input and is sent along with the reply.
- Files sent along with a reply are stored as draft attachments first. When the reply is rejected, for example because no recipient is selected, the form still contains them. This does not work when the upload as a whole exceeds the size limit.
- The draft is saved automatically, also before another thread opens or the thread closes. **Save draft** only appears when that failed. The operator is asked before unsaved text is thrown away.
- The limit of 20 MB applies to all files of a draft together, and is checked when saving and when sending.
- **Reopen & Merge** moves the draft of the follow-up thread, including its files, to the original thread. It is refused when both threads have a different draft.

## 2. Workflow State Machine (`internal/workflow/service.go`)

```text
                  +---> [   spam    ]  (enqueues IMAP MOVE from INBOX to Junk)
                  |
[    new     ] ---+
                  |
                  +---> [ in_progress ] ---> [ completed ]  (enqueues IMAP MOVE from INBOX to Archive)
                               ^                   |
                               +-------------------+
                         (via explicit "Reopen & Merge" action)
```

### Transition Rules

| Current State | Target State | Trigger | Side Effects |
|---|---|---|---|
| `new` | `in_progress` | UI **Start working** button (`POST /threads/{id}/transition`) **or** sending the first outbound reply on a `new` thread | Updates `threads.status = 'in_progress'`; records `status_changed` in `thread_events`. |
| `new` | `spam` | UI **Mark as spam** button (`POST /threads/{id}/transition`) | Updates `threads.status = 'spam'`; records `status_changed`; enqueues `move_to_junk` jobs in `imap_jobs` for all inbound emails in `INBOX`. |
| `in_progress` | `spam` | **Mark as spam** in the thread, its row menu or the bulk bar | Records a status event and queues account-scoped Junk moves. |
| `spam` | `in_progress` | Explicit **Not spam** recovery (`RecoverSpam`) | Atomically records the status event and queues account-scoped `restore_from_junk` jobs. It is not a normal direct transition. |
| `in_progress` | `completed` | UI **Mark complete** button (`POST /threads/{id}/transition`) | Updates `threads.status = 'completed'`; records `status_changed`; enqueues `move_to_archive` jobs in `imap_jobs` for all inbound emails in `INBOX`. |
| `completed` | `in_progress` | UI **Reopen & Merge** button (`POST /threads/{id}/reopen-merge`) | Moves all emails & events from the follow-up thread into the `completed` thread, transitions it to `in_progress`, logs `reopen_merged`, and deletes the temporary follow-up thread. |
| Any other | Any other | — | Rejected with `workflow.ErrInvalidTransition` (`HTTP 422`). |

---

## 3. Assignment Engine & Future Extensibility (`internal/assignment/`)

Every thread must be assigned to an active user (`threads.assignee_id NOT NULL`).

### Chain-of-Responsibility Pipeline
`assignment.Engine` evaluates an ordered slice of `assignment.Resolver` implementations:

```go
type Resolver interface {
    Name() string
    Resolve(ctx context.Context, input EmailInput) (*Candidate, error)
}
```

1. **V1 (`DefaultAssigneeResolver`)**:
   - Reads `account_settings.default_assignee_id` for the account the thread belongs to, verifies the user is active (`is_active = true`) **and** has access to that account, and returns `Candidate{AssigneeID: id, Source: "default", Confidence: 1.0}`.
   - If the account has no settings row, no default assignee, or the assignee is inactive/lacks account access, the resolver returns no candidate. The thread is then created **unassigned** (`assignee_id = NULL`, `assignment_source = 'unassigned'`).
2. **Unassigned Threads**:
   - Setting a default assignee in `/settings` calls `workflow.Service.AssignUnassignedThreadsForAccount`, which assigns all waiting `new`/`in_progress` threads of that account and logs an `assigned` event per thread.
   - Operators can **Take Thread** (assign to themselves), assign any user with access to the thread's account, or simply reply (which auto-assigns the thread to the replying operator).
3. **Manual Reassignment (`workflow.Service.Reassign`)**:
   - Operators can reassign any thread via `/threads/{id}/assign`.
   - The backend enforces that the target user is active **and** has access to the thread's account; otherwise `ErrAssigneeNoAccountAccess` is returned (`422 Unprocessable Entity`). The UI's assignee dropdown only lists users with access to the thread's account.
   - Sets `threads.assignment_source = 'manual'` and logs `assigned` (previously unassigned) or `reassigned` (with `old_value` and `new_value` JSON) in `thread_events`.
4. **Extending in V2 (Rules & ML Prediction)**:
   - Because V1 stores normalized subjects, sender addresses, body text, `assignment_source`, and all manual `reassigned` events in `thread_events`, future versions can prepend a `RuleBasedResolver` and `MLPredictorResolver` ahead of `DefaultAssigneeResolver` in `cmd/minicrm/main.go` without altering the database schema or ingestion worker.
