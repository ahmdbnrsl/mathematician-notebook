import { loadServerConfig, type CloudServerConfig } from './config';
import { LiveGoogleOidcAdapter, type GoogleOidcAdapter } from './googleOidc';
import { PostgresIdentityRepository, type IdentityRepository } from './identityRepository';

export interface CloudAuthRuntime {
  readonly config: CloudServerConfig;
  readonly repository: IdentityRepository | null;
  readonly googleOidc: GoogleOidcAdapter;
  readonly now: () => Date;
}

let cachedPoolEntry: { readonly url: string; readonly repo: PostgresIdentityRepository } | null =
  null;
let testRuntimeOverride: CloudAuthRuntime | null = null;

function getPostgresRepository(databaseUrl: string): PostgresIdentityRepository {
  if (cachedPoolEntry && cachedPoolEntry.url === databaseUrl) {
    return cachedPoolEntry.repo;
  }
  const repo = new PostgresIdentityRepository(databaseUrl);
  cachedPoolEntry = { url: databaseUrl, repo };
  return repo;
}

const defaultGoogleAdapter = new LiveGoogleOidcAdapter();

export function getCloudAuthRuntime(): CloudAuthRuntime {
  if (testRuntimeOverride) {
    return testRuntimeOverride;
  }
  const config = loadServerConfig();
  return {
    config,
    repository: config.databaseUrl ? getPostgresRepository(config.databaseUrl) : null,
    googleOidc: defaultGoogleAdapter,
    now: () => new Date(),
  };
}

/** Test-only runtime override for isolated Vitest integration tests. */
export function setCloudAuthRuntimeForTesting(runtime: CloudAuthRuntime | null): void {
  testRuntimeOverride = runtime;
}
