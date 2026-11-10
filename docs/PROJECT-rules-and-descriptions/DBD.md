# Design Brief Documentation (DBD)

**Product:** Mathematical Research Notebook (working title)  
**Document version:** 0.1.2 — Broader design draft; V2 shell implemented
**Date:** 2026-11-11
**Status:** Broader product design remains proposed; owner-approved notebook shell V2 is implemented and Chromium-verified below
**Sources:** `docs/PROJECT-rules-and-descriptions/PRD.md` v0.1.4; `TRD.md` v0.1.3; `AFD.md` v0.1.1  
**Progress journal:** `docs/LOGS/PROGRESS.md`

> **Document boundary:** This DBD specifies information hierarchy, interaction design, visual direction, UI states, usability, accessibility and handoff criteria. PRD defines product requirements, AFD defines journeys, TRD defines technical constraints, BSD defines persistence, and IPD defines implementation sequence. All examples are design proposals unless explicitly identified as established requirements.

## 1. Design intent

Build a calm, precise, research-grade interface that keeps mathematical reasoning central. The product is not a generic BI dashboard, a slide builder, or a recreation of Colab, Desmos, or GeoGebra. Researchers should be able to write and interpret mathematics, inspect output, connect selected cells, and validate Lean proofs without switching tools.

**North-star experience:** A researcher opens a local notebook without signing in, writes a hypothesis in Markdown/LaTeX, computes examples in Python, explores a plot, writes a Lean proof attempt, saves locally, and later returns to the same context. Cloud features must enhance rather than gate this workflow.

### 1.1 Agreed product constraints (not optional design preferences)

- **Two deliverables:** (1) an installed Desktop Local Host that starts/stops a local server and opens the browser notebook UI; (2) a separately deployed optional Cloud Server for Google sign-in, sync, permissions and later collaboration.
- **Document view default.** Canvas view is a secondary, alternate representation of the *same* notebook/cell IDs and source, rather than a second document.
- **Four cell types:** Markdown + LaTeX, interactive Plot, Python and Lean 4 + Mathlib.
- **Explicit execution only.** Never run code on load, import, sync, edit, or receiving collaborator changes.
- **Graph rules:** data dependencies are directed and acyclic; references can be bidirectional; parent edits mark downstream results stale; deleting a parent preserves children and exposes missing dependencies.
- **Offline core** after provisioning; guest usage requires no account; Google is the sole proposed provider for optional cloud sign-in.
- **Phasing:** P0 local research engine; P1 installed host, refined document/canvas and offline alpha; P2 cloud and collaborative beta. Do not show future capabilities as working in P0.

## 2. Intended audience and design jobs

| Persona | Primary job | Design implication |
|---|---|---|
| Research mathematician | Trace explorations, conjectures and proofs | Preserve context and lineage; minimize interruptions |
| Computational researcher | Iterate code, parameters and graphs | Clear rerun controls, visible input provenance and output state |
| Lean practitioner | Inspect goals, errors, imports and proof status | Treat Lean infoview as a first-class workspace, not a popup |
| Pilot student/research group | Learn and share notebooks | Good defaults, progressive disclosure and legible errors |

**Accessibility is not a student-only concern:** keyboard navigation, readable expressions, error explanations and non-color state cues are essential for all researchers.

## 3. Product surfaces and their responsibility

### 3.1 Desktop Local Host Manager (installed application; P1)

**Purpose:** minimal background-service control panel, similar to XAMPP: start/stop the localhost notebook server, show service/runtime status and simple sanitized logs, and open the web UI. **It is not a notebook dashboard or authentication UI.**

**Suggested information hierarchy:**
1. Header: product name and brief local-service status (`Stopped`, `Starting`, `Ready`, `Stopping`, `Error`).
2. Primary action: `Start Local Host` or `Open Notebook` when ready.
3. Service controls: `Stop`, displayed localhost URL, copy URL, basic port/conflict recovery.
4. Runtime health: Python version/ready state; Lean toolchain/Mathlib readiness; setup/download progress and error/retry.
5. Settings/help: storage location, basic sanitized service logs, diagnostics export (redacted), update controls. **Do not show login, notebook lists, or local/cloud notebook selection here.**

