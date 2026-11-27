import type { Metadata } from 'next';
import Link from 'next/link';
import { PRODUCT_CAPABILITIES } from '@/lib/productCapabilities';
import { buildCanonicalUrl, resolveSiteMetadataConfig } from '@/lib/siteConfig';

export function generateMetadata(): Metadata {
  const site = resolveSiteMetadataConfig();
  const canonical = buildCanonicalUrl(site, '/');
  return {
    title: 'Sigmath Notebook — Local-First Mathematical Research Notebook',
    description:
      'Write mathematics with KaTeX, explore interactive 2D plots, compute locally in Python 3, and check standalone core Lean 4 proofs on Windows x64.',
    alternates: canonical ? { canonical } : undefined,
  };
}

const CORE_ACTIVITIES = [
  {
    kicker: '01 · Write',
    title: 'Markdown + LaTeX',
    body: 'Compose structured mathematical exposition with inline ($...$) and display ($$...$$) LaTeX rendered locally via KaTeX.',
    note: 'Works 100% offline in the browser with no external services.',
    href: '/docs/cells/markdown',
  },
  {
    kicker: '02 · Explore',
    title: 'Interactive 2D Plot',
    body: 'Plot real-valued functions y = f(x) with a safe bounded AST evaluator, discontinuity segmentation, drag-to-pan, zoom, and reset.',
    note: 'Cartesian 2D offline SVG plots. Parametric & polar 2D are planned.',
    href: '/docs/cells/plot',
  },
  {
    kicker: '03 · Compute',
    title: 'Local Python 3',
    body: 'Run standalone saved Python cells on Windows x64 using pinned CPython 3.13.18 with per-run native review and resource limits.',
    note: 'Experimental Windows x64 · 128 MiB / 2 s CPU / 5 s wall clock.',
    href: '/docs/cells/python',
  },
  {
    kicker: '04 · Verify',
    title: 'Core Lean 4 Checking',
    body: 'Check standalone core Lean 4 proofs locally with pinned Lean 4.35.0 (--trust=0 --threads=1 --json) and structured diagnostics.',
    note: 'Experimental Windows x64 · Core Lean only (no Mathlib, no Infoview).',
    href: '/docs/cells/lean',
  },
] as const;

const INSTALL_WORKFLOW = [
  {
    step: 'Step 01',
    title: 'Install core app (~4.5 MiB)',
    body: 'Per-user Windows x64 installer with zero administrator prompts and zero PATH modifications.',
  },
  {
    step: 'Step 02',
    title: 'Setup Runtimes (optional)',
    body: 'Use Sigmath Runtime Provisioner to fetch SHA-256 verified Python 3 (~21 MiB) and/or core Lean 4 (~594 MiB).',
  },
  {
    step: 'Step 03',
    title: 'Start Host Manager',
    body: 'Choose Diagnostic only (default) for writing & plotting, or Experimental execution (Python / Lean), then click Start.',
  },
  {
    step: 'Step 04',
    title: 'Pair & review every run',
    body: 'Open http://127.0.0.1:5173, approve pairing in Host Manager, and review each code run in a native Windows prompt.',
  },
] as const;

