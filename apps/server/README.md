# Mathematical Research Notebook — Cloud API (`apps/server`)

Minimal, independently runnable **Next.js App Router** cloud API foundation (`CLOUD-00A`).

- **Optional for local users:** The local React/Vite notebook (`apps/web`) and local Rust host (`apps/local-agent`) operate completely offline without this server.
- **No credentials required for health checks:** `GET /api/v1/health` boots and responds cleanly without `.env`, Neon PostgreSQL, Neon Object Storage, or Google OAuth credentials.
- **Not production auth/sync yet:** Google sign-in, Neon persistence, and real-time collaboration are explicitly not implemented in `CLOUD-00A`. See [`docs/PROJECT-rules-and-descriptions/CLOUD-FOUNDATION-ARCHITECTURE.md`](../../docs/PROJECT-rules-and-descriptions/CLOUD-FOUNDATION-ARCHITECTURE.md).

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

# Run automated tests
pnpm --dir apps/server test

# Production build & start on http://127.0.0.1:8080
pnpm --dir apps/server build
pnpm --dir apps/server start
```

## Implemented Endpoints

- `GET /api/v1/health` — Returns `200 OK` JSON with API/protocol/schema versions, truthful unimplemented capability flags, `Cache-Control: no-store`, and security headers. Never reads or exposes environment variables or secrets.

## Environment & Security Boundary

- Template configuration lives in [`apps/server/.env.example`](.env.example).
- Never copy `DATABASE_URL`, `GOOGLE_CLIENT_SECRET`, or S3 credentials into `apps/web`, desktop bundles, `NEXT_PUBLIC_*`, `VITE_*`, or logs.
- Cloud endpoints must never trigger local Python or Lean execution.
