# Sigmath Cloud Website — UI Design Rules (`apps/server`)

**Scope:** Permanent UI presentation guidelines for the Sigmath Notebook cloud website, documentation center, download/release pages, and optional cloud account UI under `apps/server/**`.

---

## 1. Permanent Owner Rule: No Decorative Badges, Pills, or Chips

Do **not** introduce decorative status pills, badges, chips, tags, capsule-shaped labels, status dots, or equivalent non-interactive indicator components anywhere in `apps/server/**`.

### Prohibited patterns
- Rounded or pill-shaped status labels (for example `.status-pill`, `.badge`, `.chip`, `.tag`, or `border-radius: 999px` around non-interactive text).
- Decorative status dots (`.status-dot`) next to headings or labels.
- Re-skinning a redundant status indicator by removing `border-radius` while keeping a boxed miniature label above a heading that already states the same fact.
- Adding unnecessary cards, warning banners, or decorative icons solely to substitute for a removed badge.

### Approved replacements
When status, compatibility, or operational information is genuinely needed, express it directly through the existing editorial layout:
- **Concise headings and lead paragraphs** (e.g. `Windows x64 installer — not yet published`).
- **Plain-text metadata lines** without borders, background fills, or dots (e.g. `Scope: Windows x64 Experimental · Core Lean only`, `Status: Signed in with Google`, `Status: Historical internal prototype · unsigned · Date: 2026-11-26`).
- **Structured metadata lists (`<dl className="meta-grid">`) and tables (`<table className="data-table">`)**.
- **Accessible live regions and alerts** (`role="status"`, `aria-live="polite"`, `role="alert"`) only when operational state or error recovery genuinely requires announcement.

### Allowed interactive & semantic elements
This restriction applies strictly to decorative non-interactive status indicators. Continue preserving:
- Interactive controls: buttons (`.btn`, `.btn-primary`, `.btn-google`), links, navigation items, theme toggle, mobile menu toggle, `<details>` disclosures, form inputs, dropdowns, and checkboxes.
- Genuine circular user avatars (`.avatar`) on `/account`.
- Genuine editorial callouts (`.doc-callout`) for critical security disclosures and accessible alert banners (`role="alert"`) for live error states.

---

## 2. Preserved Visual Identity

- **Palette:** Warm-stone paper background (`#f6f4f0` light / `#141416` dark), crisp surfaces, and terracotta accent (`#9c4a32` light / `#d9957d` dark).
- **Typography:** Self-hosted `Newsreader` (editorial headings), `Inter` (body/UI), and `IBM Plex Mono` (code, hashes, step prefixes) with zero external CDN requests.
- **Accessibility & responsiveness:** Maintain keyboard focus visibility (`:focus-visible`), skip link, semantic landmarks, WCAG AA contrast in light and dark modes, and zero horizontal overflow across desktop (`1440px`), tablet (`768px`), and mobile (`360px`–`390px`) viewports.
