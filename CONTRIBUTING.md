# Contributing to Sigmath Notebook

Thank you for your interest in contributing to **Sigmath Notebook** (`mathematician-notebook`). This guide outlines our workflow, verification expectations, and protected repository boundaries.

---

## Prerequisites

- **Node.js** `22.x` (CI runs `22.14.0`) and **pnpm** `12.x` (CI runs `12.16.1`)
- **Rust** stable toolchain (supporting Rust `edition = "2024"`, with `rustfmt` and `clippy`) for changes under `apps/local-agent`
- **Windows x64** for native Win32 Host Manager, Runtime Provisioner, execution host, and Inno Setup installer testing
- **Docker / PostgreSQL 16** (optional) for running `apps/server` database integration tests locally

---

## Development Workflow

1. **Create a focused branch** from `main` (e.g., `feature/<topic>`, `fix/<topic>`, `docs/<topic>`, or `chore/<topic>`). Do not commit directly to `main`.
2. **Keep changes minimal and scoped.** Avoid unrelated refactors or modifying files outside the scope of your pull request.
3. **Preserve product and security invariants:**
   - Never auto-execute notebook code on open, import, edit, or sync.
   - Keep offline guest editing functional without cloud credentials or network access.
   - Never commit secrets, `.env` files, personal tokens, or private datasets.
   - Never claim numeric computation is a Lean-verified proof.
   - See [`docs/AGENT-rules/architecture.md`](docs/AGENT-rules/architecture.md) and [`docs/AGENT-rules/security.md`](docs/AGENT-rules/security.md) for detailed boundaries.
4. **Open a Pull Request** targeting `main` with a clear summary of what changed, why, and the exact verification commands you ran (and any checks not run).

---

## Verification Before Opening a PR

Run the checks relevant to the areas you modified:

### Frontend (`apps/web`) & UI Lab (`tools/ui-lab`)

```bash
node tools/ui-lab/check.mjs
node --test tools/ui-lab/*.test.mjs
pnpm --dir apps/web install --frozen-lockfile --ignore-scripts
pnpm --dir apps/web typecheck
pnpm --dir apps/web test
pnpm --dir apps/web build
pnpm --dir apps/web test:e2e
```

### Cloud Server & Public Platform (`apps/server`)

```bash
pnpm --dir apps/server install --frozen-lockfile --ignore-scripts
pnpm --dir apps/server typecheck
pnpm --dir apps/server lint
pnpm --dir apps/server test
pnpm --dir apps/server build
pnpm --dir apps/server db:migrate -- --dry-run
```

If modifying database migrations or repositories, also run PostgreSQL integration tests against a **disposable** PostgreSQL 16 instance (never against a production or shared Neon database):

```bash
RUN_POSTGRES_INTEGRATION_TESTS=true \
TEST_POSTGRES_URL="postgresql://mrn_test:mrn_test_ephemeral_pw@127.0.0.1:5432/mrn_test_ci" \
pnpm --dir apps/server test:db
```

### Local Agent (`apps/local-agent`)

Cross-platform integrity and formatting checks:

```bash
node apps/local-agent/scripts/check-trusted-inputs.mjs
node --test apps/local-agent/scripts/check-trusted-inputs.test.mjs
node --test apps/local-agent/scripts/release-hygiene.test.mjs
cargo fmt --manifest-path apps/local-agent/Cargo.toml -- --check
```

Windows x64 native unit/integration tests (safe, non-executing profiles):

```powershell
cargo test --locked --manifest-path apps/local-agent/Cargo.toml --target-dir apps/local-agent/target -- --test-threads=1
cargo test --locked --manifest-path apps/local-agent/Cargo.toml --target-dir apps/local-agent/target --features notebook-host -- --test-threads=1
cargo test --locked --manifest-path apps/local-agent/host-manager/Cargo.toml --target-dir apps/local-agent/target -- --test-threads=1
cargo test --locked --manifest-path apps/local-agent/runtime-provisioner/Cargo.toml --target-dir apps/local-agent/target -- --test-threads=1
cargo test --locked --manifest-path apps/local-agent/python-exec/Cargo.toml --target-dir apps/local-agent/target --features manual-python -- --test-threads=1
cargo test --locked --manifest-path apps/local-agent/execution-host/Cargo.toml --target-dir apps/local-agent/target --features execution-transport -- --test-threads=1
```

---

## Protected Surfaces

- **Trusted Input Manifests & Fixtures (N01):** Do not modify `apps/local-agent/lean-spike-manifest.json`, `apps/local-agent/mathlib-import-manifest.json`, or verified fixtures under `apps/local-agent/tests/fixtures/` without explicit maintainer approval. `node apps/local-agent/scripts/check-trusted-inputs.mjs` must remain green.
- **UI Lab Baseline:** Presentation files tracked in [`tools/ui-lab/sync-manifest.json`](tools/ui-lab/sync-manifest.json) are checked by `node tools/ui-lab/check.mjs`. Coordinate changes per [`tools/ui-lab/README.md`](tools/ui-lab/README.md).
- **Default-Off Feature Flags:** Keep `CLOUD_DOCUMENT_SYNC_ENABLED` off by default and public release downloads (`SIGMATH_PUBLIC_RELEASE_APPROVED`) fail-closed unless explicitly authorized.

---

## Licensing

By submitting a contribution to this repository, you agree that your contributions will be licensed under the [MIT License](LICENSE).
