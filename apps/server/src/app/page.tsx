import Link from 'next/link';
import { resolvePrimaryWebOrigin } from '@/lib/accountView';
import { getCloudAuthRuntime } from '@/lib/runtime';

export const dynamic = 'force-dynamic';

export default function HomePage() {
  const { config } = getCloudAuthRuntime();
  const primaryWebOrigin = resolvePrimaryWebOrigin(config);

  return (
    <section className="card" aria-labelledby="cloud-home-heading">
      <div>
        <span className={`status-pill ${config.isAuthOperational ? 'is-success' : ''}`}>
          <span className="status-dot" aria-hidden="true" />
          {config.isAuthOperational ? 'Cloud account ready' : 'Local-first mode · Cloud unconfigured'}
        </span>
        <h1 id="cloud-home-heading" className="card-title" style={{ marginTop: 12 }}>
          Cloud Account Service
        </h1>
        <p className="card-lead">
          Optional Google authentication and cloud notebook ownership for Mathematical Research
          Notebook. Writing, Markdown, LaTeX, and local persistence stay on your device.
        </p>
      </div>

      <div className="btn-row">
        <Link href="/account" className="btn btn-primary">
          Open Cloud Account
        </Link>
        {primaryWebOrigin ? (
          <a href={primaryWebOrigin} className="btn">
            Return to Notebook
          </a>
        ) : null}
      </div>

      <details className="disclosure">
        <summary>Service details</summary>
        <dl className="meta-grid">
          <dt>Health endpoint</dt>
          <dd>
            <a href="/api/v1/health">/api/v1/health</a>
          </dd>
          <dt>Local execution</dt>
          <dd>Python and Lean execute locally only; never remotely.</dd>
          <dt>Cloud sync</dt>
          <dd>Metadata ownership only; document syncing is not enabled yet.</dd>
        </dl>
      </details>
    </section>
  );
}