**Launcher states:** fresh installation; first-time runtime setup; setup interrupted; all runtimes ready; server starting; server ready; server already running; port conflict; active executions on stop; stopped; offline; update available. Always distinguish *service ready* from *runtime ready*: the web UI may open while Lean is still provisioning, but affected actions must remain clearly disabled.

**Stop behavior:** require a specific warning when runs or unsaved local writes are active. Do not imply closing the launcher window automatically stops the background service; the close/background policy remains an open design/engineering decision. No silent network exposure; show localhost addresses, never public binding by default.

### 3.2 Mathematical Notebook Workspace (browser UI on localhost; P0/P1)

**Web app ownership:** The localhost web application owns initial guest entry, Google sign-in/out (P2), local and cloud notebook libraries/selection (P2), cloud sync actions and all research/editor experiences. The desktop host must not duplicate any of these screens.

**Default layout, desktop:**
- **Top bar:** notebook title, local save state, active view switch (`Document` / `Canvas` once P1 exists), project-level Run controls where supported, optional account/sync status later.
- **Left sidebar (collapsible):** notebooks, document outline/sections, cell navigator and optional dependency navigator; avoid displaying all panels simultaneously.
- **Center:** document notebook stream with generous reading width, reorder affordances and inline add-cell controls.
- **Right inspector (contextual/collapsible):** cell properties, connection mapping, output metadata or Lean infoview; choose based on active cell.
- **Bottom region (optional):** diagnostics/execution log; hidden by default and revealed on need.

**Design rule:** a newly opened notebook emphasizes the research document, not developer chrome. Center content should remain readable at common laptop widths.

### 3.3 Document mode (default)

A vertical sequence of cells representing a coherent research narrative. A user can insert cells above/below, reorder cells without implicitly changing data-dependency direction, collapse lengthy outputs, rename/label cells and group cells under Markdown headings or explicit research sections when implemented. Every cell keeps its stable identity and reference links when moved. Show an unobtrusive marker if a cell is connected to others, with an inspect action.

### 3.4 Canvas mode (P1)

A spatial representation of the same content: movable cell cards, pan/zoom, fit-to-content, minimap only if useful, searchable/locatable cells, readable typed edges and deliberate edge creation. Canvas position must not determine execution ordering. Long code and proofs should be editable in an expanded/focused state, not squeezed into tiny cards. Preserve canvas layout independent of document order. Allow keyboard-accessible graph inspection and connections.

**No double truth:** edits in either view update one shared notebook model; switching view cannot duplicate or fork cells.

## 4. Information architecture and navigation

```text
Desktop Local Host Manager (installed)
  ├─ Service Status / Start / Stop
  ├─ Runtime Setup & Health
  ├─ Minimal Service Logs / Runtime Setup & Settings
  └─ Open Notebook → Browser at loopback localhost

Notebook Workspace (browser)
  ├─ Notebook Home: Local Library (guest available) / Cloud Library (P2)
  ├─ Notebook
  │   ├─ Document View (default)
  │   │   ├─ Markdown / Plot / Python / Lean cells
  │   │   ├─ Run, Status, Outputs
  │   │   └─ Contextual Inspector / Lean Infoview
  │   └─ Canvas View (same source and IDs; P1)
  │       ├─ Graph Links / Port Controls
  │       └─ Expand/Focus Cell
  └─ Optional Cloud (P2)
      ├─ Continue with Google (localhost web UI only)
      ├─ Choose Local / Cloud Notebooks and Sync (localhost web UI only)
      ├─ Share / Roles / Activity
      └─ Presence / Collaboration
```

The actual route paths and framework are intentionally unspecified; their ownership belongs to TRD.

## 5. Cell design system

### 5.1 Shared cell anatomy

1. **Header:** type icon/label, optional title, stable short ID on demand, connection indicator and contextual menu.
2. **Body:** type-specific editor and/or interactive plot.
3. **Actions:** explicit Run/Refresh/Check for executable cells, cancel when supported, add-link/inspect, collapse output.
4. **Status:** idle, running, success, error, stale, blocked, cancelled as appropriate; distinguish execution outcome from stale lineage.
5. **Output:** stdout/error, graph, computed artifact or Lean diagnostics/goals with provenance.
6. **Context:** missing dependencies, upstream version and run actor shown only when relevant.

