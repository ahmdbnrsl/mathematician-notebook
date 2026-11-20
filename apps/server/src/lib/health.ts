export const CLOUD_SERVICE_NAME = 'mathematical-research-notebook-cloud-api' as const;
export const CLOUD_API_VERSION = 'v1' as const;
export const CLOUD_PROTOCOL_VERSION = 1 as const;
export const NOTEBOOK_SCHEMA_VERSION = 2 as const;
export const BACKUP_SCHEMA_VERSION = 2 as const;

export interface HealthCapabilities {
  readonly googleAuth: 'not_implemented';
  readonly cloudSync: 'not_implemented';
  readonly neonPostgres: 'not_connected';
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
 * Intentionally never reads environment variables, database URLs, or credentials.
 */
export function buildHealthPayload(now: Date = new Date()): HealthResponseBody {
  return {
    ok: true,
    service: CLOUD_SERVICE_NAME,
    status: 'healthy',
    apiVersion: CLOUD_API_VERSION,
    protocolVersion: CLOUD_PROTOCOL_VERSION,
    notebookSchemaVersion: NOTEBOOK_SCHEMA_VERSION,
    backupSchemaVersion: BACKUP_SCHEMA_VERSION,
    capabilities: {
      googleAuth: 'not_implemented',
      cloudSync: 'not_implemented',
      neonPostgres: 'not_connected',
      neonObjectStorage: 'not_connected',
      realtimeCollaboration: 'deferred',
      remoteExecution: 'forbidden_local_only',
    },
    timestamp: now.toISOString(),
  };
}
