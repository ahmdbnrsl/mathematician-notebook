import Link from 'next/link';

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="site-footer-inner">
        <div className="site-footer-brand">
          <Link href="/" className="brand-link">
            <img
              className="brand-mark"
              src="/brand/sigmath-mark.webp"
              alt=""
              aria-hidden="true"
              width={26}
              height={21}
              decoding="async"
            />
            <span>Sigmath Notebook</span>
          </Link>
          <p className="site-footer-copy">
            Local-first mathematical research workspace for Windows x64 — combining Markdown + LaTeX,
            interactive Cartesian 2D plotting, local Python 3 computation, and core Lean 4 checking.
          </p>
        </div>

        <div className="site-footer-col">
          <h2>Product</h2>
          <ul className="site-footer-list">
            <li>
              <Link href="/download">Download (Windows x64)</Link>
            </li>
            <li>
              <Link href="/releases">Releases &amp; Gates</Link>
            </li>
            <li>
              <Link href="/account">Optional Cloud Account</Link>
            </li>
            <li>
              <a href="/api/v1/health">Service Health</a>
            </li>
          </ul>
        </div>

        <div className="site-footer-col">
          <h2>Documentation</h2>
          <ul className="site-footer-list">
            <li>
              <Link href="/docs">Documentation Overview</Link>
            </li>
            <li>
              <Link href="/docs/installation">Installation &amp; Runtimes</Link>
            </li>
            <li>
              <Link href="/docs/getting-started">Getting Started</Link>
            </li>
            <li>
              <Link href="/docs/troubleshooting">Troubleshooting</Link>
            </li>
          </ul>
        </div>

        <div className="site-footer-col">
          <h2>Trust &amp; Boundaries</h2>
          <ul className="site-footer-list">
            <li>
              <Link href="/docs/security-and-limitations">Security &amp; Limitations</Link>
            </li>
            <li>
              <Link href="/docs/local-agent">Local Agent &amp; Pairing</Link>
            </li>
            <li>
              <Link href="/docs/storage-and-backup">Storage &amp; Backup v2/v3</Link>
            </li>
            <li>
              <Link href="/docs/cloud">Cloud Sync Status</Link>
            </li>
          </ul>
        </div>
      </div>

      <div className="site-footer-bottom">
        <span>Windows x64 Preview · Local-first &amp; offline-capable</span>
        <span>No account required to read documentation or run notebooks locally.</span>
      </div>
    </footer>
  );
}
