import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildPlatformSupportMatrix,
  OPTIONAL_RUNTIME_SPECS,
  resolvePublicReleaseState,
} from './releases';

const VALID_ENV: Record<string, string> = {
  SIGMATH_PUBLIC_RELEASE_APPROVED: 'true',
  SIGMATH_PUBLIC_RELEASE_VERSION: '0.1.0-preview.2',
  SIGMATH_PUBLIC_RELEASE_PUBLISHED_AT: '2026-11-30T00:00:00Z',
  SIGMATH_PUBLIC_RELEASE_COMMIT: 'a'.repeat(40),
  SIGMATH_PUBLIC_RELEASE_FILENAME: 'Sigmath-Setup.exe',
  SIGMATH_PUBLIC_RELEASE_ALLOWED_HOSTS: 'github.com,releases.sigmath.example',
  SIGMATH_PUBLIC_RELEASE_URL: 'https://releases.sigmath.example/v0.1.0-preview.2/Sigmath-Setup.exe',
  SIGMATH_PUBLIC_RELEASE_SHA256: 'b'.repeat(64),
  SIGMATH_PUBLIC_RELEASE_SIZE_BYTES: '4705282',
  SIGMATH_PUBLIC_RELEASE_SIGNING_STATUS: 'unsigned_preview',
  SIGMATH_PUBLIC_RELEASE_CLEAN_VM_VERIFIED: 'false',
};

describe('Fail-closed public Windows release resolver', () => {
  it('defaults to unavailable when SIGMATH_PUBLIC_RELEASE_APPROVED is unset or false', () => {
    const empty = resolvePublicReleaseState({});
    expect(empty.status).toBe('unavailable');
    if (empty.status === 'unavailable') {
      expect(empty.reason).toBe('not_authorized');
    }

    const denied = resolvePublicReleaseState({
      ...VALID_ENV,
      SIGMATH_PUBLIC_RELEASE_APPROVED: 'false',
    });
    expect(denied.status).toBe('unavailable');
  });

  it('activates only when explicitly approved AND every required field passes strict validation', () => {
    const active = resolvePublicReleaseState(VALID_ENV);
    expect(active.status).toBe('available');
    if (active.status === 'available') {
      expect(active.release.version).toBe('0.1.0-preview.2');
      expect(active.release.filename).toBe('Sigmath-Setup.exe');
      expect(active.release.sha256).toBe('b'.repeat(64));
      expect(active.release.sizeBytes).toBe(4705282);
      expect(active.release.signingStatus).toBe('unsigned_preview');
      expect(active.release.cleanVmVerified).toBe(false);
    }
  });

  it('fails closed on local paths, file:// URLs, non-HTTPS, loopback, unallowlisted hosts, or bad hashes', () => {
    const badCases: Array<Record<string, string>> = [
      { ...VALID_ENV, SIGMATH_PUBLIC_RELEASE_URL: 'C:\\releases\\Sigmath-Setup.exe' },
      { ...VALID_ENV, SIGMATH_PUBLIC_RELEASE_URL: 'file:///C:/Sigmath-Setup.exe' },
      { ...VALID_ENV, SIGMATH_PUBLIC_RELEASE_URL: 'http://releases.sigmath.example/Sigmath-Setup.exe' },
      { ...VALID_ENV, SIGMATH_PUBLIC_RELEASE_URL: 'https://127.0.0.1/Sigmath-Setup.exe' },
      { ...VALID_ENV, SIGMATH_PUBLIC_RELEASE_URL: 'https://untrusted.example/Sigmath-Setup.exe' },
      { ...VALID_ENV, SIGMATH_PUBLIC_RELEASE_ALLOWED_HOSTS: '' },
      { ...VALID_ENV, SIGMATH_PUBLIC_RELEASE_URL: 'https://releases.sigmath.example/other.exe' },
      { ...VALID_ENV, SIGMATH_PUBLIC_RELEASE_SHA256: 'not-a-sha256' },
      { ...VALID_ENV, SIGMATH_PUBLIC_RELEASE_SIZE_BYTES: '0' },
      { ...VALID_ENV, SIGMATH_PUBLIC_RELEASE_COMMIT: 'shortsha' },
      { ...VALID_ENV, SIGMATH_PUBLIC_RELEASE_SIGNING_STATUS: 'unknown' },
      { ...VALID_ENV, SIGMATH_PUBLIC_RELEASE_CLEAN_VM_VERIFIED: 'maybe' },
    ];

    for (const envCase of badCases) {
      const result = resolvePublicReleaseState(envCase);
      expect(result.status).toBe('unavailable');
      if (result.status === 'unavailable') {
        expect(result.reason).toBe('invalid_metadata');
        expect(result.validationErrors.length).toBeGreaterThan(0);
      }
    }
  });

  it('keeps macOS and Linux honestly marked unavailable regardless of Windows release state', () => {
    const rows = buildPlatformSupportMatrix(resolvePublicReleaseState({}));
    expect(rows.find((r) => r.platform.startsWith('Windows'))?.status).toBe('pending_release');
    expect(rows.find((r) => r.platform === 'macOS')?.status).toBe('unavailable');
    expect(rows.find((r) => r.platform === 'Linux')?.status).toBe('unavailable');
  });

  it('matches authoritative runtime-provisioning-manifest.json byte figures exactly', () => {
    const manifestPath = resolve(
      process.cwd(),
      '..',
      'local-agent',
      'runtime-provisioning-manifest.json',
    );
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<
      'python' | 'lean',
      {
        archive_bytes: number;
        max_expanded_bytes: number;
        required_free_bytes: number;
        archive_url: string;
      }
    >;

    for (const spec of OPTIONAL_RUNTIME_SPECS) {
      const authoritative = manifest[spec.id];
      expect(authoritative).toBeDefined();
      expect(spec.archiveBytes).toBe(authoritative.archive_bytes);
      expect(spec.expandedCapBytes).toBe(authoritative.max_expanded_bytes);
      expect(spec.requiredFreeBytes).toBe(authoritative.required_free_bytes);
      expect(decodeURIComponent(authoritative.archive_url)).toContain(spec.archiveFilename);
    }
  });
});
