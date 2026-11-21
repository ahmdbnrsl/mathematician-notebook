# Mathematical Research Notebook — Cloud API (`apps/server`)

Independently runnable **Next.js App Router** cloud API providing health reporting (`CLOUD-00A`), Google OIDC authentication + Neon identity/session persistence (`CLOUD-00B`), database-backed cloud notebook ownership metadata (`CLOUD-00C`), and private notebook sharing, membership lifecycle, and content-free audit events (`CLOUD-00D`).

- **Optional for local users:** The local React/Vite notebook (`apps/web`) and local Rust host (`apps/local-agent`) operate completely offline without this server or any cloud account.
- **No credentials required to boot:** `GET /api/v1/health` boots and responds cleanly without `.env`, Neon PostgreSQL, or Google OAuth credentials, truthfully reporting `not_configured` until valid credentials are provided.
- **Metadata-only cloud notebooks & private sharing (no document sync yet):** `CLOUD-00C` + `CLOUD-00D` manage cloud notebook ownership, titles, optimistic concurrency revisions, soft deletion (`documentHeadRevision = 0`), single-use expiring sharing invitations, membership roles (`owner`, `editor`, `viewer`), voluntary leave, and content-free `audit_events`. Document content synchronization (`CLOUD-01-SYNC-PLAN.md`), Neon Object Storage uploads, email delivery, and real-time collaboration remain explicitly deferred. See [`docs/PROJECT-rules-and-descriptions/CLOUD-FOUNDATION-ARCHITECTURE.md`](../../docs/PROJECT-rules-and-descriptions/CLOUD-FOUNDATION-ARCHITECTURE.md).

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

# Run automated tests (isolated, zero external network or live DB required)
pnpm --dir apps/server test

# Dry-run SQL migrations (validates 0001 and 0002 without connecting to Neon)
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
- `POST /api/v1/notebooks` — Enforces CSRF `Origin`, rejects client ownership/privilege injection fields, validates `title` (1–200 chars) and `idempotencyKey` (8–128 chars), and atomically inserts `cloud_notebooks` + `'owner'` `notebook_memberships` in one PostgreSQL transaction (`201 Created`, or `200 OK` on idempotent retry).
- `GET /api/v1/notebooks/:id` (`OPTIONS`) — Enforces active membership (`viewer+`); returns `404 NOTEBOOK_NOT_FOUND` for missing, soft-deleted, or non-member records to prevent ID enumeration.
- `PATCH /api/v1/notebooks/:id` — Enforces CSRF `Origin` and owner-only authorization (`403 FORBIDDEN` for `editor`/`viewer`); requires `title` + `expectedMetadataRevision`, returning `409 REVISION_CONFLICT` with safe `{ currentTitle, currentMetadataRevision, updatedAt }` on stale writes.
- `DELETE /api/v1/notebooks/:id` — Enforces CSRF `Origin` and owner-only authorization; soft-deletes the cloud notebook record (`deleted_at = NOW()`) while preserving identities, memberships, sessions, and local notebooks.
- `GET /api/v1/notebooks/:id/members` (`OPTIONS`) — Enforces active membership (`viewer+`); returns non-secret active member display names and roles (`404` for non-members).
- `PATCH /api/v1/notebooks/:id/members/:memberId` (`DELETE`, `OPTIONS`) — Owner-only role change (`editor` ↔ `viewer`) or immediate membership revocation; protects the active owner (`403 OWNER_PROTECTED`).
- `POST /api/v1/notebooks/:id/leave` (`OPTIONS`) — Allows active `editor` or `viewer` members to leave a shared notebook; rejects owners (`403 OWNER_PROTECTED`).
- `GET /api/v1/notebooks/:id/invitations` (`POST`, `OPTIONS`) — Owner-only invitation listing (never returns raw tokens or hashes) and single-use expiring invitation creation (`targetRole`: `editor`|`viewer`, bounded `expiresInHours` 1–168 default 72, max 20 active pending, rate-limited, raw 256-bit token returned once).
- `DELETE /api/v1/notebooks/:id/invitations/:invitationId` (`OPTIONS`) — Owner-only revocation of unused invitations (`409` if already accepted).
- `POST /api/v1/invitations/accept` (`OPTIONS`) — Authenticated single-use atomic invitation acceptance (`FOR UPDATE`, rate-limited, uniform `400 INVITATION_INVALID_OR_EXPIRED` for invalid/expired/revoked/used/deleted-notebook invites, `409 ALREADY_MEMBER` if already an active member/owner).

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

## Loading Private `.env` Safely (Including Git Worktrees) & Real Google + Neon Verification

Do **not** copy `.env` into tracked files or commit secrets. When running from a Git worktree while keeping your private `.env` in `B:\mathematician-notebook\apps\server\.env`:

1. Confirm `DATABASE_URL` points to your **isolated development Neon branch** (`mathematician-notebook / development`, never production), `CLOUD_SESSION_SECRET` is 32+ random characters, `CLOUD_ALLOWED_WEB_ORIGINS` includes `http://127.0.0.1:3007`, and Google Cloud Console has exact redirect URI `http://127.0.0.1:8080/api/v1/auth/google/callback`.
2. After explicitly authorizing migration `0002_cloud_notebook_ownership.sql` on `mathematician-notebook / development`:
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
3. Start `pnpm --dir apps/server dev` (port `8080`) and `pnpm --dir apps/web exec vite --host 127.0.0.1 --port 3007 --strictPort`, open `http://127.0.0.1:3007`, sign in with Google via **Account**, switch to **Cloud notebooks**, load/create/rename/soft-delete a disposable cloud record, and verify sign-out revokes the session cleanly.

## Environment & Security Boundary

- Template configuration lives in [`apps/server/.env.example`](.env.example).
- Never copy `DATABASE_URL`, `GOOGLE_CLIENT_SECRET`, `CLOUD_SESSION_SECRET`, or S3 credentials into `apps/web`, desktop bundles, `NEXT_PUBLIC_*`, `VITE_*`, or logs.
- Cloud endpoints must never trigger local Python or Lean execution.
