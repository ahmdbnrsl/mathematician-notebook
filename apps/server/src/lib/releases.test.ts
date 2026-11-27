import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildPlatformSupportMatrix,
  evaluatePublicReleaseEligibility,
  INTERNAL_MILESTONE_HISTORY,
  isValidIso8601PublishedAt,
  OPTIONAL_RUNTIME_SPECS,
  resolvePublicReleaseState,
  validateReleaseArtifactMetadata,
} from './releases';

const ELIGIBLE_AUTHORIZED_ENV: Record<string, string> = {
  SIGMATH_PUBLIC_RELEASE_APPROVED: 'true',
  SIGMATH_PUBLIC_RELEASE_VERSION: '0.1.0-preview.2',
  SIGMATH_PUBLIC_RELEASE_PUBLISHED_AT: '2026-11-30T00:00:00Z',
  SIGMATH_PUBLIC_RELEASE_COMMIT: 'a'.repeat(40),
  SIGMATH_PUBLIC_RELEASE_FILENAME: 'Sigmath-Setup.exe',
  SIGMATH_PUBLIC_RELEASE_ALLOWED_HOSTS: 'github.com,releases.sigmath.example',
  SIGMATH_PUBLIC_RELEASE_URL: 'https://releases.sigmath.example/v0.1.0-preview.2/Sigmath-Setup.exe',
  SIGMATH_PUBLIC_RELEASE_SHA256: 'b'.repeat(64),
  SIGMATH_PUBLIC_RELEASE_SIZE_BYTES: '4705282',
  SIGMATH_PUBLIC_RELEASE_SIGNING_STATUS: 'signed',
  SIGMATH_PUBLIC_RELEASE_CLEAN_VM_VERIFIED: 'true',
};

