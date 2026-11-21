# Mathematical Research Notebook — Application Design System & UI Lab Handoff (UX-011)

**Status:** Active for application-owned surfaces (`apps/web/src/components/ui/`, `apps/web/src/application/`, `apps/server/src/app/`)
**Date:** 2026-11-21
**Related specifications:** `PRD.md`, `DBD.md`, `CLOUD-FOUNDATION-ARCHITECTURE.md`, `tools/ui-lab/README.md`

---

## 1. Design Principles

1. **Research-first calm:** Mathematical notation, proofs, and working notes remain visually dominant; chrome recedes.
2. **Restrained editorial palette:** Warm paper/stone light surfaces (`#f6f4f0`, `#ffffff`), deep ink dark surfaces (`#141416`, `#1c1c20`), muted terracotta primary accent (`#9c4a32` light / `#d9957d` dark), semantic status tones (`--saved`, `--warning`, `--error`).
3. **Progressive disclosure over walls of text:** Lead with concise status and primary action; tuck protocol, origin, and diagnostic details inside collapsible `<Disclosure>` sections.
4. **Honest local vs. cloud boundaries:** Local persistence on this device is always clearly distinguished from optional Google cloud metadata records. No fake sync, share, or remote execution controls.
5. **Provisional brand mark:** `ProvisionalBrandMark` (geometric framed sigma/notebook glyph in `apps/web/src/components/ui/primitives.tsx` and `apps/server/src/app/layout.tsx`) is an explicit **temporary placeholder** until an approved final brand identity exists.

---

## 2. Typography & Tokens

Defined in `apps/web/src/components/ui/tokens.css` (extending UI Lab CSS custom properties without editing protected `notebook.css`) and mirrored in `apps/server/src/app/globals.css`:

- **Editorial headings & prose:** `Newsreader` (web) / serif editorial scale (server).
- **UI controls & navigation:** `Inter`, `12px`–`14px`, crisp `500`/`600` weight hierarchy.
- **Code, IDs & technical metadata:** `IBM Plex Mono`, `11px`–`13.5px`.
- **Spacing scale:** `--ds-space-1` (`4px`) through `--ds-space-6` (`24px`).
- **Radii:** `--ds-radius-sm` (`5px`), `--ds-radius-md` (`7px`), `--ds-radius-lg` (`10px`), `--ds-radius-pill` (`999px`).
- **Elevation & overlays:** `--ds-shadow-sm`, `--ds-shadow-md`, `--ds-shadow-dialog`, `--ds-backdrop`.
- **Motion:** `--ds-duration-fast` (`120ms`), `--ds-duration-base` (`180ms`), zeroed automatically under `@media (prefers-reduced-motion: reduce)`.
- **Focus indicator:** `--ds-focus-ring` (`2px` inner surface halo + `2px` outer high-contrast ring).
- **Google Sign-In tokens:** Light `#ffffff` surface / `#747775` border / `#1f1f1f` label; Dark `#131314` surface / `#8e918f` border / `#e3e3e3` label, paired with a local reviewed 4-color SVG `"G"` logo (`GoogleGLogo`).

---

## 3. Application-Owned UI Primitive Inventory (`apps/web/src/components/ui/`)

