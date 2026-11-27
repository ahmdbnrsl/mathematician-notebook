import Link from 'next/link';
import {
  DOC_CATEGORIES,
  getAdjacentDocs,
  getGroupedDocs,
  type DocPage,
} from '@/lib/docsRegistry';

function categoryLabelFor(id: DocPage['category']): string {
  return DOC_CATEGORIES.find((item) => item.id === id)?.label ?? 'Documentation';
}

function DocsNavTree({ activeHref }: { readonly activeHref: string }) {
  const groups = getGroupedDocs();
  return (
    <div className="docs-nav-groups">
      {groups.map((group) => (
        <div key={group.id} className="docs-nav-group">
          <h2>{group.label}</h2>
          <ul className="docs-nav-list">
            {group.pages.map((page) => {
              const active = page.href === activeHref;
              return (
                <li key={page.href}>
                  <Link
                    href={page.href}
                    className={`docs-nav-link ${active ? 'is-active' : ''}`}
                    aria-current={active ? 'page' : undefined}
                  >
                    {page.navTitle}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

export function DocArticle({ page }: { readonly page: DocPage }) {
  const { prev, next } = getAdjacentDocs(page.href);
  const categoryLabel = categoryLabelFor(page.category);

  return (
    <div className="docs-shell">
      <aside className="docs-sidebar" aria-label="Documentation sidebar">
        <DocsNavTree activeHref={page.href} />
      </aside>

      <article className="docs-article">
        <details className="docs-mobile-nav">
          <summary>Documentation menu · {page.navTitle}</summary>
          <div style={{ marginTop: 14 }}>
            <DocsNavTree activeHref={page.href} />
          </div>
        </details>

        <nav className="doc-breadcrumbs" aria-label="Breadcrumb">
          <Link href="/docs">Docs</Link>
          <span aria-hidden="true">/</span>
          <span>{categoryLabel}</span>
          {page.href !== '/docs' ? (
            <>
              <span aria-hidden="true">/</span>
              <span aria-current="page">{page.navTitle}</span>
            </>
          ) : null}
        </nav>

        <header className="doc-article-header">
          <h1 className="doc-article-title">{page.title}</h1>
          <p className="doc-article-meta">Scope: {page.scopeLabel}</p>
          <p className="doc-article-lead">{page.lead}</p>
        </header>

        {page.sections.map((section) => (
          <section key={section.id} id={section.id} className="doc-section">
            <h2>{section.heading}</h2>
            {section.paragraphs.map((paragraph, idx) => (
              <p key={idx}>{paragraph}</p>
            ))}

            {section.steps && section.steps.length > 0 ? (
              <ol className="doc-list">
                {section.steps.map((step, idx) => (
                  <li key={idx}>{step}</li>
                ))}
              </ol>
            ) : null}

            {section.bullets && section.bullets.length > 0 ? (
              <ul className="doc-list">
                {section.bullets.map((bullet, idx) => (
                  <li key={idx}>{bullet}</li>
                ))}
              </ul>
            ) : null}

            {section.codeBlocks && section.codeBlocks.length > 0
              ? section.codeBlocks.map((block, idx) => (
                  <div key={idx} className="doc-code-wrap">
                    <div className="doc-code-label">{block.label}</div>
                    <pre className="doc-code-pre">
                      <code>{block.code}</code>
                    </pre>
                  </div>
                ))
              : null}

            {section.table ? (
              <div className="doc-table-wrap">
                <table className="data-table">
                  <caption>{section.table.caption}</caption>
                  <thead>
                    <tr>
                      {section.table.headers.map((header) => (
                        <th key={header} scope="col">
                          {header}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {section.table.rows.map((row, rowIdx) => (
                      <tr key={rowIdx}>
                        {row.map((cell, cellIdx) => (
                          <td key={cellIdx}>{cell}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {section.callout ? (
              <div
                className={`doc-callout ${
                  section.callout.tone === 'warning'
                    ? 'is-warning'
                    : section.callout.tone === 'caution'
                      ? 'is-caution'
                      : ''
                }`}
              >
                <p className="doc-callout-title">{section.callout.title}</p>
                <p>{section.callout.body}</p>
              </div>
            ) : null}
          </section>
        ))}

        {page.related.length > 0 ? (
          <section className="doc-related" aria-labelledby="doc-related-heading">
            <h2 id="doc-related-heading">Related guides</h2>
            <div className="doc-related-grid">
              {page.related.map((item) => (
                <Link key={item.href} href={item.href} className="doc-related-card">
                  <strong>{item.label}</strong>
                  <span>{item.summary}</span>
                </Link>
              ))}
            </div>
          </section>
        ) : null}

        <nav className="doc-pager" aria-label="Previous and next documentation">
          {prev ? (
            <Link href={prev.href} className="doc-pager-link">
              <span className="doc-pager-kicker">Previous</span>
              <span className="doc-pager-title">← {prev.navTitle}</span>
            </Link>
          ) : (
            <span />
          )}
          {next ? (
            <Link href={next.href} className="doc-pager-link is-next">
              <span className="doc-pager-kicker">Next</span>
              <span className="doc-pager-title">{next.navTitle} →</span>
            </Link>
          ) : null}
        </nav>
      </article>

      <aside className="docs-toc" aria-label="On this page">
        <h2>On this page</h2>
        <ul>
          {page.sections.map((section) => (
            <li key={section.id}>
              <a href={`#${section.id}`}>{section.heading}</a>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}
