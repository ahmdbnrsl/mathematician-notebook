# Cloud API Foundation, Auth, Neon Boundary & Future Collaboration Architecture (CLOUD-00A)

**Status:** Foundation implemented for `GET /api/v1/health` only; account, Neon persistence, sync, and collaboration sections below are implementation-ready specifications for later milestones (**not implemented in CLOUD-00A**)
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

## 2. Account & Authorization Foundation (B3 — Planned, Not Implemented)

### Approved Product & Security Rules
- **Guest local mode first:** Opening and editing local notebooks works without signing in.
- **Google-only cloud sign-in:** Google OAuth 2.0 / OIDC is the sole planned identity provider; **no email/password registration**.
- **Stable application user identity:** Every cloud user has a server-generated immutable UUID `app_users.id`, mapped to Google via unique `(issuer, subject)` in `identity_links`. Mutable email addresses are **never** primary keys or authorization identifiers.
- **Opt-in synchronization only:** Signing into Google MUST NEVER automatically upload every local notebook. Each notebook remains local-only until the user explicitly enables cloud sync for that notebook.
- **Server-enforced membership:** Every authenticated notebook endpoint authorizes against `notebook_memberships(notebook_id, user_id, role, revoked_at)` on the server. Never trust client-supplied `owner_id`, `actor_id`, or permission flags.
- **Roles:** `owner`, `editor`, `viewer`.
- **Session handling:** Server-managed, `HttpOnly`, `Secure` (HTTPS in production), `SameSite=Lax` cookies (or OS-keychain-bound short-lived tokens for desktop host flows), explicit logout/revocation, CSRF protection on state-changing routes, and strict origin allowlists (never wildcard `*` CORS with credentials).

### Smallest Viable Future Authenticated API Boundary (Planned)

| Route | Method | Auth | Purpose |
|---|---|---|---|
| `/api/v1/health` | `GET` | Public | **Implemented in CLOUD-00A** — versioned health & capability reporting (zero secrets). |
| `/api/v1/auth/google/start` | `POST` | Public | Planned — initiates Google OAuth 2.0 + PKCE + state flow. |
| `/api/v1/auth/google/callback` | `GET` | Public | Planned — verifies Google OIDC token, upserts `app_users` + `identity_links`, issues server session. |
| `/api/v1/auth/logout` | `POST` | Session | Planned — revokes active session and clears cookie. |
| `/api/v1/me` | `GET` | Session | Planned — returns stable `userId` and non-secret profile display fields. |
| `/api/v1/notebooks` | `GET`, `POST` | Session | Planned — lists authorized cloud notebooks or explicitly links/creates one opt-in cloud notebook. |
| `/api/v1/notebooks/:id` | `GET`, `PATCH`, `DELETE` | Member (`viewer+` / `editor+` / `owner`) | Planned — reads metadata/head revision, updates metadata, or soft-deletes (owner only). |
| `/api/v1/notebooks/:id/ops` | `GET`, `POST` | Member (`viewer+` / `editor+`) | Planned — pulls server operations since `sinceRevision` or submits idempotent versioned operations. |
| `/api/v1/notebooks/:id/members` | `GET`, `POST`, `PATCH`, `DELETE` | Member (`viewer+` / `owner`) | Planned — lists members, creates sharing invitations, updates roles, or revokes access. |
| `/api/v1/notebooks/:id/assets/presign` | `POST` | Member (`viewer+` for read / `editor+` for write) | Planned — mints short-lived scoped presigned URLs for private object storage after membership check. |

---

## 3. Neon PostgreSQL & Private Object Storage Boundary (B4 — Planned)

- **Neon PostgreSQL (`DATABASE_URL`, server-only):** Authoritative store for `app_users`, `identity_links`, `cloud_notebooks`, `notebook_memberships`, `document_operations`, `document_snapshots`, `cloud_assets`, `published_runs`, `sync_devices`, `sync_acknowledgements`, and `audit_events` (aligned with `BSD.md §6`).
- **Neon Object Storage (`S3_BUCKET_NOTEBOOK_ASSETS`, server-only):** One private S3-compatible bucket (`notebook-assets`) with server-controlled prefixes (`notebooks/{notebookId}/snapshots/{revision}.json`, `notebooks/{notebookId}/assets/{assetId}`). Clients never receive bucket credentials; all access is mediated through membership-checked presigned URLs with size/digest validation (`sha256`, `size_bytes`).
- **Local & CI safety:** No production Neon database, bucket, or migration is created during `CLOUD-00A`. `apps/server` boots and runs all `CLOUD-00A` tests with zero database or storage credentials configured.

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
