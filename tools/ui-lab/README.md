# UI Lab collaboration V1 — owner setup and integration

Local preparation is implemented. Remote repository connection, GitHub App installation, workflow execution, AI Studio import/push/pull, required checks and owner merge are **not verified**. Nothing here initializes the delivered lab's Git repository, commits, pushes, creates credentials or merges automatically. See LOG-052 for actual checks.

## Ownership and boundaries

`mathematician-notebook` remains authoritative. `mathematician-notebook-ui-lab` is a separate visual development repository; it is not another shipped frontend. AI Studio may push to **lab main only** and owns visual QA. Codex owns application/storage/contracts/security/runtime/integration. This is a development workflow, not notebook-user collaboration.

The product entrypoint composes `application/useNotebookController.tsx` and `ui/NotebookWorkspace.tsx` using `contracts/notebook-view.ts`. The controller retains IndexedDB/revision behavior, theme persistence, unsaved-change handling, stable identities and safe Markdown rendering. The view receives readonly data and event callbacks. `application/SafeMarkdown.tsx` supplies the trusted Markdown renderer. The lab imports the actual same view with in-memory fixtures; its banner explicitly disclaims persistence/execution. No application controller or storage implementation is exported.

The nine exact mappings in [sync-manifest.json](sync-manifest.json) are one TSX view, two CSS files and six WOFF2 fonts. Only these can change product files. Every other exported file must match the trusted baseline, except `AI-STUDIO-PROGRESS.md`, which is explicitly lab-only and reported, never imported. Dependency/configuration/contract changes, added files and deletions require a separate reviewed refresh. There is no wildcard copy.

TypeScript and path allowlisting are **not** a sandbox for malicious React/CSS. Review imported code and assets, especially imports, network/storage calls, HTML rendering and event behavior. CI runs unprivileged, not with production or cross-repository write secrets. WOFF2 header/length validation is not a complete font-security audit.

## Bootstrap and local verification

Use Node 22.14.0 and pnpm 12.16.1 (already available on the verified Windows host). Git Bash from the product root:

```bash
cd /b/mathematician-notebook
node tools/ui-lab/check.mjs
node --test tools/ui-lab/*.test.mjs
node tools/ui-lab/bootstrap.mjs --output ../mathematician-notebook-ui-lab --dry-run
node tools/ui-lab/bootstrap.mjs --output ../mathematician-notebook-ui-lab
cd ../mathematician-notebook-ui-lab
pnpm install --frozen-lockfile --ignore-scripts
pnpm typecheck
pnpm build
pnpm dev
```

The delivered sibling already exists at `B:\mathematician-notebook-ui-lab`; **skip both bootstrap commands for it**. Re-running bootstrap against an existing directory rejects without overwrite. To test reproduction, choose another new sibling directory, never delete an existing lab. Every output file is listed with size and SHA-256. No `.env` is needed. No `.git`, caches or backend code is copied. `node_modules` and `dist` created by verification are ignored, not bootstrap content.

Preview is loopback-only at `http://127.0.0.1:5174`; identify any conflicting listener instead of killing unrelated services. Optional functional smoke from product root while that server is running: `node tools/ui-lab/preview-smoke.mjs`. It uses the product's existing development-only Playwright/Chromium, fresh contexts and no owner browser profile. AI Studio/owner conducts subjective visual QA at 390/768/1024/1440px, both themes, and records it under UI-NNN in the lab journal.

Baseline hashes normalize UTF-8 CRLF to LF; WOFF2 bytes are exact. `.gitattributes` preserves LF in Git. `baseline.json` identifies exported file hashes; its `productCommit` records the base checkout when prepared (initially `cae98c4`), **not a claim that uncommitted preparation already exists in that commit**. The aggregate baseline hash identifies the exact prepared snapshot. Actual imported source uses the full committed UI Lab SHA. After reviewing/committing this preparation, the owner may export this exact baseline; no invented product commit is required.

## Complete generated source tree (26 files)

