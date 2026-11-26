/**
 * RELEASE-01C-WEB — Trusted Platform Documentation Link Resolver & Offline Fallback.
 *
 * Security & truthfulness invariants:
 * - External product documentation / download links are enabled ONLY when
 *   `VITE_SIGMATH_PLATFORM_ORIGIN` is explicitly configured as a valid HTTPS origin
 *   or an explicit local loopback development origin.
 * - Never hardcodes a development server port or invented production domain.
 * - Always provides concise built-in offline setup & usage guidance when unconfigured or offline.
 */

export interface PlatformDocLink {
  readonly id: string;
  readonly label: string;
  readonly path: string;
  readonly description: string;
}

export interface OfflineHelpSection {
  readonly id: string;
  readonly title: string;
  readonly items: readonly string[];
}

export const PLATFORM_DOC_LINKS: readonly PlatformDocLink[] = Object.freeze([
  {
    id: 'docs',
    label: 'Documentation Overview',
    path: '/docs',
    description: 'Guides for all four cell types, dependencies, storage, and local runtimes.',
  },
  {
    id: 'installation',
    label: 'Windows Installation & Runtimes',
    path: '/docs/installation',
    description: 'Host Manager, Runtime Provisioner, disk sizes, and offline repair.',
  },
  {
    id: 'getting-started',
    label: 'Getting Started & Demo Walkthrough',
    path: '/docs/getting-started',
    description: 'Step-by-step tour of the four-cell Sum of Squares notebook.',
  },
  {
    id: 'troubleshooting',
    label: 'Troubleshooting',
    path: '/docs/troubleshooting',
    description: 'Fixing Diagnostic-only mode, host-busy locks, pairing, and port 5173.',
  },
  {
    id: 'security',
    label: 'Security & Known Limitations',
    path: '/docs/security-and-limitations',
    description: 'Owner-reviewed local execution boundaries and current preview limits.',
  },
  {
    id: 'download',
    label: 'Download & Releases',
    path: '/download',
    description: 'Windows x64 release status, checksums, and platform availability.',
  },
]);

export const OFFLINE_HELP_SECTIONS: readonly OfflineHelpSection[] = Object.freeze([
  {
    id: 'offline-editing',
    title: 'Works completely offline (no host or account needed)',
    items: [
      'Markdown + LaTeX cells render inline ($...$) and display ($$...$$) equations locally with KaTeX.',
      'Interactive Plot cells render Cartesian 2D functions y = f(x) offline with pan, zoom, and reset.',
      'Notebooks save privately in browser IndexedDB (research-notebooks) and export as portable Backup v2/v3 JSON files.',
    ],
  },
  {
    id: 'windows-runtimes',
    title: 'Optional Python 3 & Lean 4 setup (Windows x64)',
    items: [
      'Open Sigmath Host Manager on Windows and keep the host Stopped while managing runtimes.',
      'Click Setup Runtimes... to open Sigmath Runtime Provisioner and optionally install pinned Python 3 and/or core Lean 4.',
      'In Sigmath Host Manager, choose Experimental execution (Python / Lean), click Start, and click Open Notebook (http://127.0.0.1:5173).',
      'In this browser app, click Local Agent -> Connect Local Agent, then click Approve in Sigmath Host Manager.',
    ],
  },
  {
    id: 'safety-boundaries',
    title: 'Safety & mathematical boundaries',
    items: [
      'Code never runs automatically when opening, creating, or importing notebooks.',
      'Every Python Run or Lean Check Proof opens a native Windows review window showing the exact source and SHA-256 digest.',
      'Reviewed Python code and Lean metaprogramming run with your local Windows user permissions (not a hostile-code sandbox). Core Lean 4 does not include Mathlib and checking is not formal theorem certification.',
    ],
  },
]);

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]' || lower === '::1';
}

/**
 * Validates an explicit platform origin string.
 * Returns normalized origin without trailing slash, or `null` if unset/invalid.
 */
export function normalizePlatformOrigin(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  if (parsed.search || parsed.hash) return null;
  if (parsed.pathname !== '/' && parsed.pathname !== '') return null;

  const isHttps = parsed.protocol === 'https:';
  const isDevLoopback = parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname);
  if (!isHttps && !isDevLoopback) return null;

  return parsed.origin;
}

/**
 * Reads the configured trusted platform website origin from Vite build-time env.
 * Returns `null` when unconfigured so the app stays cleanly offline without broken links.
 */
export function getConfiguredPlatformOrigin(): string | null {
  const meta = import.meta as { readonly env?: Readonly<Record<string, string | undefined>> };
  return normalizePlatformOrigin(meta.env?.VITE_SIGMATH_PLATFORM_ORIGIN);
}

/**
 * Resolves a validated external documentation URL against a trusted platform origin.
 */
export function resolvePlatformDocUrl(origin: string | null, path: string): string | null {
  const normalizedOrigin = normalizePlatformOrigin(origin);
  if (!normalizedOrigin) return null;
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('://')) return null;
  return `${normalizedOrigin}${path}`;
}
