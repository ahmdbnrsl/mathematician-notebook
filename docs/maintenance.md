# Repository Maintenance Audit Checkpoint

- **Checkpoint Date:** 2026-12-19
- **Repository:** `ahmdbnrsl/mathematician-notebook` (public, default branch `main`)
- **Audited Commit:** `e3ee0c8` (PR #78 — `feature/post-01a-native-desktop-spike`)
- **Audit Mode:** Strictly read-only inspection (no source code, build configuration, or existing documentation was modified)
- **Scope:** Repository & Git hygiene, CI/CD pipelines, workspace & dependency management, codebase architecture & complexity, safety/security surface, documentation health, and release readiness.

---

## 1. Executive Summary

The repository has progressed far beyond its original Phase 0 Rust spikes into a multi-application system (**Sigmath Notebook**) spanning a React 19 / Vite local web workspace (`apps/web`), a Next.js 16 cloud API & product platform (`apps/server`), a Windows-native Rust host/provisioner/installer suite (`apps/local-agent`), and a UI Lab synchronization toolkit (`tools/ui-lab`). Code discipline in day-to-day feature work is notably strong: there are zero `TODO`/`FIXME`/`HACK` markers, zero `console.*` statements in application source, zero `@ts-ignore` suppressions, zero broken relative Markdown links, fail-closed security/release defaults, and green GitHub Actions runs on the latest PR (#78).

However, rapid iterative delivery across 78 pull requests has accumulated significant **maintenance debt** across four primary areas:

1. **Missing public-repository foundations:** No root `README.md`, `LICENSE` (despite `DEC-001` declaring an open-source product), `SECURITY.md`, or `CONTRIBUTING.md`.
2. **CI/CD blind spots and inert linting:** Neither the 6 Rust crates nor the local-agent/web script test suites run in GitHub Actions; `frontend.yml` and `server.yml` do not trigger on pushes to `main`; and `pnpm lint` in both `apps/web` and `apps/server` is only an alias for `tsc --noEmit` (no real linter runs).
3. **Severe documentation drift and log bloat:** `docs/LOGS/PROGRESS.md` has grown to **710.6 KB** (2,808 lines — 47% of all repository documentation), while `AGENTS.md`, `PROGRESS.md` top sections, `apps/web/README.md`, and core specifications (`PRD`–`IPD`) still describe superseded Phase 0 / draft / Schema v1 states.
4. **Structural fragmentation & complexity hotspots:** 76 unpruned merged remote branches remain on `origin`; `apps/local-agent` relies on 6 independent non-workspace Cargo manifests with 25 cross-directory `#[path = "..."]` file inclusions; and 29 files exceed 1,000 lines.

### Maintenance Health Scorecard

| Domain | Rating | Summary |
|---|---|---|
| Repository & Git Hygiene | **Needs Attention** | Public repo lacks root `README.md` / `LICENSE`; 76/77 remote branches are unpruned merged branches; 0 Git tags/releases. |
| CI/CD & Automated Verification | **Needs Attention** | Web & server PR checks pass, but Rust/local-agent has 0 CI coverage, `main` push triggers are absent, and `lint` runs only `tsc`. |
| Workspace & Dependencies | **Fair** | Strict lockfiles and exact pinning in Rust/server, but 6 separate Cargo projects, 3 separate pnpm projects, and no automated dependency/advisory audits. |
| Codebase Architecture & Complexity | **Fair** | Clean TypeScript hygiene (0 `TODO`, 0 `console.*`, 0 `@ts-ignore`), but 29 files >1,000 lines and 25 Rust `#[path = "..."]` cross-inclusions. |
| Security & Safety Surface | **Good (with caveats)** | Strong fail-closed defaults, SHA-pinned Actions, verified trusted inputs (`14/14`); 191 `unsafe` Rust blocks/fns vs 44 `SAFETY:` comments need audit coverage. |
| Documentation & Traceability | **Needs Attention** | Zero broken relative links, but 1.50 MB of docs with `PROGRESS.md` at 710.6 KB and widespread status drift across root and spec files. |
| Release & Distribution Readiness | **Controlled Preview** | QA-02 full Windows installed acceptance passed (`LOG-123`); clean VM, machine-offline, Authenticode signing, licensing (`OQ-006`), and cross-platform builds remain open. |

---

## 2. Strengths & Healthy Controls Observed

Before prioritizing cleanup, the following engineering practices are working well and should be preserved:

- **Passing PR CI for web and cloud server:** Latest GitHub Actions runs on PR #78 (`2026-11-29`) succeeded for both `Frontend integration` and `Cloud server CI` (including disposable `postgres:16-alpine` integration tests).
- **Hardened GitHub Actions definitions:** All third-party actions (`actions/checkout`, `actions/setup-node`, `actions/create-github-app-token`) are pinned to full commit SHAs, workflows default to `permissions: contents: read`, and checkouts set `persist-credentials: false`.
- **Clean TypeScript/JS day-to-day hygiene:** `rg` scans across `apps/` and `tools/` found **0** `TODO`/`FIXME`/`HACK`/`XXX` comments, **0** `@ts-ignore`/`@ts-expect-error`/`@ts-nocheck` directives, and **0** `console.{log,debug,warn,error}` calls in `apps/web/src` and `apps/server/src`.
- **Intact Markdown cross-references:** Scanning all 60 Markdown files found **0** broken relative file links (the single regex match in `apps/web/README.md` is an intentional XSS test payload `javascript:alert%281%29`).
- **Fail-closed operational gates:** Public downloads (`SIGMATH_PUBLIC_RELEASE_APPROVED` unset), cloud document sync (`CLOUD_DOCUMENT_SYNC_ENABLED=false`), and search-engine indexing (`robots.ts` / `sitemap.ts`) all fail closed by default.
- **Verified integrity guards:** Both `tools/ui-lab/check.mjs` (`9` exact mappings, `25` baseline files, `16/16` tests) and `apps/local-agent/scripts/check-trusted-inputs.mjs` (`14/14` verified files, `9/9` tests) pass cleanly on Linux.

---

## 3. Prioritized Maintenance Findings

> All items below are **audit findings and backlog recommendations**. No code or configuration changes were made during this checkpoint.

### High Priority

#### `MAINT-01` — Missing Public Repository Root Files (`README.md`, `LICENSE`, `SECURITY.md`, `CONTRIBUTING.md`)
- **Evidence:**
  - Repository root contains only `AGENTS.md`, `.gitignore`, `.github/`, `apps/`, `docs/`, and `tools/`.
  - GitHub API reports `visibility: "public"` and `license: null`.
  - `DEC-001` declares the product open-source, while `OQ-006` (*License and commercialization strategy*) remains open in `docs/LOGS/PROGRESS.md`.
  - `apps/local-agent/THIRD-PARTY-NOTICES.txt` exists, but no project-level license governs the repository itself.
- **Impact:** Public visitors and contributors have no landing overview or build entry point, and legal reuse rights remain undefined ("all rights reserved" by default).
- **Recommendation:** Resolve `OQ-006` and add root `LICENSE`, concise root `README.md` (linking to `apps/web`, `apps/server`, `apps/local-agent`, and `docs/`), `SECURITY.md`, and `CONTRIBUTING.md`.

#### `MAINT-02` — Zero CI Coverage for `apps/local-agent` (Rust & Scripts) and Missing `main` Push Triggers
- **Evidence:**
  - `.github/workflows/` contains only `frontend.yml`, `server.yml`, and manual `ui-lab-sync.yml`.
  - None of the 6 Rust crates under `apps/local-agent/`, nor `apps/local-agent/scripts/check-trusted-inputs.mjs`, nor `apps/local-agent/scripts/*.test.mjs`, nor `apps/web/scripts/*.test.mjs` run in GitHub Actions.
  - Both `frontend.yml` and `server.yml` trigger only on `pull_request` and `workflow_dispatch` (no `push` trigger on `main`).
  - `frontend.yml` does not invoke `pnpm --dir apps/web lint`.
- **Impact:** Regressions in Rust formatting, Clippy lints, trusted-input digests, or release/installer scripts can only be caught manually on developer Windows workstations, and direct or merged commits on `main` receive no post-merge CI check.
- **Recommendation:** Add a dedicated `local-agent` CI workflow (Windows runner for `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test --locked`, plus `check-trusted-inputs` and script tests), and add `push: branches: [main]` to `frontend.yml` and `server.yml`.

#### `MAINT-03` — Inert `lint` Scripts Across `apps/web` and `apps/server`
- **Evidence:**
  - `apps/web/package.json`: `"lint": "tsc --noEmit"` (identical to `typecheck`).
  - `apps/server/package.json`: `"lint": "tsc --noEmit"` (identical to `typecheck`).
  - Neither package installs ESLint, Biome, or Prettier.
  - Five `// eslint-disable-next-line react-hooks/exhaustive-deps` comments exist in `apps/web/src/application/CloudAccountControls.tsx` (lines 338, 374, 383, 392) and `CloudSharePanel.tsx` (line 201), but no linter actually checks React hooks or style rules.
- **Impact:** Running `pnpm lint` gives false confidence that static code-quality and React Hook rules are enforced, while hook dependency bugs and formatting inconsistencies go unchecked.
- **Recommendation:** Adopt a real linter/formatter (e.g., ESLint with `eslint-plugin-react-hooks` + Next.js rules, or Biome) in both `apps/web` and `apps/server`, and enforce it in CI.

#### `MAINT-04` — Severe Documentation Drift and Monolithic `docs/LOGS/PROGRESS.md`
- **Evidence:**
  - Total tracked Markdown under `docs/`, `apps/local-agent/docs/`, and `apps/server/docs/` is **1.50 MB** (9,504 lines across 48 files; 60 `.md` files repo-wide).
  - `docs/LOGS/PROGRESS.md` alone is **710,642 bytes** (2,808 lines — 47% of all docs bytes) and contains contradictory state:
    - Header says `Last updated: 2026-11-27`, `Project status: Phase 0 feasibility`, while Section 5 logs extend through `LOG-2026-11-29-124` (`POST-01A`).
    - Section 1 mixes `LOG-123` acceptance with stale `Current phase objective: Prepare a defensible Windows-first November 30 demonstration...`.
    - Section 2 still leaves `RELEASE-01B-R2 + PLATFORM-01 Integrated Installer Rebuild & Full Installed Acceptance` unchecked even though `LOG-123` completed full installed acceptance, and leaves early `NEXT-001`/`NEXT-002`/`NEXT-007`/`NEXT-011`/`NEXT-016`/`NEXT-022`/`NEXT-023` open.
    - Section 4 (`Known blockers`) still states *"The notebook has no runtime transport/result UI"*, contradicting merged `PYTHON-EXEC-02B`, `LEAN-EXEC-01B`, and `RELEASE-QA-02`.
  - Root `AGENTS.md` (line 45) still states: *"This repository contains Phase 0 Rust experiments."*
  - `apps/web/README.md` is still titled `# Notebook Shell V0` and describes IndexedDB schema 1, Markdown-only cells, and no sync/export/execution.
  - `apps/server/README.md` still states client-side sync (`CLOUD-01B`/`CLOUD-01C`) is "not implemented", whereas `CLOUD-01B`, `CLOUD-01C Phase 1`, and `CLOUD-01C Phase 2A` are merged.
  - Core specifications (`PRD.md` v0.1.7, `TRD.md` v0.1.19, `IPD.md` v0.1.17, `BSD.md` v0.1.1, `AFD.md` v0.1.2, `DBD.md` v0.1.2) all remain stamped `Draft`/`Proposed` with dates from `2026-11-01` to `2026-11-14`, and still reference working title *Mathematical Research Notebook*, `apps/desktop`, `packages/`, and local SQLite (whereas the actual implementation uses Sigmath Notebook, `apps/local-agent`, and IndexedDB v3).
  - `docs/PROJECT-rules-and-descriptions/DEMO-READINESS-2026-11-30.md` packs 23.6 KB into 27 lines (~875 bytes/line).
- **Impact:** Human contributors and coding agents reading `AGENTS.md`, `PROGRESS.md`, or `README.md` receive conflicting descriptions of what is implemented versus planned, increasing the risk of duplicate or misaligned work.
- **Recommendation:** Archive historical `PROGRESS.md` entries (e.g., `docs/LOGS/archive/2026-11-part1.md`) while keeping a concise live `PROGRESS.md` (<50 KB), and run a dedicated documentation reconciliation pass across `AGENTS.md`, `apps/*/README.md`, and `docs/PROJECT-rules-and-descriptions/`.

---

### Medium Priority

#### `MAINT-05` — Unpruned Merged Remote Branches and Zero Git Tags / Releases
- **Evidence:**
  - `origin` has **77** remote branches (excluding `HEAD`); **76 are already merged into `main`** and **0 are unmerged**.
  - GitHub repository setting `delete_branch_on_merge` is `false`.
  - There are **0** Git tags and **0** GitHub Releases despite reaching `0.1.0-preview.1` (`RELEASE-QA-02`).
- **Impact:** Branch listings are cluttered and noisy; milestone baselines (`RELEASE-01A`, `RELEASE-01B`, `RELEASE-QA-02`, `0.1.0-preview.1`) are hard to reference in Git without commit SHAs.
- **Recommendation:** Enable `delete_branch_on_merge` in GitHub settings, prune the 76 merged remote branches (after confirming no external automation references them), and begin tagging milestone checkpoints (e.g., `v0.1.0-preview.1` or `checkpoint/qa-02`).

#### `MAINT-06` — Fragmented Rust Build Topology and Missing Sub-Crate `.gitignore` Files
- **Evidence:**
  - `apps/local-agent/` contains **6 separate non-workspace Cargo projects**, each maintaining its own `Cargo.toml` and `Cargo.lock`:
    1. `apps/local-agent/Cargo.toml` (`notebook-local-agent` v0.0.1)
    2. `apps/local-agent/execution-host/Cargo.toml` (`sigmath-python-execution-host` v0.1.0)
    3. `apps/local-agent/host-manager/Cargo.toml` (`sigmath-host-manager` v0.1.0)
    4. `apps/local-agent/python-exec/Cargo.toml` (`sigmath-python-run` v0.1.0)
    5. `apps/local-agent/runtime-provisioner/Cargo.toml` (`sigmath-runtime-provisioner` v0.1.0)
    6. `apps/local-agent/experiments/post01a/Cargo.toml` (`sigmath-post01a` v0.1.0, standalone `[workspace]`)
  - `execution-host/Cargo.toml` is a shadow manifest compiling `../src/lib.rs` and `../src/main.rs` directly, duplicating dependency pins (`serde`, `serde_json`, `getrandom`, `hyper`, `hyper-util`, `tokio`, `windows-sys`) and requiring manual `unexpected_cfgs` lint overrides.
  - Across `apps/local-agent/`, **25 `#[path = "..."]` directives** include source files across crate boundaries (e.g., `python-exec/src/lib.rs` pulls `../../src/execution_admission.rs`; `python-exec/src/lean_policy.rs` pulls `../../src/subprocess/windows.rs`; `src/notebook_host/execution.rs` pulls `../../execution-host/src/transport.rs`).
  - `apps/local-agent/host-manager/` and `apps/local-agent/runtime-provisioner/` lack `.gitignore` files (unlike `execution-host/`, `python-exec/`, and `experiments/post01a/` which each ignore `/target/`). Running `cargo test` inside either directory without `--target-dir` leaves untracked build artifacts.
- **Impact:** Dependency updates require synchronized edits across 5+ manifests/lockfiles; cross-directory `#[path = ...]` obscures module ownership and causes repeated compilation of identical files under divergent feature flags; IDE/rust-analyzer indexing degrades.
- **Recommendation:** Add `/target/` `.gitignore` entries to `host-manager/` and `runtime-provisioner/` immediately; long-term, plan a Cargo workspace refactor extracting shared crates (e.g., `sigmath-lifecycle-lock`, `sigmath-sha256`, `sigmath-execution-admission`, `sigmath-win-supervisor`) to eliminate `#[path = ...]` and shadow manifests (preserving N01-protected files untouched).

#### `MAINT-07` — Large Monolithic Source, Stylesheet, and Script Files
- **Evidence:** Out of ~140,939 tracked source/doc/config lines, **29 code, test, script, and CSS files exceed 1,000 lines**. Largest non-test implementation hotspots:
  - `apps/web/scripts/live-installer-acceptance.mjs` — **2,132 lines** (92.5 KB)
  - `apps/web/src/application/conflictResolutionEngine.ts` — **2,079 lines** (82.8 KB)
  - `apps/local-agent/runtime-provisioner/src/transaction.rs` — **1,974 lines** (76.1 KB)
  - `apps/web/src/domain/cellReadiness.ts` — **1,958 lines** (70.5 KB)
  - `apps/web/src/ui/styles/notebook.css` — **1,918 lines**
  - `apps/web/src/application/sigmathShell.css` — **1,906 lines**
  - `apps/web/src/domain/dependencyGraph.ts` — **1,885 lines** (68.7 KB)
  - `apps/web/src/storage.ts` — **1,821 lines** (59.9 KB)
  - `apps/web/src/application/useCloudDocumentSync.ts` — **1,693 lines** (59.5 KB)
  - `apps/web/src/application/CloudAccountControls.tsx` — **1,649 lines** (65.5 KB)
  - `apps/web/scripts/live-release-acceptance.mjs` — **1,479 lines**
  - `apps/server/src/lib/cloudSharingRepository.ts` — **1,471 lines**
  - `apps/server/src/app/globals.css` — **1,465 lines**
  - `apps/server/src/lib/syncDocumentEngine.ts` — **1,381 lines**
  - `apps/web/scripts/live-lean-acceptance.mjs` — **1,243 lines**
  - `apps/web/src/ui/NotebookWorkspace.tsx` — **1,200 lines**
  - `apps/web/src/application/pythonExecutionClient.ts` — **1,160 lines**
  - `apps/web/src/application/useLeanExecution.ts` — **1,143 lines**
  - `apps/server/src/lib/cloudDocumentSyncRepository.ts` — **1,136 lines**
  - `apps/local-agent/scripts/stage-windows-release.mjs` — **1,133 lines**
  - `apps/web/src/application/usePythonExecution.ts` — **1,079 lines**
  - `apps/web/src/domain/plotMath.ts` — **1,053 lines**
  - `apps/web/src/application/remoteHydrationEngine.ts` — **1,047 lines**
  - `apps/server/src/lib/docsRegistry.ts` — **1,037 lines**
- **Impact:** Increases cognitive load, review difficulty, and merge-conflict probability—especially in `storage.ts`, `CloudAccountControls.tsx`, `useCloudDocumentSync.ts`, `transaction.rs`, and the 2,132-line installer acceptance script.
- **Recommendation:** Prioritize incremental decomposition of the top >1,500-line files along clear cohesion boundaries during upcoming feature phases (e.g., splitting `CloudAccountControls.tsx` into subcomponents, extracting `storage.ts` store modules, modularizing `docsRegistry.ts` per doc section).

#### `MAINT-08` — Non-Portable Windows-Only Script Tests Failing on Linux
- **Evidence:** Running Node unit tests on Linux (`v22.23.5`) yielded:
  - `apps/local-agent/scripts/release-hygiene.test.mjs`: **4 pass, 1 skipped, 0 fail** (properly guards Windows-only tests).
  - `apps/web/scripts/win32-control-reader.test.mjs`: **2 pass, 1 skipped, 0 fail** (properly guards Windows-only tests).
  - `apps/local-agent/scripts/stage-windows-release.test.mjs`: **5 pass, 6 fail, 1 skipped** (fails on `/tmp/...` failing `Expected absolute Windows drive path` and `Sigmath Windows installer build requires Windows x64`).
  - `apps/web/scripts/live-installer-acceptance.test.mjs`: **6 pass, 5 fail** (fails on `/tmp/...` failing `Refusing non-drive work root` / `Expected absolute local Windows drive path`).
- **Impact:** Cross-platform contributors and Linux CI runners cannot execute `node --test apps/*/scripts/*.test.mjs` cleanly without selective filtering.
- **Recommendation:** Gate Windows-drive-dependent test cases with `{ skip: process.platform !== 'win32' }` (matching `release-hygiene.test.mjs` and `win32-control-reader.test.mjs`) while continuing to run pure logic/lock-key tests on all platforms and full suites on Windows CI.

#### `MAINT-09` — Rust `unsafe` FFI Surface vs. `SAFETY:` Documentation Coverage
- **Evidence:**
  - Across `apps/local-agent/**/*.rs`, there are **211** total `unsafe` occurrences (**191** `unsafe {` blocks or `unsafe fn` declarations), largely for Win32 FFI via `windows-sys` (heaviest files: `src/native_brand.rs` 19, `python-exec/src/tests.rs` 18, `host-manager/src/window.rs` 17, `runtime-provisioner/src/gui.rs` 17, `src/subprocess/windows.rs` 17, `host-manager/src/process.rs` 14, `src/managed_host.rs` 14, `runtime-provisioner/src/fs_safety.rs` 13, `src/subprocess/n01_observer.rs` 11, `src/lifecycle_lock.rs` 10).
  - Only **44** `SAFETY:` invariant comments exist across those files (~23% ratio).
- **Impact:** Auditing Win32 handle ownership, buffer lifetimes, pointer validity, and FFI preconditions during security reviews or refactors is error-prone without explicit safety invariants.
- **Recommendation:** Gradually enforce `#[warn(clippy::undocumented_unsafe_blocks)]` (or require `// SAFETY:` comments on all touched `unsafe` blocks) and encapsulate repeated Win32 handle/RAII patterns into small safe wrappers.

#### `MAINT-10` — Dependency, Toolchain & Advisory Automation Gaps
- **Evidence:**
  - No `.github/dependabot.yml` or Renovate configuration exists.
  - No automated vulnerability scanning (`pnpm audit`, `cargo audit`, `cargo deny`, or CodeQL) runs in CI.
  - No root `package.json` or root `pnpm-workspace.yaml` unifies `apps/web`, `apps/server`, and `tools/ui-lab/template` (each has an independent lockfile).
  - `apps/web/package.json` mixes exact pins with caret ranges (`@radix-ui/*`, `lucide-react`) and has no `"engines"` field, whereas `apps/server/package.json` uses exact pins everywhere and declares `"engines": { "node": ">=20.9.0" }`.
  - `apps/server/package.json` invokes `node --experimental-strip-types scripts/migrate.ts`, coupling migrations to an experimental Node CLI flag.
  - CI pins `pnpm@12.16.1` globally, while `apps/web/README.md` still mentions `pnpm 11.25.0` and `package.json` files omit a `"packageManager"` field.
- **Impact:** Security advisories in npm (`next`, `react`, `pg`, `jose`, `katex`, `vite`) or Cargo (`hyper`, `tokio`, `tar`, `flate2`, `ruzstd`, `wry`) dependencies can go unnoticed, and local developer toolchains can drift from CI.
- **Recommendation:** Add `"packageManager"` / `"engines"` consistently, configure Dependabot (weekly grouped updates) and a scheduled `pnpm audit` + `cargo audit` CI job, and monitor Node type-stripping stabilization for `migrate.ts`.

---

### Low Priority

#### `MAINT-11` — Duplicated Static Brand and Font Assets
- **Evidence:** SHA-256 verification confirmed **15 byte-identical files** duplicated verbatim between `apps/web/public/` and `apps/server/public/`:
  - Brand (5 files): `favicon.ico`, `sigmath-icon-32.png`, `sigmath-icon-48.png`, `sigmath-icon-180.png`, `sigmath-mark.webp` (272.8 KB each).
  - Fonts & licenses (10 files): `ibm-plex-mono`, `inter`, and `newsreader` `.woff2` files, `LICENSE.txt` files, and `README.md`.
- **Impact:** Moderate repo size overhead and risk of brand/font drift if one app is updated without the other.
- **Recommendation:** Add a lightweight parity check script (or shared asset source + copy script) so both apps stay deterministically synchronized without introducing runtime coupling.

#### `MAINT-12` — Retained Spike Binaries, WIP Checkpoints, and Isolated Experiments
- **Evidence:**
  - `apps/local-agent/src/bin/` retains 9 historical `spike-*.rs` binaries (`spike-ipc-probe`, `spike-ipc-worker`, `spike-lean`, `spike-mathlib-import`, `spike-mathlib-proof`, `spike-n01-observer`, `spike-python`, `spike-supervisor`, `spike-worker`).
  - `apps/local-agent/docs/HOST-03A-WIP-CHECKPOINT.md` (interrupted 2026-11-22 WIP note) remains committed alongside the completed `HOST-03A-NATIVE-MANAGER.md`.
  - `apps/local-agent/experiments/post01a/` (60 KB `Cargo.lock` + Wry/Tao spike) is committed on `main` awaiting owner ratification (`POST-01A`).
- **Impact:** Mild navigation clutter and potential confusion over which binaries and docs are production versus historical/experimental.
- **Recommendation:** Classify spike binaries explicitly (keep N01-referenced artifacts untouched, archive/remove obsolete WIP docs like `HOST-03A-WIP-CHECKPOINT.md` once superseded), and record a clear disposition for `experiments/post01a` after owner review.

#### `MAINT-13` — Minor Workflow and Manifest Formatting Drift
- **Evidence:**
  - `.github/workflows/server.yml` line 55 names the step `"Run disposable PostgreSQL integration suite (0001 -> 0003)"`, even though `0004_cloud_document_sync.sql` is present and executed by `test:db`.
  - `apps/web/package.json` is minified onto a single line, making pull-request diffs unreadable.
  - `apps/local-agent/README.md` is **68.4 KB** (898 lines), functioning as an append-only runbook rather than a concise crate overview.
- **Impact:** Minor readability and onboarding friction.
- **Recommendation:** Pretty-print `apps/web/package.json`, update the `server.yml` step label to `0001 -> 0004`, and trim `apps/local-agent/README.md` into an index linking to `apps/local-agent/docs/`.

#### `MAINT-14` — Machine-Specific Local Workstation Paths in Committed Docs & Tests
- **Evidence:** Committed docs and logs (e.g., `docs/LOGS/PROGRESS.md`, `apps/local-agent/docs/RELEASE-QA-02-FULL-INSTALLED-ACCEPTANCE.md`) and test fixtures reference developer-specific drive paths (`F:\smqa01e\...`, `F:\sigmath-r2-final-1126\...`, `B:\sigmath-agent-communication\...`, `B:\sigmath-release-01b-out`).
- **Impact:** Reduces reproducibility for external contributors and leaks workstation layout conventions into public documentation (no secrets detected, only drive/folder names).
- **Recommendation:** Standardize future QA reports to use placeholders (e.g., `<WORK_ROOT>`, `<RELEASE_OUT>`) and parameterize local artifact checks via environment variables.

---

## 4. Verification Evidence (Read-Only Checks Run 2026-12-19)

**Audit Environment:** Ubuntu 24.04 Linux x86_64 · Node `v22.23.5` · pnpm `12.21.0` · `rustc 1.100.0` / `cargo 1.100.0` · Working tree clean (`git status` empty before creating this file).

| Check | Command | Result | Notes |
|---|---|---|---|
| UI Lab baseline guard | `node tools/ui-lab/check.mjs` | **PASS** | Validated `9` exact mappings, `25` baseline files (`tools/ui-lab/baseline.json`). |
| UI Lab unit tests | `node --test tools/ui-lab/*.test.mjs` | **PASS (16/16)** | 0 fail, 0 skipped. |
| N01 trusted-inputs check | `node apps/local-agent/scripts/check-trusted-inputs.mjs` | **PASS (14/14)** | All 14 pinned manifest/fixture SHA-256 digests verified. |
| N01 verifier tests | `node --test apps/local-agent/scripts/check-trusted-inputs.test.mjs` | **PASS (9/9)** | 0 fail, 0 skipped. |
| Release hygiene tests | `node --test apps/local-agent/scripts/release-hygiene.test.mjs` | **PASS (4 pass, 1 skip)** | Windows-only test skipped cleanly on Linux. |
| Win32 control reader tests | `node --test apps/web/scripts/win32-control-reader.test.mjs` | **PASS (2 pass, 1 skip)** | Windows GUI test skipped cleanly on Linux. |
| Release staging tests | `node --test apps/local-agent/scripts/stage-windows-release.test.mjs` | **FAIL on Linux (5 pass, 6 fail, 1 skip)** | Windows drive-path & Windows x64 assertions not skipped on Linux (`MAINT-08`). |
| Installer acceptance tests | `node --test apps/web/scripts/live-installer-acceptance.test.mjs` | **FAIL on Linux (6 pass, 5 fail)** | Windows drive-path assertions not skipped on Linux (`MAINT-08`). |
| Markdown relative link audit | Python link scan across all 60 `.md` files | **PASS (0 broken)** | 1 non-file match (`javascript:alert%281%29` XSS example in `apps/web/README.md`). |
| Static hygiene scan | `rg` across `apps/` and `tools/` | **INFO** | `0` TODO/FIXME/HACK, `0` `@ts-ignore`, `0` `console.*` in app `src/`, `5` inert `eslint-disable`, `25` Rust `#[path = ...]`, `191` `unsafe` blocks/fns vs `44` `SAFETY:` comments. |
| GitHub API remote status | GitHub REST API (`repos`, `pulls`, `issues`, `releases`, `actions/runs`) | **INFO** | `0` open PRs, `0` open issues, `0` releases, `license: null`, `delete_branch_on_merge: false`, latest PR #78 CI (`Frontend integration`, `Cloud server CI`) green (`2026-11-29`). |

### Explicitly Not Run in This Audit
- `pnpm install`, Vitest suites (`apps/web`, `apps/server`), Playwright E2E, Next.js/Vite production builds, and PostgreSQL integration tests were **not** executed locally to keep the checkout completely unmodified and avoid mutating untracked build directories. Remote GitHub Actions evidence from PR #78 (`2026-11-29`) is cited above as historical CI status only.
- Rust compilation/tests (`cargo check` / `cargo test` / `cargo clippy`) and Windows-native installer/GUI/runtime acceptance suites were **not** executed in this Linux audit environment.

---

## 5. Recommended Maintenance Roadmap (Next Checkpoints)

### Phase A — Quick Wins (Zero Runtime Risk)
- [ ] Enable `delete_branch_on_merge` on GitHub and prune the 76 already-merged remote branches (`MAINT-05`).
- [ ] Decide repository license (`OQ-006`) and add root `LICENSE`, `README.md`, `SECURITY.md`, and `CONTRIBUTING.md` (`MAINT-01`).
- [ ] Add `/target/` `.gitignore` files in `apps/local-agent/host-manager/` and `apps/local-agent/runtime-provisioner/` (`MAINT-06`).
- [ ] Pretty-print `apps/web/package.json`, add `"engines"`, and update the `server.yml` Postgres test step label to `0001 -> 0004` (`MAINT-10`, `MAINT-13`).

### Phase B — CI & Tooling Hardening
- [ ] Add `push: branches: [main]` triggers to `frontend.yml` and `server.yml` (`MAINT-02`).
- [ ] Add a `local-agent` CI workflow (Windows runner for `cargo fmt --check`, `cargo clippy`, `cargo test --locked`, plus `check-trusted-inputs` and script tests) (`MAINT-02`).
- [ ] Guard Windows-drive-specific cases in `stage-windows-release.test.mjs` and `live-installer-acceptance.test.mjs` with platform skips so Linux `node --test` passes cleanly (`MAINT-08`).
- [ ] Configure a real linter (ESLint or Biome) in `apps/web` and `apps/server` and run it in CI (`MAINT-03`).
- [ ] Add Dependabot and scheduled `pnpm audit` / `cargo audit` checks (`MAINT-10`).

### Phase C — Documentation Consolidation
- [ ] Archive historical entries from `docs/LOGS/PROGRESS.md` into `docs/LOGS/archive/` and reconcile Sections 1–4 with post-PR #78 reality (`MAINT-04`).
- [ ] Update `AGENTS.md`, `apps/web/README.md`, `apps/server/README.md`, and core spec headers (`PRD`–`IPD`) to reflect current Sigmath Notebook implementation status (`MAINT-04`).
- [ ] Retire superseded WIP docs (`HOST-03A-WIP-CHECKPOINT.md`) and record explicit disposition for `experiments/post01a` and `src/bin/spike-*.rs` (`MAINT-12`).

### Phase D — Structural Refactoring (Post-Preview)
- [ ] Evaluate consolidating `apps/local-agent` into a Cargo workspace with shared internal crates to retire shadow manifests and 25 `#[path = "..."]` inclusions while preserving N01-protected files (`MAINT-06`).
- [ ] Audit `unsafe` blocks across `apps/local-agent` and standardize `// SAFETY:` invariants (`MAINT-09`).
- [ ] Add automated asset-parity verification (or shared source) for the 15 duplicated brand/font files (`MAINT-11`).
- [ ] Incrementally decompose >1,500-line hotspots (`storage.ts`, `CloudAccountControls.tsx`, `conflictResolutionEngine.ts`, `transaction.rs`, `live-installer-acceptance.mjs`) (`MAINT-07`).