Use clear focus indication; avoid requiring hover to discover essential controls. Cell actions should be near the content they affect. Destructive actions require undo or confirmation as appropriate.

### 5.2 Markdown + LaTeX cell

- Edit/preview with support for inline and display mathematics, readable heading hierarchy, links and code blocks.
- Preview math with resilient fallback for malformed LaTeX; do not silently lose source.
- Show raw Markdown editing affordance without requiring a mode switch for every edit.
- Make internal references navigable, and distinguish reference links from executable dependencies.

### 5.3 Plot cell

- Main visual: interactive 2D Cartesian canvas with readable axes and controls for reset, fit and zoom; pointer/touch behavior must not trap scrolling unexpectedly.
- Adjacent expression/parameter editing where available, including slider labels and numeric values.
- Display when data originates from another cell and whether the current graph is stale; re-render on explicit refresh according to manual execution policy.
- Initial feature scope remains subject to feasibility experiment; Desmos/GeoGebra are UX references, not feature parity requirements. Avoid implying 3D, implicit plots or CAS capabilities unless verified.

### 5.4 Python cell

- Monospaced editor with line numbers, syntax highlighting and keyboard run command.
- Separate output area for stdout, errors, structured values, tables and charts if supported.
- Explicit Run, running indicator and Cancel action where supported; execution history and environment metadata are secondary disclosures.
- Render tracebacks readably, with navigation to source lines when possible. Never auto-run untrusted code.

### 5.5 Lean cell

- Lean-aware code editor with checking action, diagnostic ranges and a first-class Goals / Infoview pane.
- Distinguish syntax/elaboration errors, unsolved goals and successful checks. A green success indicator must mean the configured Lean checker actually accepted the declaration, not that Python produced a plausible result.
- Make selected declaration and current goals easy to follow, particularly in long proofs.
- The notebook-scoping model for Lean declarations remains OPEN in TRD and must be tested in Phase 0; UI must not assert cross-cell import semantics until proven.

## 6. Graph/connection interactions

**Connection classes:**
- `Data` edge: source output port → target input port; directed; type compatibility checked; cannot create a cycle.
- `Reference` edge: conceptual relation between cells; can be bidirectional; must not imply execution or staleness.

**Creation flow:** select source/target or use port handles → show edge type, direction and port mapping → validate → commit with undo. Show *why* an edge is invalid: cycle, incompatible port types, missing port/cell or permissions.

**Parent change:** downstream cells retain their last results but show `Stale — source changed`; give a visible manual Run/Refresh action. **Parent deleted:** downstream cell remains; show `Missing dependency` with options to inspect, reconnect or detach. **Child deleted:** no effect on upstream cell. Never cascade-delete descendant research by default. Graph behavior must be consistent in Document and Canvas views.

### 6.1 Ghost cell suggestions

Suggestions are *rule-based*, subtle, dismissible, and never inserted automatically. Show a faint inline or canvas ghost with a clear action (`Add suggested Plot`) and an explanation (`Python cell exports a compatible numeric series`). Provide `Dismiss`; ideally remember dismissal per suggestion/context. Suggestions must not trigger code execution. AI-generated recommendations are explicitly out of scope for initial design.

## 7. Visual language (proposed tokens)

**Character:** quiet, precise, neutral, academic, not excessively decorative. Use color primarily for interaction feedback and semantic status. Both light and dark themes are desirable, but light mode may be the initial implementation; timing remains open.

| Token category | Proposed direction | Validation |
|---|---|---|
| Typography | Highly legible UI sans + separate monospaced code; good math glyph support | Test common formulas, subscripts, Unicode symbols |
| Background | Low-contrast neutral canvas/paper with stronger cell boundaries only when useful | Verify focus and hierarchy |
| Spacing | 4/8 px rhythm with generous vertical room for formulas and proofs | Check dense notebook workflows |
| Radius | Small to medium, restrained; avoid dashboard-like giant cards | Evaluate code/proof editing density |
| Accent | One restrained primary action color; semantic colors for error/warning/success | Avoid reliance on hue alone |
| Borders | Subtle separators and selected-cell outlines | Contrast test in both themes |
| Motion | Short, functional transitions; respect reduced-motion | No distracting graph animation |

