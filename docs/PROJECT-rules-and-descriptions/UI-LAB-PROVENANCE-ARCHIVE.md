# UI Lab Provenance Archive — Transition to Direct Product Presentation Ownership (`NEXT-043`)

**Date:** 2026-11-22
**Milestone:** `NEXT-043` (Sigmath Notebook Application Shell, Research Home, Notebook Picker & Contextual Settings)
**Authorization:** Product owner explicitly approved editing the previously UI Lab-owned presentation files directly in the product repository while AI Studio is temporarily not part of the development workflow.

## 1. Preserved Prior Sync Provenance (`tools/ui-lab/sync-state.json`, Retired on 2026-11-22)

The exact `tools/ui-lab/sync-state.json` recorded from the last external UI Lab import (`UI-008B` / `PR #18`) is archived verbatim below:

```json
{
  "version": 1,
  "baselineId": "7a256a09ec6f7578b6e9e9911efd5e749bc5882daeafadc0ac24c2be7cc27a9c",
  "sourceCommit": "9e561d0d8243a1b10ed3bbd3c7d5caf73d75e25d",
  "files": {
    "src/ui/NotebookWorkspace.tsx": "41b97f22560953e45a8d6d35f5741c6418a332416f8e3506eff332826a10664a",
    "src/ui/styles/notebook.css": "b97ce856792f186337a4e08fc5d0890867e15f3b064ec34a961d32ad0ca60843",
    "src/ui/styles/fonts.css": "8ba6b02f60f5a3386e652667bf907fc46ca9d7299c1cdf2143a17e8eea95a972",
    "public/fonts/ibm-plex-mono-latin-400-normal.woff2": "08949f728dc52d528e69b1667d15c89a5686a4ee9a296ff90983985f99c380f7",
    "public/fonts/inter-latin-400-normal.woff2": "8909904ab6c872eb994093482a88a28eca2cd95912d7b6fecd72103b0dc07edc",
    "public/fonts/inter-latin-600-normal.woff2": "f9a06e79cd3a2a20951c0f0e28f66dd0e6d3fda73911d640a2125c8fcb78f21a",
    "public/fonts/newsreader-latin-400-italic.woff2": "fa9b900403949d9a723106752a5c8ad2797012a0c9057427b1da2db72d552148",
    "public/fonts/newsreader-latin-400-normal.woff2": "e66067814f1c672d33a457e4f4d102c818b481420e2234cf685ebdbf2f443904",
    "public/fonts/newsreader-latin-600-normal.woff2": "05c91a26d19a61eafe7ce8e0b77eff3fd279ce994dc89f432f4cd06784935e84"
  },
  "labOnly": [
    "AI-STUDIO-PROGRESS.md"
  ],
  "sourceRepository": "ahmdbnrsl/mathematician-notebook-ui-lab",
  "sourceBranch": "main"
}
```

## 2. Prior Trusted Baseline (`tools/ui-lab/baseline.json`, Pre-`NEXT-043`)

- **Prior `baselineId` (SHA-256 of normalized `baseline.json`):** `7a256a09ec6f7578b6e9e9911efd5e749bc5882daeafadc0ac24c2be7cc27a9c`
- **Prior `productCommit`:** `cae98c46b70b3ff8a18158b4d4bf65e9467faa08`
- **Mapped files modified in `NEXT-043`:**
  - `apps/web/src/contracts/notebook-view.ts` (added optional `embedded?: boolean` prop; fully backward-compatible with UI Lab template harness `tools/ui-lab/template/src/main.tsx`)
  - `apps/web/src/ui/NotebookWorkspace.tsx` (completed `BRAND-01-UI-LAB` standalone appbar Sigmath Notebook logo/title branding, plus `embedded` mode rendering the document workspace cleanly inside `SigmathShell` without duplicating the shell navbar/sidebar)
  - `apps/web/src/ui/styles/notebook.css` (scoped previously global `aside`, `nav`, `main` selectors to `.workspace` so application shell CSS stays isolated, added `.workspace.is-embedded` and `.brand-mark-img` rules)
- **Unmodified mapped files:** `apps/web/src/ui/styles/fonts.css` and all six WOFF2 font binaries remain byte-identical.

## 3. External `ahmdbnrsl/mathematician-notebook-ui-lab` Reconciliation Required Before Any Future Import

- The external `ahmdbnrsl/mathematician-notebook-ui-lab` repository still reflects the superseded `7a256a09...` baseline and commit `9e561d0d8243a1b10ed3bbd3c7d5caf73d75e25d`.
- Because `tools/ui-lab/baseline.json` is refreshed via the supported `node tools/ui-lab/bootstrap.mjs --refresh-baseline` workflow after retiring `tools/ui-lab/sync-state.json`, any future UI Lab import from the stale external lab will **fail closed** (`Incompatible origin/contract/baseline; controlled refresh required`) until the owner explicitly re-bootstraps or reconciles the external lab against the refreshed baseline.
- No UI Lab validation rules, protected-path boundaries, or CI checks were weakened or bypassed.
