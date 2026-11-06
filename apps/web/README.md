# Notebook Shell V0

Run `pnpm install --frozen-lockfile`, then `pnpm dev` in this directory. Open http://127.0.0.1:5173. Keep that origin and browser profile consistent: IndexedDB data is origin-specific. No account or Rust runtime is required.

`pnpm build`, `pnpm typecheck`, `pnpm lint` (TypeScript static checks), and `pnpm test` verify this slice. `pnpm dev` binds only loopback and fails if port 5173 is occupied.

Create a notebook, add Markdown cells, edit or preview, then explicitly Save notebook. A failed save retains the open draft. Conflicting tab writes are rejected transactionally; copy unsaved text before reopening the saved version. Malformed/future records are hidden and retained. Closing with unsaved changes requests a browser warning; this is not crash recovery.

Storage is IndexedDB schema 1 with stable IDs, ordered cells, timestamps and optimistic revisions. Browser storage is not a backup; clearing site data removes notebooks. No sync, filesystem export, runtime execution or offline asset cache is provided. The localhost server must be running for reload. React Markdown skips raw HTML and filters link protocols; no raw HTML insertion is used.

## Completion QA — 2026-11-06

Verified in the in-app browser: create, rename, two Markdown cells, preview, save, reload/reopen, content/order retained, two-tab conflict rejects stale write while retaining draft. Malicious script markup was omitted and the javascript link was neutralized. Narrow stacked layout was visually inspected at the browser's default narrow viewport. Stable internal IDs are covered by storage unit tests, not directly inspected in browser storage.

Not verified: browser process restart, offline reload/network-disconnected guest use, explicit desktop-width screenshot, browser quota failure and reliable unsaved-navigation dialog handling. The dialog automation timed out and subsequently navigated; this is not a passing warning test.

Manual completion checklist (use disposable notebooks):
1. Run `pnpm dev`; open http://127.0.0.1:5173 in a normal browser profile. Create `Owner smoke`, add two cells with distinct headings, save, reload and reopen. Confirm source and order. Close and restart the browser and repeat.
2. Edit without saving, click New notebook, choose Cancel. Confirm draft remains. Reload and cancel the browser's unsaved warning. Do not assume crash recovery.
3. Open the saved notebook in two tabs. Save an edit in A, then try saving B. Confirm conflict feedback and B's retained draft. Copy B's text before reopening A's saved revision.
4. Preview `<script>alert(1)</script>` and `[unsafe](javascript:alert%281%29)`; confirm no execution. Delete a disposable cell, save/reload, confirm remaining order.
5. Tab through all controls at desktop width and 390px width; verify visible focus, labels, scrolling and no clipped actions. Test with cloud/network disconnected while localhost is available; separately test server-stopped reload (not supported as offline asset caching).

Installation recovery verified with `pnpm install --frozen-lockfile --offline --ignore-scripts` against the existing dependency store (pnpm 11.25.0). This is not a clean-machine installation test. Earlier install reported esbuild's ignored build script; the installed platform binary successfully built the app without granting script permissions. No global security settings changed. `lint` is TypeScript validation, not ESLint.