describe('Fail-closed public Windows release eligibility & authorization', () => {
  it('defaults to unavailable (not_authorized) when SIGMATH_PUBLIC_RELEASE_APPROVED is missing or false', () => {
    const empty = resolvePublicReleaseState({});
    expect(empty.status).toBe('unavailable');
    if (empty.status === 'unavailable') {
      expect(empty.reason).toBe('not_authorized');
      expect(empty.validationErrors).toEqual([]);
      expect(empty.eligibilityErrors).toEqual([]);
    }

    const denied = resolvePublicReleaseState({
      ...ELIGIBLE_AUTHORIZED_ENV,
      SIGMATH_PUBLIC_RELEASE_APPROVED: 'false',
    });
    expect(denied.status).toBe('unavailable');
    if (denied.status === 'unavailable') {
      expect(denied.reason).toBe('not_authorized');
    }

    const unsetAuth = { ...ELIGIBLE_AUTHORIZED_ENV };
    delete unsetAuth.SIGMATH_PUBLIC_RELEASE_APPROVED;
    const missingAuth = resolvePublicReleaseState(unsetAuth);
    expect(missingAuth.status).toBe('unavailable');
    if (missingAuth.status === 'unavailable') {
      expect(missingAuth.reason).toBe('not_authorized');
    }
  });

  it('activates only with explicit authorization, valid metadata, clean-VM verification=true, and signed status', () => {
    const active = resolvePublicReleaseState(ELIGIBLE_AUTHORIZED_ENV);
    expect(active.status).toBe('available');
    if (active.status === 'available') {
      expect(active.release.version).toBe('0.1.0-preview.2');
      expect(active.release.filename).toBe('Sigmath-Setup.exe');
      expect(active.release.sha256).toBe('b'.repeat(64));
      expect(active.release.sizeBytes).toBe(4705282);
      expect(active.release.signingStatus).toBe('signed');
      expect(active.release.cleanVmVerified).toBe(true);
      expect(active.release.notesUrl).toBeNull();
    }

    const withNotes = resolvePublicReleaseState({
      ...ELIGIBLE_AUTHORIZED_ENV,
      SIGMATH_PUBLIC_RELEASE_PUBLISHED_AT: '2026-11-30',
      SIGMATH_PUBLIC_RELEASE_NOTES_URL: 'https://github.com/org/repo/releases/tag/v0.1.0-preview.2',
    });
    expect(withNotes.status).toBe('available');
    if (withNotes.status === 'available') {
      expect(withNotes.release.notesUrl).toBe(
        'https://github.com/org/repo/releases/tag/v0.1.0-preview.2',
      );
    }
  });

  it('distinguishes structurally valid internal metadata from public release eligibility and refuses clean-VM=false or absent', () => {
    const cleanVmFalseEnv = {
      ...ELIGIBLE_AUTHORIZED_ENV,
      SIGMATH_PUBLIC_RELEASE_CLEAN_VM_VERIFIED: 'false',
    };
    const meta = validateReleaseArtifactMetadata(cleanVmFalseEnv);
    expect(meta.ok).toBe(true);
    if (meta.ok) {
      expect(meta.metadata.cleanVmVerified).toBe(false);
      const eligibility = evaluatePublicReleaseEligibility(meta.metadata);
      expect(eligibility.eligible).toBe(false);
    }

    const refusedFalse = resolvePublicReleaseState(cleanVmFalseEnv);
    expect(refusedFalse.status).toBe('unavailable');
    if (refusedFalse.status === 'unavailable') {
      expect(refusedFalse.reason).toBe('not_eligible');
      expect(refusedFalse.validationErrors).toEqual([]);
      expect(refusedFalse.eligibilityErrors.some((e) => /clean.*vm/i.test(e))).toBe(true);
    }

    const cleanVmAbsentEnv = { ...ELIGIBLE_AUTHORIZED_ENV };
    delete cleanVmAbsentEnv.SIGMATH_PUBLIC_RELEASE_CLEAN_VM_VERIFIED;
    const refusedAbsent = resolvePublicReleaseState(cleanVmAbsentEnv);
    expect(refusedAbsent.status).toBe('unavailable');
    if (refusedAbsent.status === 'unavailable') {
      expect(refusedAbsent.reason).toBe('invalid_metadata');
      expect(refusedAbsent.validationErrors.length).toBeGreaterThan(0);
    }
  });

  it('preserves truthful unsigned_preview metadata structurally while refusing unsigned public distribution', () => {
    const unsignedEnv = {
      ...ELIGIBLE_AUTHORIZED_ENV,
      SIGMATH_PUBLIC_RELEASE_SIGNING_STATUS: 'unsigned_preview',
      SIGMATH_PUBLIC_RELEASE_CLEAN_VM_VERIFIED: 'true',
    };

    const meta = validateReleaseArtifactMetadata(unsignedEnv);
    expect(meta.ok).toBe(true);
    if (meta.ok) {
      expect(meta.metadata.signingStatus).toBe('unsigned_preview');
      const eligibility = evaluatePublicReleaseEligibility(meta.metadata);
      expect(eligibility.eligible).toBe(false);
    }

    const resolved = resolvePublicReleaseState(unsignedEnv);
    expect(resolved.status).toBe('unavailable');
    if (resolved.status === 'unavailable') {
      expect(resolved.reason).toBe('not_eligible');
      expect(resolved.eligibilityErrors.some((e) => /unsigned/i.test(e))).toBe(true);
    }

    const bothUnmet = resolvePublicReleaseState({
      ...ELIGIBLE_AUTHORIZED_ENV,
      SIGMATH_PUBLIC_RELEASE_SIGNING_STATUS: 'unsigned_preview',
      SIGMATH_PUBLIC_RELEASE_CLEAN_VM_VERIFIED: 'false',
    });
    expect(bothUnmet.status).toBe('unavailable');
    if (bothUnmet.status === 'unavailable') {
      expect(bothUnmet.reason).toBe('not_eligible');
      expect(bothUnmet.eligibilityErrors.length).toBe(2);
    }
  });

  it('fails closed on invalid/incomplete metadata, unallowlisted hosts, non-standard ports, queries, and bad ISO-8601 timestamps', () => {
    expect(isValidIso8601PublishedAt('2026-11-30')).toBe(true);
    expect(isValidIso8601PublishedAt('2026-11-30T00:00:00Z')).toBe(true);
    expect(isValidIso8601PublishedAt('2026-11-30T14:30:00+07:00')).toBe(true);
    expect(isValidIso8601PublishedAt('November 30, 2026')).toBe(false);
    expect(isValidIso8601PublishedAt('2026-02-30')).toBe(false);
    expect(isValidIso8601PublishedAt('2026-11-30T12:00:00')).toBe(false);
    expect(isValidIso8601PublishedAt('2026-11-30T25:00:00Z')).toBe(false);

    const badCases: Array<Record<string, string>> = [
      { ...ELIGIBLE_AUTHORIZED_ENV, SIGMATH_PUBLIC_RELEASE_URL: 'C:\\releases\\Sigmath-Setup.exe' },
      { ...ELIGIBLE_AUTHORIZED_ENV, SIGMATH_PUBLIC_RELEASE_URL: 'file:///C:/Sigmath-Setup.exe' },
      { ...ELIGIBLE_AUTHORIZED_ENV, SIGMATH_PUBLIC_RELEASE_URL: 'FILE:///C:/Sigmath-Setup.exe' },
      {
        ...ELIGIBLE_AUTHORIZED_ENV,
        SIGMATH_PUBLIC_RELEASE_URL: 'http://releases.sigmath.example/Sigmath-Setup.exe',
      },
      {
        ...ELIGIBLE_AUTHORIZED_ENV,
        SIGMATH_PUBLIC_RELEASE_URL: 'https://releases.sigmath.example:8443/v1/Sigmath-Setup.exe',
      },
      {
        ...ELIGIBLE_AUTHORIZED_ENV,
        SIGMATH_PUBLIC_RELEASE_URL: 'https://releases.sigmath.example/v1/Sigmath-Setup.exe?token=1',
      },
      {
        ...ELIGIBLE_AUTHORIZED_ENV,
        SIGMATH_PUBLIC_RELEASE_URL: 'https://releases.sigmath.example/v1/Sigmath-Setup.exe#frag',
      },
      {
        ...ELIGIBLE_AUTHORIZED_ENV,
        SIGMATH_PUBLIC_RELEASE_URL: 'https://releases.sigmath.example/v1/%2e%2e/Sigmath-Setup.exe',
      },
      { ...ELIGIBLE_AUTHORIZED_ENV, SIGMATH_PUBLIC_RELEASE_URL: 'https://127.0.0.1/Sigmath-Setup.exe' },
      { ...ELIGIBLE_AUTHORIZED_ENV, SIGMATH_PUBLIC_RELEASE_URL: 'https://127.0.0.2/Sigmath-Setup.exe' },
      { ...ELIGIBLE_AUTHORIZED_ENV, SIGMATH_PUBLIC_RELEASE_URL: 'https://sub.localhost/Sigmath-Setup.exe' },
      {
        ...ELIGIBLE_AUTHORIZED_ENV,
        SIGMATH_PUBLIC_RELEASE_URL: 'https://untrusted.example/Sigmath-Setup.exe',
      },
      { ...ELIGIBLE_AUTHORIZED_ENV, SIGMATH_PUBLIC_RELEASE_ALLOWED_HOSTS: '' },
      { ...ELIGIBLE_AUTHORIZED_ENV, SIGMATH_PUBLIC_RELEASE_ALLOWED_HOSTS: '*.sigmath.example' },
      {
        ...ELIGIBLE_AUTHORIZED_ENV,
        SIGMATH_PUBLIC_RELEASE_ALLOWED_HOSTS: 'releases.sigmath.example,localhost',
      },
      {
        ...ELIGIBLE_AUTHORIZED_ENV,
        SIGMATH_PUBLIC_RELEASE_URL: 'https://releases.sigmath.example/other.exe',
      },
      { ...ELIGIBLE_AUTHORIZED_ENV, SIGMATH_PUBLIC_RELEASE_FILENAME: 'bad..name.exe' },
      { ...ELIGIBLE_AUTHORIZED_ENV, SIGMATH_PUBLIC_RELEASE_SHA256: 'not-a-sha256' },
      { ...ELIGIBLE_AUTHORIZED_ENV, SIGMATH_PUBLIC_RELEASE_SIZE_BYTES: '0' },
      { ...ELIGIBLE_AUTHORIZED_ENV, SIGMATH_PUBLIC_RELEASE_COMMIT: 'shortsha' },
      { ...ELIGIBLE_AUTHORIZED_ENV, SIGMATH_PUBLIC_RELEASE_VERSION: 'not-semver' },
      { ...ELIGIBLE_AUTHORIZED_ENV, SIGMATH_PUBLIC_RELEASE_PUBLISHED_AT: 'November 30, 2026' },
      { ...ELIGIBLE_AUTHORIZED_ENV, SIGMATH_PUBLIC_RELEASE_PUBLISHED_AT: '2026-02-30' },
      { ...ELIGIBLE_AUTHORIZED_ENV, SIGMATH_PUBLIC_RELEASE_PUBLISHED_AT: '2026-11-30T12:00:00' },
      { ...ELIGIBLE_AUTHORIZED_ENV, SIGMATH_PUBLIC_RELEASE_SIGNING_STATUS: 'unknown' },
      { ...ELIGIBLE_AUTHORIZED_ENV, SIGMATH_PUBLIC_RELEASE_CLEAN_VM_VERIFIED: 'maybe' },
      {
        ...ELIGIBLE_AUTHORIZED_ENV,
        SIGMATH_PUBLIC_RELEASE_NOTES_URL: 'https://untrusted.example/notes',
      },
      {
        ...ELIGIBLE_AUTHORIZED_ENV,
        SIGMATH_PUBLIC_RELEASE_NOTES_URL: 'http://releases.sigmath.example/notes',
      },
    ];

    for (const envCase of badCases) {
      const result = resolvePublicReleaseState(envCase);
      expect(result.status).toBe('unavailable');
      if (result.status === 'unavailable') {
        expect(result.reason).toBe('invalid_metadata');
        expect(result.validationErrors.length).toBeGreaterThan(0);
        // Public summary must not leak raw env variable names.
        expect(result.summary).not.toContain('SIGMATH_PUBLIC_RELEASE_');
      }
    }
  });

  it('reconciles release history truthfully without conflating candidates, claiming RELEASE-01C-NATIVE complete, or leaking internal paths', () => {
    const ids = INTERNAL_MILESTONE_HISTORY.map((m) => m.id);
    expect(ids).toEqual([
      'pending-final-integrated-release',
      'release-01c-native',
      'release-integration-01',
      'platform-01',
      'release-01b-r2',
      'release-01b-r1',
    ]);

    const nativePresentation = INTERNAL_MILESTONE_HISTORY.find((m) => m.id === 'release-01c-native');
    expect(nativePresentation?.distributionState).toBe('in_progress');
    expect(nativePresentation?.distributionLabel.toLowerCase()).toContain('unmerged');

    const r1 = INTERNAL_MILESTONE_HISTORY.find((m) => m.id === 'release-01b-r1');
    expect(r1?.distributionState).toBe('internal_prototype_only');
    expect(JSON.stringify(r1)).toContain('unsigned_preview');

    const serialized = JSON.stringify(INTERNAL_MILESTONE_HISTORY);
    expect(serialized).not.toMatch(/[A-Z]:\\\\/);
    expect(serialized).not.toContain('SIGMATH_PUBLIC_RELEASE_');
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
