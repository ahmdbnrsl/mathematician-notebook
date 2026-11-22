/**
 * Server-only configuration reader for `apps/server`.
 * Never exports or logs secret values to client bundles, health responses, or errors.
 */

export interface CloudServerConfig {
  readonly nodeEnv: string;
  readonly isProduction: boolean;
  readonly publicUrl: string;
  readonly googleCallbackUrl: string;
  readonly allowedWebOrigins: readonly string[];
  readonly databaseUrl: string | null;
  readonly googleClientId: string | null;
  readonly googleClientSecret: string | null;
  readonly sessionSecret: string | null;
  readonly databaseEnv: string | null;
  readonly hasDatabaseUrl: boolean;
  readonly hasGoogleOAuth: boolean;
  readonly hasSessionSecret: boolean;
  readonly isAuthOperational: boolean;
  readonly isDocumentSyncEnabled: boolean;
  readonly secureCookies: boolean;
}

const PLACEHOLDER_PATTERN = /REPLACE_WITH|YOUR_|YOUR-|USER:PASSWORD/i;
const DEFAULT_DEV_PUBLIC_URL = 'http://127.0.0.1:8080';
const DEFAULT_DEV_WEB_ORIGINS: readonly string[] = Object.freeze(['http://127.0.0.1:5173']);

function cleanValue(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/^["']|["']$/g, '');
  if (!trimmed || PLACEHOLDER_PATTERN.test(trimmed)) return null;
  return trimmed;
}

function parsePublicUrl(raw: string | undefined, isProduction: boolean): string {
  const cleaned = cleanValue(raw) ?? DEFAULT_DEV_PUBLIC_URL;
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return DEFAULT_DEV_PUBLIC_URL;
  }
  const isLoopbackHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  if (parsed.protocol !== 'https:' && !(isLoopbackHttp && !isProduction)) {
    return DEFAULT_DEV_PUBLIC_URL;
  }
  return parsed.origin;
}

function parseAllowedWebOrigins(raw: string | undefined, isProduction: boolean): readonly string[] {
  const cleaned = cleanValue(raw);
  if (!cleaned) {
    return isProduction ? Object.freeze([]) : DEFAULT_DEV_WEB_ORIGINS;
  }
  const origins: string[] = [];
  for (const part of cleaned.split(',')) {
    const candidate = part.trim();
    if (!candidate || candidate === '*') continue;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && !isProduction)) {
        if (!origins.includes(parsed.origin)) {
          origins.push(parsed.origin);
        }
      }
    } catch {
      // Ignore invalid origin entries safely.
    }
  }
  return Object.freeze(origins);
}

export function loadServerConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): CloudServerConfig {
  const nodeEnv = env.NODE_ENV ?? 'development';
  const isProduction = nodeEnv === 'production';
  const publicUrl = parsePublicUrl(env.CLOUD_API_PUBLIC_URL, isProduction);
  const googleCallbackUrl = `${publicUrl}/api/v1/auth/google/callback`;
  const allowedWebOrigins = parseAllowedWebOrigins(env.CLOUD_ALLOWED_WEB_ORIGINS, isProduction);

  const rawDatabaseUrl = cleanValue(env.DATABASE_URL);
  const databaseUrl =
    rawDatabaseUrl && /^postgres(ql)?:\/\//.test(rawDatabaseUrl) ? rawDatabaseUrl : null;

  const rawGoogleClientId = cleanValue(env.GOOGLE_CLIENT_ID);
  const googleClientId =
    rawGoogleClientId && rawGoogleClientId.endsWith('.apps.googleusercontent.com')
      ? rawGoogleClientId
      : null;

  const rawGoogleClientSecret = cleanValue(env.GOOGLE_CLIENT_SECRET);
  const googleClientSecret =
    rawGoogleClientSecret && rawGoogleClientSecret.length >= 16 ? rawGoogleClientSecret : null;

  const rawSessionSecret =
    cleanValue(env.CLOUD_SESSION_SECRET) ?? cleanValue(env.AUTH_SECRET);
  const sessionSecret = rawSessionSecret && rawSessionSecret.length >= 32 ? rawSessionSecret : null;

  const databaseEnv = cleanValue(env.CLOUD_DATABASE_ENV);
  const hasDatabaseUrl = databaseUrl !== null;
  const hasGoogleOAuth = googleClientId !== null && googleClientSecret !== null;
  const hasSessionSecret = sessionSecret !== null;
  const isAuthOperational = hasDatabaseUrl && hasGoogleOAuth && hasSessionSecret;
  // Server-only CLOUD-01A deployment readiness gate: disabled by default until
  // migration 0004_cloud_document_sync.sql is explicitly applied and verified.
  const isDocumentSyncEnabled = env.CLOUD_DOCUMENT_SYNC_ENABLED === 'true';
  const secureCookies = isProduction || publicUrl.startsWith('https://');

  return Object.freeze({
    nodeEnv,
    isProduction,
    publicUrl,
    googleCallbackUrl,
    allowedWebOrigins,
    databaseUrl,
    googleClientId,
    googleClientSecret,
    sessionSecret,
    databaseEnv,
    hasDatabaseUrl,
    hasGoogleOAuth,
    hasSessionSecret,
    isAuthOperational,
    isDocumentSyncEnabled,
    secureCookies,
  });
}
