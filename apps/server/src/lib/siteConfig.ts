/**
 * Public website URL & indexing configuration for Sigmath Notebook.
 *
 * Truthfulness & launch-safety invariant:
 * - Never invents a production domain.
 * - Defaults to non-indexed (`robots: noindex, nofollow`) until an operator explicitly
 *   configures BOTH a valid `SIGMATH_PUBLIC_SITE_URL` and `SIGMATH_ALLOW_INDEXING=true`.
 */

export interface SiteMetadataConfig {
  /** Validated origin without trailing slash (e.g. `https://sigmath.example`), or null if unset/invalid. */
  readonly publicSiteUrl: string | null;
  /** True only when `SIGMATH_ALLOW_INDEXING=true` AND `publicSiteUrl` is a valid HTTPS non-loopback origin. */
  readonly allowIndexing: boolean;
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === 'localhost.' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.localhost.') ||
    lower === '0.0.0.0' ||
    lower === '[::1]' ||
    lower === '::1'
  ) {
    return true;
  }
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(lower);
}

export function normalizePublicSiteUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  if (parsed.search || parsed.hash) return null;
  if (parsed.pathname !== '/' && parsed.pathname !== '') return null;
  const isHttps = parsed.protocol === 'https:';
  const isHttpLoopback = parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname);
  if (!isHttps && !isHttpLoopback) return null;
  return parsed.origin;
}

export function resolveSiteMetadataConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): SiteMetadataConfig {
  const publicSiteUrl = normalizePublicSiteUrl(env.SIGMATH_PUBLIC_SITE_URL);
  const explicitlyAllowed = env.SIGMATH_ALLOW_INDEXING?.trim().toLowerCase() === 'true';

  let allowIndexing = false;
  if (explicitlyAllowed && publicSiteUrl) {
    try {
      const parsed = new URL(publicSiteUrl);
      allowIndexing = parsed.protocol === 'https:' && !isLoopbackHost(parsed.hostname);
    } catch {
      allowIndexing = false;
    }
  }

  return Object.freeze({
    publicSiteUrl,
    allowIndexing,
  });
}

export function buildCanonicalUrl(config: SiteMetadataConfig, pathname: string): string | null {
  if (!config.allowIndexing || !config.publicSiteUrl) return null;
  const normalizedPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  return `${config.publicSiteUrl}${normalizedPath === '/' ? '' : normalizedPath}`;
}

export interface RobotsPolicyResult {
  readonly rules: {
    readonly userAgent: string;
    readonly allow?: string;
    readonly disallow: string | string[];
  };
  readonly sitemap?: string;
}

export interface SitemapEntryResult {
  readonly url: string;
  readonly changeFrequency: 'weekly' | 'monthly';
  readonly priority: number;
}

export function buildRobotsPolicy(
  env: Readonly<Record<string, string | undefined>> = process.env,
): RobotsPolicyResult {
  const site = resolveSiteMetadataConfig(env);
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

export function buildSitemapEntries(
  docHrefs: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): SitemapEntryResult[] {
  const site = resolveSiteMetadataConfig(env);
  if (!site.allowIndexing || !site.publicSiteUrl) {
    return [];
  }

  const base = site.publicSiteUrl;
  const paths = ['/', '/download', '/releases', ...docHrefs];

  return paths.map((path) => ({
    url: `${base}${path === '/' ? '' : path}`,
    changeFrequency: path === '/' || path === '/download' ? 'weekly' : 'monthly',
    priority: path === '/' ? 1 : path === '/download' || path === '/docs' ? 0.9 : 0.7,
  }));
}
