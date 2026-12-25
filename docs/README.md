# MiniCRM documentation

For a general introduction, see the [main README](../README.md).

## Installing and running

- [`deployment.md`](./deployment.md) — Running the published image, building from source, the configuration reference, and the Docker Compose test stack.
- [`authentication.md`](./authentication.md) — Setting up an OAuth2/OIDC identity provider (with guides for Kanidm and Zitadel), access to mail accounts by group, and the dummy OIDC server for development.
- [`imap.md`](./imap.md) — What MiniCRM needs from the IMAP and SMTP server, how it cooperates with other mail clients, and what happens in the `INBOX`, `Archive`, `Junk`, and `Sent` folders.

## Design

- [`architecture.md`](./architecture.md) — System overview, component diagram, technology stack, package layout, and frontend.
- [`workflow-and-threading.md`](./workflow-and-threading.md) — How email becomes a conversation, the workflow state machine, **Reopen & Merge**, and assignment.
- [`storage.md`](./storage.md) — PostgreSQL schema, time zones, the immutable audit trail, query logging, and the attachment store.
- [`security.md`](./security.md) — HTML sanitization, sandboxed email frames, HTTP security headers, and CSRF protection.

## Contributing

- [`testing.md`](./testing.md) — Unit, integration, frontend, and end-to-end tests, linting, and CI.
- [`release.md`](./release.md) — Commit message convention, releases, and publishing the Docker image.