export default function ProductHomePage() {
  return (
    <div className="page-container">
      <section className="hero-section" aria-labelledby="hero-heading">
        <div className="hero-header">
          <h1 id="hero-heading" className="hero-title">
            A local-first notebook for mathematical writing, plotting, Python, and Lean 4.
          </h1>
          <p className="hero-lead">
            Sigmath Notebook brings mathematical prose, interactive Cartesian 2D curves, local
            CPython computation, and standalone core Lean 4 proof checking into one transparent
            workspace running on your own computer.
          </p>
          <div className="btn-row">
            <Link href="/download" className="btn btn-primary">
              Get Sigmath
            </Link>
            <Link href="/docs" className="btn">
              Read Documentation
            </Link>
            <Link href="/docs/getting-started" className="btn">
              Try the Demo Walkthrough
            </Link>
          </div>
        </div>

        <div className="screenshot-showcase" aria-label="Authentic Sigmath Notebook screenshots">
          <figure className="screenshot-figure">
            <img
              src="/screenshots/workspace-python-lean-light.png"
              alt="Sigmath Notebook editor displaying the Sum of Squares demo notebook with CPython 3.13.18 computing [1, 4, 9, 16] and 30 and Lean 4.35.0 accepting theorem sum_first_four."
              width={1440}
              height={960}
              loading="eager"
              decoding="async"
            />
            <figcaption className="screenshot-caption">
              <strong>Real local execution on Windows x64:</strong> the built-in{' '}
              <em>Sum of Squares — A Mathematical Exploration</em> demo running pinned CPython
              3.13.18 and core Lean 4.35.0 after explicit native review.
            </figcaption>
          </figure>

          <figure className="screenshot-figure">
            <img
              src="/screenshots/workspace-markdown-plot-light.png"
              alt="Sigmath Notebook interactive Cartesian 2D plot of f(x) = x^2 over x in [-4, 4] above Python 3 and Lean 4 cells."
              width={1440}
              height={960}
              loading="lazy"
              decoding="async"
            />
            <figcaption className="screenshot-caption">
              <strong>Offline-ready plotting &amp; authoring:</strong> interactive Cartesian 2D
              SVG graph of <code>x^2</code> with transient pan/zoom, collapsible settings, and
              offline syntax-highlighted code cells.
            </figcaption>
          </figure>
        </div>
      </section>

      <section className="home-section" aria-labelledby="four-activities-heading">
        <div className="section-header">
          <p className="eyebrow">Four Core Cell Types</p>
          <h2 id="four-activities-heading" className="section-title">
            Write, explore, compute, and check in one notebook
          </h2>
          <p className="section-lead">
            Every cell type has clear boundaries: writing and plotting work offline anywhere, while
            Python and Lean run strictly on your device under manual review.
          </p>
        </div>

        <div className="four-card-grid">
          {CORE_ACTIVITIES.map((item) => (
            <article key={item.title} className="feature-card">
              <span className="feature-card-kicker">{item.kicker}</span>
              <h3>{item.title}</h3>
              <p>{item.body}</p>
              <div className="feature-card-note">
                {item.note}{' '}
                <Link href={item.href}>Learn more →</Link>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="home-section" aria-labelledby="architecture-heading">
        <div className="section-header">
          <p className="eyebrow">Designed for Trust &amp; Clarity</p>
          <h2 id="architecture-heading" className="section-title">
            Local-first storage, explicit dependencies, optional cloud
          </h2>
          <p className="section-lead">
            Nothing executes automatically on open or import, and local notebooks stay privately on
            your machine unless you explicitly export or share them.
          </p>
        </div>

        <div className="two-card-grid">
          <article className="feature-card">
            <span className="feature-card-kicker">Storage &amp; Portability</span>
            <h3>Private local IndexedDB &amp; lossless Backup v2 / v3</h3>
            <p>
              Notebooks save privately in browser IndexedDB (<code>research-notebooks</code>) with
              multi-tab conflict protection and one-click JSON export/import. Signing in with Google
              is completely optional and never uploads local notebooks automatically — cloud
              document synchronization remains disabled by default.
            </p>
            <div className="feature-card-note">
              <Link href="/docs/storage-and-backup">Storage &amp; Backup guide</Link> ·{' '}
              <Link href="/docs/cloud">Cloud account boundaries</Link>
            </div>
          </article>

          <article className="feature-card">
            <span className="feature-card-kicker">Notebook Structure</span>
            <h3>Acyclic data dependencies &amp; conceptual references</h3>
            <p>
              Track directed execution dependencies and bidirectional conceptual references in the
              Dependency Inspector. Cycles on data edges are prevented, stale downstream cells are
              flagged, and deleting a parent never silently deletes its descendants. Execution is
              manual by default; dependency-scheduled multi-cell runs are planned for a future
              milestone.
            </p>
            <div className="feature-card-note">
              <Link href="/docs/dependencies">Dependency Inspector guide</Link> ·{' '}
              <Link href="/docs/security-and-limitations">Security &amp; limitations</Link>
            </div>
          </article>
        </div>
      </section>

      <section className="home-section" aria-labelledby="install-workflow-heading">
        <div className="section-header">
          <p className="eyebrow">Windows x64 Workflow</p>
          <h2 id="install-workflow-heading" className="section-title">
            From lightweight core install to optional local runtimes
          </h2>
          <p className="section-lead">
            Install only the ~4.5 MiB core app if you just want Markdown and plotting, or add
            pinned Python 3 and core Lean 4 independently through the native Runtime Provisioner.
          </p>
        </div>

        <ol className="workflow-grid">
          {INSTALL_WORKFLOW.map((item) => (
            <li key={item.step} className="workflow-step">
              <span className="workflow-step-num" aria-hidden="true">
                {item.step}
              </span>
              <h3>{item.title}</h3>
              <p>{item.body}</p>
            </li>
          ))}
        </ol>

        <div className="btn-row" style={{ marginTop: 22 }}>
          <Link href="/download" className="btn btn-primary">
            View Download &amp; Runtime Sizes
          </Link>
          <Link href="/docs/installation" className="btn">
            Read Installation Guide
          </Link>
        </div>
      </section>

      <section className="home-section" aria-labelledby="truthful-status-heading">
        <div className="section-header">
          <p className="eyebrow">Implementation Status</p>
          <h2 id="truthful-status-heading" className="section-title">
            What works today and what remains planned
          </h2>
          <p className="section-lead">
            Sigmath Notebook is in a bounded Windows-first preview. Every capability below reflects
            verified implementation status.
          </p>
        </div>

        <div className="doc-table-wrap">
          <table className="data-table">
            <caption>Current Sigmath Notebook capability matrix</caption>
            <thead>
              <tr>
                <th scope="col">Capability</th>
                <th scope="col">Status</th>
                <th scope="col">Scope &amp; Boundaries</th>
              </tr>
            </thead>
            <tbody>
              {PRODUCT_CAPABILITIES.map((cap) => (
                <tr key={cap.id}>
                  <td>
                    <strong>{cap.name}</strong>
                  </td>
                  <td>{cap.statusLabel}</td>
                  <td>{cap.scopeNote}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
