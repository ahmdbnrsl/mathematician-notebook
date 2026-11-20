# Cloud API Foundation, Auth, Neon Boundary & Future Collaboration Architecture (CLOUD-00A / CLOUD-00B)

**Status:** `CLOUD-00A` health foundation and `CLOUD-00B` Google OIDC authentication, server-managed sessions, and Neon identity schema/repository implemented and verified in isolated tests; live Neon migration and live Google OAuth sign-in await owner dev-branch confirmation and `CLOUD_SESSION_SECRET`. Notebook sync, object storage uploads, and collaboration remain deferred.
**Date:** 2026-11-20
**Related specifications:** `PRD.md`, `TRD.md`, `BSD.md`, `IPD.md`, `PERSISTENT-DEPENDENCY-CONTRACT.md`, `docs/AGENT-rules/architecture.md`, `docs/AGENT-rules/security.md`

---

## 1. Two-Deliverable Isolation Boundary

1. **Local Deliverable (`apps/web` + `apps/local-agent` + future desktop host):**
   - Runs entirely on the user's device; works offline after initial setup.
   - Guest/local mode requires **no account or sign-in**.
   - Python and Lean execute **locally only**. Cloud-origin messages MUST NEVER trigger local Python or Lean execution.
2. **Optional Cloud Deliverable (`apps/server` — Next.js App Router):**
   - Independently runnable and deployable; never requires the local Rust agent to boot.
   - Handles future Google sign-in, server-enforced notebook membership, opt-in cloud synchronization, and future collaboration.
   - Holds all privileged credentials (`DATABASE_URL`, `GOOGLE_CLIENT_SECRET`, S3 credentials) strictly server-side — never distributed in desktop bundles, `apps/web`, `NEXT_PUBLIC_*`, or `VITE_*`.

---

## 2. Account & Authorization Foundation (CLOUD-00B Implemented; Notebook Membership Deferred)

### Approved Product & Security Rules
- **Guest local mode first:** Opening and editing local notebooks works without signing in.
- **Google-only cloud sign-in:** Google OAuth 2.0 / OIDC (`openid-client@6` + `jose@6` RS256 JWKS verification) is the sole identity provider; **no email/password registration**.
- **Stable application user identity:** Every cloud user has a server-generated immutable UUID `app_users.id`, mapped to Google via unique `(issuer, subject)` in `identity_links`. Mutable email addresses are **never** primary keys or authorization identifiers.
- **Opt-in synchronization only:** Signing into Google MUST NEVER automatically upload every local notebook. Each notebook remains local-only until the user explicitly enables cloud sync for that notebook (deferred beyond CLOUD-00B).
- **Server-enforced membership (planned for sync milestone):** Every future authenticated notebook endpoint authorizes against `notebook_memberships(notebook_id, user_id, role, revoked_at)` on the server. Never trust client-supplied `owner_id`, `actor_id`, or permission flags.
- **Roles (planned for sync milestone):** `owner`, `editor`, `viewer`.
- **Session handling & browser/desktop boundary:**
  - Server-managed opaque 256-bit tokens stored as SHA-256 hashes in `cloud_sessions`, delivered via `HttpOnly`, `SameSite=Lax`, `Secure` (on HTTPS) cookies (`mrn_session`), with explicit revocation on `POST /api/v1/auth/logout`, CSRF `Origin` validation on state-changing routes, and exact allowlisted CORS (`CLOUD_ALLOWED_WEB_ORIGINS`, never `*`).
  - **Local development vs remote production deployment note:** In local development, `http://127.0.0.1:5173` (web) and `http://127.0.0.1:8080` (cloud API) are same-site (`127.0.0.1`), so `SameSite=Lax` cookies work cleanly across ports with `credentials: 'include'` and exact origin CORS. When a localhost desktop web UI eventually talks to a **remote** HTTPS Cloud API on a different site, cross-site third-party cookie restrictions require either a same-site web deployment or a future desktop-host OAuth broker backed by OS keychain short-lived tokens (deferred to desktop host integration).

### API Boundary Status

| Route | Method | Auth | Purpose |
|---|---|---|---|
| `/api/v1/health` | `GET`, `OPTIONS` | Public | **Implemented (`CLOUD-00A` / updated `CLOUD-00B`)** — versioned health & truthful capability reporting (zero secrets). |
| `/api/v1/auth/google/start` | `GET` | Public | **Implemented (`CLOUD-00B`)** — initiates Google OAuth 2.0 / OIDC + PKCE (`S256`) + `state` + `nonce` in AES-256-GCM cookie `mrn_oauth_tx`. |
| `/api/v1/auth/google/callback` | `GET` | Public | **Implemented (`CLOUD-00B`)** — verifies `state`, `nonce`, and RS256 JWKS ID token; transactionally upserts `app_users` + `identity_links`; stores hashed `cloud_sessions` row and sets `HttpOnly` cookie `mrn_session`. |
| `/api/v1/auth/logout` | `POST`, `OPTIONS` | Session + CSRF Origin | **Implemented (`CLOUD-00B`)** — revokes active session in `cloud_sessions` and clears `mrn_session`. |
| `/api/v1/me` | `GET`, `OPTIONS` | Session | **Implemented (`CLOUD-00B`)** — verifies active DB session and returns stable `user.id`, non-secret profile display fields, and `session.expiresAt`. |
| `/api/v1/notebooks` | `GET`, `POST` | Session | Planned — lists authorized cloud notebooks or explicitly links/creates one opt-in cloud notebook. |
| `/api/v1/notebooks/:id` | `GET`, `PATCH`, `DELETE` | Member (`viewer+` / `editor+` / `owner`) | Planned — reads metadata/head revision, updates metadata, or soft-deletes (owner only). |
| `/api/v1/notebooks/:id/ops` | `GET`, `POST` | Member (`viewer+` / `editor+`) | Planned — pulls server operations since `sinceRevision` or submits idempotent versioned operations. |
| `/api/v1/notebooks/:id/members` | `GET`, `POST`, `PATCH`, `DELETE` | Member (`viewer+` / `owner`) | Planned — lists members, creates sharing invitations, updates roles, or revokes access. |
| `/api/v1/notebooks/:id/assets/presign` | `POST` | Member (`viewer+` for read / `editor+` for write) | Planned — mints short-lived scoped presigned URLs for private object storage after membership check. |

