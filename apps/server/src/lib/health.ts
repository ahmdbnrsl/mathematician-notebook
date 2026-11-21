import { loadServerConfig, type CloudServerConfig } from './config';

export const CLOUD_SERVICE_NAME = 'mathematical-research-notebook-cloud-api' as const;
export const CLOUD_API_VERSION = 'v1' as const;
export const CLOUD_PROTOCOL_VERSION = 1 as const;
export const NOTEBOOK_SCHEMA_VERSION = 2 as const;
export const BACKUP_SCHEMA_VERSION = 2 as const;

export interface HealthCapabilities {
  readonly googleAuth: 'configured' | 'not_configured';
  readonly neonPostgres: 'configured' | 'not_configured';
  readonly cloudAccounts: 'configured' | 'not_configured';
  readonly cloudNotebooks: 'configured' | 'not_configured';
  readonly cloudSharing: 'configured' | 'not_configured';
  readonly cloudSync: 'not_implemented';
  readonly neonObjectStorage: 'not_connected';
  readonly realtimeCollaboration: 'deferred';
  readonly remoteExecution: 'forbidden_local_only';
}

export interface HealthResponseBody {
  readonly ok: true;
  readonly service: typeof CLOUD_SERVICE_NAME;
  readonly status: 'healthy';
  readonly apiVersion: typeof CLOUD_API_VERSION;
  readonly protocolVersion: typeof CLOUD_PROTOCOL_VERSION;
  readonly notebookSchemaVersion: typeof NOTEBOOK_SCHEMA_VERSION;
  readonly backupSchemaVersion: typeof BACKUP_SCHEMA_VERSION;
  readonly capabilities: HealthCapabilities;
  readonly timestamp: string;
}

/**
 * Builds a deterministic, secret-free health payload for `GET /api/v1/health`.
 * Capability flags reflect only boolean server configuration readiness; raw
 * environment values, database URLs, and credentials are never included.
 */
export function buildHealthPayload(
  now: Date = new Date(),
  config: CloudServerConfig = loadServerConfig(),
): HealthResponseBody {
  return {
    ok: true,
    service: CLOUD_SERVICE_NAME,
    status: 'healthy',
    apiVersion: CLOUD_API_VERSION,
    protocolVersion: CLOUD_PROTOCOL_VERSION,
    notebookSchemaVersion: NOTEBOOK_SCHEMA_VERSION,
    backupSchemaVersion: BACKUP_SCHEMA_VERSION,
    capabilities: {
      googleAuth: config.hasGoogleOAuth ? 'configured' : 'not_configured',
      neonPostgres: config.hasDatabaseUrl ? 'configured' : 'not_configured',
      cloudAccounts: config.isAuthOperational ? 'configured' : 'not_configured',
      cloudNotebooks: config.isAuthOperational ? 'configured' : 'not_configured',
      cloudSharing: config.isAuthOperational ? 'configured' : 'not_configured',
      cloudSync: 'not_implemented',
      neonObjectStorage: 'not_connected',
      realtimeCollaboration: 'deferred',
      remoteExecution: 'forbidden_local_only',
    },
    timestamp: now.toISOString(),
  };
}