```text
mathematician-notebook-ui-lab/
├── .gitattributes
├── .gitignore
├── .ui-lab-origin.json
├── AI-STUDIO-PROGRESS.md
├── README.md
├── UI-RULES.md
├── index.html
├── package.json
├── pnpm-lock.yaml
├── sync-manifest.json
├── tsconfig.json
├── src/
│   ├── main.tsx                       # protected simulation harness
│   ├── contracts/notebook-view.ts      # protected shared props
│   └── ui/
│       ├── NotebookWorkspace.tsx
│       └── styles/
│           ├── fonts.css
│           └── notebook.css
└── public/fonts/
    ├── README.md
    ├── ibm-plex-mono-LICENSE.txt
    ├── ibm-plex-mono-latin-400-normal.woff2
    ├── inter-LICENSE.txt
    ├── inter-latin-400-normal.woff2
    ├── inter-latin-600-normal.woff2
    ├── newsreader-LICENSE.txt
    ├── newsreader-latin-400-italic.woff2
    ├── newsreader-latin-400-normal.woff2
    └── newsreader-latin-600-normal.woff2
```

Product tooling: `bootstrap.mjs`, `lib.mjs`, `sync.mjs`, `remote.mjs`, `check.mjs`, `tools.test.mjs`, `remote.test.mjs`, `preview-smoke.mjs`, `sync-manifest.json`, `baseline.json`, this README, and `template/` (the ten root/harness files copied at bootstrap). `sync-state.json` is created only by an applied import; none is fabricated during setup. Two workflows live under product `.github/workflows/`.

## Owner: create private repository and first push

First review and commit/publish the product preparation through your normal product review process; the workflow must exist on product main before dispatch. No such publication was performed by Codex.

In GitHub create an **empty private** repository named `mathematician-notebook-ui-lab` under your chosen owner. Do not initialize README/license/gitignore remotely. Replace `YOUR_UI_LAB_OWNER` below; never put a token into the URL. Run these commands yourself in Windows Git Bash:

```bash
cd /b/mathematician-notebook-ui-lab
git init -b main
git status --short
git add .gitattributes .gitignore .ui-lab-origin.json AI-STUDIO-PROGRESS.md README.md UI-RULES.md index.html package.json pnpm-lock.yaml sync-manifest.json tsconfig.json src public
git diff --cached --stat
git diff --cached --check
# Review the staged file list and content before the following commands.
git commit -m "chore(ui-lab): bootstrap notebook presentation workspace"
git remote add origin https://github.com/YOUR_UI_LAB_OWNER/mathematician-notebook-ui-lab.git
git remote -v
git push -u origin main
```

Use the owner's normal Git credential manager or SSH setup. This task does not create or change credentials. The bootstrap did not initialize Git in the delivered sibling. Unit tests initialize only disposable Git fixtures inside ignored test directories, removed after testing.

## Owner: connect Google AI Studio

In AI Studio Build, use **Import from GitHub** from the start-page Add files control, authorize only the UI Lab repository, and select its main branch. Read `UI-RULES.md` before asking for edits. Verify it preserves React/Vite, the protected harness/props, local fonts and exact source layout. Do not accept an automatic framework migration, package/config changes or server/API additions.