**No final hex codes, fonts or brand identity have been approved.** Token values should be established through a small visual exploration and tested, not invented as product decisions in this blueprint.


### 7.1. Visual Design Quality Standards

The application MUST present a mature, professional, research-grade visual identity suitable for mathematicians, academic researchers, and technical professionals.

The interface MUST prioritize clarity, visual consistency, readability, usability, and computational efficiency over decorative aesthetics.

The design MUST NOT resemble a generic startup dashboard, overly colorful educational application, or visually cluttered administrative system.

#### Color System

- Use a restrained, sophisticated, neutral-first color palette.
- Prefer carefully balanced neutral tones with a limited primary accent.
- Avoid excessive saturation, neon colors, decorative gradients, and unnecessary color variation.
- Use semantic colors consistently for success, error, warning, information, and execution states.
- Never communicate status through color alone.
- Ensure text and interactive components meet WCAG 2.2 AA contrast requirements.
- Support light and dark themes through semantic design tokens.
- Do not hardcode arbitrary colors across components.
- Avoid pure-black backgrounds and unnecessarily harsh contrast where softer neutral surfaces improve extended reading comfort.

The final palette, hex values, and brand identity remain subject to design validation.

#### Typography

Typography MUST be treated as a foundational part of the product experience.

- Establish a consistent typography scale using design tokens.
- Use a highly legible sans-serif typeface for navigation, labels, forms, and general interface text.
- Use a dedicated monospaced typeface for Python, Lean, stack traces, and technical output.
- Ensure mathematical symbols, Greek characters, superscripts, subscripts, and operators render correctly.
- Establish consistent font sizes, weights, line heights, and letter spacing.
- Maintain a clear hierarchy between document headings, cell titles, code, mathematical expressions, outputs, and metadata.
- Avoid unnecessary font families, excessive font weights, and inconsistent text sizes.
- Code editors must support configurable font size, line height, and comfortable long-session reading.
- Mathematical expressions must remain readable without clipping or unintended distortion.
- Use appropriate fallback fonts when mathematical glyphs are missing.

Typography should feel precise, calm, and suitable for extended mathematical research sessions.

#### Layout and Spacing

The interface MUST use a coherent layout system.

- Adopt a consistent spacing scale based on 4px increments.
- Align components to a predictable layout grid.
- Maintain consistent spacing, padding, alignment, border radius, and component sizing.
- Use whitespace deliberately to establish visual hierarchy.
- Prevent unnecessary empty areas that reduce the usable research workspace.
- Avoid deeply nested cards, excessive borders, and decorative containers.
- Give mathematical content priority over navigation and secondary controls.
- Support collapsible, resizable, or context-sensitive panels where appropriate.
- Keep primary actions discoverable without overwhelming the interface.
- Prefer a comfortable document reading width rather than stretching research text across the entire screen.
- Allow code editors, plots, and Lean Infoview to use additional horizontal space when necessary.
- Preserve visual consistency between Document View and Canvas View.
- The Desktop Host Manager must remain compact, functional, and visually distinct from the notebook workspace.

The layout MUST communicate information hierarchy even when color is removed.

### 7.2. Responsive and Adaptive Interface

The product MUST provide a responsive desktop-oriented interface, with laptop screens as a primary target.

- Use responsive layouts based on available container space, not only viewport width.
- Avoid horizontal overflow caused by sidebars, toolbars, code editors, and mathematical expressions.
- Collapse or reposition secondary panels when horizontal space becomes limited.
- Provide a focused editing layout for constrained screens.
- Support resizing of code editors, plots, sidebars, and Lean proof panels where technically feasible.
- Maintain usable hit targets, readable labels, and keyboard accessibility.
- Prevent overlapping controls, clipped menus, and inaccessible dialogs.
- Preserve notebook content and application state when resizing or switching views.
- Respect minimum usable widths for mathematical editors and proof inspectors.
- Provide intentional overflow or scrolling for wide equations, large tables, and long code lines.

