import type { MetadataRoute } from 'next';
import { DOC_PAGES } from '@/lib/docsRegistry';
import { buildSitemapEntries } from '@/lib/siteConfig';

export const dynamic = 'force-dynamic';

export default function sitemap(): MetadataRoute.Sitemap {
  return buildSitemapEntries(DOC_PAGES.map((page) => page.href));
}