---

## 3. Neon PostgreSQL & Private Object Storage Boundary

- **Neon PostgreSQL (`DATABASE_URL`, server-only):**
  - **Implemented in `CLOUD-00B` (`apps/server/migrations/0001_identity_foundation.sql`):** `schema_migrations`, `app_users`, `identity_links(issuer, subject)`, and `cloud_sessions(token_hash)` with guarded migration runner `apps/server/scripts/migrate.ts` (requires `--dry-run` or explicit `CLOUD_DATABASE_ENV=development` + `ALLOW_DEV_MIGRATIONS=true`).
  - **Planned for later sync milestones:** `cloud_notebooks`, `notebook_memberships`, `document_operations`, `document_snapshots`, `cloud_assets`, `published_runs`, `sync_devices`, `sync_acknowledgements`, and `audit_events` (aligned with `BSD.md §6`).
- **Neon Object Storage (`S3_BUCKET_NOTEBOOK_ASSETS`, server-only — Planned):** One private S3-compatible bucket (`notebook-assets`) with server-controlled prefixes (`notebooks/{notebookId}/snapshots/{revision}.json`, `notebooks/{notebookId}/assets/{assetId}`). Clients never receive bucket credentials; all access is mediated through membership-checked presigned URLs with size/digest validation (`sha256`, `size_bytes`).
- **Local & CI safety:** `apps/server` boots, builds, and runs its full isolated test suite with zero database or storage credentials configured. Live Neon migrations are never executed automatically against an unconfirmed database branch.

---

## 4. Future Collaboration & Synchronization Contract (B5 — Explicitly Deferred)

Real-time collaboration (WebSockets/CRDT) and cloud execution are **explicitly deferred** beyond `CLOUD-00A`. When later sync and collaboration milestones are approved, they must preserve:

1. **Ownership & Sharing Invitations:**
   - Every cloud notebook has at least one active `owner`. Ownership transfer is an explicit owner-only audited action.
   - Sharing uses server-generated, single-use, expiring invitation tokens bound to a target role (`editor` or `viewer`); accepting binds the authenticated `app_users.id` into `notebook_memberships`.
2. **Role Matrix:**
   - `owner`: full read/write, manage invitations/members/roles, soft-delete notebook, transfer ownership.
   - `editor`: read/write cells, edges, metadata, submit sync operations, publish execution snapshots.
   - `viewer`: read-only access to notebook document, dependencies, and explicitly published snapshots; cannot mutate document or memberships.
3. **Versioned Document Operations & Idempotency:**
   - Each mutation submits a client-generated UUID `op_id`, `base_revision`, and validated typed operation payload (compatible with `schema: 2` cells & acyclic `'data'` edges validated through CORE-01 rules).
   - Server enforces `UNIQUE (notebook_id, op_id)` so retries return the original assigned `server_revision` idempotently without duplicating changes, and assigns monotonic `server_revision` via `UNIQUE (notebook_id, server_revision)` in a single PostgreSQL transaction.
4. **Revision Conflicts, Offline Queues & Reconnection:**
   - If `base_revision < head_revision` and the operation cannot be cleanly rebased, the server rejects with `409 Conflict` plus the intervening operations `(base_revision, head_revision]` — never silently overwriting another user's edits.
   - Offline clients persist pending mutations in a local durable outbox (`sync_outbox`) paired with `sync_cursors(last_server_revision, last_ack_op_id)`. On reconnect, clients pull missing server ops first, reconcile/surface conflicts cleanly, then replay queued ops with their original `op_id`s.
   - Receiving remote/synced operations NEVER triggers local Python or Lean execution; downstream cells are simply marked stale until the user explicitly executes locally.
5. **Deferred Real-Time Presence & Transport:**
   - Presence cursors and real-time collaborative editing transport (WebSocket/SSE or CRDT layer) are deferred until after opt-in async revision sync is proven durable and conflict-safe.
6. **Actor Attribution for Published Execution Results:**
   - Local execution runs remain device-owned. Explicitly publishing an output snapshot records `published_runs(notebook_id, cell_id, publisher_user_id, source_revision, environment_digest, asset_id, created_at)` so collaborators can inspect who ran what and against which source revision without mistaking numeric outputs for Lean proofs or triggering remote execution.
