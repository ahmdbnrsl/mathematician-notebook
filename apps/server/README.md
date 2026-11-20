# Mathematical Research Notebook — Cloud API (`apps/server`)

Independently runnable **Next.js App Router** cloud API providing health reporting (`CLOUD-00A`) and Google OIDC authentication + Neon PostgreSQL identity/session persistence (`CLOUD-00B`).

- **Optional for local users:** The local React/Vite notebook (`apps/web`) and local Rust host (`apps/local-agent`) operate completely offline without this server or any cloud account.
- **No credentials required to boot:** `GET /api/v1/health` boots and responds cleanly without `.env`, Neon PostgreSQL, or Google OAuth credentials, truthfully reporting `not_configured` until valid credentials are provided.
- **Not notebook sync or collaboration yet:** Cloud notebook synchronization, Neon Object Storage uploads, and real-time collaboration remain explicitly deferred. See [`docs/PROJECT-rules-and-descriptions/CLOUD-FOUNDATION-ARCHITECTURE.md`](../../docs/PROJECT-rules-and-descriptions/CLOUD-FOUNDATION-ARCHITECTURE.md).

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

# Dry-run SQL migrations (validates SQL files without connecting to Neon)
pnpm --dir apps/server db:migrate -- --dry-run

# Production build & start on http://127.0.0.1:8080
pnpm --dir apps/server build
pnpm --dir apps/server start
```

## Implemented Endpoints

- `GET /api/v1/health` (`OPTIONS` supported) — Returns `200 OK` JSON with API/protocol/schema versions, truthful capability flags (`configured` vs `not_configured` / `not_implemented`), `Cache-Control: no-store`, and security headers. Never exposes secrets.
- `GET /api/v1/auth/google/start` — Initiates Google OAuth 2.0 / OIDC Authorization Code flow with PKCE (`S256`), `state`, and `nonce` sealed in a short-lived `HttpOnly` AES-256-GCM cookie (`mrn_oauth_tx`), validating `returnTo` against exact `CLOUD_ALLOWED_WEB_ORIGINS`.
- `GET /api/v1/auth/google/callback` — Verifies `state`, `nonce`, and Google's RS256 OIDC ID token signature/claims via Google's JWKS; upserts `app_users` and `identity_links(issuer, subject)` inside a PostgreSQL transaction; persists a SHA-256 hashed server session in `cloud_sessions`; sets an `HttpOnly`, `SameSite=Lax` cookie (`mrn_session`); redirects back to the allowlisted web origin (`?cloud_auth=completed`) or `/account` with zero tokens in the URL.
- `GET /api/v1/me` (`OPTIONS` supported) — Validates the active non-expired, non-revoked session in PostgreSQL and returns the stable application `user.id`, non-secret profile display fields, and `session.expiresAt`. Returns `401` if unauthenticated/expired/revoked or `503` if unconfigured/storage unavailable.
- `POST /api/v1/auth/logout` (`OPTIONS` supported) — Enforces exact CSRF `Origin` validation, revokes the active session row in `cloud_sessions`, and clears `mrn_session`.

## Loading Credentials Safely (Including Git Worktrees)

Do **not** copy `.env` into tracked files or commit secrets. When running from a separate Git worktree while keeping your private `.env` in your main local checkout (for example `B:\mathematician-notebook\apps\server\.env`):

1. Ensure the `.env` file includes:
   - `DATABASE_URL` pointing to an **isolated development Neon branch** (never production)
   - `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`
   - `CLOUD_SESSION_SECRET` (at least 32 random characters; e.g. `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`)
   - `CLOUD_ALLOWED_WEB_ORIGINS=http://127.0.0.1:5173`
   - In Google Cloud Console, register the exact authorized redirect URI: `http://127.0.0.1:8080/api/v1/auth/google/callback`
2. Apply the guarded identity migration **only after confirming the Neon branch is a non-production development branch**:
   ```powershell
   # PowerShell example loading an external .env file without copying it into the worktree:
   Get-Content "B:\mathematician-notebook\apps\server\.env" | Where-Object { $_ -match '^\s*[^#][^=]*=' } | ForEach-Object {
     $k, $v = $_ -split '=', 2
     [Environment]::SetEnvironmentVariable($k.Trim(), $v.Trim().Trim('"').Trim("'"), 'Process')
   }
   $env:CLOUD_DATABASE_ENV = 'development'
   $env:ALLOW_DEV_MIGRATIONS = 'true'
   pnpm --dir apps/server db:migrate
   ```
3. Start the server in that same shell session (`pnpm --dir apps/server dev`) and verify `GET http://127.0.0.1:8080/api/v1/health` reports `googleAuth: "configured"`, `neonPostgres: "configured"`, and `cloudAccounts: "configured"`.

## Environment & Security Boundary

- Template configuration lives in [`apps/server/.env.example`](.env.example).
- Never copy `DATABASE_URL`, `GOOGLE_CLIENT_SECRET`, `CLOUD_SESSION_SECRET`, or S3 credentials into `apps/web`, desktop bundles, `NEXT_PUBLIC_*`, `VITE_*`, or logs.
- Cloud endpoints must never trigger local Python or Lean execution.
