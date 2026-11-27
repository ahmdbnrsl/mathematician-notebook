import type { MetadataRoute } from 'next';
import { buildRobotsPolicy } from '@/lib/siteConfig';

export const dynamic = 'force-dynamic';

export default function robots(): MetadataRoute.Robots {
  return buildRobotsPolicy();
}
