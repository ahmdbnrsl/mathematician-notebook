import type { MetadataRoute } from 'next';
import { DOC_PAGES } from '@/lib/docsRegistry';
import { resolveSiteMetadataConfig } from '@/lib/siteConfig';

export const dynamic = 'force-dynamic';

export default function sitemap(): MetadataRoute.Sitemap {
  const site = resolveSiteMetadataConfig();
  if (!site.publicSiteUrl) {
    return [];
  }

  const base = site.publicSiteUrl;
  const paths = ['/', '/download', '/releases', ...DOC_PAGES.map((page) => page.href)];

  return paths.map((path) => ({
    url: `${base}${path === '/' ? '' : path}`,
    changeFrequency: path === '/' || path === '/download' ? 'weekly' : 'monthly',
    priority: path === '/' ? 1 : path === '/download' || path === '/docs' ? 0.9 : 0.7,
  }));
}
