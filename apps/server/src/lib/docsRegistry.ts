/**
 * Shared typed documentation registry for Sigmath Notebook.
 *
 * Every guide is strictly grounded in verified implementation behavior across
 * `apps/web`, `apps/server`, and `apps/local-agent` (read-only audited).
 */

export type DocCategoryId = 'getting-started' | 'cells' | 'workspace' | 'reference';

export interface DocCallout {
  readonly tone: 'info' | 'warning' | 'caution';
  readonly title: string;
  readonly body: string;
}

export interface DocCodeBlock {
  readonly label: string;
  readonly language: string;
  readonly code: string;
}

export interface DocTable {
  readonly caption: string;
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

export interface DocSection {
  readonly id: string;
  readonly heading: string;
  readonly paragraphs: readonly string[];
  readonly bullets?: readonly string[];
  readonly steps?: readonly string[];
  readonly codeBlocks?: readonly DocCodeBlock[];
  readonly table?: DocTable;
  readonly callout?: DocCallout;
}

export interface DocRelatedLink {
  readonly href: string;
  readonly label: string;
  readonly summary: string;
}

export interface DocPage {
  readonly slug: string;
  readonly href: string;
  readonly category: DocCategoryId;
  readonly title: string;
  readonly navTitle: string;
  readonly description: string;
  readonly lead: string;
  readonly statusBadge: string;
  readonly sections: readonly DocSection[];
  readonly related: readonly DocRelatedLink[];
}

export interface DocCategoryGroup {
  readonly id: DocCategoryId;
  readonly label: string;
  readonly pages: readonly DocPage[];
}

export const DOC_CATEGORIES: readonly { readonly id: DocCategoryId; readonly label: string }[] =
  Object.freeze([
    { id: 'getting-started', label: 'Getting Started' },
    { id: 'cells', label: 'Cell Types' },
    { id: 'workspace', label: 'Workspace & Runtimes' },
    { id: 'reference', label: 'Reference & Safety' },
  ]);

export const DOC_PAGES: readonly DocPage[] = Object.freeze([
  {
    slug: '',
    href: '/docs',
    category: 'getting-started',
    title: 'Documentation Overview',
    navTitle: 'Introduction',
    description:
      'Official Sigmath Notebook documentation covering Windows installation, four cell types, dependencies, offline storage, local host pairing, and limitations.',
    lead: 'Sigmath Notebook is a local-first mathematical research notebook combining Markdown + LaTeX, interactive Cartesian 2D plotting, optional local Python 3 computation, and optional local core Lean 4 proof checking.',
    statusBadge: 'Windows x64 Preview',
    sections: [
      {
        id: 'what-sigmath-is',
        heading: 'What Sigmath Notebook is',
        paragraphs: [
          'Sigmath Notebook keeps your notebooks and mathematical execution on your own computer. Writing, LaTeX typesetting, interactive 2D plotting, dependency tracking, and portable JSON backups work entirely offline in your browser without a cloud account or external services.',
          'When you want numerical computation or formal proof checking on Windows x64, the local Sigmath Host Manager supervises pinned CPython 3.13.18 and core Lean 4.35.0 runtimes on your machine with explicit pairing and per-run native review.',
        ],
        table: {
          caption: 'Core capability overview',
          headers: ['Capability', 'Where it runs', 'Current status'],
          rows: [
            ['Markdown + LaTeX (KaTeX)', 'Local browser (offline)', 'Available offline'],
            ['Interactive Cartesian 2D Plot', 'Local browser (offline)', 'Available offline (y = f(x) only)'],
            ['Python 3 cells', 'Local Windows x64 host (CPython 3.13.18)', 'Experimental · manual native review'],
            ['Lean 4 cells', 'Local Windows x64 host (core Lean 4.35.0)', 'Experimental · no Mathlib / no Infoview'],
            ['IndexedDB + Backup v2/v3', 'Local browser (offline)', 'Available offline'],
            ['Google Cloud Account & Sharing', 'Optional cloud server', 'Optional · document sync disabled'],
          ],
        },
      },
      {
        id: 'architecture-at-a-glance',
        heading: 'How the local components fit together',
        paragraphs: [
          'Sigmath separates desktop service control from notebook editing so each boundary stays clear and auditable:',
        ],
        bullets: [
          'Sigmath Host Manager (desktop window): starts or stops the local loopback server at http://127.0.0.1:5173, lets you choose Diagnostic only (default) or Experimental execution (Python / Lean), opens the notebook in your browser, approves browser pairing requests, and launches Setup Runtimes...',
          'Sigmath Runtime Provisioner (desktop window): optionally downloads, SHA-256 verifies, and repairs pinned CPython 3.13.18 and core Lean 4.35.0 toolchains under your Windows user profile.',
          'Local Notebook Web App (http://127.0.0.1:5173): Research Home, Notebook Library, four-cell Document Editor, Dependency Inspector, Backup & Import, and optional Cloud Account controls.',
        ],
      },
      {
        id: 'choose-your-starting-point',
        heading: 'Recommended reading order',
        paragraphs: [
          'If you are setting up Sigmath Notebook for the first time, follow these three guides in order:',
        ],
        steps: [
          'Read Installation to understand the per-user Windows x64 installer, optional runtime sizes, and Host Manager modes.',
          'Follow Getting Started to create the built-in four-cell demo notebook (Sum of Squares — A Mathematical Exploration).',
          'Review Security & Limitations before running Python or Lean code so you understand the exact trust boundary and resource limits.',
        ],
      },
    ],
    related: [
      {
        href: '/docs/installation',
        label: 'Installation & Runtimes',
        summary: 'Windows x64 per-user setup, Runtime Provisioner, and Host Manager startup.',
      },
      {
        href: '/docs/getting-started',
        label: 'Getting Started',
        summary: 'Walk through the four-cell Sum of Squares demo notebook step by step.',
      },
      {
        href: '/docs/security-and-limitations',
        label: 'Security & Limitations',
        summary: 'Honest trust boundaries, resource caps, and unimplemented features.',
      },
    ],
  },
  {
    slug: 'installation',
    href: '/docs/installation',
    category: 'getting-started',
    title: 'Windows Installation & Runtime Setup',
    navTitle: 'Installation',
    description:
      'How to install Sigmath Notebook on Windows x64, optionally provision Python 3 and core Lean 4, start Host Manager, and use offline.',
    lead: 'Sigmath Notebook uses a lightweight per-user Windows x64 installer (~4.5 MiB core application) with independent, optional runtime downloads for Python 3 and core Lean 4.',
    statusBadge: 'Windows x64 only',
    sections: [
      {
        id: 'requirements',
        heading: 'System requirements & disk space',
        paragraphs: [
          'Native installation and supervised code execution currently support 64-bit Windows 10 and Windows 11 (x64) only. macOS and Linux installers are not available yet.',
          'The core application installs per-user under %LOCALAPPDATA% without administrator privileges and does not modify your system PATH. Optional runtimes are downloaded only when you explicitly select them.',
        ],
        table: {
          caption: 'Component download sizes and disk requirements',
          headers: ['Component', 'Download size', 'Disk footprint', 'Required free space'],
          rows: [
            ['Core Sigmath Notebook app', '~4.5 MiB', '~15 MiB', 'Minimal (per-user install)'],
            ['Optional Python 3 (CPython 3.13.18+20261026)', '21.0 MiB (.tar.gz)', '~60 MiB (3,313 files)', '200 MiB free space'],
            ['Optional Lean 4 (4.35.0 core toolchain)', '593.9 MiB (.tar.zst)', '~3.2 GiB (17,934 files)', '4.30 GiB free space'],
          ],
        },
        callout: {
          tone: 'info',
          title: 'Public download availability',
          body: 'Public Windows installer downloads remain disabled until final native distribution hardening, clean Windows VM testing, and explicit owner release authorization complete. Check the Download page for current status.',
        },
      },
      {
        id: 'install-steps',
        heading: 'Step-by-step installation workflow',
        paragraphs: [
          'Once an authorized Windows installer is published, the end-user setup flow is entirely GUI-driven:',
        ],
        steps: [
          'Verify the installer SHA-256 checksum against the Download page before running Sigmath-Setup.exe.',
          'Complete the per-user Windows setup wizard. No administrator elevation is required, and your system PATH is left untouched.',
          'Launch Sigmath Host Manager from the Start Menu or Desktop shortcut.',
          'For Markdown, LaTeX, and Interactive Plot only: keep Diagnostic only (default) selected, click Start, then click Open Notebook to open http://127.0.0.1:5173.',
          'For optional Python 3 and/or Lean 4 execution: while the host is Stopped, click Setup Runtimes... to open Sigmath Runtime Provisioner.',
          'Select Python 3.13.18+20261026 and/or Lean 4.35.0 core toolchain and click Install / Repair Selected. Every archive is downloaded over HTTPS and verified by pinned SHA-256 before extraction.',
          'Return to Sigmath Host Manager, select Experimental execution (Python / Lean), click Start, and click Open Notebook.',
        ],
      },
      {
        id: 'windows-smartscreen',
        heading: 'Windows security notices & path length',
        paragraphs: [
          'Early preview installers may not carry an Authenticode code-signing certificate yet. Windows SmartScreen may warn about an unrecognized publisher on unsigned preview builds.',
          'Never disable Windows Defender, SmartScreen, or your Windows Firewall. Only run an installer obtained from the official Download page whose SHA-256 digest matches the published value.',
          'For Lean 4 provisioning, keep your Windows user profile path reasonably short: the Lean runtime verifier enforces a maximum path budget of 248 characters for deeply nested toolchain files under %LOCALAPPDATA%\\Sigmath\\runtimes.',
        ],
        callout: {
          tone: 'warning',
          title: 'Never bypass OS security controls',
          body: 'Sigmath Notebook never asks you to turn off Windows Defender, disable SmartScreen globally, or run as Administrator.',
        },
      },
      {
        id: 'offline-repair-uninstall',
        heading: 'Offline use, repair, and safe uninstall',
        paragraphs: [
          'After installing the core app (and any optional runtimes you want), Sigmath Notebook operates completely offline. Markdown, KaTeX math, Cartesian 2D plotting, local Python, and local core Lean require no internet connection once provisioned.',
          'To repair damaged managed runtimes, stop the host in Sigmath Host Manager, open Setup Runtimes..., enable transactional recovery if prompted for damaged managed directories, and run Install / Repair Selected.',
          'Uninstalling Sigmath Notebook removes owned application binaries only. Your browser IndexedDB notebooks, portable JSON backups, and %LOCALAPPDATA%\\Sigmath\\runtimes are preserved. Export a Backup v3 JSON file beforehand as an extra safeguard.',
        ],
      },
      {
        id: 'developer-cli-note',
        heading: 'Advanced developer CLI note',
        paragraphs: [
          'End users should always use Sigmath Host Manager and Sigmath Runtime Provisioner. Contributors building from source in a repository checkout can run the native hosts directly from a terminal (for example sigmath-python-host.exe --notebook-host with approve <request_id> in the host console), which uses the exact same loopback protocol and per-run native review dialog.',
        ],
      },
    ],
    related: [
      {
        href: '/download',
        label: 'Download Center',
        summary: 'Check public release status, SHA-256 checksums, and platform availability.',
      },
      {
        href: '/docs/local-agent',
        label: 'Local Agent & Host Manager',
        summary: 'Learn how pairing, Diagnostic mode, Experimental mode, and per-run review work.',
      },
      {
        href: '/docs/troubleshooting',
        label: 'Troubleshooting',
        summary: 'Resolve port conflicts, host-busy locks, and runtime availability errors.',
      },
    ],
  },
  {
    slug: 'getting-started',
    href: '/docs/getting-started',
    category: 'getting-started',
    title: 'Getting Started & Demo Notebook',
    navTitle: 'Getting Started',
    description:
      'Create your first notebook or explore the built-in four-cell Sum of Squares mathematical demo in Sigmath Notebook.',
    lead: 'Create a blank notebook or launch the built-in four-cell demo notebook (Sum of Squares — A Mathematical Exploration) to see Markdown, plotting, Python 3, and Lean 4 working together.',
    statusBadge: 'Offline-ready',
    sections: [
      {
        id: 'first-notebook',
        heading: 'Opening Research Home & creating a notebook',
        paragraphs: [
          'When you open Sigmath Notebook at http://127.0.0.1:5173, you land on Research Home. Nothing is auto-created and no code ever runs automatically when you open, create, or import a notebook.',
        ],
        steps: [
          'Click New notebook to start an empty local Schema v3 notebook, or click Create demo notebook to generate a fresh copy of Sum of Squares — A Mathematical Exploration.',
          'Each demo creation allocates new UUIDs and collision-safe titles — for example Sum of Squares — A Mathematical Exploration (2) — so existing work is never overwritten.',
          'Use the cell toolbar to edit Markdown, adjust plot bounds, write Python or Lean code, reorder cells (up/down), and click Save notebook to persist changes locally in IndexedDB.',
        ],
      },
      {
        id: 'demo-walkthrough',
        heading: 'Inside the Sum of Squares demo notebook',
        paragraphs: [
          'The canonical demo notebook contains four cells illustrating all four Sigmath cell categories on a single concrete example:',
        ],
        bullets: [
          'Cell 1 — Markdown + LaTeX: introduces f(x) = x^2 and the finite sum 1^2 + 2^2 + 3^2 + 4^2 = 30 using display math.',
          'Cell 2 — Interactive Plot: plots x^2 over x in [-4, 4] and y in [-1, 18] with 256 samples, grid lines, drag-to-pan, zoom, and reset.',
          'Cell 3 — Python 3: computes the list of squares [1, 4, 9, 16] and their sum 30 numerically.',
          'Cell 4 — Lean 4: checks the finite arithmetic identity theorem sum_first_four : (1 : Nat)^2 + 2^2 + 3^2 + 4^2 = 30 := by decide.',
        ],
        codeBlocks: [
          {
            label: 'Demo Cell 3 — Python 3',
            language: 'python',
            code: 'values = [n**2 for n in range(1, 5)]\nprint(values)\nprint(sum(values))',
          },
          {
            label: 'Demo Cell 4 — Lean 4 (standalone core Lean)',
            language: 'lean',
            code: 'theorem sum_first_four :\n    (1 : Nat)^2 + 2^2 + 3^2 + 4^2 = 30 := by\n  decide',
          },
        ],
        callout: {
          tone: 'info',
          title: 'Honest mathematical scope',
          body: 'Plotting x^2, computing [1, 4, 9, 16] and 30 in Python, and checking sum_first_four in Lean 4 each check only the finite n = 4 case. They do not constitute a general proof of the closed-form formula for all n.',
        },
      },
      {
        id: 'running-code-cells',
        heading: 'Running the Python and Lean cells (optional)',
        paragraphs: [
          'Cells 1 and 2 render immediately offline. To run Cells 3 and 4 on Windows x64:',
        ],
        steps: [
          'Ensure Python and/or Lean are provisioned via Setup Runtimes... in Sigmath Host Manager.',
          'Start the host in Experimental execution (Python / Lean) mode.',
          'In the browser sidebar, click Local Agent -> Connect Local Agent, verify http://127.0.0.1:5173, and click Approve in Sigmath Host Manager.',
          'Make sure the notebook is saved (Save notebook), then click Run on Cell 3 or Check Proof on Cell 4 and approve the native Windows review window.',
        ],
      },
    ],
    related: [
      {
        href: '/docs/cells/markdown',
        label: 'Markdown + LaTeX Cells',
        summary: 'Typesetting syntax, KaTeX math blocks, and preview modes.',
      },
      {
        href: '/docs/cells/plot',
        label: 'Interactive Plot Cells',
        summary: 'Supported mathematical expressions, pan/zoom controls, and limits.',
      },
      {
        href: '/docs/cells/python',
        label: 'Python 3 Cells',
        summary: 'Manual execution rules, CPython limits, and output handling.',
      },
    ],
  },
  {
    slug: 'cells/markdown',
    href: '/docs/cells/markdown',
    category: 'cells',
    title: 'Markdown + LaTeX Cells',
    navTitle: 'Markdown + LaTeX',
    description:
      'Author structured mathematical prose and KaTeX equations in Sigmath Notebook Markdown cells.',
    lead: 'Markdown cells let you combine clear research prose, headings, lists, blockquotes, inline math, and display equations with zero external network dependencies.',
    statusBadge: 'Available offline',
    sections: [
      {
        id: 'what-it-does',
        heading: 'What Markdown cells support',
        paragraphs: [
          'Every Markdown cell renders safely in the browser using SafeMarkdown and locally bundled KaTeX styles. Raw HTML injection is disabled so imported notebooks cannot execute scripts.',
          'You can switch between editing a cell and previewing the rendered mathematics, or use Preview all to read the whole document cleanly.',
        ],
        bullets: [
          'Standard Markdown headings, bold/italic emphasis, ordered and unordered lists, blockquotes, and fenced code blocks.',
          'Inline LaTeX delimited by $...$ (for example $f(x) = x^2$).',
          'Display LaTeX delimited by $$...$$ on separate lines for centered equations and summations.',
        ],
      },
      {
        id: 'reproducible-example',
        heading: 'Reproducible example',
        paragraphs: [
          'Paste the following into a Markdown cell and switch to preview:',
        ],
        codeBlocks: [
          {
            label: 'Markdown + LaTeX source',
            language: 'markdown',
            code: '## Quadratic Growth\n\nFor $f(x) = x^2$, the finite sum of the first four squares is:\n\n$$\n\\sum_{k=1}^{4} k^2 = 1 + 4 + 9 + 16 = 30.\n$$',
          },
        ],
      },
      {
        id: 'limitations',
        heading: 'Current limitations',
        paragraphs: [
          'Markdown cells render KaTeX locally; custom LaTeX document preambles, external TikZ packages, and bibliography processors (BibTeX) are not supported. Equations are typeset for readability and are never evaluated symbolically.',
        ],
      },
    ],
    related: [
      {
        href: '/docs/cells/plot',
        label: 'Interactive Plot Cells',
        summary: 'Pair mathematical exposition with live 2D function curves.',
      },
      {
        href: '/docs/storage-and-backup',
        label: 'Storage & Backup v2/v3',
        summary: 'How Markdown-only and mixed-cell notebooks serialize to JSON backups.',
      },
    ],
  },
  {
    slug: 'cells/plot',
    href: '/docs/cells/plot',
    category: 'cells',
    title: 'Interactive Plot Cells',
    navTitle: 'Interactive Plot',
    description:
      'Visualize real-valued Cartesian 2D functions y = f(x) offline with safe expression parsing, pan, zoom, and discontinuity segmentation.',
    lead: 'Plot cells render real-valued functions y = f(x) directly in the browser as crisp responsive SVG curves with interactive pan, zoom, and reset controls.',
    statusBadge: 'Available offline · Cartesian 2D',
    sections: [
      {
        id: 'how-plotting-works',
        heading: 'Safe offline expression evaluation',
        paragraphs: [
          'Plot expressions are parsed by a dedicated bounded mathematical AST evaluator (plotMath.ts) — JavaScript eval and Function are never used. Curves render directly into SVG with automatic discontinuity segmentation so poles like 1/x do not draw misleading vertical jumps.',
          'Viewport pan and zoom changes stay transient while you inspect the graph, so exploring a curve does not unexpectedly dirty your saved notebook bounds. Use the collapsible Plot settings bar to edit xMin, xMax, yMin, yMax, sample count, grid visibility, and axis labels.',
        ],
        bullets: [
          'Operators: +, -, *, /, ^ (exponentiation), and implicit multiplication such as 2x or 3sin(x).',
          'Constants: pi, e.',
          'Functions: sin, cos, tan, asin, acos, atan, sinh, cosh, tanh, exp, ln, log, log10, sqrt, cbrt, abs, floor, ceil, round, sign.',
          'Interactive controls: drag to pan, scroll wheel or Zoom in / Zoom out buttons, and Reset to restore saved bounds.',
        ],
      },
      {
        id: 'example',
        heading: 'Reproducible examples',
        paragraphs: [
          'Create a Plot cell and try either of these expressions:',
        ],
        codeBlocks: [
          {
            label: 'Parabola from the demo notebook (x in [-4, 4], y in [-1, 18])',
            language: 'text',
            code: 'x^2',
          },
          {
            label: 'Damped oscillation (x in [-10, 10], y in [-1.5, 1.5])',
            language: 'text',
            code: 'exp(-abs(x) / 4) * cos(2 * x)',
          },
        ],
      },
      {
        id: 'limitations',
        heading: 'Current limitations',
        paragraphs: [
          'Only single-variable Cartesian 2D plots (y = f(x)) are implemented. Parametric 2D, polar 2D, implicit curves, 3D surfaces, and plotting Python arrays directly into Plot cells are not implemented yet.',
        ],
      },
    ],
    related: [
      {
        href: '/docs/cells/python',
        label: 'Python 3 Cells',
        summary: 'Compute numerical sequences locally alongside plots.',
      },
      {
        href: '/docs/getting-started',
        label: 'Getting Started',
        summary: 'See the x^2 plot inside the four-cell demo notebook.',
      },
    ],
  },
  {
    slug: 'cells/python',
    href: '/docs/cells/python',
    category: 'cells',
    title: 'Python 3 Cells',
    navTitle: 'Python 3',
    description:
      'Run standalone saved Python 3 cells locally on Windows x64 with pinned CPython 3.13.18, native Windows review, and strict resource limits.',
    lead: 'Python cells let you author code offline anywhere and run standalone saved cells locally on Windows x64 through the pinned CPython 3.13.18 runtime after explicit native review.',
    statusBadge: 'Windows x64 Experimental',
    sections: [
      {
        id: 'authoring-vs-execution',
        heading: 'Offline editing vs. local execution',
        paragraphs: [
          'You can create, edit, syntax-highlight, save, and back up Python cells completely offline with no host running. Executing a Python cell requires the Windows x64 local host running in Experimental execution (Python / Lean) mode with the managed Python runtime provisioned.',
          'Sigmath never runs Python automatically on open, edit, save, or import. Every Run click submits an immutable snapshot of your saved cell source and opens a native Windows review window showing the exact source and SHA-256 digest before CPython starts.',
        ],
      },
      {
        id: 'runtime-and-limits',
        heading: 'Pinned runtime & enforced limits',
        paragraphs: [
          'Approved runs execute inside a Windows Job Object using the pinned standalone CPython interpreter launched with isolation flags (-I -S -B -u -X utf8).',
        ],
        table: {
          caption: 'Verified Python 3 execution limits',
          headers: ['Parameter', 'Enforced value'],
          rows: [
            ['Runtime', 'Pinned CPython 3.13.18+20261026 (Windows x64)'],
            ['Interpreter flags', '-I -S -B -u -X utf8'],
            ['Committed memory limit', '128 MiB aggregate committed virtual memory'],
            ['CPU time limit', '2 seconds aggregate user CPU time'],
            ['Wall-clock timeout', '5 seconds'],
            ['Maximum cell source size', '8,192 bytes UTF-8'],
            ['Stdout / stderr capture cap', '64 KiB (65,536 bytes) per stream'],
            ['Concurrency', 'Single shared active execution slot across Python & Lean'],
          ],
        },
      },
      {
        id: 'example',
        heading: 'Reproducible example',
        paragraphs: [
          'Save a standalone Python cell containing the demo script, connect Local Agent, click Run, and approve the native review prompt:',
        ],
        codeBlocks: [
          {
            label: 'Standalone Python 3 cell',
            language: 'python',
            code: 'values = [n**2 for n in range(1, 5)]\nprint(values)\nprint(sum(values))',
          },
          {
            label: 'Observed stdout',
            language: 'text',
            code: '[1, 4, 9, 16]\n30',
          },
        ],
      },
      {
        id: 'eligibility-and-limitations',
        heading: 'Eligibility rules & current limitations',
        paragraphs: [
          'Before Run becomes enabled, the cell must satisfy every safety precondition:',
        ],
        bullets: [
          'The notebook must be an unlinked local notebook with no unsaved edits (click Save notebook first).',
          'The cell must have no incoming data dependency edges (dependency-scheduled execution is not implemented yet).',
          'Third-party packages (NumPy, SymPy, SciPy, Matplotlib) are not bundled; only standard library modules available under -I -S are present.',
          'Execution outputs live in browser memory only and are excluded from IndexedDB persistence and Backup v3 JSON files.',
          'Reviewed code runs with your local Windows user permissions — it is NOT a hostile-code sandbox.',
        ],
      },
    ],
    related: [
      {
        href: '/docs/cells/lean',
        label: 'Lean 4 Cells',
        summary: 'Compare Python numerical runs with core Lean 4 proof checking.',
      },
      {
        href: '/docs/local-agent',
        label: 'Local Agent & Host Manager',
        summary: 'How to start Experimental mode, pair your browser, and review runs.',
      },
      {
        href: '/docs/security-and-limitations',
        label: 'Security & Limitations',
        summary: 'Detailed explanation of the owner-reviewed Windows execution trust model.',
      },
    ],
  },
  {
    slug: 'cells/lean',
    href: '/docs/cells/lean',
    category: 'cells',
    title: 'Lean 4 Cells',
    navTitle: 'Lean 4',
    description:
      'Check standalone core Lean 4 proofs locally on Windows x64 with pinned Lean 4.35.0, structured diagnostics, and honest scope boundaries.',
    lead: 'Lean 4 cells let you write formal statements offline and check standalone core Lean 4 files locally on Windows x64 using pinned Lean 4.35.0 with structured JSON diagnostics.',
    statusBadge: 'Windows x64 Experimental · Core Lean only',
    sections: [
      {
        id: 'what-lean-cells-do',
        heading: 'Standalone core Lean 4 checking',
        paragraphs: [
          'Clicking Check Proof submits an immutable snapshot of your saved Lean cell to the local Windows execution host. After you approve the native Windows review window, the host checks Cell.lean with pinned Lean 4.35.0 (--trust=0 --threads=1 --json) and parses compiler diagnostics into severity badges, line/column locations, and messages.',
          'Sigmath distinguishes clean acceptance ("Accepted by Lean") from compiler warnings ("Accepted with warnings", for example when sorry is used) and compiler errors ("Lean error").',
        ],
        callout: {
          tone: 'caution',
          title: 'Not theorem-level proof certification & no Mathlib',
          body: 'Process checking reports Lean 4 compiler diagnostics only. Acceptance does not audit sorry, admit, custom axioms, or metaprogramming, and does not constitute formal theorem-level certification. Mathlib and interactive Lean Infoview are not included.',
        },
      },
      {
        id: 'runtime-and-limits',
        heading: 'Pinned toolchain & enforced limits',
        paragraphs: [
          'Core Lean 4 runs under its own dedicated Windows Job Object resource profile:',
        ],
        table: {
          caption: 'Verified Lean 4 checking limits',
          headers: ['Parameter', 'Enforced value'],
          rows: [
            ['Toolchain', 'Pinned Lean 4.35.0 core (commit eb6cafb7290e, x86_64-w64-windows-gnu)'],
            ['Compiler flags', '--trust=0 --threads=1 --json Cell.lean'],
            ['Committed memory limit', '512 MiB aggregate committed virtual memory'],
            ['CPU time limit', '5 seconds aggregate user CPU time'],
            ['Wall-clock timeout', '10 seconds'],
            ['Maximum cell source size', '8,192 bytes UTF-8'],
            ['Stdout / stderr capture cap', '64 KiB (65,536 bytes) per stream'],
            ['Libraries', 'Core Lean standard library only (no Mathlib, no Lake project imports)'],
          ],
        },
      },
      {
        id: 'example',
        heading: 'Reproducible examples',
        paragraphs: [
          'Both finite arithmetic checks and basic propositional logic proofs work cleanly in standalone core Lean 4:',
        ],
        codeBlocks: [
          {
            label: 'Finite arithmetic identity (from Sum of Squares demo)',
            language: 'lean',
            code: 'theorem sum_first_four :\n    (1 : Nat)^2 + 2^2 + 3^2 + 4^2 = 30 := by\n  decide',
          },
          {
            label: 'Propositional modus ponens',
            language: 'lean',
            code: 'theorem modus_ponens (P Q : Prop) (h1 : P → Q) (h2 : P) : Q := by\n  exact h1 h2',
          },
        ],
      },
      {
        id: 'limitations',
        heading: 'Current limitations',
        paragraphs: [
          'Lean 4 checking requires a saved, unlinked local notebook with no incoming data dependency edges. Only one Python or Lean execution can run at a time. Lean metaprogramming can execute with your local Windows user permissions during elaboration, so only approve Lean code you trust.',
        ],
      },
    ],
    related: [
      {
        href: '/docs/cells/python',
        label: 'Python 3 Cells',
        summary: 'Compare numeric exploration with Lean compiler checking.',
      },
      {
        href: '/docs/installation',
        label: 'Installation & Runtimes',
        summary: 'Provision the optional ~594 MiB Lean 4.35.0 archive (~3.2 GiB on disk).',
      },
      {
        href: '/docs/security-and-limitations',
        label: 'Security & Limitations',
        summary: 'Full security boundary for Lean metaprogramming and local execution.',
      },
    ],
  },
  {
    slug: 'dependencies',
    href: '/docs/dependencies',
    category: 'workspace',
    title: 'Dependencies & Inspector',
    navTitle: 'Dependencies',
    description:
      'Model execution dependencies and conceptual reference links between notebook cells with cycle prevention and stale tracking.',
    lead: 'Sigmath distinguishes directed execution dependencies from conceptual reference links so you can structure mathematical arguments without hidden side effects.',
    statusBadge: 'Available offline',
    sections: [
      {
        id: 'edge-types',
        heading: 'Two distinct relationship types',
        paragraphs: [
          'Open the Dependency Inspector from the notebook sidebar or top bar to inspect and edit relationships between cells in the active notebook:',
        ],
        bullets: [
          'Data edges (directed, acyclic): express that a downstream cell depends on an upstream cell. Cycles are rejected automatically, and editing an upstream cell marks downstream cells stale.',
          'Reference edges (conceptual, cyclic allowed): connect definitions, remarks, theorems, or plots that cross-reference each other without imposing execution order.',
        ],
      },
      {
        id: 'safe-deletion',
        heading: 'Safe parent deletion & missing-parent diagnostics',
        paragraphs: [
          'Deleting a parent cell never silently deletes its descendants. Instead, affected downstream relationships surface as missing-parent diagnostics in the Inspector so you can inspect, re-link, or clean them up intentionally.',
          'Cell order changes via up/down controls preserve graph edges and cell identities cleanly across saves and Backup v3 exports.',
        ],
      },
      {
        id: 'limitations',
        heading: 'Current limitations',
        paragraphs: [
          'Execution is strictly manual by default. Dependency-scheduled multi-cell execution ("run upstream" / "run downstream") is not implemented yet. Until dependency-scheduled execution exists, Python and Lean cells with incoming data edges intentionally disable standalone Run / Check Proof so you are never misled about stale upstream inputs.',
        ],
      },
    ],
    related: [
      {
        href: '/docs/storage-and-backup',
        label: 'Storage & Backup v2/v3',
        summary: 'Lossless Schema v3 preservation of cells, order, and dependency edges.',
      },
      {
        href: '/docs/cells/python',
        label: 'Python 3 Cells',
        summary: 'Why standalone execution currently requires zero incoming data edges.',
      },
    ],
  },
  {
    slug: 'storage-and-backup',
    href: '/docs/storage-and-backup',
    category: 'workspace',
    title: 'Local Storage & Backup v2 / v3',
    navTitle: 'Storage & Backup',
    description:
      'How Sigmath Notebook stores notebooks locally in IndexedDB, prevents overwrites, and exports lossless Backup v2/v3 JSON files.',
    lead: 'Your notebooks are stored privately on your own device in browser IndexedDB (research-notebooks) and can be exported or imported anytime as portable JSON files.',
    statusBadge: 'Available offline',
    sections: [
      {
        id: 'indexeddb-storage',
        heading: 'Browser IndexedDB storage & origin boundary',
        paragraphs: [
          'Sigmath stores local notebooks in the browser IndexedDB database named research-notebooks (schema v3) and stores your light/dark theme preference under localStorage key research-notebook-theme.',
          'Browser storage is scoped per origin (for example http://127.0.0.1:5173). Clearing browser site data or switching browsers/ports starts with a separate storage origin — use Backup & Import to move notebooks cleanly between browsers, machines, or origins.',
        ],
        bullets: [
          'Optimistic multi-tab conflict protection prevents silent overwrites when two tabs edit the same notebook.',
          'Malformed or unsupported local records are isolated and left untouched rather than deleted.',
          'Execution outputs from Python and Lean stay in RAM only and are never written to IndexedDB or backup files.',
        ],
      },
      {
        id: 'backup-export-import',
        heading: 'Portable Backup v2 & Lossless Backup v3',
        paragraphs: [
          'Open Backup & Import from the sidebar or Research Home to export all local notebooks or selectively import a backup file with duplicate detection:',
        ],
        bullets: [
          'Smart export automatically uses Backup v2 (research-notebooks-backup-v2.json) for Markdown-only libraries or lossless Backup v3 (research-notebooks-backup-v3.json) whenever Plot, Python, or Lean cells are present.',
          'Import supports Backup v1, v2, and v3 files, previews exact duplicates and possible matches before writing anything, and never auto-executes imported code cells.',
          'Backups intentionally omit cloud links, authentication tokens, and transient execution outputs for clean portability.',
        ],
      },
      {
        id: 'upgrade-precautions',
        heading: 'Backup precautions before upgrades or browser cleanup',
        paragraphs: [
          'Uninstalling or upgrading the Windows Sigmath desktop binaries does not touch your browser IndexedDB storage. However, clearing site data in Edge/Chrome/Firefox will erase browser-local notebooks. Export a Backup JSON file periodically and before major system maintenance.',
        ],
      },
    ],
    related: [
      {
        href: '/docs/cloud',
        label: 'Optional Cloud Account',
        summary: 'Understand how local IndexedDB storage remains separate from optional cloud records.',
      },
      {
        href: '/docs/troubleshooting',
        label: 'Troubleshooting',
        summary: 'Recovering notebooks across different localhost ports or browser profiles.',
      },
    ],
  },
  {
    slug: 'local-agent',
    href: '/docs/local-agent',
    category: 'workspace',
    title: 'Local Agent, Host Manager & Pairing',
    navTitle: 'Local Agent',
    description:
      'How Sigmath Host Manager serves the local notebook, separates Diagnostic and Experimental modes, pairs your browser, and reviews every run.',
    lead: 'Sigmath Host Manager is the local Windows control window that starts the loopback server, manages optional runtimes, and enforces explicit browser pairing and per-run code review.',
    statusBadge: 'Windows x64',
    sections: [
      {
        id: 'host-modes',
        heading: 'Diagnostic only (default) vs. Experimental execution',
        paragraphs: [
          'Sigmath Host Manager provides two explicit operating modes:',
        ],
        table: {
          caption: 'Host Manager operating modes',
          headers: ['Mode', 'What works', 'Code execution'],
          rows: [
            ['Diagnostic only (default)', 'Serves notebook web app at http://127.0.0.1:5173, authenticated pairing, status/probe diagnostics', 'Disabled — Python Run and Lean Check Proof remain unavailable'],
            ['Experimental execution (Python / Lean)', 'Everything above plus optional single-cell Python 3 and core Lean 4 execution when runtimes are ready', 'Opt-in manual runs with native Windows review prompt on every single run'],
          ],
        },
      },
      {
        id: 'pairing-flow',
        heading: 'How browser pairing works',
        paragraphs: [
          'Even on localhost, the browser notebook never receives automatic access to the host. Pairing is always explicit and short-lived:',
        ],
        steps: [
          'Click Start in Sigmath Host Manager, then click Open Notebook to load http://127.0.0.1:5173.',
          'In the notebook sidebar, click Local Agent -> Connect Local Agent.',
          'Confirm that the origin shown in Sigmath Host Manager is http://127.0.0.1:5173 and matches the pairing code in the browser.',
          'Click Approve (or Deny) in Sigmath Host Manager before the 60-second pairing request expires.',
          'The paired session capability stays in browser memory only (never localStorage or IndexedDB) and expires after 10 minutes or when the host stops.',
        ],
      },
      {
        id: 'per-run-review',
        heading: 'Separate per-run native Windows review',
        paragraphs: [
          'Pairing only authorizes communication with the host — it does NOT pre-approve running code. Every time you click Run (Python) or Check Proof (Lean), the host opens a native Windows review dialog displaying the exact immutable source text and SHA-256 digest. Denying the prompt leaves your notebook untouched and launches no subprocess.',
        ],
      },
    ],
    related: [
      {
        href: '/docs/installation',
        label: 'Installation & Runtimes',
        summary: 'Setting up Host Manager and Runtime Provisioner on Windows x64.',
      },
      {
        href: '/docs/security-and-limitations',
        label: 'Security & Limitations',
        summary: 'Loopback origin checks, session expiry, and execution trust boundaries.',
      },
    ],
  },
  {
    slug: 'cloud',
    href: '/docs/cloud',
    category: 'workspace',
    title: 'Optional Cloud Account & Sharing',
    navTitle: 'Cloud Account',
    description:
      'What optional Google sign-in provides today, what remains disabled, and why local guest mode stays fully offline.',
    lead: 'You never need an account to install, download, or use Sigmath Notebook. Optional Google sign-in manages cloud notebook metadata records and private sharing links separately from your local files.',
    statusBadge: 'Optional · Sync disabled',
    sections: [
      {
        id: 'guest-vs-cloud',
        heading: 'Local guest mode vs. signed-in cloud account',
        paragraphs: [
          'By default, Sigmath runs in local guest mode with zero network requests for writing, plotting, local execution, or backups. You can sign in with Google from the Cloud Account dialog or the /account page only if you want optional cloud notebook metadata and private sharing.',
        ],
        bullets: [
          'Signing in with Google never uploads your local IndexedDB notebooks automatically.',
          'Downloads and documentation never require a cloud account or sign-in.',
          'Cloud account sessions use HttpOnly hashed session cookies verified against the separate cloud API — local desktop tools never receive database credentials.',
          'Private sharing uses single-use hashed invitation links (#invite=...) with owner, editor, and viewer roles.',
        ],
      },
      {
        id: 'sync-status',
        heading: 'Current cloud synchronization status',
        paragraphs: [
          'While deterministic document synchronization infrastructure exists in the codebase, server-side cloud document sync remains intentionally disabled by default (CLOUD_DOCUMENT_SYNC_ENABLED=false). Multi-cell Schema v3 cloud sync and automated conflict merge-apply are not yet activated for public use.',
        ],
        callout: {
          tone: 'info',
          title: 'Use Backup v3 for cross-device transfer today',
          body: 'Until cloud document sync is formally enabled, use Backup & Import (JSON Backup v2/v3) to copy notebooks between browsers or devices.',
        },
      },
    ],
    related: [
      {
        href: '/account',
        label: 'Cloud Account Page',
        summary: 'Check your optional Google sign-in status or sign out.',
      },
      {
        href: '/docs/storage-and-backup',
        label: 'Storage & Backup v2/v3',
        summary: 'Move notebooks reliably without cloud sync.',
      },
    ],
  },
  {
    slug: 'troubleshooting',
    href: '/docs/troubleshooting',
    category: 'reference',
    title: 'Troubleshooting',
    navTitle: 'Troubleshooting',
    description:
      'Practical fixes for Windows Host Manager startup, Runtime Provisioner locks, pairing timeouts, missing runtimes, and port conflicts.',
    lead: 'Most setup issues come from an active host locking runtime setup, an expired 10-minute pairing session, unsaved notebook edits, or another process using port 5173.',
    statusBadge: 'Diagnostic guide',
    sections: [
      {
        id: 'runtime-provisioner-busy',
        heading: 'Runtime Provisioner says the host is running or busy',
        paragraphs: [
          'Sigmath uses an exclusive Windows lifecycle lock so runtimes cannot be modified while a local host is serving or executing code.',
        ],
        steps: [
          'Switch to Sigmath Host Manager and click Stop.',
          'Wait for the status indicator to show Stopped.',
          'Click Refresh in Sigmath Runtime Provisioner (or reopen Setup Runtimes...) and retry Install / Repair Selected.',
        ],
      },
      {
        id: 'diagnostic-only-mode',
        heading: 'Python Run or Lean Check Proof says "Diagnostic-only host"',
        paragraphs: [
          'Sigmath Host Manager defaults to Diagnostic only (default) for safety. In Diagnostic mode, editing and plotting work normally, but code execution endpoints are intentionally turned off.',
        ],
        steps: [
          'In Sigmath Host Manager, click Stop.',
          'Select Experimental execution (Python / Lean).',
          'Click Start, then return to your browser and reconnect via Local Agent -> Connect Local Agent.',
        ],
      },
      {
        id: 'button-disabled-saved-edges',
        heading: 'Run or Check Proof is disabled even when connected',
        paragraphs: [
          'Check the tooltip or inline notice next to the cell button. Standalone execution requires all of the following:',
        ],
        bullets: [
          'The corresponding runtime (Python 3 or Lean 4) must report Ready in Local Agent.',
          'The notebook must have no unsaved changes — click Save notebook first.',
          'The notebook must be an unlinked local notebook.',
          'The cell must have zero incoming data dependency edges in the Dependency Inspector.',
          'No other Python or Lean cell can currently be running (single shared execution slot).',
        ],
      },
      {
        id: 'port-5173-conflict',
        heading: 'Local host cannot bind http://127.0.0.1:5173',
        paragraphs: [
          'Another local application (such as a Vite dev server) or a Windows WinNAT excluded port range may already hold port 5173.',
        ],
        bullets: [
          'Close any other local dev server listening on port 5173, then click Start again in Sigmath Host Manager.',
          'If Windows Hyper-V / WSL reserved port 5173, check excluded port ranges in PowerShell (netsh interface ipv4 show excludedportrange protocol=tcp) before restarting.',
        ],
      },
      {
        id: 'session-expired-or-disconnected',
        heading: 'Session expired or host disconnected mid-run',
        paragraphs: [
          'Paired sessions last at most 10 minutes and end immediately if the host stops. Click Local Agent -> Connect Local Agent and approve the new code in Sigmath Host Manager.',
          'If the host disconnected while Python or Lean was actively running, process cleanup cannot be confirmed over the broken connection — inspect Sigmath Host Manager diagnostics before reconnecting.',
        ],
      },
    ],
    related: [
      {
        href: '/docs/local-agent',
        label: 'Local Agent & Host Manager',
        summary: 'Review modes, pairing steps, and session lifetimes.',
      },
      {
        href: '/docs/installation',
        label: 'Installation & Runtimes',
        summary: 'Repairing managed runtimes and verifying disk/path requirements.',
      },
    ],
  },
  {
    slug: 'security-and-limitations',
    href: '/docs/security-and-limitations',
    category: 'reference',
    title: 'Security Model & Known Limitations',
    navTitle: 'Security & Limitations',
    description:
      'Transparent security boundaries, non-sandbox local execution disclosure, proof-checking scope, and unimplemented capabilities.',
    lead: 'Sigmath Notebook is designed for transparent, local-first mathematical research. Understanding its exact security boundaries and current preview limitations is essential before running code.',
    statusBadge: 'Important disclosure',
    sections: [
      {
        id: 'execution-trust-boundary',
        heading: 'Trusted owner-reviewed execution (NOT a hostile-code sandbox)',
        paragraphs: [
          'Python 3 and Lean 4 execute directly on your Windows machine inside a Windows Job Object with memory, CPU, wall-clock, source-size, and output limits. Every run requires explicit pairing and a separate native Windows review confirmation.',
          'However, Job Object resource limits are NOT a hostile-code security sandbox. Approved Python code and Lean 4 metaprogramming run with your local Windows user account permissions. Do NOT approve or execute untrusted notebooks from unknown authors.',
        ],
        callout: {
          tone: 'caution',
          title: 'Never run untrusted code',
          body: 'Opening or importing a notebook never executes code automatically. Always inspect the full source shown in the native Windows review dialog before approving any Python or Lean run.',
        },
      },
      {
        id: 'proof-checking-boundary',
        heading: 'Lean checking vs. formal proof certification',
        paragraphs: [
          'Numeric Python computation is never presented as a formal proof. Likewise, Lean 4 cell checking runs standalone core Lean 4.35.0 (--trust=0 --threads=1 --json) and reports compiler diagnostics only.',
          'An "Accepted by Lean" result does not audit custom axioms, sorry/admit workarounds in complex files, or metaprogramming side effects, and does not constitute theorem-level formal verification certification.',
        ],
      },
      {
        id: 'distribution-integrity',
        heading: 'Installer & runtime integrity status',
        paragraphs: [
          'Provisioned Python and Lean archives are fetched over HTTPS from pinned upstream URLs and checked against pinned SHA-256 digests before extraction, followed by per-file executable and PE x64 checks.',
          'Current release caveats are disclosed openly:',
        ],
        bullets: [
          'Authenticode code signing is not active yet for preview Windows builds; public download remains gated until release authorization.',
          'Clean disposable Windows VM installation testing is tracked as a release gate prior to general availability.',
          'Upstream leanprover/lean4 v4.35.0 archives do not provide detached GPG or Sigstore signatures; Sigmath pins exact SHA-256 hashes of the archive and 23 core toolchain files.',
          'The Runtime Provisioner transaction journal protects against process termination or crash recovery, not sudden hardware power loss on volatile write-back caches.',
        ],
      },
      {
        id: 'not-implemented-yet',
        heading: 'Explicitly unimplemented capabilities',
        paragraphs: [
          'The following features are NOT implemented in the current Windows-first preview:',
        ],
        bullets: [
          'Mathlib and interactive Lean Infoview tactic state panels.',
          'Parametric 2D, polar 2D, and 3D plot renderers (only Cartesian y = f(x) is implemented).',
          'Dependency-scheduled multi-cell execution (cells run standalone only).',
          'Active public cloud document synchronization and multi-cell cloud sync.',
          'macOS and Linux native installers and local host managers.',
          'Real-time collaborative editing.',
        ],
      },
    ],
    related: [
      {
        href: '/releases',
        label: 'Release History & Gates',
        summary: 'Track milestone verification status and release gates.',
      },
      {
        href: '/docs/installation',
        label: 'Installation & Runtimes',
        summary: 'Safe per-user Windows installation and SHA-256 verification.',
      },
    ],
  },
]);

export function getDocPageBySlug(slug: string): DocPage | null {
  const normalized = slug.replace(/^\/+|\/+$/g, '');
  return DOC_PAGES.find((page) => page.slug === normalized) ?? null;
}

export function getGroupedDocs(): readonly DocCategoryGroup[] {
  return DOC_CATEGORIES.map((category) => ({
    id: category.id,
    label: category.label,
    pages: DOC_PAGES.filter((page) => page.category === category.id),
  }));
}

export function getAdjacentDocs(href: string): {
  readonly prev: DocPage | null;
  readonly next: DocPage | null;
} {
  const index = DOC_PAGES.findIndex((page) => page.href === href);
  if (index === -1) return { prev: null, next: null };
  return {
    prev: index > 0 ? DOC_PAGES[index - 1] : null,
    next: index < DOC_PAGES.length - 1 ? DOC_PAGES[index + 1] : null,
  };
}
