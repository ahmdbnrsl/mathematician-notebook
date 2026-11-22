import type { NextResponse } from 'next/server';
import { jsonApiResponse } from './apiResponse';
import {
  DEFAULT_SYNC_OPS_PAGE_LIMIT,
  MAX_SYNC_OPS_PAGE_LIMIT,
  SyncAlreadyBootstrappedError,
  SyncForbiddenError,
  SyncIntegrityError,
  SyncNotBootstrappedError,
  SyncNotebookNotFoundError,
  SyncPartialDuplicateBatchError,
  SyncRevisionConflictError,
  SyncRevisionOverflowError,
  SyncValidationError,
  type CloudDocumentSyncRepository,
} from './cloudDocumentSyncRepository';
import type { CloudServerConfig } from './config';
import type { CloudAuthRuntime } from './runtime';
import { MAX_POSTGRES_INTEGER_REVISION } from './syncDocumentEngine';
import type { ValidationResult } from './validation';

const PG_SCHEMA_NOT_READY_CODES = new Set(['42P01', '42703', '42704']);

function extractPgErrorCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

export type SyncRepoGateResult =
  | Readonly<{ ok: true; repo: CloudDocumentSyncRepository }>
  | Readonly<{ ok: false; response: NextResponse }>;

/**
 * Safe server-only deployment readiness guard for CLOUD-01A routes.
 * Disabled by default (`CLOUD_DOCUMENT_SYNC_ENABLED !== 'true'`) so environments
 * without migration `0004_cloud_document_sync.sql` return deterministic `503 SYNC_NOT_ENABLED`
 * instead of exposing raw schema or SQL errors.
 */
export function requireDocumentSyncReady(
  request: Request,
  runtime: CloudAuthRuntime,
): SyncRepoGateResult {
  if (!runtime.config.isDocumentSyncEnabled || !runtime.documentSyncRepository) {
    return {
      ok: false,
      response: jsonApiResponse(
        {
          ok: false,
          error: 'SYNC_NOT_ENABLED',
          message: 'Cloud document synchronization is not enabled on this server yet.',
        },
        { status: 503, request, config: runtime.config },
      ),
    };
  }
  return { ok: true, repo: runtime.documentSyncRepository };
}

export function parseSyncOpsQuery(
  url: URL,
): ValidationResult<{ readonly afterRevision: number; readonly limit: number }> {
  const rawAfter = url.searchParams.get('afterRevision');
  let afterRevision = 0;
  if (rawAfter !== null && rawAfter !== '') {
    if (!/^\d+$/.test(rawAfter)) {
      return {
        ok: false,
        status: 400,
        error: 'INVALID_REVISION',
        message: `afterRevision must be an integer between 0 and ${MAX_POSTGRES_INTEGER_REVISION}.`,
      };
    }
    const parsed = Number.parseInt(rawAfter, 10);
    if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_POSTGRES_INTEGER_REVISION) {
      return {
        ok: false,
        status: 400,
        error: 'INVALID_REVISION',
        message: `afterRevision must be an integer between 0 and ${MAX_POSTGRES_INTEGER_REVISION}.`,
      };
    }
    afterRevision = parsed;
  }

  const rawLimit = url.searchParams.get('limit');
  let limit: number = DEFAULT_SYNC_OPS_PAGE_LIMIT;
  if (rawLimit !== null && rawLimit !== '') {
    if (!/^\d+$/.test(rawLimit)) {
      return {
        ok: false,
        status: 400,
        error: 'INVALID_PAGINATION',
        message: `limit must be an integer between 1 and ${MAX_SYNC_OPS_PAGE_LIMIT}.`,
      };
    }
    const parsed = Number.parseInt(rawLimit, 10);
    if (parsed < 1 || parsed > MAX_SYNC_OPS_PAGE_LIMIT) {
      return {
        ok: false,
        status: 400,
        error: 'INVALID_PAGINATION',
        message: `limit must be an integer between 1 and ${MAX_SYNC_OPS_PAGE_LIMIT}.`,
      };
    }
    limit = parsed;
  }

  return { ok: true, value: Object.freeze({ afterRevision, limit }) };
}

/**
 * Maps domain & PostgreSQL errors from CLOUD-01A repositories into safe, bounded,
 * content-free HTTP responses with exact anti-enumeration semantics.
 */
export function mapSyncErrorToResponse(
  error: unknown,
  request: Request,
  config: CloudServerConfig,
): NextResponse {
  if (error instanceof SyncNotebookNotFoundError) {
    return jsonApiResponse(
      { ok: false, error: 'NOTEBOOK_NOT_FOUND', message: 'Cloud notebook not found.' },
      { status: 404, request, config },
    );
  }
  if (error instanceof SyncForbiddenError) {
    return jsonApiResponse(
      { ok: false, error: 'FORBIDDEN', message: error.message },
      { status: 403, request, config },
    );
  }
  if (error instanceof SyncValidationError) {
    return jsonApiResponse(
      { ok: false, error: error.code, message: error.message },
      { status: error.httpStatus, request, config },
    );
  }
  if (error instanceof SyncAlreadyBootstrappedError) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'ALREADY_BOOTSTRAPPED',
        message: error.message,
        documentHeadRevision: error.documentHeadRevision,
      },
      { status: 409, request, config },
    );
  }
  if (error instanceof SyncNotBootstrappedError) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'DOCUMENT_NOT_BOOTSTRAPPED',
        message: error.message,
      },
      { status: 409, request, config },
    );
  }
  if (error instanceof SyncRevisionConflictError) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'SYNC_CONFLICT',
        message: error.message,
        conflict: {
          currentHeadRevision: error.currentHeadRevision,
          expectedBaseRevision: error.expectedBaseRevision,
          missingOperations: error.missingOperations,
        },
      },
      { status: 409, request, config },
    );
  }
  if (error instanceof SyncPartialDuplicateBatchError) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'PARTIAL_DUPLICATE_BATCH',
        message: error.message,
        duplicateClientOpIds: error.duplicateClientOpIds,
        documentHeadRevision: error.documentHeadRevision,
      },
      { status: 409, request, config },
    );
  }
  if (error instanceof SyncRevisionOverflowError) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'REVISION_OVERFLOW',
        message: error.message,
      },
      { status: 409, request, config },
    );
  }
  if (error instanceof SyncIntegrityError) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'SYNC_INTEGRITY_ERROR',
        message: 'Stored cloud document snapshot failed integrity verification.',
      },
      { status: 503, request, config },
    );
  }
  const pgCode = extractPgErrorCode(error);
  if (pgCode && PG_SCHEMA_NOT_READY_CODES.has(pgCode)) {
    return jsonApiResponse(
      {
        ok: false,
        error: 'SYNC_SCHEMA_NOT_READY',
        message: 'Cloud document synchronization storage is not ready on this server yet.',
      },
      { status: 503, request, config },
    );
  }
  return jsonApiResponse(
    {
      ok: false,
      error: 'STORAGE_UNAVAILABLE',
      message: 'Cloud document synchronization is temporarily unavailable. Please try again later.',
    },
    { status: 503, request, config },
  );
}
