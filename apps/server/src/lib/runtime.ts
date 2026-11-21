import { Pool } from 'pg';
import {
  PostgresCloudNotebookRepository,
  type CloudNotebookRepository,
} from './cloudNotebookRepository';
import {
  PostgresCloudSharingRepository,
  type CloudSharingRepository,
} from './cloudSharingRepository';
import { loadServerConfig, type CloudServerConfig } from './config';
import { LiveGoogleOidcAdapter, type GoogleOidcAdapter } from './googleOidc';
import { PostgresIdentityRepository, type IdentityRepository } from './identityRepository';

export interface CloudAuthRuntime {
  readonly config: CloudServerConfig;
  readonly repository: IdentityRepository | null;
  readonly notebookRepository?: CloudNotebookRepository | null;
  readonly sharingRepository?: CloudSharingRepository | null;
  readonly googleOidc: GoogleOidcAdapter;
  readonly now: () => Date;
}

interface CachedDatabaseBundle {
  readonly url: string;
  readonly pool: Pool;
  readonly identityRepo: PostgresIdentityRepository;
  readonly notebookRepo: PostgresCloudNotebookRepository;
  readonly sharingRepo: PostgresCloudSharingRepository;
}

let cachedPoolEntry: CachedDatabaseBundle | null = null;
let testRuntimeOverride: CloudAuthRuntime | null = null;

function getPostgresBundle(databaseUrl: string): CachedDatabaseBundle {
  if (cachedPoolEntry && cachedPoolEntry.url === databaseUrl) {
    return cachedPoolEntry;
  }
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 5,
    idleTimeoutMillis: 15_000,
    connectionTimeoutMillis: 8_000,
  });
  const bundle: CachedDatabaseBundle = {
    url: databaseUrl,
    pool,
    identityRepo: new PostgresIdentityRepository(pool),
    notebookRepo: new PostgresCloudNotebookRepository(pool),
    sharingRepo: new PostgresCloudSharingRepository(pool),
  };
  cachedPoolEntry = bundle;
  return bundle;
}

const defaultGoogleAdapter = new LiveGoogleOidcAdapter();

export function getCloudAuthRuntime(): CloudAuthRuntime {
  if (testRuntimeOverride) {
    return testRuntimeOverride;
  }
  const config = loadServerConfig();
  const db = config.databaseUrl ? getPostgresBundle(config.databaseUrl) : null;
  return {
    config,
    repository: db?.identityRepo ?? null,
    notebookRepository: db?.notebookRepo ?? null,
    sharingRepository: db?.sharingRepo ?? null,
    googleOidc: defaultGoogleAdapter,
    now: () => new Date(),
  };
}

/** Test-only runtime override for isolated Vitest integration tests. */
export function setCloudAuthRuntimeForTesting(runtime: CloudAuthRuntime | null): void {
  testRuntimeOverride = runtime;
}
