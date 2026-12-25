# MiniCRM System Architecture

## 1. Overview

**MiniCRM** is a single-binary Go 1.27 application that turns one or more shared IMAP/SMTP mailboxes (accounts) into a collaborative, stateful ticket/thread workflow. Every incoming email is linked to a conversation thread, assigned to an operator, and tracked through a strict lifecycle (`new -> in_progress -> completed`, or `new`/`in_progress -> spam` with explicit spam recovery).

Mail accounts are configured with numbered `MINICRM_ACCOUNT_<N>_*` environment variables. Each account is ingested, threaded, and replied from independently: an email delivered to several accounts produces one thread per account. Access is constrained by OIDC group claims (`MINICRM_ACCOUNT_<N>_OIDC_GROUP`), so users only see threads, email bodies, and attachments for accounts they may access.

```text
                        +-----------------------------------+
                        |   Existing OAuth2 / OIDC Server   |
                        |      (or local cmd/dev-oidc)      |
                        +-----------------+-----------------+
                                          | (OIDC Auth Code + PKCE)
                                          v
+---------------+       +---------------------------------------------------+
|  Browser UI   | <---> |               MiniCRM Go Binary                   |
| (SSR + htmx)  | HTTPS |                                                   |
+---------------+       |  +---------------------------------------------+  |
                        |  | HTTP Server (chi + html/template + SCS)     |  |
                        |  +------+---------------+---------------+------+  |
                        |         |               |               |         |
                        |         v               v               v         |
                        |  +------------+  +-------------+  +------------+  |
                        |  | Workflow & |  | Assignment  |  | Threading  |  |
                        |  | Merge Svc  |  | Engine      |  | Matcher    |  |
                        |  +------+-----+  +------+------+  +-----+------+  |
                        |         |               |               |         |
                        |         +---------------+---------------+         |
                        |                         |                         |
                        |                         v                         |
                        |  +---------------------------------------------+  |
                        |  | Repository Layer (pgx/v5 + QueryTracer)     |  |
                        |  +------+---------------+---------------+------+  |
                        |         |               |               |         |
                        |         v               v               v         |
                        |  +------------+  +-------------+  +------------+  |
                        |  | IMAP Sync  |  | IMAP Action |  | SMTP +     |  |
                        |  | Worker     |  | Worker      |  | Sent Worker|  |
                        |  | (INBOX)    |  | (Junk/Arch) |  | (Outbox)   |  |
                        |  +------+-----+  +------+------+  +-----+------+  |
                        +---------|---------------|---------------|---------+
                                  |               |               |
                     IMAP (TLS)   |               |  IMAP MOVE    | SMTP + IMAP APPEND
                                  v               v               v
                        +-----------------------------------+     |
                        |      Mail Server (IMAP/SMTP)      | <---+
                        | [INBOX]  [Archive]  [Junk] [Sent] |
                        +-----------------------------------+

                        +-----------------------------------+
                        | PostgreSQL 16+  | Local Disk      |
                        | (Metadata/Body) | (Attachments)   |
                        +-----------------------------------+
```

---

## 2. Detailed Documentation Map

| Document | Topics Covered |
|---|---|
| **[`docs/deployment.md`](./deployment.md)** | Running the published image, building from source, environment variable reference, and the Docker Compose test stack. |
| **[`docs/authentication.md`](./authentication.md)** | OAuth2 / OIDC configuration, PKCE authorization flow, pre-created user resolution, and the standalone dummy IDM (`cmd/dev-oidc`). |
| **[`docs/imap.md`](./imap.md)** | Mail server requirements (IMAP & SMTP), `INBOX` UID synchronization, asynchronous `Archive` / `Junk` / `Sent` folder jobs, and safe deletion from `Archive`. |
| **[`docs/storage.md`](./storage.md)** | PostgreSQL schema reference, UTC `TIMESTAMPTZ` + `display_timezone`, immutable audit trails (`audit_logs` & `thread_events`), `pgx.QueryTracer` structured logging, and content-addressed local disk attachment storage. |
| **[`docs/workflow-and-threading.md`](./workflow-and-threading.md)** | Reply linking (`In-Reply-To`/`References` + subject/sender fallback), completed-thread replies & **Reopen & Merge**, workflow state machine, and pluggable assignment engine. |
| **[`docs/security.md`](./security.md)** | Defense-in-depth untrusted HTML email rendering (`bluemonday` allowlist, remote image blocking, `<iframe sandbox>`), HTTP security headers (`Content-Security-Policy`, `Permissions-Policy`, COOP/COEP/CORP, HSTS), and CSRF protection. |
| **[`docs/testing.md`](./testing.md)** | Unit, integration, and end-to-end (`e2e/`) test suites, local hooks (`prek` + `golangci-lint`), and GitHub Actions CI workflows. |

