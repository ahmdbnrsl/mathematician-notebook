# Notebook Shell V0

Run `pnpm install --frozen-lockfile`, then `pnpm dev` in this directory. Open http://127.0.0.1:5173. Keep that origin and browser profile consistent: IndexedDB data is origin-specific. No account or Rust runtime is required.

`pnpm build`, `pnpm typecheck`, `pnpm lint` (TypeScript static checks), and `pnpm test` verify this slice. `pnpm dev` binds only loopback and fails if port 5173 is occupied.

Create a notebook, add Markdown cells, edit or preview, then explicitly Save notebook. A failed save retains the open draft. Conflicting tab writes are rejected transactionally; copy unsaved text before reopening the saved version. Malformed/future records are hidden and retained. Closing with unsaved changes requests a browser warning; this is not crash recovery.

Storage is IndexedDB schema 1 with stable IDs, ordered cells, timestamps and optimistic revisions. Browser storage is not a backup; clearing site data removes notebooks. No sync, filesystem export, runtime execution or offline asset cache is provided. The localhost server must be running for reload. React Markdown skips raw HTML and filters link protocols; no raw HTML insertion is used.

## Historical completion QA — 2026-11-06

Verified in the in-app browser: create, rename, two Markdown cells, preview, save, reload/reopen, content/order retained, two-tab conflict rejects stale write while retaining draft. Malicious script markup was omitted and the javascript link was neutralized. Narrow stacked layout was visually inspected at the browser's default narrow viewport. Stable internal IDs are covered by storage unit tests, not directly inspected in browser storage.

Not verified: browser process restart, offline reload/network-disconnected guest use, explicit desktop-width screenshot, browser quota failure and reliable unsaved-navigation dialog handling. The dialog automation timed out and subsequently navigated; this is not a passing warning test.

Manual completion checklist (use disposable notebooks):
1. Run `pnpm dev`; open http://127.0.0.1:5173 in a normal browser profile. Create `Owner smoke`, add two cells with distinct headings, save, reload and reopen. Confirm source and order. Close and restart the browser and repeat.
2. Edit without saving, click New notebook, choose Cancel. Confirm draft remains. Reload and cancel the browser's unsaved warning. Do not assume crash recovery.
3. Open the saved notebook in two tabs. Save an edit in A, then try saving B. Confirm conflict feedback and B's retained draft. Copy B's text before reopening A's saved revision.
4. Preview `<script>alert(1)</script>` and `[unsafe](javascript:alert%281%29)`; confirm no execution. Delete a disposable cell, save/reload, confirm remaining order.
5. Tab through all controls at desktop width and 390px width; verify visible focus, labels, scrolling and no clipped actions. Test with cloud/network disconnected while localhost is available; separately test server-stopped reload (not supported as offline asset caching).

Installation recovery verified with `pnpm install --frozen-lockfile --offline --ignore-scripts` against the existing dependency store (pnpm 11.25.0). This is not a clean-machine installation test. Earlier install reported esbuild's ignored build script; the installed platform binary successfully built the app without granting script permissions. No global security settings changed. `lint` is TypeScript validation, not ESLint.

## Design System V2 and Chromium QA — 2026-11-11

White/zinc surfaces and mature teal accents support light and dark themes. The toggle persists locally; without a valid explicit choice the UI follows the system preference, including live changes. An inline bootstrap applies the theme before React renders. Storage failure falls back to system preference and a failed preference write displays a notice.

Newsreader supplies notebook titles, preview prose/headings and empty headings; Inter supplies controls/navigation; IBM Plex Mono supplies source and code. Six bundled Latin WOFF2 files total 133,520 bytes. Fontsource packages are pinned to 5.3.0, with full SIL OFL 1.1 notices and sources in [public/fonts/README.md](public/fonts/README.md). No font CDN is required. Non-Latin/math glyphs may use local fallback fonts; this is not mathematical typesetting or a complete offline app cache.

From the repository root:

```powershell
pnpm --dir apps/web typecheck
pnpm --dir apps/web test
pnpm --dir apps/web build
pnpm --dir apps/web test:e2e
git diff --check
```

