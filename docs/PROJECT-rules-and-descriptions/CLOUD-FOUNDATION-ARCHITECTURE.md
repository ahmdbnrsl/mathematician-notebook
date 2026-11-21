# Cloud API Foundation, Auth, Ownership, Private Sharing & Neon Boundary Architecture (CLOUD-00A / CLOUD-00B / CLOUD-00C / CLOUD-00D)

**Status:**
- `CLOUD-00A` health foundation and `CLOUD-00B` Google OIDC authentication + Neon identity persistence (`0001_identity_foundation.sql`) are **merged (`9cf0794`) and verified live** against Google OAuth and Neon `mathematician-notebook / development`.
- `CLOUD-00C` Cloud Notebook Ownership (`0002_cloud_notebook_ownership.sql`, `GET/POST /api/v1/notebooks`, `GET/PATCH/DELETE /api/v1/notebooks/:id`) and `UX-011 / WEB-013` are **merged into `main`** (`325b83a`). Executing `0002_cloud_notebook_ownership.sql` on Neon `mathematician-notebook / development` awaits explicit owner approval (Gate 1).
- `CLOUD-00D + WEB-014 + UX-012 + SEC-004` Private Notebook Sharing, Membership Lifecycle, Single-Use Expiring Invitations, and Content-Free Audit Events (`0003_cloud_sharing_and_audit.sql`) are **merged into `main`** (`b5309f0`, PR #39) and further hardened in `CLOUD-CI-01 + SEC-005 + CLOUD-DB-01 + CLOUD-01-PREP` (`feature/cloud-ci-01-sec-005-sync-prep`) with dedicated server CI (`.github/workflows/server.yml`), canonical parent-first locking, atomic read snapshots, tightened CSRF checks, and a disposable real PostgreSQL integration suite (`apps/server/src/db/postgres.integration.db.test.ts`). Executing `0002` (Gate 1) and `0003` (Gate 2) on Neon `mathematician-notebook / development` awaits explicit owner approval.
- Notebook document content synchronization (`CLOUD-01`, revised contract in `CLOUD-01-SYNC-PLAN.md`), Neon Object Storage uploads, email delivery, and real-time collaboration remain **explicitly deferred**.
**Date:** 2026-11-21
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
| `/api/v1/me` | `GET`, `OPTIONS` | Session | **Implemented (`CLOUD-00B`, live verified)** — verifies active DB session and returns stable `user.id`, non-secret profile display fields, and `session.expiresAt`. |
| `/api/v1/notebooks` | `GET`, `POST`, `OPTIONS` | Session (+ CSRF Origin on `POST`) | **Implemented (`CLOUD-00C`)** — lists accessible cloud notebook metadata (bounded cursor pagination) or explicitly creates an empty metadata-only cloud notebook (`documentHeadRevision = 0`) with creation idempotency key in a single PostgreSQL transaction inserting `cloud_notebooks` + `'owner'` `notebook_memberships`. |
| `/api/v1/notebooks/:id` | `GET`, `PATCH`, `DELETE`, `OPTIONS` | Member (`viewer+` read; `owner` rename/soft-delete + CSRF Origin) | **Implemented (`CLOUD-00C`)** — reads authorized cloud notebook metadata (`404` for non-members/missing to prevent ID enumeration), renames metadata with optimistic concurrency (`expectedMetadataRevision` -> `409 REVISION_CONFLICT`), or soft-deletes (`deleted_at`, preserving identity/memberships/local data). |
| `/api/v1/notebooks/:id/members` | `GET`, `OPTIONS` | Member (`viewer+`) | **Implemented (`CLOUD-00D`)** — lists active non-secret members (`displayName`, `role`, `isOwner`, `isCurrentUser`); `404` for non-members. |
| `/api/v1/notebooks/:id/members/:memberId` | `PATCH`, `DELETE`, `OPTIONS` | Owner (+ CSRF Origin) | **Implemented (`CLOUD-00D`)** — changes non-owner role (`editor` ↔ `viewer`) or revokes membership immediately; owner membership is protected (`403 OWNER_PROTECTED`). |
| `/api/v1/notebooks/:id/leave` | `POST`, `OPTIONS` | Non-owner (`editor`/`viewer` + CSRF Origin) | **Implemented (`CLOUD-00D`)** — self-revokes shared membership; owners cannot leave (`403 OWNER_PROTECTED`). |
| `/api/v1/notebooks/:id/invitations` | `GET`, `POST`, `OPTIONS` | Owner (+ CSRF Origin on `POST`) | **Implemented (`CLOUD-00D`)** — lists invitation status without raw tokens or creates single-use expiring (`1..168h`, default `72h`, cap 20 active pending, rate-limited) `editor`/`viewer` invite returning raw 256-bit token once. |
| `/api/v1/notebooks/:id/invitations/:invitationId` | `DELETE`, `OPTIONS` | Owner (+ CSRF Origin) | **Implemented (`CLOUD-00D`)** — revokes unused invitation (`409` if already accepted). |
| `/api/v1/invitations/accept` | `POST`, `OPTIONS` | Session (+ CSRF Origin, rate-limited) | **Implemented (`CLOUD-00D`)** — hashes raw token, locks invitation `FOR UPDATE`, creates membership and `audit_events` atomically; uniform `400 INVITATION_INVALID_OR_EXPIRED` on invalid/expired/revoked/used/deleted invites, `409 ALREADY_MEMBER` if already active owner/member. |
| `/api/v1/notebooks/:id/ops` | `GET`, `POST` | Member (`viewer+` / `editor+`) | Planned (`CLOUD-01-SYNC-PLAN.md`) — pulls server operations since `afterRevision` or submits idempotent versioned operations. |
| `/api/v1/notebooks/:id/assets/presign` | `POST` | Member (`viewer+` for read / `editor+` for write) | Planned (`CLOUD-01-SYNC-PLAN.md`) — mints short-lived scoped presigned URLs for private object storage after membership check. |

---

## 3. Neon PostgreSQL & Private Object Storage Boundary

- **Neon PostgreSQL (`DATABASE_URL`, server-only):**
  - **Implemented & live-verified (`CLOUD-00B`, `apps/server/migrations/0001_identity_foundation.sql`):** `schema_migrations`, `app_users`, `identity_links(issuer, subject)`, and `cloud_sessions(token_hash)`.
  - **Implemented & dry-run verified (`CLOUD-00C`, `apps/server/migrations/0002_cloud_notebook_ownership.sql`, awaiting owner approval to execute on `mathematician-notebook / development`):** `cloud_notebooks` (immutable `owner_user_id` trigger, `(owner_user_id, creation_idempotency_key)` uniqueness, `metadata_revision`, `document_head_revision = 0`, `deleted_at`) and `notebook_memberships` (active unique `(notebook_id, user_id)`, single active owner partial unique index, owner-membership protection trigger).
  - **Planned for later sync/sharing milestones:** `document_operations`, `document_snapshots`, `cloud_assets`, `published_runs`, `sync_devices`, `sync_acknowledgements`, `sharing_invitations`, and `audit_events` (aligned with `BSD.md §6`).
- **Neon Object Storage (`S3_BUCKET_NOTEBOOK_ASSETS`, server-only — Planned):** One private S3-compatible bucket (`notebook-assets`) with server-controlled prefixes (`notebooks/{notebookId}/snapshots/{revision}.json`, `notebooks/{notebookId}/assets/{assetId}`). Clients never receive bucket credentials; all access is mediated through membership-checked presigned URLs with size/digest validation (`sha256`, `size_bytes`).
- **Local & CI safety:** `apps/server` boots, builds, and runs its full isolated test suite with zero database or storage credentials configured. Live Neon migrations require explicit owner approval and guarded `CLOUD_DATABASE_ENV=development` + `ALLOW_DEV_MIGRATIONS=true`.

---

## 3A. Sharing Preparation & Authorization Contract (D5 — Prepared for Future Sharing Milestone)

`apps/server/src/lib/authorization.ts` establishes the reusable authorization primitives for future sharing without exposing unfinished UI controls:

1. **Role Matrix (`ROLE_ACTION_MATRIX`):**
   - `owner`: list metadata, view metadata, rename metadata, soft-delete notebook; future `invite_members`, `edit_content`, ownership transfer.
   - `editor`: list metadata, view metadata; cannot rename metadata or soft-delete in `CLOUD-00C`; future `edit_content`.
   - `viewer`: list metadata, view metadata; read-only across metadata and future document content.
2. **Membership Lookup & Anti-Enumeration Semantics:**
   - Every notebook route verifies the session cookie against `cloud_sessions` first, derives `userId` exclusively from the verified server session, then joins `cloud_notebooks` (`deleted_at IS NULL`) with active `notebook_memberships` (`revoked_at IS NULL`).
   - Non-members, revoked members, soft-deleted notebooks, and nonexistent UUIDs all return `404 NOTEBOOK_NOT_FOUND` so callers cannot enumerate private notebook IDs. Active non-owner members attempting owner-only actions receive `403 FORBIDDEN`.
3. **Invitation Lifecycle (Deferred):**
   - Future invitations use server-generated, single-use, expiring tokens (`sharing_invitations`) hashed at rest (`token_hash`), scoped to a target role (`editor` or `viewer`), created only by an active `owner`, and accepted atomically into `notebook_memberships` by an authenticated `app_users.id`.
4. **Revocation & Owner Protection Semantics:**
   - Revoking an `editor` or `viewer` sets `notebook_memberships.revoked_at = NOW()`, immediately invalidating all future API checks while preserving audit history.
   - Database trigger `notebook_memberships_protect_owner_trg` and `cloud_notebooks_immutable_owner_trg` prevent accidentally revoking, demoting, or deleting the active `owner` membership or silently reassigning `owner_user_id`.
5. **Ownership Transfer Rules (Deferred):**
   - Ownership transfer will require an explicit, owner-initiated two-step confirmation protocol executed in a single PostgreSQL transaction that atomically updates `cloud_notebooks.owner_user_id`, demotes the previous owner to `editor`, promotes the target active member to `owner`, and records an audit event.
6. **Required Audit Events (Deferred):**
   - Future sharing/sync milestones must record redacted, content-free structured audit rows (`audit_events`) for `notebook.created`, `notebook.renamed`, `notebook.soft_deleted`, `membership.invited`, `membership.accepted`, `membership.role_changed`, `membership.revoked`, and `ownership.transferred` without logging notebook mathematical content or credentials.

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
