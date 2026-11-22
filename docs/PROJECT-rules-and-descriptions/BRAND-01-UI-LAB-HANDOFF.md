# BRAND-01-UI-LAB — Protected Main Appbar Handoff (`Sigmath Notebook`)

**Status:** **COMPLETED in `NEXT-043` (2026-11-22)** under explicit owner authorization for direct product-repository presentation editing while AI Studio is temporarily paused. Prior UI Lab sync provenance was archived verbatim in [`UI-LAB-PROVENANCE-ARCHIVE.md`](UI-LAB-PROVENANCE-ARCHIVE.md), active `tools/ui-lab/sync-state.json` was retired, and `tools/ui-lab/baseline.json` was refreshed via the supported `node tools/ui-lab/bootstrap.mjs --refresh-baseline` command (`node tools/ui-lab/check.mjs` + `16/16` UI Lab tests passing).
**Completed presentation updates (`NEXT-043`):**
- `apps/web/src/ui/NotebookWorkspace.tsx`: standalone appbar updated from `Research Notebook` to exact `/brand/sigmath-mark.webp` (`1227×966` aspect-preserving) + **Sigmath Notebook**; added optional `embedded?: boolean` mode so the product mounts `NotebookWorkspace` cleanly inside the new global `SigmathShell` navbar (`[Sidebar toggle] [Sigmath logo] Sigmath Notebook / [Active notebook ▼]`) without duplicating topbars or sidebars.
- `apps/web/src/ui/styles/notebook.css`: scoped previously global `aside`, `nav`, and `main` rules to `.workspace` and added `.brand-mark-img` / `.workspace.is-embedded`.
- `apps/web/src/contracts/notebook-view.ts`: added optional `embedded?: boolean` (backward-compatible with UI Lab template harness `tools/ui-lab/template/src/main.tsx`).
**Remaining reconciliation:** External `ahmdbnrsl/mathematician-notebook-ui-lab` still reflects the superseded `7a256a09...` baseline and must be reconciled/re-bootstrapped against the refreshed `baseline.json` before accepting any future UI Lab import (see `UI-LAB-PROVENANCE-ARCHIVE.md`).
**Application-owned surfaces ALREADY updated in `NEXT-042`:**
- Browser `<title>` (`Sigmath Notebook`), favicons (`/brand/favicon.ico`, `32px`, `48px`), and Apple touch icon (`180px`) in `apps/web/index.html`.
- Reusable `SigmathBrandMark` primitive (`/brand/sigmath-mark.webp`, natural `1227×966`, transparent WebP) in `apps/web/src/components/ui/primitives.tsx` and Cloud Account dialog header in `apps/web/src/application/CloudAccountControls.tsx`.
- Cloud server public shell title (`Sigmath Notebook — Cloud Account`) and header mark (`/brand/sigmath-mark.webp`) in `apps/server/src/app/layout.tsx` and `apps/server/src/app/page.tsx`.

---

## Requested Controlled UI Lab Change

Inside the primary appbar header of `NotebookWorkspace.tsx` (currently rendering text `Research Notebook`):

1. **Replace visible appbar product text** `Research Notebook` with exact text:
   `Sigmath Notebook`
2. **Place the exact owner-supplied brand mark beside it:**
   - Asset URL: `/brand/sigmath-mark.webp` (already present in `apps/web/public/brand/sigmath-mark.webp`; natural dimensions `1227×966`, aspect ratio `1.2702:1`, transparent background, warm matte brown/cream sigma + open notebook with three curved lines).
   - Render with `alt=""` and `aria-hidden="true"` (adjacent visible `Sigmath Notebook` text provides the accessible name without duplication), `width={28}` `height={22}` (or proportional height `20–24px`), `object-fit: contain`, `decoding="async"`.
   - Do **not** redraw, recolor, crop, stretch, or replace the supplied artwork.
3. **Preserve layout, controls, and responsive behavior:**
   - Keep sidebar toggle button positioning and all topbar actions (`Local Agent`, `Backup`, `Inspector`, `Account`, theme toggle, `Save notebook`) unchanged.
   - Verify clean single-line alignment and zero horizontal overflow at `390px`, `768px`, and `1440px` in both light and dark themes.
   - Maintain clear legibility against both `--header-surface` light (`#f8f7f5`) and dark (`#19191b`) backgrounds.
4. **Strict non-changes:**
   - Zero changes to `apps/web/src/contracts/notebook-view.ts`, storage keys (`research-notebook-theme`, `research-notebooks` IndexedDB), backup formats, or application state logic.
   - No unrelated visual redesign.

## Verification Before Accepting UI Lab Import

- `node tools/ui-lab/check.mjs` and `node --test tools/ui-lab/*.test.mjs` pass after controlled import.
- Existing `apps/web/e2e/topbar.spec.ts` and `apps/web/e2e/notebook.spec.ts` pass at `390px`, `768px`, `1024px`, and `1440px` in both light and dark themes.

## Desktop Packaging Note (GPT-6.2 Astra Scope — Deferred)

Future Windows desktop launcher title, taskbar/executable `.ico`, and installer branding under `apps/local-agent` / `apps/desktop` are exclusively owned by **GPT-6.2 Astra** and deferred to a separate native desktop milestone. The supplied `apps/web/public/brand/favicon.ico` and `sigmath-icon-{32,48,180,192,512}.png` assets serve as the canonical visual reference.
