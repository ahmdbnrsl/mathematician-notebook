import type { Metadata } from 'next';
import Link from 'next/link';
import {
  buildPlatformSupportMatrix,
  CORE_APP_APPROX_SIZE,
  OPTIONAL_RUNTIME_SPECS,
  resolvePublicReleaseState,
} from '@/lib/releases';
import { buildCanonicalUrl, resolveSiteMetadataConfig } from '@/lib/siteConfig';

export const dynamic = 'force-dynamic';

export function generateMetadata(): Metadata {
  const site = resolveSiteMetadataConfig();
  const canonical = buildCanonicalUrl(site, '/download');
  return {
    title: 'Download Sigmath Notebook',
    description:
      'Windows x64 installer release status, SHA-256 verification guidance, optional Python 3 and core Lean 4 runtime sizes, and platform availability.',
    alternates: canonical ? { canonical } : undefined,
  };
}

export default function DownloadPage() {
  const releaseState = resolvePublicReleaseState();
  const platforms = buildPlatformSupportMatrix(releaseState);

  return (
    <div className="page-container">
      <header className="subpage-header">
        <p className="eyebrow">Download Center</p>
        <h1 className="subpage-title">Download Sigmath Notebook</h1>
        <p className="subpage-lead">
          Windows x64 per-user installer ({CORE_APP_APPROX_SIZE} core application) with optional,
          independently provisioned Python 3 and core Lean 4 runtimes. No cloud account is ever
          required to download or use Sigmath locally.
        </p>
      </header>

      <section className="card" aria-labelledby="download-status-heading">
        {releaseState.status === 'available' ? (
          <>
            <div>
              <h2 id="download-status-heading" className="card-title">
                {releaseState.release.filename} (v{releaseState.release.version})
              </h2>
              <p className="card-lead">
                Authorized per-user Windows 10 / 11 (x64) installer. Does not require administrator
                privileges or modify your system PATH.
              </p>
            </div>

            <div className="btn-row">
              <a
                href={releaseState.release.downloadUrl}
                className="btn btn-primary"
                rel="noopener noreferrer"
              >
                Download {releaseState.release.filename} ({releaseState.release.sizeDisplay})
              </a>
              <Link href="/docs/installation" className="btn">
                Installation Guide
              </Link>
              {releaseState.release.notesUrl ? (
                <a
                  href={releaseState.release.notesUrl}
                  className="btn"
                  rel="noopener noreferrer"
                >
                  Release Notes
                </a>
              ) : null}
            </div>

            <div>
              <p style={{ margin: '0 0 6px', fontSize: 13, fontWeight: 600 }}>
                Published SHA-256 checksum
              </p>
              <div className="checksum-box" data-testid="release-sha256">
                {releaseState.release.sha256}
              </div>
            </div>

            <dl className="meta-grid">
              <dt>Platform &amp; architecture</dt>
              <dd>Windows 10 / 11 (x64)</dd>
              <dt>Version</dt>
              <dd>{releaseState.release.version}</dd>
              <dt>Installer size</dt>
              <dd>{releaseState.release.sizeDisplay}</dd>
              <dt>Published</dt>
              <dd>{releaseState.release.publishedAt}</dd>
              <dt>Commit</dt>
              <dd>
                <code>{releaseState.release.commitSha}</code>
              </dd>
              <dt>Signing status</dt>
              <dd>Authenticode signed</dd>
              <dt>Clean Windows VM check</dt>
              <dd>Verified on clean Windows x64 VM</dd>
            </dl>
          </>
        ) : (
          <>
            <div>
              <h2 id="download-status-heading" className="card-title">
                Windows x64 installer — not yet published
              </h2>
              <p className="card-lead">{releaseState.summary}</p>
              <p className="card-lead">
                Historical internal prototype builds and unverified preview candidates are not
                exposed for public download. A direct installer link and verified SHA-256 checksum
                will appear here once the final signed installer passes clean-VM verification and
                explicit release authorization.
              </p>
            </div>

            <div className="btn-row">
              <Link href="/docs/installation" className="btn btn-primary">
                Read Installation Guide
              </Link>
              <Link href="/releases" className="btn">
                View Release History &amp; Gates
              </Link>
              <Link href="/docs/getting-started" className="btn">
                Explore the Four-Cell Demo
              </Link>
            </div>
          </>
        )}
      </section>

      <section className="home-section" aria-labelledby="runtime-sizes-heading">
        <div className="section-header">
          <p className="eyebrow">Optional Local Runtimes</p>
          <h2 id="runtime-sizes-heading" className="section-title">
            Core app stays small; install Python and Lean only if you need them
          </h2>
          <p className="section-lead">
            Markdown + LaTeX, interactive Cartesian 2D plotting, and Backup v2/v3 work with only
            the {CORE_APP_APPROX_SIZE} core app. Optional runtimes are downloaded on demand inside{' '}
            <strong>Sigmath Runtime Provisioner</strong> with pinned SHA-256 verification.
          </p>
        </div>

        <div className="two-card-grid">
          {OPTIONAL_RUNTIME_SPECS.map((rt) => (
            <article key={rt.id} className="feature-card">
              <span className="feature-card-kicker">Optional Runtime · Windows x64</span>
              <h3>{rt.displayName}</h3>
              <p>{rt.optionalNote}</p>
              <dl className="meta-grid">
                <dt>Pinned version</dt>
                <dd>{rt.version}</dd>
                <dt>Archive download</dt>
                <dd>{rt.archiveSizeDisplay}</dd>
                <dt>Disk footprint</dt>
                <dd>{rt.approxDiskDisplay}</dd>
                <dt>Free space check</dt>
                <dd>{rt.requiredFreeDisplay}</dd>
                <dt>Upstream source</dt>
                <dd>{rt.upstreamSource}</dd>
              </dl>
              <div className="feature-card-note">{rt.verificationMethod}</div>
            </article>
          ))}
        </div>
      </section>

      <section className="home-section" aria-labelledby="platform-support-heading">
        <div className="section-header">
          <p className="eyebrow">Platform Availability</p>
          <h2 id="platform-support-heading" className="section-title">
            Supported operating systems
          </h2>
        </div>

        <div className="doc-table-wrap">
          <table className="data-table">
            <caption>Operating system support matrix</caption>
            <thead>
              <tr>
                <th scope="col">Platform</th>
                <th scope="col">Architecture</th>
                <th scope="col">Status</th>
                <th scope="col">Notes</th>
              </tr>
            </thead>
            <tbody>
              {platforms.map((row) => (
                <tr key={row.platform}>
                  <td>
                    <strong>{row.platform}</strong>
                  </td>
                  <td>{row.architecture}</td>
                  <td>{row.statusLabel}</td>
                  <td>{row.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="home-section" aria-labelledby="verify-and-safety-heading">
        <div className="section-header">
          <p className="eyebrow">Installation, Verification &amp; Limitations</p>
          <h2 id="verify-and-safety-heading" className="section-title">
            How installation works — and what to verify first
          </h2>
        </div>

        <div className="two-card-grid">
          <article className="feature-card">
            <span className="feature-card-kicker">Checksum &amp; Installation</span>
            <h3>Verify SHA-256 and install per-user on Windows</h3>
            <p>
              Once a release is published, confirm its SHA-256 digest in PowerShell before running
              the installer:
            </p>
            <div className="doc-code-wrap">
              <div className="doc-code-label">PowerShell checksum check</div>
              <pre className="doc-code-pre">
                <code>Get-FileHash .\Sigmath-Setup.exe -Algorithm SHA256</code>
              </pre>
            </div>
            <ul className="note-list">
              <li>Run the per-user installer — no administrator elevation or PATH changes needed.</li>
              <li>Open <strong>Sigmath Host Manager</strong> and keep Diagnostic only (default) for writing and plotting.</li>
              <li>Optionally click <strong>Setup Runtimes...</strong> to install SHA-256 verified Python 3 and/or core Lean 4.</li>
            </ul>
            <p>
              Never disable Windows Defender, SmartScreen, or Firewall. See the full{' '}
              <Link href="/docs/installation">Installation Guide</Link>.
            </p>
          </article>

          <article className="feature-card">
            <span className="feature-card-kicker">Compatibility &amp; Verification Limits</span>
            <h3>Honest preview scope before you install</h3>
            <p>
              Sigmath Notebook is a local-first Windows x64 preview with explicit safety and
              capability boundaries:
            </p>
            <ul className="note-list">
              <li>
                <strong>Windows 10 / 11 x64 only:</strong> macOS and Linux installers are not
                available yet.
              </li>
              <li>
                <strong>Trusted local execution (not a sandbox):</strong> Python 3 and core Lean 4
                cells run with your local Windows user permissions under manual per-run review; do
                not run untrusted notebooks.
              </li>
              <li>
                <strong>Standalone cells &amp; core Lean only:</strong> Mathlib, Lean Infoview,
                parametric/polar 2D plots, and dependency-scheduled multi-cell runs are not
                implemented yet.
              </li>
              <li>
                <strong>Local-first storage:</strong> Notebooks save in browser IndexedDB with
                lossless Backup v2/v3 export; cloud document synchronization remains disabled by
                default.
              </li>
            </ul>
            <p className="feature-card-note">
              Review <Link href="/docs/security-and-limitations">Security &amp; Limitations</Link>{' '}
              and <Link href="/releases">Release History &amp; Gates</Link> for full details.
            </p>
          </article>
        </div>
      </section>
    </div>
  );
}
