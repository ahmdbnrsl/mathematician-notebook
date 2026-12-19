# Sigmath Notebook

**Sigmath Notebook** (`mathematician-notebook`) is an open-source, local-first mathematical research workspace combining Markdown/LaTeX writing, interactive 2D plotting, local Python 3 computation, and Lean 4 formal proof checking in a single notebook.

> **Project status:** Controlled Windows x64 internal preview (`0.1.0-preview.1`). Core local editing, IndexedDB v3 persistence, lossless Backup v2/v3, dependency & readiness tracking, opt-in local Windows Python/Lean execution, and optional cloud identity/ownership/sharing foundations are implemented. Clean disposable VM acceptance, Authenticode code signing, public installer distribution, real-time collaboration, and macOS/Linux native host supervisors remain open.

---

## Core Architecture & Product Boundaries

- **Offline-first & local execution:** Notebooks are created, edited, and stored locally (IndexedDB v3 + portable JSON backups). Python 3 and Lean 4 execute on the user's own device—never on the cloud server.
- **Manual execution by default:** Execution dependencies form an acyclic directed graph (`data` edges) alongside optional bidirectional `reference` links. Changing an upstream cell marks downstream outputs stale without auto-running them, and opening/importing/syncing a notebook never auto-executes code.
- **Separated deliverables:**
  - **Desktop Local Host (`apps/local-agent`):** Rust-based Windows host manager, runtime provisioner, local loopback server, and supervised Python/Lean execution host. Owns local service controls, native consent/review, and runtime provisioning—not the notebook editor.
  - **Localhost Web Workspace (`apps/web`):** React 19 + Vite application owning guest mode, Research Home & Library, four-cell editor (`markdown`, `plot`, `python`, `lean`), Dependency Inspector, backups, and optional cloud controls.
  - **Optional Cloud API & Product Platform (`apps/server`):** Independent Next.js App Router service providing the public documentation/download platform (fail-closed by default), Google OIDC sign-in, cloud notebook ownership, private sharing, and default-off durable document sync (`CLOUD_DOCUMENT_SYNC_ENABLED=false`).

---

## Repository Layout

| Path | Description | Stack |
|---|---|---|
| [`apps/web`](apps/web) | Offline-first notebook workspace, four-cell editor, Dependency Inspector, Playwright E2E & release acceptance scripts | React 19, TypeScript, Vite 7, Vitest, Playwright |
| [`apps/server`](apps/server) | Optional cloud API (Google OIDC, Neon PostgreSQL migrations `0001`–`0004`, sharing, gated sync) and public documentation/platform pages | Next.js 16, React 19, TypeScript, PostgreSQL, Vitest |
| [`apps/local-agent`](apps/local-agent) | Windows-native local host, Win32 Host Manager, transactional Runtime Provisioner, supervised Python/Lean execution host, and Inno Setup installer | Rust (2024 edition), Win32 APIs, Node.js staging scripts, Inno Setup |
| [`tools/ui-lab`](tools/ui-lab) | Presentation-layer baseline verification and manual sync tooling for the companion UI Lab repository | Node.js ESM |
| [`docs/`](docs) | Product/technical specifications (`PROJECT-rules-and-descriptions/`), engineering policies (`AGENT-rules/`), audit checkpoints (`maintenance.md`), and development logs (`LOGS/`) | Markdown |

---

## Quick Start

### Prerequisites

- **Node.js** `>= 22` and **pnpm** `12.x`
- **Rust** (stable toolchain supporting Rust 2024 edition) — required only for `apps/local-agent` (native host/execution/installer features target Windows x64)
- **PostgreSQL 16** — optional, required only for `apps/server` database integration tests or live cloud API development

### 1. Local Web Workspace (`apps/web`)

Runs completely offline with no account or cloud server required:

```bash
pnpm --dir apps/web install --frozen-lockfile --ignore-scripts
pnpm --dir apps/web dev
```

Open `http://127.0.0.1:5173`.

Common verification commands:

```bash
pnpm --dir apps/web typecheck
pnpm --dir apps/web test
pnpm --dir apps/web build
pnpm --dir apps/web test:e2e
```

### 2. Optional Cloud API & Platform (`apps/server`)

Boots cleanly without `.env`, Neon PostgreSQL, or Google OAuth credentials (reporting `not_configured` on `/api/v1/health` and keeping public downloads and document sync fail-closed):

```bash
pnpm --dir apps/server install --frozen-lockfile --ignore-scripts
pnpm --dir apps/server dev
```

Open `http://127.0.0.1:8080`. See [`apps/server/README.md`](apps/server/README.md) and [`apps/server/.env.example`](apps/server/.env.example) for optional PostgreSQL/OAuth configuration.

Common verification commands:

```bash
pnpm --dir apps/server typecheck
pnpm --dir apps/server test
pnpm --dir apps/server build
pnpm --dir apps/server db:migrate -- --dry-run
```

### 3. Local Agent & Integrity Checks (`apps/local-agent`)

Cross-platform integrity & UI Lab checks:

```bash
node tools/ui-lab/check.mjs
node --test tools/ui-lab/*.test.mjs
node apps/local-agent/scripts/check-trusted-inputs.mjs
node --test apps/local-agent/scripts/check-trusted-inputs.test.mjs
```

On Windows x64, run safe non-executing Rust checks with:

```powershell
cargo fmt --manifest-path apps/local-agent/Cargo.toml -- --check
cargo test --locked --manifest-path apps/local-agent/Cargo.toml --target-dir apps/local-agent/target -- --test-threads=1
cargo test --locked --manifest-path apps/local-agent/Cargo.toml --target-dir apps/local-agent/target --features notebook-host -- --test-threads=1
```

See [`apps/local-agent/README.md`](apps/local-agent/README.md) and [`apps/local-agent/docs/`](apps/local-agent/docs) for host manager, runtime provisioner, and Windows installer workflows.

---

## Documentation & Policies

- **Maintenance Audit Checkpoint:** [`docs/maintenance.md`](docs/maintenance.md)
- **Contributing Guide:** [`CONTRIBUTING.md`](CONTRIBUTING.md)
- **Security Policy:** [`SECURITY.md`](SECURITY.md)
- **Third-Party Attribution Notices:** [`apps/local-agent/THIRD-PARTY-NOTICES.txt`](apps/local-agent/THIRD-PARTY-NOTICES.txt)
- **Specifications & Engineering Rules:** [`docs/PROJECT-rules-and-descriptions/`](docs/PROJECT-rules-and-descriptions) and [`docs/AGENT-rules/`](docs/AGENT-rules)

---

## License

This project is licensed under the [MIT License](LICENSE). Third-party runtime and library licenses are documented in [`apps/local-agent/THIRD-PARTY-NOTICES.txt`](apps/local-agent/THIRD-PARTY-NOTICES.txt).
