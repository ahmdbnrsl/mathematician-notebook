import type { MetadataRoute } from 'next';
import { resolveSiteMetadataConfig } from '@/lib/siteConfig';

export const dynamic = 'force-dynamic';

export default function robots(): MetadataRoute.Robots {
  const site = resolveSiteMetadataConfig();
  if (!site.allowIndexing || !site.publicSiteUrl) {
    return {
      rules: {
        userAgent: '*',
        disallow: '/',
      },
    };
  }

  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ['/account', '/api/'],
    },
    sitemap: `${site.publicSiteUrl}/sitemap.xml`,
  };
}
