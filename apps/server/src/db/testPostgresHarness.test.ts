import { describe, expect, it } from 'vitest';
import {
  assertSafeDisposablePostgresUrl,
  listServerMigrationFiles,
  resolveIntegrationTestDbTarget,
} from './testPostgresHarness';

describe('CLOUD-DB-01 disposable PostgreSQL test target safety guard', () => {
  it('accepts strictly loopback ephemeral mrn_test_* databases', () => {
    const ok1 = assertSafeDisposablePostgresUrl(
      'postgresql://mrn_test:synthetic_pw@127.0.0.1:5432/mrn_test_ci',
    );
    expect(ok1.host).toBe('127.0.0.1');
    expect(ok1.database).toBe('mrn_test_ci');

    const ok2 = assertSafeDisposablePostgresUrl(
      'postgres://mrn_test:synthetic_pw@localhost:5432/mrn_test_local',
    );
    expect(ok2.host).toBe('localhost');
    expect(ok2.database).toBe('mrn_test_local');
  });

  it('rejects Neon hosts, remote hosts, non-test database names, missing opt-in flag, and never leaks credentials in errors', () => {
    const neonSecret = 'super_secret_neon_password_123';
    expect(() =>
      assertSafeDisposablePostgresUrl(
        `postgresql://neondb_owner:${neonSecret}@ep-cool-branch.us-east-2.aws.neon.tech/neondb?sslmode=require`,
      ),
    ).toThrow(/non-loopback|remote host/i);

    try {
      assertSafeDisposablePostgresUrl(
        `postgresql://neondb_owner:${neonSecret}@ep-cool-branch.us-east-2.aws.neon.tech/neondb`,
      );
    } catch (err) {
      expect(err instanceof Error ? err.message : '').not.toContain(neonSecret);
      expect(err instanceof Error ? err.message : '').not.toContain('ep-cool-branch');
    }

    expect(() =>
      assertSafeDisposablePostgresUrl('postgresql://dev:pw@127.0.0.1:5432/neondb'),
    ).toThrow(/mrn_test_/);

    expect(() =>
      assertSafeDisposablePostgresUrl('postgresql://dev:pw@10.0.0.5:5432/mrn_test_ci'),
    ).toThrow(/non-loopback|remote host/i);

    // Never implicitly reuses DATABASE_URL when RUN_POSTGRES_INTEGRATION_TESTS is unset
    expect(() =>
      resolveIntegrationTestDbTarget({
        DATABASE_URL: 'postgresql://mrn_test:pw@127.0.0.1:5432/mrn_test_ci',
      }),
    ).toThrow(/RUN_POSTGRES_INTEGRATION_TESTS/);

    expect(() =>
      resolveIntegrationTestDbTarget({
        RUN_POSTGRES_INTEGRATION_TESTS: 'true',
        DATABASE_URL: 'postgresql://mrn_test:pw@127.0.0.1:5432/mrn_test_ci',
      }),
    ).toThrow(/TEST_POSTGRES_URL/);
  });

  it('lists ordered SQL migration chain 0001 -> 0002 -> 0003 -> 0004', () => {
    expect(listServerMigrationFiles()).toEqual([
      '0001_identity_foundation.sql',
      '0002_cloud_notebook_ownership.sql',
      '0003_cloud_sharing_and_audit.sql',
      '0004_cloud_document_sync.sql',
    ]);
  });
});