Use the GitHub controls in project Settings to pull before work and push reviewed UI changes to lab main. Confirm the commit appears on GitHub and that a subsequent pull in the local lab brings in that exact commit. Test this with a small approved presentation change plus a UI-001 evidence entry; a journal-only change intentionally creates no product PR. AI Studio account/repository access must be checked by the owner; no successful connection is claimed here. Official workflow reference: [AI Studio Build and GitHub import/push/pull](https://ai.google.dev/gemini-api/docs/aistudio-build-mode).

## Owner: configure manual remote sync

1. Create a GitHub App and install it only on the product and UI Lab repositories. App repository permissions: **Contents read/write**, **Pull requests read/write**, implicit Metadata read. No Actions/workflows/admin permission, no branch-protection bypass. The workflow mints a **source-only Contents read** token, then (only for apply) a **product-only Contents write + Pull requests write** token. AI Studio gets no product-repository write credential.
2. In product GitHub Actions set Variables: `UI_LAB_OWNER`, `UI_LAB_NAME=mathematician-notebook-ui-lab`, `UI_LAB_BRANCH=main`, `UI_SYNC_APP_ID`, `UI_SYNC_ENABLED=true` only when ready. Undefined/false enable flag means the job is skipped. Create environment **ui-lab-sync**, restrict it to main and add required owner reviewers where your GitHub plan supports them. Put the App PEM in its Secret **UI_SYNC_APP_PRIVATE_KEY**, never in code, `.env`, URLs or logs. This environment/configuration has not been created automatically.
3. Permit the pinned checkout/setup-node/create-github-app-token actions under repository/organization policy. Permit PR creation with the scoped App. Protect product main: require PR review, the **Frontend integration / frontend** check, and no direct AI Studio/App bypass. Review privileged workflow changes separately. If check naming differs in the first real run, choose its exact displayed job name. Required check availability is verified remotely, not assumed.
4. Run **UI Lab manual sync** from product main with **apply=false**. Read the full source SHA, exact modifications, hashes, baseline and lab-only changes. The source must be clean/committed; symlinks, executables, submodules, additions/deletions, protected edits, wrong baseline or product conflicts fail before publishing.
5. Dispatch again with **apply=true** after review. It revalidates current source and product main; it does not silently pin a stale dry-run. Inspect any changed SHA. Trusted product code creates only validated blobs plus provenance on `codex/ui-lab-sync`, then creates/updates one PR. No lab package scripts/builds run with either App token. No push to main or auto-merge exists.
6. Review the PR, UI-NNN visual QA evidence, source SHA and **actual** secret-free frontend CI. Only the owner merges. Branch updates are fast-forward only. An identical pending import reuses its PR; a different pending/diverged branch stops rather than overwriting work. Merge it first, or explicitly close/retire it after review. Squash/rebase merges may leave the integration branch non-ancestral: delete the reviewed merged branch in GitHub before the next sync. No automatic force update.

The App token is deliberate: default `GITHUB_TOKEN` is not cross-repository private access. GitHub applies special workflow-trigger rules to automation: current docs describe approval-required runs for PR events generated using `GITHUB_TOKEN`. Do not equate PR creation with passing CI. App-generated PRs use the normal configured checks; confirm the actual run and organization policy. References: [GitHub token behavior](https://docs.github.com/en/actions/concepts/security/github_token), [workflow events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows), [Git refs API](https://docs.github.com/en/rest/git/refs).

`frontend.yml` runs PR checks without App secrets/environment: manifest/provenance checks, sync tests, frozen dependency install with scripts disabled, TypeScript, Vitest, build and Chromium E2E. It never runs a runtime experiment or `pull_request_target`. CI installs its pinned package manager/browser on the ephemeral runner; local setup reused installed tools. YAML/actions are prepared locally; no GitHub workflow has run for this task.

## Local dry-run and integration simulation

After the owner initializes the lab and pulls its reviewed commits:

```bash
cd /b/mathematician-notebook-ui-lab
git switch main
git pull --ff-only
git status --short
cd /b/mathematician-notebook
node tools/ui-lab/sync.mjs --source ../mathematician-notebook-ui-lab --dry-run
node --test tools/ui-lab/*.test.mjs
```

The tests simulate allowlisted integration, unchanged reruns, product conflicts, protected/unexpected/deleted/missing files, traversal/junctions, malformed fonts, dirty Git source, missing credentials and mocked PR API behavior. They do not contact GitHub. For an owner-run real local apply, use a separate clean integration checkout after this preparation is committed (replace the product URL below):

```bash
cd /b
git clone https://github.com/YOUR_PRODUCT_OWNER/mathematician-notebook.git mathematician-notebook-ui-review
cd mathematician-notebook-ui-review
git switch -c codex/ui-lab-review
node tools/ui-lab/sync.mjs --source ../mathematician-notebook-ui-lab --dry-run
node tools/ui-lab/sync.mjs --source ../mathematician-notebook-ui-lab --apply
git diff --stat
git diff --check
```

The local apply performs no commit/push. Review and run the same frontend checks as CI. A 4 MiB per-file / 16 MiB total source bound limits this small bundle, not arbitrary Git repository clone costs. Source changes are read from committed Git blobs; SHA-1 Git identity is traceability, not an independent author signature. Local same-user filesystem replacement races are not a sandbox boundary.

Apply validates all files first and uses per-file atomic replacements; it is **not** a whole-tree transaction. An interruption leaves `tools/ui-lab/sync-pending.json` and potentially `*.ui-lab-tmp`, and a subsequent apply rejects. Inspect that exact journal against Git/provenance, retain unrelated changes, and restore/reconcile only the reviewed imported paths in the disposable integration checkout. Remove the journal/temp files only after recovery. Do not run blanket reset/clean or delete owner data.

## Controlled reverse refresh

No automated reverse mirror or sync loop exists. If product UI/props changes, stop UI editing/sync until Codex reconciles the desired presentation and contract. A mismatch cannot be force-imported.

On a product review branch, review exact mapping changes and protected harness/contract updates. If `sync-state.json` exists, preserve its old contents/source SHA in reviewed Git history or a dated provenance archive and explicitly retire that state in the same reviewed change; baseline refresh refuses to silently reset it. Then:

```bash
node tools/ui-lab/bootstrap.mjs --refresh-baseline
node tools/ui-lab/check.mjs
node tools/ui-lab/bootstrap.mjs --output ../mathematician-notebook-ui-lab-refresh --dry-run
node tools/ui-lab/bootstrap.mjs --output ../mathematician-notebook-ui-lab-refresh
```

Use a new output directory. Review the refresh bundle against the existing lab on a **lab refresh branch**; reconcile ongoing UI work, preserve its UI-NNN journal, and propose only the enumerated presentation/contract/baseline changes. Do not recursively overwrite the lab or copy product application/backend files. Commit the agreed product baseline and lab `.ui-lab-origin.json` update as coordinated reviewed changes; incompatible old lab commits reject. Verify both builds and product behavior, merge the lab refresh through owner review, then AI Studio pulls. New dependencies/assets or deletions require this deliberate process. Existing exact mappings are intentionally the limit of automated V1 sync.

## Clean preview harness refresh (Task A)

Default `/` now starts with the shared application header. A small footer discloses that edits/saves are temporary. `/?dev=1` enables the scenario toolbar and Reset fixture; all seven scenarios remain. No production view/stylesheet/contract changed.

This branch updates only the protected template `src/main.tsx` baseline hash. Prior baseline and accepted sync state are archived in `history/pre-clean-preview.json`; current sync-state retains its accepted UI source SHA and file hashes, with the new baseline ID. Bootstrap now accepts the exact last-imported presentation hashes when provenance matches, rather than requiring presentation to revert to its pre-import version. All other protected files retain their baseline checks. The allowlist and workflows are unchanged.

Owner-controlled reverse refresh: first review/merge this product branch. On a separate UI Lab review branch based on current lab main, preserve UI-003 files and UI-NNN journal. Update ONLY `src/main.tsx` from this template and `.ui-lab-origin.json` from a newly generated disposable export. Do not copy `src/ui`, fonts, package files or the journal. Review a two-file diff; confirm UI-003 hashes are unchanged, run lab typecheck/build and both preview modes, then review/merge the lab branch and have AI Studio pull. Coordinate this window: the old lab origin will intentionally fail product sync until updated. A conflicting local harness edit needs manual reconciliation, never force overwrite. Do not reset baseline or discard sync-state. No live lab update was performed here.

## UI-008A optional application actions (2026-11-16)

Contract v1 now permits `applicationActions?: ReactNode`. It is an opaque application-owned element slot, not agent credentials, network state or backup authority. Existing callers omit it; this task neither supplies nor renders it. No template change is needed until UI-008B preview composition.

Local compatibility preparation changes only the protected contract hash and dependent sync-state baseline ID. `history/pre-ui008a.json` retains the prior baseline and accepted provenance; source commit and all presentation hashes stay unchanged. Old Lab origins intentionally fail closed until coordinated refresh.

After owner review, prepare a new disposable bootstrap export (dry-run first). On a separate Lab refresh branch, reconcile current Lab main and preserve all presentation work and AI-STUDIO-PROGRESS.md. Update only `src/contracts/notebook-view.ts` and `.ui-lab-origin.json` from the reviewed export; never overwrite the repository. Verify Lab typecheck/build and review/merge the coordinated refresh before AI Studio pulls. Do not rerun the obsolete pinned UI-005 refresh script.

**UI-008B (AI Studio):** after that refresh, destructure/render the optional slot once inside `.appbar-actions`, before theme controls, with no application imports or imperative DOM movement. Preserve the omitted-slot layout; own responsive styling and keyboard/visual checks. Any simulated preview controls belong to a separately reviewed Codex template update, not an AI Studio edit of protected Lab main.tsx. Return the presentation change through the existing exact-path sync PR workflow.

**UI-008C (Codex):** after reviewed presentation integration, compose existing AgentConnectionControls and BackupControls into the slot in application main.tsx and remove their old sibling instances. Keep component identity stable across notebook changes, loading and empty states. Verify one trigger each, focus/dialog behavior, no automatic pairing, memory-only credentials, authenticated status, Close/Cancel/revocation semantics, backup/draft continuity and actual Rust-host regressions. No Rust protocol change is implied. Neither B nor C was executed by A.
