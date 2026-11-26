import { describe, expect, it } from 'vitest';
import {
  normalizePlatformOrigin,
  OFFLINE_HELP_SECTIONS,
  PLATFORM_DOC_LINKS,
  resolvePlatformDocUrl,
} from './platformLinks';

describe('RELEASE-01C-WEB platform documentation origin validation & offline fallback', () => {
  it('returns null when unconfigured or given untrusted/malformed origins', () => {
    expect(normalizePlatformOrigin(undefined)).toBeNull();
    expect(normalizePlatformOrigin('')).toBeNull();
    expect(normalizePlatformOrigin('http://example.com')).toBeNull();
    expect(normalizePlatformOrigin('javascript:alert(1)')).toBeNull();
    expect(normalizePlatformOrigin('file:///C:/docs')).toBeNull();
    expect(normalizePlatformOrigin('https://user:pass@sigmath.example')).toBeNull();
    expect(normalizePlatformOrigin('https://sigmath.example/subpath')).toBeNull();
    expect(normalizePlatformOrigin('https://sigmath.example?x=1')).toBeNull();
  });

  it('accepts explicit HTTPS origins and loopback development origins only', () => {
    expect(normalizePlatformOrigin('https://sigmath.example/')).toBe('https://sigmath.example');
    expect(normalizePlatformOrigin('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
    expect(normalizePlatformOrigin('http://localhost:8080/')).toBe('http://localhost:8080');
  });

  it('resolves doc paths safely and rejects protocol-relative or absolute path injection', () => {
    expect(resolvePlatformDocUrl('https://sigmath.example', '/docs/installation')).toBe(
      'https://sigmath.example/docs/installation',
    );
    expect(resolvePlatformDocUrl(null, '/docs/installation')).toBeNull();
    expect(resolvePlatformDocUrl('https://sigmath.example', '//evil.example/docs')).toBeNull();
    expect(resolvePlatformDocUrl('https://sigmath.example', 'https://evil.example/docs')).toBeNull();
  });

  it('always ships complete offline help sections and valid doc routes', () => {
    expect(OFFLINE_HELP_SECTIONS.length).toBeGreaterThanOrEqual(3);
    expect(PLATFORM_DOC_LINKS.some((l) => l.path === '/docs/installation')).toBe(true);
    expect(PLATFORM_DOC_LINKS.some((l) => l.path === '/download')).toBe(true);
  });
});
