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
            <span className="status-pill is-success">
              <span className="status-dot" aria-hidden="true" />
              Authorized Windows x64 release · v{releaseState.release.version}
            </span>
            <div>
              <h2 id="download-status-heading" className="card-title">
                {releaseState.release.filename}
              </h2>
              <p className="card-lead">
                Per-user Windows 10 / 11 (x64) installer. Does not require administrator privileges
                or modify your system PATH.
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
              <dt>Version</dt>
              <dd>{releaseState.release.version}</dd>
              <dt>Published</dt>
              <dd>{releaseState.release.publishedAt}</dd>
              <dt>Commit</dt>
              <dd>
                <code>{releaseState.release.commitSha}</code>
              </dd>
              <dt>Signing status</dt>
              <dd>
                {releaseState.release.signingStatus === 'signed'
                  ? 'Authenticode signed'
                  : 'Unsigned preview build (Windows SmartScreen may display an unrecognized-publisher warning)'}
              </dd>
              <dt>Clean Windows VM check</dt>
              <dd>
                {releaseState.release.cleanVmVerified
                  ? 'Verified on clean Windows x64 VM'
                  : 'Not yet verified on a clean disposable Windows VM'}
              </dd>
            </dl>
          </>
        ) : (
          <>
            <span className="status-pill is-warning" data-testid="download-unavailable-pill">
              <span className="status-dot" aria-hidden="true" />
              Public download not yet published
            </span>
            <div>
              <h2 id="download-status-heading" className="card-title">
                Windows x64 public installer pending release authorization
              </h2>
              <p className="card-lead">{releaseState.summary}</p>
            </div>

            <div className="banner is-warning">
              <strong>Fail-closed release gate active:</strong> Historical internal prototype
              installers and in-progress native hardening builds are intentionally not exposed as
              public downloads. A download link appears here only after native verification,
              checksum publication, and explicit owner authorization.
            </div>

            <div className="btn-row">
              <Link href="/docs/installation" className="btn btn-primary">
                Read Installation Workflow
              </Link>
              <Link href="/releases" className="btn">
                View Release Gates &amp; History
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
          <p className="eyebrow">Verification &amp; Release Controls</p>
          <h2 id="verify-and-safety-heading" className="section-title">
            Verify checksums safely — never disable Windows security
          </h2>
        </div>

        <div className="two-card-grid">
          <article className="feature-card">
            <span className="feature-card-kicker">User Verification</span>
            <h3>How to verify the installer on Windows</h3>
            <p>
              Once a release is published, verify its SHA-256 digest in PowerShell before running
              the installer:
            </p>
            <div className="doc-code-wrap">
              <div className="doc-code-label">PowerShell checksum check</div>
              <pre className="doc-code-pre">
                <code>Get-FileHash .\Sigmath-Setup.exe -Algorithm SHA256</code>
              </pre>
            </div>
            <p>
              Never disable Windows Defender, SmartScreen, or Firewall. Review{' '}
              <Link href="/docs/security-and-limitations">Security &amp; Limitations</Link> before
              enabling local Python or Lean execution.
            </p>
          </article>

          <article className="feature-card">
            <span className="feature-card-kicker">Maintainer Activation Gate</span>
            <h3>Owner-controlled release activation</h3>
            <p>
              Public downloads remain closed by default. To publish an approved installer, the
              project owner must explicitly configure all required environment variables on the
              server:
            </p>
            <ul className="note-list">
              <li>
                <code>SIGMATH_PUBLIC_RELEASE_APPROVED=true</code>
              </li>
              <li>
                <code>SIGMATH_PUBLIC_RELEASE_ALLOWED_HOSTS</code> (exact HTTPS release host
                allowlist)
              </li>
              <li>
                <code>SIGMATH_PUBLIC_RELEASE_URL</code>, <code>SIGMATH_PUBLIC_RELEASE_SHA256</code>
                , <code>SIGMATH_PUBLIC_RELEASE_SIZE_BYTES</code>
              </li>
              <li>
                <code>SIGMATH_PUBLIC_RELEASE_VERSION</code>,{' '}
                <code>SIGMATH_PUBLIC_RELEASE_PUBLISHED_AT</code>,{' '}
                <code>SIGMATH_PUBLIC_RELEASE_COMMIT</code>
              </li>
              <li>
                <code>SIGMATH_PUBLIC_RELEASE_SIGNING_STATUS</code> and{' '}
                <code>SIGMATH_PUBLIC_RELEASE_CLEAN_VM_VERIFIED</code>
              </li>
            </ul>
            <p className="feature-card-note">
              Any missing, non-HTTPS, non-allowlisted, or malformed field automatically keeps the
              download page fail-closed.
            </p>
          </article>
        </div>
      </section>
    </div>
  );
}
