import type { Metadata } from 'next';
import { DocArticle } from '@/components/DocArticle';
import { getDocPageBySlug } from '@/lib/docsRegistry';
import { buildCanonicalUrl, resolveSiteMetadataConfig } from '@/lib/siteConfig';

const OVERVIEW_PAGE = getDocPageBySlug('')!;

export function generateMetadata(): Metadata {
  const site = resolveSiteMetadataConfig();
  const canonical = buildCanonicalUrl(site, OVERVIEW_PAGE.href);
  return {
    title: OVERVIEW_PAGE.title,
    description: OVERVIEW_PAGE.description,
    alternates: canonical ? { canonical } : undefined,
  };
}

export default function DocsIndexPage() {
  return <DocArticle page={OVERVIEW_PAGE} />;
}
