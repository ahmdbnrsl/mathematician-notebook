import { afterEach, describe, expect, it } from 'vitest';
import { GET } from './route';
import {
  BACKUP_SCHEMA_VERSION,
  CLOUD_API_VERSION,
  CLOUD_PROTOCOL_VERSION,
  CLOUD_SERVICE_NAME,
  NOTEBOOK_SCHEMA_VERSION,
  buildHealthPayload,
} from '@/lib/health';

const SENTINEL_ENV_KEYS = [
  'DATABASE_URL',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_ENDPOINT_URL_S3',
  'S3_BUCKET_NOTEBOOK_ASSETS',
] as const;

const savedEnv = new Map<string, string | undefined>();

afterEach(() => {
  for (const [key, value] of savedEnv.entries()) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  savedEnv.clear();
});

describe('GET /api/v1/health', () => {
  it('returns 200 with structured versioned health metadata and truthful unimplemented capabilities', async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('access-control-allow-origin')).toBeNull();

    const body = await response.json();
    expect(body).toMatchObject({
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
    });
    expect(Number.isFinite(Date.parse(body.timestamp))).toBe(true);
  });

  it('never leaks environment variables, database URLs, or credentials in body or headers', async () => {
    const sentinels = [
      'postgresql://secret_user:super_secret_pw@ep-example.neon.tech/db?sslmode=require',
      '12345-sentinel-google-client-id.apps.googleusercontent.com',
      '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t-value',
      'AKIA_SENTINEL_ACCESS_KEY',
      'SENTINEL_S3_SECRET_KEY_VALUE',
      'https://sentinel-s3.example.internal',
      'sentinel-private-bucket',
    ];
    SENTINEL_ENV_KEYS.forEach((key, index) => {
      savedEnv.set(key, process.env[key]);
      process.env[key] = sentinels[index];
    });

    const response = await GET();
    const rawBody = await response.text();
    const rawHeaders = JSON.stringify(Object.fromEntries(response.headers.entries()));

    for (const sentinel of sentinels) {
      expect(rawBody).not.toContain(sentinel);
      expect(rawHeaders).not.toContain(sentinel);
    }
    expect(rawBody).not.toContain('DATABASE_URL');
    expect(rawBody).not.toContain('GOOGLE_CLIENT_SECRET');
    expect(rawBody).not.toContain('AWS_SECRET_ACCESS_KEY');
  });

  it('builds deterministic timestamps when given an explicit clock', () => {
    const fixed = new Date('2026-11-20T12:00:00.000Z');
    expect(buildHealthPayload(fixed).timestamp).toBe('2026-11-20T12:00:00.000Z');
  });
});
