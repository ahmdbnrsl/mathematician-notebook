import { afterEach, describe, expect, it } from 'vitest';
import { GET, OPTIONS } from './route';
import {
  BACKUP_SCHEMA_VERSION,
  CLOUD_API_VERSION,
  CLOUD_PROTOCOL_VERSION,
  CLOUD_SERVICE_NAME,
  NOTEBOOK_SCHEMA_VERSION,
  buildHealthPayload,
} from '@/lib/health';
import { loadServerConfig } from '@/lib/config';
import { setCloudAuthRuntimeForTesting } from '@/lib/runtime';

const SENTINEL_ENV_KEYS = [
  'DATABASE_URL',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'CLOUD_SESSION_SECRET',
  'AUTH_SECRET',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_ENDPOINT_URL_S3',
  'S3_BUCKET_NOTEBOOK_ASSETS',
] as const;

const savedEnv = new Map<string, string | undefined>();

afterEach(() => {
  setCloudAuthRuntimeForTesting(null);
  for (const [key, value] of savedEnv.entries()) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  savedEnv.clear();
});

describe('GET /api/v1/health', () => {
  it('returns 200 with truthful unconfigured capability flags when credentials are absent', async () => {
    for (const key of SENTINEL_ENV_KEYS) {
      savedEnv.set(key, process.env[key]);
      delete process.env[key];
    }

    const response = await GET(new Request('http://127.0.0.1:8080/api/v1/health'));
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
        googleAuth: 'not_configured',
        neonPostgres: 'not_configured',
        cloudAccounts: 'not_configured',
        cloudNotebooks: 'not_configured',
        cloudSharing: 'not_configured',
        cloudSync: 'not_implemented',
        neonObjectStorage: 'not_connected',
        realtimeCollaboration: 'deferred',
        remoteExecution: 'forbidden_local_only',
      },
    });
    expect(Number.isFinite(Date.parse(body.timestamp))).toBe(true);
  });

  it('enforces exact CORS origin allowlist without wildcards', async () => {
    const allowedReq = new Request('http://127.0.0.1:8080/api/v1/health', {
      headers: { Origin: 'http://127.0.0.1:5173' },
    });
    const allowedRes = await GET(allowedReq);
    expect(allowedRes.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:5173');
    expect(allowedRes.headers.get('access-control-allow-credentials')).toBe('true');

    const deniedReq = new Request('http://127.0.0.1:8080/api/v1/health', {
      headers: { Origin: 'https://evil.example' },
    });
    const deniedRes = await GET(deniedReq);
    expect(deniedRes.headers.get('access-control-allow-origin')).toBeNull();

    const deniedPreflight = await OPTIONS(deniedReq);
    expect(deniedPreflight.status).toBe(403);
    const allowedPreflight = await OPTIONS(allowedReq);
    expect(allowedPreflight.status).toBe(204);
  });

  it('never leaks environment variables, database URLs, or credentials in body or headers', async () => {
    const sentinels: Record<(typeof SENTINEL_ENV_KEYS)[number], string> = {
      DATABASE_URL: 'postgresql://secret_user:super_secret_pw@ep-example.neon.tech/db?sslmode=require',
      GOOGLE_CLIENT_ID: '12345-sentinel-google-client-id.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'sentinel-google-client-secret-value',
      CLOUD_SESSION_SECRET: 'sentinel-session-secret-0123456789abcdef',
      AUTH_SECRET: 'sentinel-auth-secret-0123456789abcdef',
      AWS_ACCESS_KEY_ID: 'TEST_SENTINEL_ACCESS_KEY_ID',
      AWS_SECRET_ACCESS_KEY: 'SENTINEL_S3_SECRET_KEY_VALUE',
      AWS_ENDPOINT_URL_S3: 'https://sentinel-s3.example.internal',
      S3_BUCKET_NOTEBOOK_ASSETS: 'sentinel-private-bucket',
    };
    for (const [key, value] of Object.entries(sentinels)) {
      savedEnv.set(key, process.env[key]);
      process.env[key] = value;
    }

    const response = await GET(new Request('http://127.0.0.1:8080/api/v1/health'));
    const rawBody = await response.text();
    const rawHeaders = JSON.stringify(Object.fromEntries(response.headers.entries()));

    for (const sentinel of Object.values(sentinels)) {
      expect(rawBody).not.toContain(sentinel);
      expect(rawHeaders).not.toContain(sentinel);
    }
    const parsed = JSON.parse(rawBody);
    expect(parsed.capabilities.googleAuth).toBe('configured');
    expect(parsed.capabilities.neonPostgres).toBe('configured');
    expect(parsed.capabilities.cloudAccounts).toBe('configured');
    expect(parsed.capabilities.cloudSharing).toBe('configured');
  });

  it('builds deterministic timestamps when given an explicit clock', () => {
    const fixed = new Date('2026-11-20T12:00:00.000Z');
    const cfg = loadServerConfig({});
    expect(buildHealthPayload(fixed, cfg).timestamp).toBe('2026-11-20T12:00:00.000Z');
  });
});