Full mobile editing and mobile local-runtime execution are NOT part of the initial product commitment.

Responsive behavior must be tested against realistic laptop and desktop viewport sizes.

### 7.3. Rendering and Performance Standards

The application MUST prioritize lightweight rendering, fast interaction, and stable performance during prolonged research sessions.

#### Rendering Principles

- Avoid unnecessary component rerenders.
- Keep frequently changing execution state isolated from unrelated notebook components.
- Use targeted state subscriptions and memoization when profiling demonstrates a benefit.
- Avoid expensive calculations during UI rendering.
- Execute Python and Lean workloads outside the browser's main UI thread.
- Prefer incremental updates over rebuilding entire notebook views.
- Avoid rerendering every cell when a single cell changes.
- Use virtualization or equivalent techniques when large notebook rendering becomes a measurable bottleneck.
- Render heavy outputs, plots, and inspectors lazily when appropriate.
- Dispose of inactive plot resources, subscriptions, and event listeners correctly.
- Throttle or batch high-frequency UI updates when necessary.
- Avoid unnecessary animation loops and excessive visual effects.

#### Mathematical Rendering

- Preserve LaTeX source independently from its rendered output.
- Avoid unnecessary repeated mathematical typesetting.
- Prevent large expressions from causing uncontrolled layout shifts.
- Render mathematical content asynchronously or incrementally when needed to preserve responsiveness.
- Ensure plotting interactions remain responsive during computation.
- Do not recompute mathematical results merely because a React component rerenders.
- Keep proof diagnostics and execution output updates scoped to their corresponding cells.

#### Performance Validation

The implementation MUST include realistic performance testing for:

- Opening and editing notebooks with many cells.
- Switching between Document and Canvas views.
- Editing Markdown containing mathematical expressions.
- Interactive plotting and parameter manipulation.
- Displaying long Python outputs and Lean diagnostics.
- Resizing panels and navigating large notebooks.
- Running local mathematical computations without freezing the UI.

Initial performance budgets should be established during implementation and validated on representative Windows laptop hardware.

Performance optimization MUST be guided by measurements rather than speculative complexity.

### 7.4. Interaction and Motion Quality

- Interactions must feel immediate, predictable, and consistent.
- Avoid unnecessary motion, decorative transitions, and distracting animations.
- Use short, purposeful transitions for menus, panel changes, and lightweight state feedback.
- Respect the user's reduced-motion preference.
- Provide immediate feedback for important actions.
- Use skeletons or lightweight progress indicators only when they communicate genuine loading.
- Avoid excessive loading spinners for operations that complete immediately.
- Preserve keyboard focus appropriately after dialogs, navigation, and cell operations.
- Prevent accidental destructive actions through confirmation or undo where appropriate.

The interface should feel stable and controlled, not animated for visual novelty.

### 7.5. UI Implementation Discipline

Codex MUST follow the established design system rather than independently inventing styles for each feature.

- Define and reuse semantic color, typography, spacing, radius, and elevation tokens.
- Prefer reusable components for repeated interaction patterns.
- Avoid arbitrary inline styling and duplicated visual rules.
- Maintain consistent loading, empty, error, stale, disabled, and success states.
- Do not introduce new UI dependencies without a justified need.
- Minimize unnecessary client-side JavaScript and heavy UI libraries.
- Consider bundle size and runtime impact when selecting components.
- Separate visual presentation from notebook execution and persistence logic.
- Test both light and dark themes when both are supported.
- Validate desktop and laptop layouts before marking UI tasks complete.

A feature MUST NOT be considered visually complete merely because it renders successfully.

### 7.6. Visual Acceptance Criteria

Before a UI feature is marked complete, verify that:

