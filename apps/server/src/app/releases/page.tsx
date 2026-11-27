import type { Metadata } from 'next';
import Link from 'next/link';
import {
  INTERNAL_MILESTONE_HISTORY,
  resolvePublicReleaseState,
} from '@/lib/releases';
import { buildCanonicalUrl, resolveSiteMetadataConfig } from '@/lib/siteConfig';

export const dynamic = 'force-dynamic';

export function generateMetadata(): Metadata {
  const site = resolveSiteMetadataConfig();
  const canonical = buildCanonicalUrl(site, '/releases');
  return {
    title: 'Releases & Verification Gates',
    description:
      'Transparent release status, internal prototype milestones, and remaining public distribution gates for Sigmath Notebook.',
    alternates: canonical ? { canonical } : undefined,
  };
}

export default function ReleasesPage() {
  const releaseState = resolvePublicReleaseState();

  return (
    <div className="page-container">
      <header className="subpage-header">
        <p className="eyebrow">Release Catalog</p>
        <h1 className="subpage-title">Releases &amp; Verification Gates</h1>
        <p className="subpage-lead">
          Sigmath Notebook distinguishes internal engineering prototypes from authorized public
          downloads. Every release gate and caveat below is reported honestly.
        </p>
      </header>

      <section className="card" aria-labelledby="current-gate-heading" style={{ marginBottom: 36 }}>
        <div>
          <h2 id="current-gate-heading" className="card-title">
            {releaseState.status === 'available'
              ? `Current public release: Windows x64 Preview ${releaseState.release.version}`
              : 'No public installer published yet'}
          </h2>
          <p className="card-lead">
            {releaseState.status === 'available'
              ? `Published ${releaseState.release.publishedAt} (${releaseState.release.sizeDisplay}). Verify checksums on the Download page before installing.`
              : releaseState.summary}
          </p>
        </div>
        <div className="btn-row">
          <Link href="/download" className="btn btn-primary">
            Open Download Center
          </Link>
          <Link href="/docs/security-and-limitations" className="btn">
            Security &amp; Limitations
          </Link>
        </div>
      </section>

      <section aria-labelledby="milestones-heading">
        <div className="section-header">
          <p className="eyebrow">Milestone History</p>
          <h2 id="milestones-heading" className="section-title">
            Pending release gates &amp; internal engineering milestones
          </h2>
          <p className="section-lead">
            Verification results below are tracked strictly per milestone and per binary candidate —
            separate builds are never combined into a single release claim, and cloud document
            synchronization remains disabled by default.
          </p>
        </div>

        <div className="timeline-stack">
          {INTERNAL_MILESTONE_HISTORY.map((entry) => (
            <article key={entry.id} className="milestone-card">
              <div className="milestone-head">
                <h3 className="milestone-title">{entry.label}</h3>
              </div>
              <p className="milestone-meta">
                <span>
                  <strong>Status:</strong> {entry.distributionLabel}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  <strong>Date:</strong> {entry.date}
                </span>
              </p>
              <p style={{ margin: 0, fontSize: 14.5, color: 'var(--text-secondary)' }}>
                {entry.summary}
              </p>

              <div className="two-card-grid" style={{ marginTop: 4 }}>
                <div>
                  <h4 style={{ margin: '0 0 6px', fontSize: 13, fontWeight: 600 }}>
                    Verified work
                  </h4>
                  <ul className="note-list">
                    {entry.highlights.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <h4 style={{ margin: '0 0 6px', fontSize: 13, fontWeight: 600 }}>
                    Known caveats &amp; open gates
                  </h4>
                  <ul className="note-list">
                    {entry.caveats.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
