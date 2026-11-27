/**
 * Authoritative product capability matrix for Sigmath Notebook public pages and docs.
 *
 * Every status reflects verified implementation reality — never marketing claims.
 */

export type CapabilityStatus =
  | 'implemented_verified'
  | 'implemented_experimental'
  | 'implemented_disabled'
  | 'planned_unsupported'
  | 'pending_release_auth';

export interface ProductCapability {
  readonly id: string;
  readonly name: string;
  readonly status: CapabilityStatus;
  readonly statusLabel: string;
  readonly summary: string;
  readonly scopeNote: string;
}

export const PRODUCT_CAPABILITIES: readonly ProductCapability[] = Object.freeze([
  {
    id: 'markdown-latex',
    name: 'Markdown + LaTeX Authoring',
    status: 'implemented_verified',
    statusLabel: 'Available offline',
    summary: 'Write structured mathematical prose with inline ($...$) and display ($$...$$) LaTeX rendered locally via KaTeX.',
    scopeNote: 'Works completely offline in the browser with no local runtime or cloud account required.',
  },
  {
    id: 'interactive-plot',
    name: 'Interactive Cartesian 2D Plot',
    status: 'implemented_verified',
    statusLabel: 'Available offline',
    summary: 'Plot real-valued functions y = f(x) using a bounded AST evaluator with SVG rendering, discontinuity handling, pan, zoom, and reset.',
    scopeNote: 'Cartesian 2D (y = f(x)) only. Parametric 2D and polar 2D plot renderers are not implemented yet.',
  },
  {
    id: 'python-local',
    name: 'Local Python 3 Computation',
    status: 'implemented_experimental',
    statusLabel: 'Windows x64 experimental',
    summary: 'Run standalone saved Python cells locally with pinned CPython 3.13.18 under manual per-run native Windows review.',
    scopeNote: '128 MiB committed memory, 2 s CPU, 5 s wall clock, 8,192 B source, 64 KiB output. Trusted owner-reviewed local execution (not a hostile-code sandbox).',
  },
  {
    id: 'lean-local',
    name: 'Local Core Lean 4 Checking',
    status: 'implemented_experimental',
    statusLabel: 'Windows x64 experimental',
    summary: 'Check standalone saved Lean 4 cells locally with pinned core Lean 4.35.0 (--trust=0 --threads=1 --json) and structured diagnostics.',
    scopeNote: '512 MiB committed memory, 5 s CPU, 10 s wall clock, 8,192 B source, 64 KiB output. Core Lean only: Mathlib and Lean Infoview are not included; checking is not theorem-level certification.',
  },
  {
    id: 'dependencies-inspector',
    name: 'Dependency Graph & Inspector',
    status: 'implemented_verified',
    statusLabel: 'Available offline',
    summary: 'Organize notebooks with acyclic data dependencies and bidirectional conceptual reference links, stale indicators, and missing-parent alerts.',
    scopeNote: 'Execution is manual by default. Dependency-scheduled multi-cell execution is not implemented yet; cells with incoming data edges cannot run standalone yet.',
  },
  {
    id: 'local-storage-backup',
    name: 'Local IndexedDB Storage & Backup v2 / v3',
    status: 'implemented_verified',
    statusLabel: 'Available offline',
    summary: 'Notebooks save locally in browser IndexedDB (research-notebooks) and export/import cleanly as portable JSON backups.',
    scopeNote: 'Backups exclude cloud links, execution outputs, and credentials. Storage is per browser origin.',
  },
  {
    id: 'windows-installer',
    name: 'Windows x64 Installer & Runtime Provisioner',
    status: 'pending_release_auth',
    statusLabel: 'Pending public release',
    summary: 'Per-user Windows x64 installer (~4.5 MiB core) paired with Host Manager and optional HTTPS Runtime Provisioner for Python and Lean.',
    scopeNote:
      'Public download stays unavailable until the final integrated installer passes installed acceptance, clean Windows VM verification, Authenticode signing, and explicit owner authorization.',
  },
  {
    id: 'cloud-account',
    name: 'Optional Google Cloud Account & Sharing',
    status: 'implemented_disabled',
    statusLabel: 'Optional · sync disabled',
    summary: 'Optional Google sign-in manages cloud notebook metadata records and private sharing links.',
    scopeNote: 'Signing in never uploads local notebooks automatically. Full cloud document synchronization remains disabled by default.',
  },
  {
    id: 'macos-linux',
    name: 'macOS & Linux Desktop Installers',
    status: 'planned_unsupported',
    statusLabel: 'Not available yet',
    summary: 'Native installers, Host Manager, and supervised local runtimes are currently Windows x64 only.',
    scopeNote: 'macOS and Linux support is planned for later milestones after the Windows-first demonstration.',
  },
]);
