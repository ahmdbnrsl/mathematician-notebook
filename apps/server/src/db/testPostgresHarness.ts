import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';

const ALLOWED_TEST_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const EPHEMERAL_DB_NAME_PATTERN = /^mrn_test_[a-z0-9_]+$/;

export interface ValidatedTestDbTarget {
  readonly connectionString: string;
  readonly host: string;
  readonly database: string;
}

/**
 * Strictly validates that a PostgreSQL connection URL targets ONLY an ephemeral
 * loopback test database (never Neon, never remote hosts, never persistent databases).
 * Never echoes credentials or connection strings in error messages.
 */
export function assertSafeDisposablePostgresUrl(rawUrl: string | undefined): ValidatedTestDbTarget {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) {
    throw new Error(
      'TEST_POSTGRES_URL is required for disposable PostgreSQL integration tests (DATABASE_URL is never reused automatically).',
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('TEST_POSTGRES_URL must be a valid PostgreSQL connection URL.');
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('TEST_POSTGRES_URL must use the postgres:// or postgresql:// protocol.');
  }

  const host = parsed.hostname.toLowerCase();
  if (host.includes('neon.tech') || !ALLOWED_TEST_HOSTS.has(host)) {
    throw new Error(
      'Refusing to run disposable PostgreSQL tests against a non-loopback or remote host. Use 127.0.0.1 or localhost only.',
    );
  }

  const database = parsed.pathname.replace(/^\/+/, '');
  if (!EPHEMERAL_DB_NAME_PATTERN.test(database)) {
    throw new Error(
      'Refusing to run disposable PostgreSQL tests: database name must match mrn_test_<suffix>.',
    );
  }

  return Object.freeze({
    connectionString: trimmed,
    host,
    database,
  });
}

export function resolveIntegrationTestDbTarget(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ValidatedTestDbTarget {
  if (env.RUN_POSTGRES_INTEGRATION_TESTS !== 'true') {
    throw new Error(
      'Refusing to run PostgreSQL integration tests without RUN_POSTGRES_INTEGRATION_TESTS=true.',
    );
  }
  return assertSafeDisposablePostgresUrl(env.TEST_POSTGRES_URL);
}

export function listServerMigrationFiles(): readonly string[] {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  const migrationsDir = path.resolve(thisDir, '../../migrations');
  if (!fs.existsSync(migrationsDir)) return Object.freeze([]);
  return Object.freeze(
    fs
      .readdirSync(migrationsDir)
      .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(name))
      .sort(),
  );
}

/**
 * Resets the disposable test database public schema and applies the ordered SQL migration chain
 * (`0001`, `0002`, `0003`, ...) transactionally. Only accepts targets already vetted by
 * `assertSafeDisposablePostgresUrl`. Never touches `scripts/migrate.ts` or live Neon gates.
 */
export async function resetAndApplyMigrationsToDisposableDb(
  target: ValidatedTestDbTarget,
): Promise<{ readonly pool: Pool; readonly appliedVersions: readonly string[]; readonly serverVersion: string }> {
  // Re-validate defensively before any DROP SCHEMA statement.
  assertSafeDisposablePostgresUrl(target.connectionString);

  const pool = new Pool({
    connectionString: target.connectionString,
    max: 10,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  });

  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  const migrationsDir = path.resolve(thisDir, '../../migrations');
  const files = listServerMigrationFiles();

  const client = await pool.connect();
  try {
    const versionRes = await client.query<{ server_version: string }>('SHOW server_version');
    const serverVersion = versionRes.rows[0]?.server_version ?? 'unknown';

    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
    await client.query(
      'CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())',
    );

    const appliedVersions: string[] = [];
    for (const file of files) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
        await client.query('COMMIT');
        appliedVersions.push(file);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }

    return {
      pool,
      appliedVersions: Object.freeze(appliedVersions),
      serverVersion,
    };
  } catch (err) {
    await pool.end().catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function truncateDisposableTables(pool: Pool): Promise<void> {
  await pool.query(
    `TRUNCATE TABLE
       notebook_operations,
       notebook_snapshots,
       audit_events,
       notebook_invitations,
       notebook_memberships,
       cloud_notebooks,
       cloud_sessions,
       identity_links,
       app_users
     CASCADE`,
  );
}
