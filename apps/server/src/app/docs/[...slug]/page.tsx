import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { DocArticle } from '@/components/DocArticle';
import { DOC_PAGES, getDocPageBySlug } from '@/lib/docsRegistry';
import { buildCanonicalUrl, resolveSiteMetadataConfig } from '@/lib/siteConfig';

interface DocSlugPageProps {
  readonly params: Promise<{ readonly slug: readonly string[] }>;
}

export function generateStaticParams(): Array<{ slug: string[] }> {
  return DOC_PAGES.filter((page) => page.slug.length > 0).map((page) => ({
    slug: page.slug.split('/'),
  }));
}

export async function generateMetadata({ params }: DocSlugPageProps): Promise<Metadata> {
  const { slug } = await params;
  const page = getDocPageBySlug(slug.join('/'));
  if (!page) {
    return { title: 'Documentation Not Found' };
  }
  const site = resolveSiteMetadataConfig();
  const canonical = buildCanonicalUrl(site, page.href);
  return {
    title: page.title,
    description: page.description,
    alternates: canonical ? { canonical } : undefined,
  };
}

export default async function DocSlugPage({ params }: DocSlugPageProps) {
  const { slug } = await params;
  const page = getDocPageBySlug(slug.join('/'));
  if (!page) {
    notFound();
  }
  return <DocArticle page={page} />;
}