---

## 3. Technology Stack

| Layer | Package / Tool | Purpose |
|---|---|---|
| **Runtime** | Go 1.27 | Single static binary containing web server, embedded assets/migrations, and background workers. |
| **HTTP Router** | `github.com/go-chi/chi/v5` | Routing, security headers middleware, CSRF protection (`http.CrossOriginProtection`). |
| **Database** | PostgreSQL 16+ (`github.com/jackc/pgx/v5`) | Relational storage, transactional outboxes (`imap_jobs`, `outbox_emails`), and query tracing (`pgx.QueryTracer`). |
| **Migrations** | `github.com/pressly/goose/v3` | Embedded SQL schema migrations executed automatically on startup. |
| **IMAP** | `github.com/emersion/go-imap/v2` | Per-account `INBOX` synchronization, `UID MOVE` to `Archive` and `Junk`, and `APPEND` to `Sent`. |
| **MIME & HTML** | `github.com/emersion/go-message` + `github.com/microcosm-cc/bluemonday` | RFC 5322 multipart parsing and strict allowlist HTML sanitization. |
| **SMTP** | `github.com/wneessen/go-mail` | Outbound SMTP delivery with basic `username + password` authentication and RFC 5322 serialization. |
| **Authentication** | `github.com/coreos/go-oidc/v3` + `golang.org/x/oauth2` + `github.com/alexedwards/scs/v2` | OIDC Authorization Code flow with PKCE and PostgreSQL-backed HTTP-only sessions. |
| **Health** | `net/http` (`/healthz`) | Unauthenticated liveness/readiness probe; `cmd/minicrm` plugs in `pgxpool.Pool.Ping` via `web.Server.WithHealthCheck` |
| **Logging** | `log/slog` | Structured JSON logging of all application events, data reads (`data_access`), and mutations (`data_change`). |
| **Frontend** | `html/template` + htmx 2.0.4 (vendored) + `esbuild`-bundled ES modules | Server-rendered HTML, hypermedia partial swaps, and progressive-enhancement JavaScript. See [§5](#5-frontend-rendering-and-hypermedia). |

---

## 4. Package Structure

```text
cmd/
  minicrm/main.go               # Main CRM binary entrypoint (DB pool, migrations, workers, HTTP server)
  dev-oidc/main.go              # Standalone dummy OIDC identity server for local dev & CI E2E
e2e/
  auth_e2e_test.go              # End-to-end authentication tests against MiniCRM + dev-oidc
internal/
  config/                       # Environment variable configuration & validation
  db/
    migrations/                 # Embedded Goose SQL migrations (001_initial_schema.sql)
    queries/                    # SQL query definitions
    sqlc/                       # Typed database models, queries, and pgx StructuredQueryTracer
  audit/                        # Audit trail service (audit_logs, thread_events, slog data_access/data_change)
  auth/                         # OIDC provider (coreos/go-oidc + oauth2 PKCE), SCS sessions, user pre-creation
    devidm/                     # Reusable dummy OIDC + PKCE identity provider (RS256 JWT + JWKS)
  assignment/                   # Pluggable assignee resolution engine & DefaultAssigneeResolver
  threading/                    # Subject/Message-ID normalizer and reply-to-thread matcher
  workflow/                     # Thread state machine, Archive/Junk move queueing, Reopen & Merge
  mail/                         # MIME parser, bluemonday sanitizer, IMAP sync/action workers, SMTP outbox worker
  storage/                      # Content-addressed SHA-256 local disk attachment store
  web/                          # chi router, security headers, /healthz probe, handlers
    static/                     # Embedded assets: app.js bundle, editor.js, app.css, sw.js, vendored htmx.min.js
    views/                      # SSR views: view models, template funcs, go:embed template sets
      templates/                # .html template files (embedded via templates/*.html)
frontend/                       # Frontend sources & toolchain (not served; built into internal/web/static)
  src/                          # ES modules bundled into static/app.js (see §5)
  editor.js                     # ProseMirror reply editor entrypoint → static/editor.js
  test/                         # vitest + jsdom unit tests (draft autosave)
```

---

## 5. Frontend Rendering and Hypermedia

The UI is **server-rendered HTML with progressive enhancement**. There is no SPA, no client-side router, and no JSON API for page data: every route returns HTML, and every interactive control degrades to a plain form or link.

**Template layer (`internal/web/views/`).** View models and template funcs live in `views.go`; markup lives in `internal/web/views/templates/*.html`, embedded with `//go:embed templates/*.html`. `mustTemplates` concatenates the named files into one `html/template` set per page (deliberately not `ParseFS`, which would make each file an associated template and break the page skeleton). Pages are composed from shared partials.

**Workspace.** `/threads` and `/threads/{id}` are the same page in two views: `<div class="workspace" data-view="list|thread">` with the bar (tabs and filters), the list (`workspace.html`) and the open thread (`thread_panel.html`). The markup is identical in both views; `static/threads.css` decides what to show from `data-view` and the width of the window. From 1280px the list and the thread sit side by side and scroll separately, with a divider between them (`divider.js`, 320 to 560px, remembered in `localStorage`); below that only one of them shows and the page scrolls. The list always loads and polls `/threads?<filters>`, also next to a thread. Every row contains everything, and CSS shows it as one line or two. `?nolist=1`, or a list that cannot be loaded, leaves the thread on its own.

**Phones.** Up to 768px `static/phone.css` comes on top, with the same markup: a compact header, a bar with **Mark complete** and **Reply** at the bottom, and a reply that fills the screen. Menus, filters and questions are sheets: modal `<dialog>` elements, so the browser keeps the focus inside and the rest of the page inert. `menu.js` fills a menu from the forms, links and selects that wide screens show, and operates those, so an action exists only once. The filter sheet borrows the selects of the filter form while it is open. Rules that need `phone.js` start with `html.js`; without JavaScript a phone gets the ordinary navigation, filters and forms. `static/early.js` sets that class before the first paint.

There are two looks. `views.PlatformFor` picks one from the User-Agent, `ios` for Apple devices and otherwise `android`, and every page carries it as `<html data-platform>`. Pages are sent with `no-store` and the service worker does not keep them, so a page cannot reach the wrong device. The look is only CSS for narrow windows: the rules in `phone.css` are Android's, and those at its end have the differences for iPhones. There, the title starts large and shrinks after scrolling (`data-scrolled`, set by `phone.js`); the header is fixed and the room above the list constant, so the list does not move. An iPhone may only read the color of its status bar when the app is added to the Home Screen, so an installed app may have to be added again after a change of that.

**The list: htmx 2.0.4.** htmx is a vendored static file (`internal/web/static/htmx.min.js`, SHA-256 pinned in `static/vendor/README.md`), not a build dependency. It replaces the list and nothing else:

```html
<div data-inbox-results id="inbox-results-region"
     hx-get="/threads?..." hx-trigger="every 60s, refresh from:body"
     hx-target="this" hx-swap="outerHTML" hx-sync="this:drop">
```

The tabs, the selects, the search form and **Load older** request the same fragment. The answer is the region plus out-of-band replacements for what lives outside it: the results count, the status tabs and the hidden status field of the filter form. Without JavaScript they are plain links and a plain `<form method="get">` with a `<noscript>` submit button.

**The open thread: `route.js`.** With `HX-Request: true`, `GET /threads/{id}` answers with `<title>`, the panel and the notice (`thread_panel_fragment`) instead of the whole page. Access checks and audit logging are the same. An error comes back in the shape of a panel too, and an expired session as `401`, because the page may hold unsent text and must not navigate by itself. `route.js` puts the parts in place and owns the browser history:

| Action | History |
|---|---|
| Open a thread from the list | push `/threads/{id}?<filters>` |
| Switch to another thread | replace |
| Close | back, or replace when the thread was loaded directly |
| Change a filter | push in the list, replace next to a thread |
| Open the reply on a phone | push the same address, with `reply` in the state |

So Back always closes the thread, and on a phone first the reply. Back also closes a sheet there and nothing else, as long as there is a page of MiniCRM to go back to: a sheet has no history entry of its own. Threads are loaded one at a time; when several are asked for quickly, only the last one shows. `panel.js` sets up the scripts of a thread and removes their listeners when it makes way. Before that it saves the draft, and asks when that is impossible.

**Forms.** Mutating actions are ordinary `POST` forms that answer with a redirect and a notice, so they work without JavaScript, and CSRF protection and the `data-confirm` dialog apply to all of them. Those in the list (row menus, bulk actions) reload the page. `route.js` sends the ones in the open thread itself: `fetch` follows the redirect with the same headers and gets the panel fragment. Then:

- The list is refreshed, also when it would normally wait.
- When the answer is the same thread, `panel.js` replaces only the parts (`data-part`) that changed. Messages that are already on screen keep their frame, and stay open or closed.
- A refusal (`413`, `422`) shows the panel with its errors and the text that was sent. Without an answer the panel stays as it is, with a notice that the action may not have been saved.
- While a form is being sent or a thread is loaded again, the panel is `inert`: text typed then would disappear with the answer. Opening another thread waits for the answer.
- Transitions that finish a thread go on to the next one; see [`workflow-and-threading.md`](./workflow-and-threading.md#moving-on-to-the-next-thread).

**Keyboard (`keys.js`).** Shortcuts act on what is on screen: the open thread, or the row that has the focus.

| Key | List | Thread open |
|---|---|---|
| `j` / `k` | Next / previous row | Next / previous thread |
| `Enter`, `o` | Open | |
| `r` | | Reply |
| `c` / `s` | Complete / spam | Complete / spam |
| `x` | Select | |
| `/` | Search | Search |
| `Esc` | Leave the row | Close the menu, then the reply, then the thread |

Keys that are pressed inside an email do not reach the page, because its frame is sandboxed.

**CSP constraint.** `script-src 'self'` forbids inline script and `eval`. htmx compiles trigger *filters* (`every 60s [cond]`) with `new Function`, so triggers are unconditional and behavioural gating is done in a `htmx:beforeRequest` listener that calls `event.preventDefault()` (see `frontend/src/inbox-refresh.js`, `isPaused()`). `htmx.config.allowEval` is therefore set to `false` in the `htmx-config` meta tag (`layout_header.html`).

**No page copies in the browser.** The same meta tag turns off htmx's own history (`historyEnabled`, `historyCacheSize`), so pages with customer data are never stored in `localStorage`.

**JavaScript layer (`frontend/src/` → `internal/web/static/app.js`).** Written as ES modules and bundled/minified by `esbuild` (`cd frontend && npm run build`). The bundle is committed and CI fails if it is stale. Modules: `inbox-refresh.js` (pause logic, selection restore across swaps, pull-to-refresh), `route.js` (opening and closing threads, browser history), `panel.js` (setup and clean-up of the open thread), `position.js` (place in the list), `draft.js` (reply draft autosave with revision/409 conflict handling), `selection.js` (bulk selection), `rows.js`, `chrome.js` (notices and questions), `frames.js` (sandboxed email iframe sizing), `keys.js` (keyboard navigation), `divider.js` (width of the list), `reply.js` (opening and closing the reply), `phone.js` and `menu.js` (the phone layout and its sheets). They are unit-tested with vitest + jsdom; see [`docs/testing.md`](./testing.md).

The reply editor is the one deliberate exception: a ProseMirror bundle (`frontend/editor.js` → `static/editor.js`) that hides a `<textarea>` and dispatches an `editorchange` event on the form, so `draft.js` and the reply form stay plain HTML controls.
