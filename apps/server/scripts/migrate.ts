import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(scriptDir, '../migrations');

function listMigrationFiles(): string[] {
  if (!fs.existsSync(migrationsDir)) return [];
  return fs
    .readdirSync(migrationsDir)
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(name))
    .sort();
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const files = listMigrationFiles();
  if (files.length === 0) {
    console.log('No SQL migration files found.');
    return;
  }

  if (dryRun) {
    console.log(`Dry run: validated ${files.length} migration file(s):`);
    for (const file of files) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8').trim();
      if (!sql) {
        throw new Error(`Migration file ${file} is empty.`);
      }
      console.log(`  - ${file} (${sql.length} bytes)`);
    }
    return;
  }

  const dbEnv = (process.env.CLOUD_DATABASE_ENV ?? '').trim().toLowerCase();
  const allowDev = process.env.ALLOW_DEV_MIGRATIONS === 'true';
  const databaseUrl = (process.env.DATABASE_URL ?? '').trim();

  if (dbEnv !== 'development' || !allowDev) {
    console.error(
      'Refusing to run migrations: set CLOUD_DATABASE_ENV=development and ALLOW_DEV_MIGRATIONS=true after confirming DATABASE_URL targets an isolated development branch.',
    );
    process.exit(1);
  }

  if (!databaseUrl || !/^postgres(ql)?:\/\//.test(databaseUrl)) {
    console.error('Refusing to run migrations: DATABASE_URL is missing or not a PostgreSQL URL.');
    process.exit(1);
  }

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 1,
    connectionTimeoutMillis: 10_000,
  });

  const client = await pool.connect();
  try {
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())',
    );
    const appliedRes = await client.query<{ version: string }>(
      'SELECT version FROM schema_migrations',
    );
    const applied = new Set(appliedRes.rows.map((row) => row.version));

    let appliedCount = 0;
    for (const file of files) {
      if (applied.has(file)) {
        console.log(`Skipping already-applied migration: ${file}`);
        continue;
      }
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING', [
          file,
        ]);
        await client.query('COMMIT');
        appliedCount += 1;
        console.log(`Applied migration: ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
    console.log(`Migration run complete (${appliedCount} newly applied).`);
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err instanceof Error ? err.message : 'Unknown error');
  process.exit(1);
});