`playwright.config.ts` uses the installed Playwright 1.65.0 Chromium channel, one worker, no retries, fresh contexts and no persistent owner profile. `test` runs only Vitest source tests; `typecheck` also checks the E2E/config TypeScript. Chromium must already be installed; this command does not download it. The owner's local Chromium installation was reused. A sandbox without access to that installation needs an authorized host run, not browser security overrides.

Inspect existing listeners before choosing the test port:

```powershell
Get-NetTCPConnection -State Listen | Where-Object LocalPort -in 5173,5174 |
  Select-Object LocalAddress,LocalPort,OwningProcess
```

Confirm any existing listener is this workspace's Vite server. Default is `http://127.0.0.1:5173`. If the authorized Vite instance is on 5174, set `$env:PW_PORT='5174'` before `pnpm --dir apps/web test:e2e`; remove this process-local override afterward with `Remove-Item Env:PW_PORT`. Only those ports are accepted. The runner reuses a server on the selected port, or starts Vite with explicit loopback binding and strict port selection; it does not kill unrelated listeners. No server was active in this run, so Playwright started and managed 5173.

Final evidence: **14 E2E passed, 0 failed**, eight unit tests passed, typecheck and production build passed. E2E covers both system themes, live changes, toggle/reload persistence, exact colors, six loaded font faces with external HTTP requests blocked, create/rename/edit/preview/save/reopen, stable DOM cell IDs/order, insertion/deletion, safe Markdown, cancelled unsaved navigation, stale-write draft retention, sidebar and keyboard focus. Both themes at 390/768/1024/1440px assert no page overflow and internal code scrolling.

The eight layout cases each retain `empty.png`, `mixed.png`, and `collapsed.png` under ignored `test-results/notebook-<theme>-editorial-layout-at-<width>px/`. Screenshots and font-readiness evidence are attached to ignored `playwright-report/index.html`. Open it with `pnpm --dir apps/web exec playwright show-report`; results are replaced on the next run. Screenshots were visually reviewed, not approved as pixel-regression baselines.

Remaining checks: Firefox/WebKit, full keyboard/screen-reader/contrast certification, browser process restart, browser-level beforeunload cancellation, quota/crash recovery, complete disconnected reload. External-request-blocked font/guest smoke does not establish server-stopped offline loading. No runtime or storage-schema changes.

## UI Lab ownership (2026-11-12)

`main.tsx` now composes the application controller with `ui/NotebookWorkspace.tsx` through readonly `contracts/notebook-view.ts` data/events. `application/` owns persistence/revision behavior, theme effects, unsaved changes and `SafeMarkdown`; CSS is under `ui/styles/`. Storage/schema and theme helpers are unchanged. AI Studio edits approved presentation in a separately generated UI Lab and owns visual QA. Codex retains application/security/runtime ownership. The lab uses the same view with disposable fixtures and exports no notebook data.

See [UI Lab owner guide](../../tools/ui-lab/README.md) for bootstrap, exact file mappings, independent preview, safe PR integration and controlled refresh. LOG-052 records current regression evidence. Remote GitHub/AI Studio setup is still owner-run and unverified; no Notebook Backup or portal implementation is included.

## Mathematical Typesetting V0

The trusted SafeMarkdown renderer supports `$...$` inline and `$$` display blocks through remark-math 6.0.0, rehype-katex 7.0.1 and KaTeX 0.19.1. Fractions, sums, integrals, limits, matrices, Greek letters and KaTeX-supported environments are typesetting only, never proof verification. Source stays Markdown in IndexedDB.

Raw HTML stays disabled and React Markdown URL filtering remains active. Markdown images render alt-text placeholders to prevent automatic remote loads. KaTeX uses trust:false, maxExpand:200, maxSize:20 and strict:error; the plugin catches parse failures and produces escaped readable source/error feedback. No shared macro dictionary is supplied. Code fences (including math fences) stay literal. Unmatched delimiters stay text; escape currency as `\$5 and \$10` because paired unescaped dollars can denote math. These bounds do not constitute a hard CPU/memory sandbox for arbitrarily large documents.