1. Typography follows a consistent hierarchy.
2. Colors are restrained, semantic, and accessible.
3. Components use consistent spacing and alignment.
4. Layout behaves correctly at supported viewport sizes.
5. Text, code, and mathematics do not overlap or clip unexpectedly.
6. Keyboard navigation and focus indicators work.
7. Loading, error, and execution states are understandable.
8. UI interactions remain responsive under representative workloads.
9. Changes do not introduce unnecessary rerenders or performance regressions.
10. The interface remains visually consistent with the research-focused design system.

Any unmet criterion must be documented as a known limitation or follow-up task rather than silently treated as complete.


## 8. Interaction states and feedback vocabulary

| State | UI communication | Required recovery |
|---|---|---|
| Local host stopped | `Local host stopped` in launcher | Start host |
| Runtime unavailable | `Lean runtime not ready` with status | Install/retry/inspect details |
| Saving locally | Subtle save in progress | Retry on failure |
| Saved locally | `Saved on this device` | None |
| Offline | `Offline — local work continues` | Sync resumes later when enabled |
| Not signed in | `Local guest` (not an error) | Optional Google sign-in |
| Cell running | Spinner/progress + cell/actor context | Cancel if supported |
| Cell stale | Stale marker separate from prior run success | Manual rerun |
| Missing parent | Explicit missing link and source ID | Reconnect/detach/restore |
| Invalid cycle | Specific validation explanation | Edit dependency |
| Lean unsolved goal | Unsatisfied goal/diagnostic, not `verified` | Edit proof, recheck |
| Cloud conflict (P2) | Non-destructive review/restore affordance | Resolve/reconcile |

**Saving locally ≠ synced to cloud.** Never use the same single checkmark to represent both states.

## 9. Cloud and collaboration UI (P2, not P0)

- Cloud connection is optional; guest mode stays fully available for local notebook work.
- Google sign-in is the only planned account-provider path; no email/password UI.
- After sign-in, users choose whether to sync existing local notebooks; avoid automatically uploading private local notebooks.
- Represent local state and cloud sync state separately (local saved, pending sync, synced, conflict, error).
- Collaboration UI can show presence, editors, access roles and per-user execution results; local execution by one person must not be visually presented as universal/shared truth.
- Shared execution snapshots require an explicit publish action and clear attribution.

## 10. Responsive behavior and device scope

**Primary design target:** laptop and desktop, keyboard and mouse; the workflow assumes a local installed host. At narrower widths, collapse navigator and inspector and prefer one focused panel. Do not collapse Lean goals and code into unusable narrow columns; offer a tabbed or resizable view. Touch/mobile access may be read-only or limited later and is **not** a commitment of full local runtime support.

Define and test layout thresholds empirically instead of hardcoding arbitrary breakpoint promises in product requirements.

## 11. Accessibility and usability requirements

Target WCAG 2.2 AA principles where applicable; test actual flows rather than treating a checklist as compliance proof.

- All critical actions usable by keyboard: add/move cells, execute, inspect states, create/remove graph links, change views, open Lean infoview.
- Logical tab order, visible focus ring, accessible control names and skip-to-content/landmark semantics.
- Icons/status colors paired with descriptive text and assistive technology announcements for run completion, failure and save/sync changes.
- Math content represented as accessible text/MathML or equivalent where supported; provide source fallback for assistive technology.
- User-adjustable zoom/resize without hiding essential content; avoid fixed-height editors that trap navigation.
- Sufficient contrast and non-color-only encoding of different graph edge types.
- Reduced-motion support; avoid canvas-only affordances without list/inspector alternatives.

## 12. Error prevention, trust and safety UX

- **Never run automatically** on open, import, download, sync or collaborator edit.
- Show notebook source/trust context before first execution of externally supplied code; do not treat a warning dialog as a substitute for backend isolation.
- Stop/quit launcher flows should not lose edits or silently terminate long computations.
- Explicitly distinguish validation errors from runtime errors and network errors.
- Do not place full secrets, tokens or raw personal notebook content into diagnostics exported by default.
- Keep destructive edits reversible where feasible; confirmations for bulk graph/section deletion.

## 13. Suggested minimal screen inventory and phase