| Component | Backing / Accessibility | Purpose |
|---|---|---|
| `Button` | Native `<button>`, variants `primary \| secondary \| ghost \| danger`, `sm \| md`, `loading` | Consistent primary, secondary, subtle, and destructive actions. |
| `IconButton` | Native `<button>` with required `aria-label` + optional Radix `Tooltip` | Compact icon controls (dialog close, compact actions). |
| `GoogleSignInButton` | Local reviewed 4-color SVG `GoogleGLogo` + `"Continue with Google"` | Sole cloud sign-in entry point (Google OAuth only; no email/password). |
| `TextField` | Native `<input>`, `aria-invalid`, `aria-describedby` for hint & error | Accessible form input with inline validation. |
| `Select` | Styled native `<select>` (`appearance: none`) + `lucide-react` `ChevronDown` | Eliminates browser-default select chrome while preserving native keyboard & mobile picker semantics. |
| `Badge` & `StatusDot` | Semantic `neutral \| success \| warning \| danger \| accent` pills & dots | Compact status/role/metadata indicators. |
| `Avatar` | Safe `https://` `<img>` (`referrerPolicy="no-referrer"`) + automatic initial fallback | Verified Google account profile display. |
| `AlertBanner` | Optional `role="alert"`, semantic icon, inline recovery action slot | Connection errors, conflicts, and confirmation banners. |
| `Disclosure` | Styled `<details>`/`<summary>` with animated chevron | Progressive disclosure for technical/diagnostic details. |
| `DialogHeader` | Consistent title, optional 1-line subtitle, icon, and `X` close `IconButton` | Uniform modal chrome across Agent, Backup, and Cloud Account dialogs. |
| `EmptyState` | Icon, concise title, 1-sentence description, optional CTA | Calm zero-state guidance. |
| `DropdownMenu` | `@radix-ui/react-dropdown-menu` | Accessible keyboard-navigable menus for secondary action groups. |
| `Tooltip` | `@radix-ui/react-tooltip` | Contextual hints for compact/icon triggers. |
| `Spinner`, `Separator`, `ProvisionalBrandMark` | `lucide-react` (`Loader2`) & semantic `<hr>` | Loading indicators, section dividers, provisional app mark. |

---

## 4. Navigation Architecture

1. **Primary work (Notebook workspace & sidebar):** Notebook library, `New notebook`, active document title & Markdown/LaTeX editing, local save state (`Saved locally (this device)`).
2. **Secondary tools (Topbar tool group):** `Local Agent`, `Backup`, and `Inspector` — styled with consistent `lucide-react` icons (`Cpu`, `Archive`, `GitBranch`) and compact responsive labels (`Agent`, `Backup`, `Deps`) below `520px`.
3. **Account & Cloud (Separated by hairline divider):** `Account` / `Cloud` trigger opening the unified 2-tab (`Account` | `Cloud notebooks`) workspace dialog, visually aligned with `apps/server`'s `/account` page.

---

## 5. Accessibility Standards (WCAG 2.2 AA Target)

- Full keyboard operation across tabs (`ArrowLeft`/`ArrowRight`/`Home`/`End`), native modal dialogs (`Escape` + trigger focus restoration), menus, selects, and forms.
- Single `role="status"` preserved exclusively for the notebook save-state indicator; application dialogs announce updates via `aria-live="polite"` and errors via `role="alert"`.
- Destructive cloud record deletion focuses the safe `Cancel` button by default and states clearly that local notebooks are unaffected.
- Verified at `360px`, `390px`, `768px`, `1024px`, `1280px`, and `1440px` in both light and dark themes with zero horizontal overflow.

---

## 6. UI Lab Design Handoff (Part G — Protected Files Awaiting Reviewed Sync)

The following presentation files are owned by the reviewed UI Lab workflow (`tools/ui-lab/sync-manifest.json`, verified via `node tools/ui-lab/check.mjs`) and were **intentionally NOT modified** in `UX-011`:

- `apps/web/src/ui/NotebookWorkspace.tsx`
- `apps/web/src/ui/styles/notebook.css`
- `apps/web/src/contracts/notebook-view.ts`

### Proposed UI Lab Follow-Up (for Owner-Controlled Sync PR)
1. **Native Empty-State Slot (`emptyStateFooter?: ReactNode`):** Add an optional prop in `NotebookWorkspaceProps` rendered directly below `.welcome` inside `<main>` so `EmptyWorkspaceGuide` no longer needs a React portal.
2. **Sidebar Library Search & Storage Caption:** Add a lightweight optional filter input and calm `"Stored on this device"` caption inside `#library` when `items.length > 0`.
3. **Topbar Secondary-Tools Grouping:** Support grouped primary/secondary action slots in `.appbar-actions` so narrow mobile viewports (`360px`–`480px`) can collapse secondary tools into an overflow menu natively.
4. **Cell Editing Toolbar Polish:** Refine `.cell-toolbar` spacing and subtle icon affordances for Edit/Done/Delete while preserving `notebook.spec.ts` exact accessible names and keyboard shortcuts.
5. **Acceptance Criteria for Sync:** Must pass `node tools/ui-lab/check.mjs`, `pnpm --dir apps/web test`, and full Playwright E2E across `360/390/768/1024/1440px` light & dark.
