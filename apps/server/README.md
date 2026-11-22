# Sigmath Notebook — Cloud API (`apps/server`)

Independently runnable **Next.js App Router** cloud API for **Sigmath Notebook** (technical service identifier `mathematical-research-notebook-cloud-api` preserved for continuity), providing health reporting (`CLOUD-00A`), Google OIDC authentication + Neon identity/session persistence (`CLOUD-00B`), database-backed cloud notebook ownership metadata (`CLOUD-00C`), private notebook sharing, membership lifecycle, and content-free audit events (`CLOUD-00D`), plus the gated server-side durable document synchronization foundation (`CLOUD-01A`).

- **Optional for local users:** The local React/Vite notebook (`apps/web`) and local Rust host (`apps/local-agent`) operate completely offline without this server or any cloud account.
- **No credentials required to boot:** `GET /api/v1/health` boots and responds cleanly without `.env`, Neon PostgreSQL, or Google OAuth credentials, truthfully reporting `not_configured` until valid credentials are provided.
- **Durable document sync foundation (`CLOUD-01A`) is guarded default-off:** `CLOUD-01A` implements `0004_cloud_document_sync.sql` (`notebook_snapshots`, `notebook_operations`, additive `audit_events` event types) and all 5 sync routes (`/sync/state`, `/sync/bootstrap`, `/sync/snapshot`, `/ops`) behind `CLOUD_DOCUMENT_SYNC_ENABLED=false` (returning `503 SYNC_NOT_ENABLED` until explicitly enabled after Gate 3 migration `0004` approval). Client-side document sync (`CLOUD-01B`/`CLOUD-01C`), Neon Object Storage uploads (`CLOUD-01D`), email delivery, and real-time collaboration remain **not implemented**; zero local notebooks are ever auto-uploaded. See [`docs/PROJECT-rules-and-descriptions/CLOUD-01-SYNC-PLAN.md`](../../docs/PROJECT-rules-and-descriptions/CLOUD-01-SYNC-PLAN.md).

## Local Commands

Run from the repository root:

```bash
# Install dependencies (once)
pnpm --dir apps/server install

# Start development server on http://127.0.0.1:8080
pnpm --dir apps/server dev

# Typecheck & lint
pnpm --dir apps/server typecheck
pnpm --dir apps/server lint

# Run automated unit/API tests (isolated, zero external network or live DB required)
pnpm --dir apps/server test

# Run disposable real PostgreSQL integration tests (requires local loopback Postgres DB `mrn_test_*`)
# RUN_POSTGRES_INTEGRATION_TESTS=true TEST_POSTGRES_URL=postgresql://mrn_test:pw@127.0.0.1:5432/mrn_test_local pnpm --dir apps/server test:db

# Dry-run SQL migrations (validates 0001, 0002, 0003, and 0004 without connecting to Neon)
pnpm --dir apps/server db:migrate -- --dry-run

# Production build & start on http://127.0.0.1:8080
pnpm --dir apps/server build
pnpm --dir apps/server start
```

## Implemented Endpoints