The standard KaTeX stylesheet is imported only by the application renderer. Vite bundles its fonts locally, retaining upstream WOFF2/WOFF/TTF fallbacks; no extra copied font tree or CDN. Existing editorial fonts are untouched. Offline assets still require the local server: no service-worker caching is added. The larger math bundle currently triggers Vite's 500 kB warning.

AI Studio integration: no view, theme, shared props, UI Lab harness or baseline changed. Preview can temporarily lack math. Any equation overflow/layout refinements belong to UI-003; a later lab math harness update requires separate review. Functional tests are not subjective visual approval.


## Browser backup and restore (2026-11-14)

BACKUP-UI-01 adds Backup and restore controls at the application composition layer. Export downloads saved Markdown notebooks only; restore validates, previews and explicitly confirms atomic new copies while preserving open drafts. See [backup workflow and recovery](BACKUP.md). LOG-060 records 32 unit and 19 Chromium tests, typecheck/build and unchanged UI Lab baseline checks. UI-006 presentation and shared view contracts remain intact; subjective visual refinement is deferred.

## HOST-01B application connection controls

The owner-approved Windows prototype serves this built application at `http://127.0.0.1:5173` through the Rust host. Follow [host build, pairing and data-preservation instructions](../local-agent/README.md#host-01b--approved-windows-notebook-host). Vite remains a development server: opening the connection dialog never pairs automatically, and its unsupported routes cannot establish Connected.

`application/agentClient.ts` owns the bounded protocol and credentials in closure memory, separate from notebook/controller/storage state. `AgentConnectionControls` composes an accessible native dialog beside BackupControls. UI-007A at UI Lab commit `d843326` supplies the interaction reference: full public code, native approval, 60-second pairing, ten-minute absolute session, Close versus Cancel, and truthful unconfirmed revocation. Moving its trigger into the synchronized notebook header remains deferred; no presentation contracts or mapped styles changed. Application-only dialog CSS uses the existing tokens and fonts.

The strict decoder rejects duplicate/unknown/missing fields, malformed UTF-8, incorrect versions/IDs, oversized output and late stale responses. Connected requires authenticated status, never just pairing. Disconnect clears the indication immediately; only an exact 204 confirms revocation. Memory-only credentials are cleared on navigation and are never written to notebook records, browser storage, logs or URLs.

`vite.config.ts` disables asset inlining so small KaTeX fonts remain same-origin files under the approved CSP. It does not relax font/script policies or change the renderer. Typecheck includes both Playwright configurations and this build config.

Run `pnpm --dir apps/web exec playwright test --config playwright.agent.config.ts` after packaging and building the `notebook-host` feature. This separate Windows suite uses the actual Rust host and native console, disables secret-bearing trace/video/screenshot artifacts, tests pairing/restart/hostile-origin/collision and real Vite-to-Rust IndexedDB continuity plus cross-origin copy restore. The existing Vite suite excludes `agent.spec.ts`. See LOG-063 for observed results; UI Lab simulation alone is not connection evidence. No mathematical execution, cloud authentication, SQLite migration or server-stopped offline reload is provided.

## UX-008 numbered default titles (2026-11-16)

New notebook chooses the lowest unused exact `Untitled notebook N` title, starting at 1. Deletion frees a number; committed imports reserve matching numbers. Existing unnumbered, custom, duplicate, whitespace and zero-padded titles are preserved. Allocation and insert happen in one IndexedDB readwrite transaction, including titles on unsupported records, so stale library views and concurrent tabs cannot allocate the same currently free title. A synchronous controller guard prevents overlapping New requests in one tab.

This is creation-time collision avoidance, not a unique-title constraint: explicit renaming, ordinary saves and copy imports still allow duplicates. A failed creation retains its provisional draft; later explicit Save preserves that title, even if another tab has since taken it. No existing record, database version, storage key or backup format is migrated. There is no notebook-deletion UI in this slice; deletion-gap tests remove only isolated test records.

LOG-064 records 66 unit tests and 24 Chromium E2E tests, typecheck/build and UI Lab boundary checks. Naming coverage includes rapid and cross-tab creation, stale lists, imports, reload, failed-write recovery and exact preservation of existing records/exports. The owner-reported November 15 first Disconnect discrepancy remains unresolved; this task makes no HOST-01B protocol change.