| Surface | Phase | Acceptance focus |
|---|---|---|
| Local notebook library / create | P0 | Create/open notebook offline |
| Document workspace | P0 | Four types, reordering, explicit runs, save/reopen |
| Cell editor/output/diagnostics | P0 | Actual Python/Lean execution is accurately reflected |
| Simple link inspector | P0/P1 | Manual data dependency, missing/stale/cycle feedback |
| Installed host launcher | P1 | Start/Stop/Status/Runtime Setup/Open Notebook |
| Canvas workspace | P1 | Same source/IDs, spatial move and link UI |
| Runtime provisioning screens | P1 | Progress, retry, offline readiness |
| Account & sync controls | P2 | Google sign-in, opt-in sync, conflict state |
| Collaborative presence/sharing | P2 | Roles, separate execution ownership |

## 14. Design handoff and acceptance checklist

A design slice is ready for implementation when:

- [ ] Screen or component is linked to an AFD flow and PRD feature/phase.
- [ ] Default, loading, empty, error, stale, blocked and offline states applicable to it are specified.
- [ ] Keyboard and accessible alternatives for critical graph/cell actions are defined.
- [ ] It is clear what executes locally vs what communicates with cloud.
- [ ] The source of truth for cells, document order and canvas coordinates is unambiguous.
- [ ] No screen implies a feature is implemented in an earlier phase than specified.
- [ ] Design tokens/component states are recorded rather than hidden in one-off CSS decisions.
- [ ] A realistic mathematical research workflow has been reviewed in both document and canvas modes when available.

### 14.1 Design review scenarios

1. **Guest offline:** launch host, open existing notebook, edit Markdown, run Python, inspect plot and Lean goals, save/reopen.
2. **Missing parent:** delete source Python cell; child Plot remains, shows broken link and can be relinked.
3. **Stale result:** edit parent; child remains readable but clearly stale; no auto-run.
4. **View parity:** move a cell in document; reposition in canvas; no duplicate cell or lost source.
5. **P2 sync:** work offline as signed-in user; observe pending-sync vs locally-saved states, resolve a conflict without silently dropping changes.

## 15. Open design decisions (not approved)

| ID | Question | Why it matters | Validation approach |
|---|---|---|---|
| UX-001 | Final brand name and logo; shell palette approved in V2 | Identity/recognition | Broader identity review; preserve V2 palette |
| UX-002 | UI implementation of Markdown edit/preview | Academic writing comfort | Test with long LaTeX documents |
| UX-003 | Default Lean infoview placement and sizing | Proof workflow | Test long goals and laptop widths |
| UX-004 | Plot expression editor and slider affordances | Desmos-like interaction | Feasibility prototype + usability sessions |
| UX-005 | Desktop launcher background/close behavior | Data safety | Evaluate real long-running jobs |
| UX-006 | Canvas discoverability and keyboard model | Accessibility | Keyboard-only usability test |
| UX-007 | Light/dark implemented for notebook shell; future surfaces remain open | Scope | Validate later surfaces independently |
| UX-008 | Exact viewport sizes and breakpoint thresholds | Layout | Test on target OS / hardware |

## 16. Boundaries with other documentation

- **PRD:** If a desired UI behavior changes the promised product feature or milestone, update PRD first.
- **AFD:** User journeys, branching and navigation states belong in AFD; reconcile changes there.
- **TRD:** Framework, editor libraries, local host process security, execution transport and technical feasibility remain TRD concerns.
- **BSD:** Durable canvas coordinates, cell metadata, edges, assets and revisions must be represented in BSD consistently with these UX states.
- **IPD:** Implement the design in tested slices with exit criteria; do not mark a screen complete based on mockups alone.
- **PROGRESS:** Log design decisions, changes, actual validation and remaining work at `docs/LOGS/PROGRESS.md`.

---

**Review gate:** The product owner should review the dual-surface split, document-first layout, cell actions, status vocabulary and phased screen scope before implementation. This draft is a specification, not an approved visual mockup or a shipped UI.

### Visual Redesign V1 — implemented 2026-11-06

