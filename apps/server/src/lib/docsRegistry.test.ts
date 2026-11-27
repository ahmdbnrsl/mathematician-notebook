import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { metadata as accountMetadata } from '@/app/account/layout';
import robots from '@/app/robots';
import sitemap from '@/app/sitemap';
import { DOC_PAGES, getAdjacentDocs, getDocPageBySlug, getGroupedDocs } from './docsRegistry';
import {
  buildCanonicalUrl,
  buildRobotsPolicy,
  buildSitemapEntries,
  resolveSiteMetadataConfig,
} from './siteConfig';

const REQUIRED_DOC_ROUTES = [
  '/docs',
  '/docs/installation',
  '/docs/getting-started',
  '/docs/cells/markdown',
  '/docs/cells/plot',
  '/docs/cells/python',
  '/docs/cells/lean',
  '/docs/dependencies',
  '/docs/storage-and-backup',
  '/docs/local-agent',
  '/docs/cloud',
  '/docs/troubleshooting',
  '/docs/security-and-limitations',
] as const;

describe('Documentation registry integrity & truthfulness', () => {
  it('provides all 13 required documentation routes with unique hrefs and slugs', () => {
    const hrefs = DOC_PAGES.map((p) => p.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    for (const route of REQUIRED_DOC_ROUTES) {
      expect(hrefs).toContain(route);
      const slug = route === '/docs' ? '' : route.replace(/^\/docs\//, '');
      expect(getDocPageBySlug(slug)?.href).toBe(route);
    }
  });

  it('wires valid categories, related links, and adjacent prev/next navigation', () => {
    const grouped = getGroupedDocs();
    const totalInGroups = grouped.reduce((acc, g) => acc + g.pages.length, 0);
    expect(totalInGroups).toBe(DOC_PAGES.length);

    const validTargets = new Set([
      '/',
      '/download',
      '/releases',
      '/account',
      ...DOC_PAGES.map((p) => p.href),
    ]);

    for (const page of DOC_PAGES) {
      expect(page.title.length).toBeGreaterThan(3);
      expect(page.description.length).toBeGreaterThan(20);
      expect(page.sections.length).toBeGreaterThan(0);
      for (const rel of page.related) {
        expect(validTargets.has(rel.href)).toBe(true);
      }
    }

    const firstAdj = getAdjacentDocs(DOC_PAGES[0].href);
    expect(firstAdj.prev).toBeNull();
    expect(firstAdj.next).toBe(DOC_PAGES[1]);

    const lastAdj = getAdjacentDocs(DOC_PAGES[DOC_PAGES.length - 1].href);
    expect(lastAdj.next).toBeNull();
    expect(lastAdj.prev).toBe(DOC_PAGES[DOC_PAGES.length - 2]);
  });

  it('documents verified Python and Lean limits accurately and never instructs disabling OS protections', () => {
    const pythonDoc = JSON.stringify(getDocPageBySlug('cells/python'));
    expect(pythonDoc).toContain('128 MiB');
    expect(pythonDoc).toContain('2 seconds');
    expect(pythonDoc).toContain('5 seconds');
    expect(pythonDoc).toContain('8,192 bytes');

    const leanDoc = JSON.stringify(getDocPageBySlug('cells/lean'));
    expect(leanDoc).toContain('512 MiB');
    expect(leanDoc).toContain('5 seconds');
    expect(leanDoc).toContain('10 seconds');
    expect(leanDoc).toContain('4.35.0');

    const allDocsText = JSON.stringify(DOC_PAGES).toLowerCase();
    expect(allDocsText).toContain('never disable windows defender');
    expect(allDocsText).not.toMatch(
      /(?:please |you should |must )(?:disable|turn off) (?:windows defender|smartscreen|firewall)/,
    );
  });
});

describe('Site metadata, robots.ts, and sitemap.ts launch safety', () => {
  it('defaults to non-indexed and emits no invented domain when unconfigured', () => {
    const config = resolveSiteMetadataConfig({});
    expect(config.publicSiteUrl).toBeNull();
    expect(config.allowIndexing).toBe(false);
    expect(buildCanonicalUrl(config, '/docs')).toBeNull();

    const prevSite = process.env.SIGMATH_PUBLIC_SITE_URL;
    const prevIndex = process.env.SIGMATH_ALLOW_INDEXING;
    delete process.env.SIGMATH_PUBLIC_SITE_URL;
    delete process.env.SIGMATH_ALLOW_INDEXING;
    try {
      expect(sitemap()).toEqual([]);
      const robotRules = robots();
      expect(robotRules.rules).toEqual({ userAgent: '*', disallow: '/' });
      expect(robotRules.sitemap).toBeUndefined();
    } finally {
      if (prevSite !== undefined) process.env.SIGMATH_PUBLIC_SITE_URL = prevSite;
      if (prevIndex !== undefined) process.env.SIGMATH_ALLOW_INDEXING = prevIndex;
    }
  });

  it('keeps sitemap empty, robots disallowed, and canonical omitted when SIGMATH_PUBLIC_SITE_URL is set but indexing is disabled', () => {
    const docHrefs = DOC_PAGES.map((p) => p.href);
    for (const envCase of [
      { SIGMATH_PUBLIC_SITE_URL: 'https://sigmath.example' },
      { SIGMATH_PUBLIC_SITE_URL: 'https://sigmath.example', SIGMATH_ALLOW_INDEXING: 'false' },
    ]) {
      const cfg = resolveSiteMetadataConfig(envCase);
      expect(cfg.publicSiteUrl).toBe('https://sigmath.example');
      expect(cfg.allowIndexing).toBe(false);
      expect(buildCanonicalUrl(cfg, '/download')).toBeNull();
      expect(buildSitemapEntries(docHrefs, envCase)).toEqual([]);
      const policy = buildRobotsPolicy(envCase);
      expect(policy.rules).toEqual({ userAgent: '*', disallow: '/' });
      expect(policy.sitemap).toBeUndefined();
    }
  });

  it('enables indexing and publishes sitemap only for explicit HTTPS non-loopback domains while excluding /account and /api/', () => {
    const docHrefs = DOC_PAGES.map((p) => p.href);

    for (const loopbackOrigin of [
      'http://127.0.0.1:8080',
      'https://127.0.0.2',
      'https://localhost',
      'https://sub.localhost',
      'https://0.0.0.0',
    ]) {
      const loopbackEnv = {
        SIGMATH_PUBLIC_SITE_URL: loopbackOrigin,
        SIGMATH_ALLOW_INDEXING: 'true',
      };
      const loopbackCfg = resolveSiteMetadataConfig(loopbackEnv);
      expect(loopbackCfg.allowIndexing).toBe(false);
      expect(buildCanonicalUrl(loopbackCfg, '/download')).toBeNull();
      expect(buildSitemapEntries(docHrefs, loopbackEnv)).toEqual([]);
      expect(buildRobotsPolicy(loopbackEnv).rules).toEqual({ userAgent: '*', disallow: '/' });
    }

    const liveEnv = {
      SIGMATH_PUBLIC_SITE_URL: 'https://sigmath.example',
      SIGMATH_ALLOW_INDEXING: 'true',
    };
    const live = resolveSiteMetadataConfig(liveEnv);
    expect(live.publicSiteUrl).toBe('https://sigmath.example');
    expect(live.allowIndexing).toBe(true);
    expect(buildCanonicalUrl(live, '/download')).toBe('https://sigmath.example/download');

    const liveRobots = buildRobotsPolicy(liveEnv);
    expect(liveRobots.rules).toEqual({
      userAgent: '*',
      allow: '/',
      disallow: ['/account', '/api/'],
    });
    expect(liveRobots.sitemap).toBe('https://sigmath.example/sitemap.xml');

    const liveSitemap = buildSitemapEntries(docHrefs, liveEnv);
    expect(liveSitemap.length).toBe(3 + DOC_PAGES.length);
    expect(liveSitemap.some((entry) => entry.url === 'https://sigmath.example')).toBe(true);
    expect(liveSitemap.some((entry) => entry.url === 'https://sigmath.example/download')).toBe(true);
    expect(liveSitemap.some((entry) => entry.url === 'https://sigmath.example/releases')).toBe(true);
    expect(liveSitemap.some((entry) => entry.url.includes('/account'))).toBe(false);
    expect(liveSitemap.some((entry) => entry.url.includes('/api/'))).toBe(false);

    // Account route metadata always enforces noindex/nofollow regardless of site indexing.
    expect(accountMetadata.robots).toEqual({ index: false, follow: false });
  });

  it('enforces the no-decorative-badges cloud UI rule across all server pages, components, and CSS', () => {
    const srcRoot = resolve(process.cwd(), 'src');
    const files: string[] = [];
    function walk(dir: string) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.name.endsWith('.tsx') || entry.name.endsWith('.css')) {
          files.push(full);
        }
      }
    }
    walk(srcRoot);
    expect(files.length).toBeGreaterThan(5);

    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      expect(content, `${file} must not contain status-pill`).not.toContain('status-pill');
      expect(content, `${file} must not contain status-dot`).not.toContain('status-dot');
      expect(content, `${file} must not contain download-unavailable-pill`).not.toContain(
        'download-unavailable-pill',
      );
    }
  });
});
