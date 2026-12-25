# Deploying & Configuring MiniCRM

This document explains how to run MiniCRM for your own team, lists every setting, and describes the local test stack. For a short introduction and a quick start, see the [README](../README.md).

- [What you need](#what-you-need)
- [Running the published image](#running-the-published-image)
- [Building from source](#building-from-source)
- [First steps after installing](#first-steps-after-installing)
- [Configuration reference](#configuration-reference)
- [Docker Compose test stack](#docker-compose-test-stack)
- [Running locally with the dummy OIDC server](#running-locally-with-the-dummy-oidc-server)

---

## What you need

- A **PostgreSQL 16+** database.
- One or more shared mailboxes on an **IMAP/SMTP** mail server that accepts a username and password. See [`imap.md`](./imap.md) for the exact requirements.
- An **OAuth2 / OpenID Connect (OIDC)** identity provider, such as Keycloak, Authentik, Entra ID, Kanidm, or Zitadel. People sign in there; MiniCRM has no passwords of its own. See [`authentication.md`](./authentication.md) for setup guides.
- A reverse proxy that serves MiniCRM over **HTTPS**. Session cookies are only sent over HTTPS unless you set `MINICRM_COOKIE_SECURE=false`, which is meant for local testing.

## Running the published image

Every release is published as a Docker image for `linux/amd64` and `linux/arm64` at `ghcr.io/wichert/minicrm`, with the tags `X.Y.Z`, `X.Y`, and `X`.

Put the settings in a file, for example `minicrm.env`. Do not put quotes around values: `docker run` would make them part of the value.

```bash
MINICRM_DATABASE_URL=postgres://minicrm:...@db.example.com:5432/minicrm
MINICRM_ATTACHMENTS_DIR=/data/attachments
MINICRM_BOOTSTRAP_ADMIN_EMAIL=you@example.com

MINICRM_OIDC_ISSUER_URL=https://login.example.com
MINICRM_OIDC_CLIENT_ID=minicrm
MINICRM_OIDC_CLIENT_SECRET=...
MINICRM_OIDC_REDIRECT_URL=https://crm.example.com/auth/callback

MINICRM_ACCOUNT_1_ID=support
MINICRM_ACCOUNT_1_NAME=Customer Support
MINICRM_ACCOUNT_1_OIDC_GROUP=crm-support
MINICRM_ACCOUNT_1_IMAP_HOST=imap.example.com
MINICRM_ACCOUNT_1_IMAP_USERNAME=support@example.com
MINICRM_ACCOUNT_1_IMAP_PASSWORD=...
MINICRM_ACCOUNT_1_SMTP_HOST=smtp.example.com
MINICRM_ACCOUNT_1_SMTP_USERNAME=support@example.com
MINICRM_ACCOUNT_1_SMTP_PASSWORD=...
MINICRM_ACCOUNT_1_SMTP_FROM_ADDRESS=support@example.com
```

Then start MiniCRM:

```bash
docker run -d --name minicrm \
  --env-file minicrm.env \
  -v minicrm-attachments:/data/attachments \
  -p 127.0.0.1:8080:8080 \
  ghcr.io/wichert/minicrm:1
```

Database migrations run automatically at startup. Back up both the PostgreSQL database and the attachments volume.

`/healthz` returns `200` when MiniCRM can reach its database and `503` when it cannot. It needs no sign-in, so load balancers and container orchestrators can use it.

## Building from source

Building requires **Go 1.27+**. The browser assets are checked in, so Node is not needed.

```bash
# Build the single binary
go build -o minicrm ./cmd/minicrm

# Run MiniCRM (database migrations run automatically on startup)
./minicrm
```

## First steps after installing

1. Sign in with the address you set as `MINICRM_BOOTSTRAP_ADMIN_EMAIL`. This user is an administrator with access to all mail accounts.
2. Open **Settings** and choose a **default assignee** for each account. Without one, new threads stay unassigned until somebody takes them.
3. Check the display timezone and the names of the `INBOX`, `Archive`, `Junk`, and `Sent` folders on your mail server.
4. Optionally add colleagues by email address, so that you can assign threads to them before they sign in for the first time.

---

## Configuration reference

MiniCRM is configured via environment variables.

### General

| Environment Variable | Required | Default | Description |
|---|---|---|---|
| `MINICRM_HTTP_ADDR` | No | `:8080` | HTTP listen address |
| `MINICRM_DATABASE_URL` | **Yes** | — | PostgreSQL connection URL |
| `MINICRM_ATTACHMENTS_DIR` | No | `./data/attachments` | Local directory for content-addressed attachments |
| `MINICRM_BOOTSTRAP_ADMIN_EMAIL` | **Yes** | — | Email of the initial admin user (granted access to all configured accounts) |
| `MINICRM_BOOTSTRAP_ADMIN_NAME` | No | `Admin` | Display name of the initial bootstrap admin |
| `MINICRM_DISPLAY_TIMEZONE` | No | `UTC` | Initial IANA display timezone (e.g. `Europe/Amsterdam`) |
| `MINICRM_INBOX_PAGE_SIZE` | No | `100` | Inbox page size, from 1 to 500 |
| `MINICRM_MAIL_DOMAIN` | No | `minicrm.local` | Domain used when generating outbound `Message-ID` headers |
| `MINICRM_OUR_EMAIL_DOMAIN` | No | — | Your own email domain, such as `example.com`. All addresses in it count as yours, so they are not offered as reply recipients. Subdomains are not included |
| `MINICRM_APP_NAME` | No | `MiniCRM` | Per-instance application name used in page titles and `/manifest.webmanifest` |
| `MINICRM_APP_SHORT_NAME` | No | `MINICRM_APP_NAME` | Per-instance short name used on home screens, navbar brand, and PWA manifest |
| `MINICRM_APP_DESCRIPTION` | No | `Lightweight multi-account email CRM` | Per-instance description advertised in `/manifest.webmanifest` |

### Sign-in and sessions

| Environment Variable | Required | Default | Description |
|---|---|---|---|
| `MINICRM_OIDC_ISSUER_URL` | **Yes** | — | OIDC issuer URL (must serve `.well-known/openid-configuration`). For Kanidm this is `https://<host>/oauth2/openid/<client>` |
| `MINICRM_OIDC_CLIENT_ID` | **Yes** | — | OAuth2 client ID |
| `MINICRM_OIDC_CLIENT_SECRET` | No | — | OAuth2 client secret. Leave unset for public PKCE-only clients (e.g. Zitadel); `MINICRM_SESSION_ENCRYPTION_KEY` is then required |
| `MINICRM_OIDC_REDIRECT_URL` | **Yes** | — | OIDC callback URL (e.g. `https://crm.example.com/auth/callback`) |
| `MINICRM_OIDC_GROUPS_CLAIM` | No | `groups` | ID token claim carrying the user's group/role memberships |
| `MINICRM_OIDC_SCOPES` | No | `openid,profile,email` | Comma-separated scopes requested from the IdP; must include `openid`. Add `groups`/`groups_name` when the IdP (e.g. Kanidm) only emits groups on request |
| `MINICRM_COOKIE_SECURE` | No | `true` | Set `Secure` attribute and `__Host-` prefix on session cookies |
| `MINICRM_SESSION_LIFETIME` | No | `168h` | Default session lifetime when the OIDC provider does not issue a refresh token with an explicit expiry |
| `MINICRM_SESSION_IDLE_TIMEOUT` | No | `0s` | Optional session inactivity timeout (`0s` disables idle expiry so session lifetime aligns with the OAuth2 refresh token) |
| `MINICRM_SESSION_ENCRYPTION_KEY` | No | — | Secret key material used (via HKDF-SHA256) to encrypt OAuth2 refresh tokens at rest with AES-256-GCM; falls back to `MINICRM_OIDC_CLIENT_SECRET` when unset. **Required** when no client secret is configured (public PKCE client) |

### Mail accounts

Replace `<N>` with the number of the account, starting at `1`.

| Environment Variable | Required | Default | Description |
|---|---|---|---|
| `MINICRM_ACCOUNT_<N>_ID` | **Yes** | — | Unique account identifier for account `N` (e.g. `support`). Accounts are numbered from `1` upwards until an `_ID` is absent |
| `MINICRM_ACCOUNT_<N>_NAME` | **Yes** | — | Human-readable account name shown in the UI |
| `MINICRM_ACCOUNT_<N>_OIDC_GROUP` | **Yes** | — | OIDC group/role claim value granting access to this account |
| `MINICRM_ACCOUNT_<N>_IMAP_HOST` | **Yes** | — | IMAP server hostname |
| `MINICRM_ACCOUNT_<N>_IMAP_PORT` | No | `993` | IMAP server port |
| `MINICRM_ACCOUNT_<N>_IMAP_USERNAME` | **Yes** | — | IMAP username |
| `MINICRM_ACCOUNT_<N>_IMAP_PASSWORD` | **Yes** | — | IMAP password |
| `MINICRM_ACCOUNT_<N>_IMAP_IMPLICIT_TLS` | No | `true` | Use implicit TLS (`true`) or STARTTLS (`false`) |
| `MINICRM_ACCOUNT_<N>_IMAP_POLL_INTERVAL` | No | `2m` | Polling interval for this account's `INBOX` synchronization |
| `MINICRM_ACCOUNT_<N>_IMAP_INITIAL_SYNC_DAYS` | No | `60` | On the first sync of a new account, only download mail received in the last N days. Set to `0` to backfill the complete mailbox history (large mailboxes can take a long time) |
| `MINICRM_ACCOUNT_<N>_SMTP_HOST` | **Yes** | — | SMTP server hostname |
| `MINICRM_ACCOUNT_<N>_SMTP_PORT` | No | `587` | SMTP server port |
| `MINICRM_ACCOUNT_<N>_SMTP_USERNAME` | **Yes** | — | SMTP username |
| `MINICRM_ACCOUNT_<N>_SMTP_PASSWORD` | **Yes** | — | SMTP password |
| `MINICRM_ACCOUNT_<N>_SMTP_FROM_ADDRESS` | **Yes** | — | Sender email address for outbound replies |
| `MINICRM_ACCOUNT_<N>_SMTP_FROM_NAME` | No | `MiniCRM Support` | Sender display name for outbound replies |
| `MINICRM_ACCOUNT_<N>_SMTP_TLS_MODE` | No | `starttls` | SMTP TLS mode: `starttls`, `implicit`, or `none` |

> **Mail server requirement:** MiniCRM also reads each account's `Sent` folder (after `INBOX`) so replies sent from other mail clients appear in the thread. MiniCRM's own replies are de-duplicated by `Message-ID`, so the SMTP server must preserve the `Message-ID` MiniCRM sets, and any copy stored in `Sent` must carry the same one. See [`docs/imap.md`](./imap.md).

### Example: two mail accounts

```bash
export MINICRM_OIDC_GROUPS_CLAIM=groups

# Account 1: Support
export MINICRM_ACCOUNT_1_ID=support
export MINICRM_ACCOUNT_1_NAME="Customer Support"
export MINICRM_ACCOUNT_1_OIDC_GROUP=crm-support
export MINICRM_ACCOUNT_1_IMAP_HOST=imap.example.com
export MINICRM_ACCOUNT_1_IMAP_USERNAME=support@example.com
export MINICRM_ACCOUNT_1_IMAP_PASSWORD=...
export MINICRM_ACCOUNT_1_SMTP_HOST=smtp.example.com
export MINICRM_ACCOUNT_1_SMTP_USERNAME=support@example.com
export MINICRM_ACCOUNT_1_SMTP_PASSWORD=...
export MINICRM_ACCOUNT_1_SMTP_FROM_ADDRESS=support@example.com

# Account 2: Sales
export MINICRM_ACCOUNT_2_ID=sales
export MINICRM_ACCOUNT_2_NAME="Sales"
export MINICRM_ACCOUNT_2_OIDC_GROUP=crm-sales
export MINICRM_ACCOUNT_2_IMAP_HOST=imap.example.com
export MINICRM_ACCOUNT_2_IMAP_USERNAME=sales@example.com
export MINICRM_ACCOUNT_2_IMAP_PASSWORD=...
export MINICRM_ACCOUNT_2_SMTP_HOST=smtp.example.com
export MINICRM_ACCOUNT_2_SMTP_USERNAME=sales@example.com
export MINICRM_ACCOUNT_2_SMTP_PASSWORD=...
export MINICRM_ACCOUNT_2_SMTP_FROM_ADDRESS=sales@example.com
```

A user whose ID token contains `"groups": ["crm-support"]` may access the `support` account only; `["crm-support", "crm-sales"]` grants both. Users matching no configured account group are refused at login. Adding a third account later only requires `MINICRM_ACCOUNT_3_*` variables.

---

## Docker Compose test stack

> This stack is for trying out and developing MiniCRM, not for production: anybody who can reach it is signed in as an administrator, and its passwords are public.

[`compose.yaml`](../compose.yaml) starts a complete, self-contained environment for exercising MiniCRM end-to-end:

| Service | Purpose | Host ports |
|---|---|---|
| `postgres` | PostgreSQL 16 database | `5432` |
| `mail` | Dovecot IMAP server with two seeded accounts | `1993` (IMAPS), `1143` (STARTTLS) |
| `smtp` | Mailpit catch-all SMTP server + web UI | `1025` (SMTP), `8025` (UI) |
| `dev-oidc` | Dummy OIDC identity provider (`cmd/dev-oidc`) | `9000` |
| `minicrm` | MiniCRM HTTP server and background workers | `8080` |
| `seed` | One-shot loader for `docker/seed/dev-seed.yaml` | — |
| `certgen` | One-shot generator for the self-signed IMAP/SMTP TLS certificate | — |

The ports in the table must be free on your computer; a local PostgreSQL server, for example, often uses `5432` already.

```bash
# Docker
docker compose up --build -d

# or Podman
podman-compose up --build -d
```

Open <http://localhost:8080/threads>. The dummy OIDC server signs you in automatically as **Dev Admin (admin@example.com)**, who has access to both mail accounts.

The one-shot `seed` service runs `cmd/seed` after MiniCRM has started. It does not migrate: it waits until the application schema exists, then loads [`docker/seed/dev-seed.yaml`](../docker/seed/dev-seed.yaml). That file pre-creates **Alex Agent** (`alex@example.com`, access to Customer Support and Sales) and **Sam Support** (`sam@example.com`, Customer Support only), sets the display timezone and default assignees, and describes the demo threads. The CLI generates RFC 822, APPENDs it to Dovecot, ingests it through the same sync and threading code as production, then applies assignments, completed and spam states, and one shared draft via the workflow service so Archive and Junk moves really run. If the first seeded message is already in the database, later phases are skipped, so the service is safe to rerun. These assignees are not separate login identities: the dummy OIDC server still signs in as Dev Admin.

Edit `docker/seed/dev-seed.yaml` to change the demo. Attachment bytes live in `docker/seed/fixtures/`. The mail container still drops only the attachment-bearing `.eml` files and the `Sent/` fixtures into Maildir; everything else comes from the YAML so those messages are not ingested twice.

**Seeded mail accounts** (both use password `secret`):

| Account | Login | Seeded threads |
|---|---|---|
| Customer Support | `support@example.com` | About 40 threads: login issue, HTML invoice, attachments, a same-sender family, spam, completed threads, a Reopen & Merge follow-up, and unassigned new mail |
| Sales | `sales@example.com` | About 20 threads: Dave's pricing and purchase-order family, Mia's partnership mail, two more multi-thread senders, plus completed and spam rows |

**Useful endpoints and notes:**

- Health probe: <http://localhost:8080/healthz> returns `200` with `{"status":"ok","checks":{"database":"ok"}}` when the process can reach PostgreSQL, and `503` when the probe fails. It is unauthenticated, so container orchestrators and load balancers can use it for readiness checks; the `seed` service waits for it via `depends_on: minicrm: condition: service_healthy`.
- Mailpit web UI: <http://localhost:8025> — inspect replies sent by MiniCRM through SMTP.
  The `smtp` service is built from [`docker/smtp/Dockerfile`](../docker/smtp/Dockerfile) so that a small
  entrypoint wrapper can wait for `/certs/tls.crt` before Mailpit starts. Mailpit reads its TLS
  certificate once at startup and exits fatally when it is missing, so on a clean stack
  (`podman compose down -v`) it would otherwise lose the race against the one-shot `certgen` service.
- Dovecot serves implicit TLS on `localhost:1993` and STARTTLS on `localhost:1143`. Inside the compose network MiniCRM uses `mail:993`; the published ports are only for debugging with a mail client.
- The OIDC issuer is `http://dev-oidc.localhost:9000`. Browsers resolve `*.localhost` to loopback, while the compose network aliases the name to the `dev-oidc` container, so the same issuer URL works for both the browser and MiniCRM.
- The self-signed CA is generated by the `certgen` service and trusted by the MiniCRM container at startup via `SSL_CERT_FILE`.
- State is stored in named volumes. Run `docker compose down -v` (or `podman-compose down -v`) to reset the database and re-seed the sample mail.
- All credentials in the compose file are development-only; never reuse them in production.

You can also point the live E2E test suite at the running stack:

```bash
MINICRM_E2E_BASE_URL=http://localhost:8080 \
MINICRM_DATABASE_URL='postgres://minicrm:minicrm@localhost:5432/minicrm?sslmode=disable' \
go test -v -race ./e2e/...
```

---

## Running locally with the dummy OIDC server

For local development and testing without an external OIDC identity server, MiniCRM ships with a standalone dummy OIDC + PKCE server (`cmd/dev-oidc`) that automatically signs in with fixed credentials (`admin@example.com` by default):

```bash
# 1. Start the dummy OIDC server on 127.0.0.1:9000
go run ./cmd/dev-oidc \
  -addr 127.0.0.1:9000 \
  -email admin@example.com \
  -name "Dev Admin" \
  -groups "crm-support,crm-sales"

# 2. Point MiniCRM at the dummy OIDC server
export MINICRM_COOKIE_SECURE=false
export MINICRM_BOOTSTRAP_ADMIN_EMAIL=admin@example.com
export MINICRM_OIDC_ISSUER_URL=http://127.0.0.1:9000
export MINICRM_OIDC_CLIENT_ID=minicrm-dev
export MINICRM_OIDC_CLIENT_SECRET=minicrm-dev-secret
export MINICRM_OIDC_REDIRECT_URL=http://localhost:8080/auth/callback
go run ./cmd/minicrm
```

`cmd/dev-oidc` flags / environment variables:
- `-addr` / `DEV_OIDC_ADDR` (default `127.0.0.1:9000`)
- `-issuer` / `DEV_OIDC_ISSUER_URL` (default `http://<addr>`)
- `-client-id` / `DEV_OIDC_CLIENT_ID` (optional expected `client_id`)
- `-client-secret` / `DEV_OIDC_CLIENT_SECRET` (optional expected `client_secret`)
- `-redirect-urls` / `DEV_OIDC_REDIRECT_URLS` (comma-separated allowed callback URLs; default `http://localhost:8080/auth/callback,http://127.0.0.1:8080/auth/callback`). Must include `MINICRM_OIDC_REDIRECT_URL` if MiniCRM runs on another host or port.
- `-sub` / `DEV_OIDC_SUB` (default `dev-admin-sub`)
- `-email` / `DEV_OIDC_EMAIL` (default `admin@example.com`)
- `-name` / `DEV_OIDC_NAME` (default `Dev Admin`)
- `-groups` / `DEV_OIDC_GROUPS` (comma-separated `groups` claim values, e.g. `crm-support,crm-sales`)