The existing React/Vite shell now uses a 64px application bar, collapsible 238px notebook rail (210px on laptop), compact title/save header, and a bounded research document with numbered Markdown gutters. Each cell has independent Edit/Preview controls, a visible active/focus accent, Delete, and contextual insertion before/after cells. The document-level preview control is disabled when empty. Insertion preserves existing IDs and renumbers order; deleting clears transient preview selection. Storage remains unchanged.

Tokens: neutral canvas #f3f5f8, white document cells, rail #f8f9fc, border #dde3ec, text #273448, blue #255fc1. Segoe UI is the interface/body face, Cambria/Georgia supplies rendered heading hierarchy, and Consolas/Cascadia Code supplies source typography. Restrained borders and one active blue edge distinguish the notebook from a dashboard. Controls are always discoverable, not hover-only; selected state also has text/mode indicators. Mobile stacks the library and offers a working collapse control; no runtime buttons or proof badges are shown.

Visual QA inspected screenshots at 390, 768, 1024 and 1440px: empty notebook, populated mixed source/preview, active editor, navigation, saved/unsaved indicators. Mobile DOM measured no horizontal overflow. This is visual inspection, not a full accessibility certification. See LOG-050 for exact interactions and inherited limitations.

### Design System V2 — finalized 2026-11-11

This owner-approved shell design supersedes V1's blue palette and system-font treatment. The broader document/canvas/runtime designs above remain proposals. Editorial warmth comes from typography, not beige surfaces or copied branding. The direction is Claude-inspired academic reading with independently licensed fonts and the existing compact notebook interactions.

| Semantic role | Light | Dark |
|---|---|---|
| Canvas | #FAFAFA | #09090B |
| Surface | #FFFFFF | #18181B |
| Secondary surface | #F4F4F5 | #27272A |
| Text / secondary text | #18181B / #52525B | #FAFAFA / #A1A1AA |
| Border | #E4E4E7 | #27272A |
| Accent text / filled accent | #0F766E / #0F766E | #5EEAD4 / #115E59 |

Thin borders, an 8px base radius, restrained cell shadows and a teal active edge preserve document hierarchy. Save and mode states also use text. Narrow titles show an ellipsis while unfocused; editing exposes the complete value. Markdown source remains vertically resizable; long fenced code scrolls within the cell, prose wraps, and reading paragraphs are capped at 72ch.

Semantic typography tokens: `--font-editorial` = Newsreader, `--font-ui` = Inter, `--font-mono` = IBM Plex Mono. Notebook titles are 32px (28px narrow); preview H1/H2/H3 are 30/25/21px (28/24/20px narrow), with 600 weight. Prose is 18px (17px narrow), 400 weight, line-height 1.75. Controls remain sans-serif, generally 12–14px; source is 14px with line-height 1.8. Code is 13px monospace. Serif is deliberately confined to reading/title roles and empty-state headings.

Six self-hosted Latin WOFF2 assets from Fontsource 5.3.0 total 133,520 bytes: Newsreader 400 roman/italic + 600 roman, Inter 400/600 roman, IBM Plex Mono 400 roman. All use `font-display: swap`. Font project copyright and full SIL Open Font License 1.1 files live in `apps/web/public/fonts`; source and refresh instructions are in its README. Files are served from the app origin, copied unchanged into the production build, with no CDN. Newsreader is a static optical instance; CSS optical sizing does not add a variable axis. Unbundled glyphs/styles use font matching or local fallback; no proprietary Anthropic assets.

The theme toggle stores `research-notebook-theme` locally. A valid explicit preference overrides system preference; otherwise the UI follows system changes. Pre-React initialization sets the theme to avoid a wrong-theme initial canvas. Blocked storage uses a fallback and a preference-write notice; it does not prevent editing.

LOG-051 records eight unit and 14 Chromium E2E passes, six actual loaded font faces plus computed role checks with external HTTP blocked, exact palette assertions, and screenshots at 390/768/1024/1440px in both themes. Empty, mixed editor/preview, collapsed navigation, active/inactive cells and visible focus were reviewed. The CSS audit found no background/border mapped to `--text-subtle`; role overrides are intentional, and actual computed colors are tested. This does not certify all contrast combinations, assistive technologies, cross-browser rendering, full offline reload, or runtime readiness.