- `GET /api/v1/health` (`OPTIONS`) — Returns `200 OK` JSON with API/protocol/schema versions, truthful capability flags (`googleAuth`, `neonPostgres`, `cloudAccounts`, `cloudNotebooks`, `cloudSync: "not_implemented"`), `Cache-Control: no-store`, and security headers. Never exposes secrets.
- `GET /api/v1/auth/google/start` — Initiates Google OAuth 2.0 / OIDC Authorization Code flow with PKCE (`S256`), `state`, and `nonce` sealed in `HttpOnly` AES-256-GCM cookie `mrn_oauth_tx`, validating `returnTo` against exact `CLOUD_ALLOWED_WEB_ORIGINS`.
- `GET /api/v1/auth/google/callback` — Verifies `state`, `nonce`, and Google's RS256 OIDC ID token via JWKS; transactionally upserts `app_users` + `identity_links(issuer, subject)`; stores SHA-256 hashed session in `cloud_sessions`; sets `HttpOnly`, `SameSite=Lax` cookie `mrn_cloud_session`; redirects back to allowlisted origin (`?cloud_auth=completed`) or `/account` with zero tokens in URL.
- `GET /api/v1/me` (`OPTIONS`) — Validates active non-expired, non-revoked session in PostgreSQL and returns stable `user.id`, non-secret profile fields, and `session.expiresAt`.
- `POST /api/v1/auth/logout` (`OPTIONS`) — Enforces exact CSRF `Origin` validation, revokes active session in `cloud_sessions`, and clears `mrn_cloud_session`.
- `GET /api/v1/notebooks` (`OPTIONS`) — Lists accessible non-deleted cloud notebook metadata for the authenticated user with bounded cursor pagination (`limit` 1–100, default 25; `cursor`).
- `POST /api/v1/notebooks` — Enforces CSRF `Origin`, rejects client ownership/privilege injection fields, validates `title` (1–200 chars, Unicode NFC) and `idempotencyKey` (8–128 chars), acquires an owner-scoped `pg_advisory_xact_lock`, preserves idempotent retries, deterministically allocates duplicate-safe titles (`Title`, `Title (2)`, `Title (3)` scoped to the owner's active owned notebooks; `CLOUD-NAME-01`), and atomically inserts `cloud_notebooks` + `'owner'` `notebook_memberships` + content-free `notebook.created` audit event (`201 Created`, or `200 OK` on idempotent retry).
- `GET /api/v1/notebooks/:id` (`OPTIONS`) — Enforces active membership (`viewer+`); returns `404 NOTEBOOK_NOT_FOUND` for missing, soft-deleted, or non-member records to prevent ID enumeration.
- `PATCH /api/v1/notebooks/:id` — Enforces CSRF `Origin` and owner-only authorization (`403 FORBIDDEN` for `editor`/`viewer`); requires `title` + `expectedMetadataRevision` (checked under `FOR UPDATE` before duplicate-safe title allocation against the owner's other active owned notebooks), returning `409 REVISION_CONFLICT` with safe `{ currentTitle, currentMetadataRevision, updatedAt }` on stale writes.
- `DELETE /api/v1/notebooks/:id` — Enforces CSRF `Origin` and owner-only authorization; soft-deletes the cloud notebook record (`deleted_at = NOW()`) while preserving identities, memberships, sessions, and local notebooks.
- `GET /api/v1/notebooks/:id/members` (`OPTIONS`) — Enforces active membership (`viewer+`); returns non-secret active member display names and roles (`404` for non-members).
- `PATCH /api/v1/notebooks/:id/members/:memberId` (`DELETE`, `OPTIONS`) — Owner-only role change (`editor` ↔ `viewer`) or immediate membership revocation; protects the active owner (`403 OWNER_PROTECTED`).
- `POST /api/v1/notebooks/:id/leave` (`OPTIONS`) — Allows active `editor` or `viewer` members to leave a shared notebook; rejects owners (`403 OWNER_PROTECTED`).
- `GET /api/v1/notebooks/:id/invitations` (`POST`, `OPTIONS`) — Owner-only invitation listing (never returns raw tokens or hashes) and single-use expiring invitation creation (`targetRole`: `editor`|`viewer`, bounded `expiresInHours` 1–168 default 72, max 20 active pending, rate-limited, raw 256-bit token returned once).
- `DELETE /api/v1/notebooks/:id/invitations/:invitationId` (`OPTIONS`) — Owner-only revocation of unused invitations (`409` if already accepted).
- `POST /api/v1/invitations/accept` (`OPTIONS`) — Authenticated single-use atomic invitation acceptance (`FOR UPDATE`, rate-limited, uniform `400 INVITATION_INVALID_OR_EXPIRED` for invalid/expired/revoked/used/deleted-notebook invites, `409 ALREADY_MEMBER` if already an active member/owner).
- `GET /api/v1/notebooks/:id/sync/state` (`OPTIONS`) — *(Gated behind `CLOUD_DOCUMENT_SYNC_ENABLED=true`, otherwise `503 SYNC_NOT_ENABLED`)* Active member (`viewer+`) sync head state (`documentHeadRevision`, `latestSnapshotRevision`, `metadataRevision`, `accessRole`, `bootstrapped`, `limits`); uniform `404` for non-members/revoked/deleted.
- `POST /api/v1/notebooks/:id/sync/bootstrap` (`OPTIONS`) — *(Gated behind `CLOUD_DOCUMENT_SYNC_ENABLED=true`, rate-limited, CSRF `Origin`)* Active `owner`/`editor` atomic revision `1` baseline snapshot bootstrap (`<= 4 MiB` UTF-8, canonical SHA-256, `notebook_snapshots` + `notebook_operations` `document.bootstrap` + content-free `document.bootstrapped` audit); idempotent on same `(actor, clientOpId)`, `409 ALREADY_BOOTSTRAPPED` on distinct retry, `403` for `viewer`, `404` for non-members/revoked/deleted.
- `GET /api/v1/notebooks/:id/sync/snapshot` (`OPTIONS`) — *(Gated behind `CLOUD_DOCUMENT_SYNC_ENABLED=true`)* Active member (`viewer+`) latest snapshot retrieval (`document`, `snapshotRevision`, `contentSha256`, `byteSize`); `404 SNAPSHOT_NOT_FOUND` before bootstrap.
- `GET /api/v1/notebooks/:id/ops?afterRevision=N&limit=100` (`OPTIONS`) — *(Gated behind `CLOUD_DOCUMENT_SYNC_ENABLED=true`)* Active member (`viewer+`) strictly ordered paginated operation pull (`revision > N`, bounded `limit` `1..100`).
- `POST /api/v1/notebooks/:id/ops` (`OPTIONS`) — *(Gated behind `CLOUD_DOCUMENT_SYNC_ENABLED=true`, rate-limited, CSRF `Origin`)* Active `owner`/`editor` atomic operation batch push (`1..100` ops, `<= 256 KiB` UTF-8, parent-first `FOR UPDATE`, replay validation against reconstructed baseline + prior ops, full-batch idempotency, `409 PARTIAL_DUPLICATE_BATCH`, `409 SYNC_CONFLICT`, `409 REVISION_OVERFLOW`, content-free `document.ops_committed` audit; `403` for `viewer`, `404` for non-members/revoked/deleted).

## Windows Reserved-Port Troubleshooting (`5173–5174` → `3007`)

On Windows with Hyper-V / WSL / WinNAT enabled, default Vite ports `5173–5174` may fail with `EACCES: permission denied 127.0.0.1:5173`.

Use loopback port `3007` instead:

```powershell
# 1. Allow http://127.0.0.1:3007 in your cloud API process:
$env:CLOUD_ALLOWED_WEB_ORIGINS = 'http://127.0.0.1:3007,http://127.0.0.1:5173'

# 2. Start Vite on port 3007:
pnpm --dir apps/web exec vite --host 127.0.0.1 --port 3007 --strictPort

# 3. Run Playwright E2E on port 3007:
$env:PW_PORT = '3007'
pnpm --dir apps/web test:e2e
```

## Dedicated Server CI & Disposable PostgreSQL Integration (`.github/workflows/server.yml`)

GitHub Actions workflow [`.github/workflows/server.yml`](../../.github/workflows/server.yml) runs on pull requests and `workflow_dispatch` with read-only permissions (`contents: read`) and zero production or Neon credentials:

1. **`server-checks`:** Runs `typecheck`, `lint`, `test` (offline isolated unit/API tests), `build`, and `db:migrate -- --dry-run`.
2. **`postgres-integration`:** Boots an ephemeral `postgres:16-alpine` CI service container (`mrn_test_ci`) and executes `pnpm --dir apps/server test:db` (`src/db/postgres.integration.db.test.ts`), applying `0001 → 0002 → 0003 → 0004` and verifying real SQL constraints, owner-protection triggers, unique partial indexes, genuine multi-connection concurrent invitation, bootstrap, push, and revocation races, exact `4 MiB` / `256 KiB` / `100`-op / `INTEGER` overflow boundaries, transaction rollbacks, and content-free `audit_events` rows.
3. **Target Safety Guard (`src/db/testPostgresHarness.ts`):** Refuses to run unless `RUN_POSTGRES_INTEGRATION_TESTS=true` and `TEST_POSTGRES_URL` strictly targets loopback (`127.0.0.1`/`localhost`/`::1`) and an ephemeral database name matching `mrn_test_*`. It never reuses `DATABASE_URL` and never connects to Neon.

## Live Neon Development Schema & Acceptance Status (`ACCEPTANCE-040`)

> **Confirmed live Neon `mathematician-notebook / development` (`neondb`) schema state:**
> - **Migration `0001_identity_foundation.sql`:** Applied and verified.
> - **Gate 1 — `0002_cloud_notebook_ownership.sql`:** Applied and verified on `development`.
> - **Gate 2 — `0003_cloud_sharing_and_audit.sql`:** Applied and verified on `development`.
> - **Gate 3 — `0004_cloud_document_sync.sql` (`CLOUD-01A`):** **AUTHORED & DRY-RUN / CI-TESTED ONLY — NOT APPLIED TO LIVE NEON `development` AND NOT AUTHORIZED YET.** Requires explicit owner Gate 3 approval before live execution, after which `CLOUD_DOCUMENT_SYNC_ENABLED=true` may be enabled in development.
> - Do not copy `.env` into tracked files, print secrets, or run destructive cleanup on live records (existing historical test records titled `NEXT-040 acceptance` are intentionally preserved untouched).

### Owner-Provided Live Two-Account Acceptance Evidence (`ACCEPTANCE-040`)

- **Verified via owner browser testing & independently observed Neon queries:** two distinct Google accounts signed in via Google OAuth; cloud notebook creation persisted with `'owner'` membership and `notebook.created` audit event; Editor invitation creation & acceptance made both memberships visible; Editor → Viewer role change persisted with `membership.role_changed` audit event; owner revoked Viewer membership (`revoked_at` non-null, `membership.revoked` audit event); revoked user's cloud list became empty; all three observed sessions were revoked (0 active sessions remained); Chrome DevTools screenshot confirmed HTTP `401` on `/api/v1/me` after sign-out.
- **Not yet established in live DevTools/Neon testing (covered by automated tests or deferred to future live verification):** direct DevTools HTTP `404` on a revoked user's specific notebook endpoint, direct HTTP `403` for Viewer writes, exact `#invite=` URL fragment-removal timing, full invitation expiration/replay matrix, production deployment, and live document synchronization (`CLOUD-01`).

### Gate Reference (`0002` & `0003` — Applied on `development`, Reference Only)

### Gate 1 — `0002_cloud_notebook_ownership.sql` (`cloud_notebooks`, `notebook_memberships`)
1. **Prerequisites:** Confirm `CLOUD_DATABASE_ENV=development` targets Neon `mathematician-notebook / development` (never production), `0001_identity_foundation.sql` is recorded in `schema_migrations`, and `CLOUD_ALLOWED_WEB_ORIGINS` includes `http://127.0.0.1:3007` when testing on Windows.
2. **Expected schema additions:** Tables `cloud_notebooks` and `notebook_memberships`; partial unique indexes `notebook_memberships_active_unique` and `notebook_memberships_single_active_owner_idx`; triggers `cloud_notebooks_immutable_owner_trg` and `notebook_memberships_protect_owner_trg`.
3. **Failure handling:** `scripts/migrate.ts` wraps each SQL file in `BEGIN` / `COMMIT` with automatic `ROLLBACK` on error; re-running skips already-applied versions safely.
4. **Post-migration verification (read-only):** Confirm `0002_cloud_notebook_ownership.sql` appears in `schema_migrations`, both tables exist in `information_schema.tables`, and both triggers exist in `information_schema.triggers`.

### Gate 2 — `0003_cloud_sharing_and_audit.sql` (`notebook_invitations`, `audit_events`)
1. **Prerequisites:** Gate 1 (`0002_cloud_notebook_ownership.sql`) MUST be explicitly approved, applied, and verified first (`notebook_invitations` and `audit_events` reference `cloud_notebooks(id) ON DELETE RESTRICT`).
2. **Expected schema additions:** Tables `notebook_invitations` (`target_role IN ('editor', 'viewer')`, unique 64-char `token_hash`, `expires_at > created_at`) and `audit_events` (9 allowlisted event types, JSONB object check); indexes `notebook_invitations_notebook_created_idx`, `notebook_invitations_active_pending_idx`, `audit_events_notebook_created_idx`, `audit_events_actor_created_idx`.
3. **Post-migration verification (read-only):** Confirm `0003_cloud_sharing_and_audit.sql` appears in `schema_migrations` and both tables/indexes exist in catalog queries.

### Authorized Execution Command (Owner-Run Only)

```powershell
Get-Content "B:\mathematician-notebook\apps\server\.env" | Where-Object { $_ -match '^\s*[^#][^=]*=' } | ForEach-Object {
  $k, $v = $_ -split '=', 2
  [Environment]::SetEnvironmentVariable($k.Trim(), $v.Trim().Trim('"').Trim("'"), 'Process')
}
$env:CLOUD_ALLOWED_WEB_ORIGINS = 'http://127.0.0.1:3007,http://127.0.0.1:5173'
$env:CLOUD_DATABASE_ENV = 'development'
$env:ALLOW_DEV_MIGRATIONS = 'true'
pnpm --dir apps/server db:migrate
```

### Live Acceptance Checklist (Post-Gate 1 & Gate 2)

1. Sign in with Google as Account A (notebook owner).
2. Create a disposable cloud notebook record via **Cloud notebooks**.
3. Verify `cloud_notebooks` + `'owner'` `notebook_memberships` rows exist in Neon `development`.
4. Open **Share** and create a single-use `Editor` invitation link (`#invite=...`).
5. Sign in with a **second distinct Google identity** (Account B) in a separate browser profile/incognito window and open the `#invite=...` link; confirm the fragment strips immediately from the URL bar and deliberately click **Accept invitation**. *(If a second Google test account is unavailable, mark cross-account acceptance as unverified.)*
6. Verify Account B's `notebook_memberships` row and `notebook_invitations.accepted_at` / `accepted_by_user_id` in Neon.
7. Verify Account B sees the notebook under **Shared with me** as `Editor` and cannot rename/delete/manage invites (`403`).
8. As Account A, change Account B's role from `Editor` to `Viewer`.
9. Verify Account B reflects `Viewer` restrictions.
10. As Account A, remove Account B's membership.
11. Verify Account B immediately receives `404` on subsequent refresh/access attempts.
12. Inspect `audit_events` rows in Neon: verify event types are recorded with zero notebook titles, cell source, raw emails, or raw invitation tokens.
13. Sign out both accounts and verify `cloud_sessions.revoked_at` is set and `/api/v1/me` returns `401`.
14. Confirm zero local IndexedDB notebook cells were uploaded to Neon.

## Environment & Security Boundary

- Template configuration lives in [`apps/server/.env.example`](.env.example).
- Never copy `DATABASE_URL`, `GOOGLE_CLIENT_SECRET`, `CLOUD_SESSION_SECRET`, or S3 credentials into `apps/web`, desktop bundles, `NEXT_PUBLIC_*`, `VITE_*`, or logs.
- Cloud endpoints must never trigger local Python or Lean execution.
