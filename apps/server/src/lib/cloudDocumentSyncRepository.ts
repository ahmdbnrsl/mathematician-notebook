import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { buildAuditEventRecord, insertAuditEventTx } from './audit';
import type {
  MemoryCloudNotebookRepository,
  NotebookRole,
  StoredNotebookRow,
} from './cloudNotebookRepository';
import {
  MAX_POSTGRES_INTEGER_REVISION,
  SYNC_DOCUMENT_SCHEMA_VERSION,
  SYNC_ENGINE_LIMITS,
  SYNC_PROTOCOL_VERSION,
  allocateNextDocumentRevision,
  encodeCanonicalSnapshotBytes,
  replayDocumentOperations,
  validateBootstrapSnapshot,
  validateDocumentOperation,
  validateOperationBatch,
  verifySnapshotIntegrity,
  type BootstrapSnapshotEnvelope,
  type DocumentOperation,
  type DocumentOperationType,
  type OperationBatchEnvelope,
  type SharedNotebookDocument,
  type SyncEngineErrorCode,
} from './syncDocumentEngine';

export const DEFAULT_SYNC_OPS_PAGE_LIMIT = 100 as const;
export const MAX_SYNC_OPS_PAGE_LIMIT = 100 as const;

export interface SyncStateRecord {
  readonly notebookId: string;
  readonly accessRole: NotebookRole;
  readonly isOwner: boolean;
  readonly metadataRevision: number;
  readonly documentHeadRevision: number;
  readonly latestSnapshotRevision: number | null;
  readonly bootstrapped: boolean;
}

export interface SyncSnapshotRecord {
  readonly snapshotId: string;
  readonly notebookId: string;
  readonly revision: number;
  readonly schemaVersion: number;
  readonly contentSha256: string;
  readonly byteSize: number;
  readonly document: SharedNotebookDocument;
  readonly createdByUserId: string;
  readonly createdAt: string;
}

export type StoredOperationType = 'document.bootstrap' | DocumentOperationType;

export interface CommittedDocumentOperation {
  readonly notebookId: string;
  readonly revision: number;
  readonly actorUserId: string;
  readonly clientOpId: string;
  readonly opType: StoredOperationType;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export interface BootstrapDocumentResult {
  readonly created: boolean;
  readonly documentHeadRevision: number;
  readonly snapshot: SyncSnapshotRecord;
}

export interface ListOperationsResult {
  readonly notebookId: string;
  readonly documentHeadRevision: number;
  readonly afterRevision: number;
  readonly operations: readonly CommittedDocumentOperation[];
  readonly hasMore: boolean;
}

export interface PushOperationsResult {
  readonly replayed: boolean;
  readonly previousRevision: number;
  readonly documentHeadRevision: number;
  readonly committedOperations: readonly CommittedDocumentOperation[];
}

export class SyncNotebookNotFoundError extends Error {
  constructor(message = 'Cloud notebook not found.') {
    super(message);
    this.name = 'SyncNotebookNotFoundError';
  }
}

export class SyncForbiddenError extends Error {
  constructor(message = 'Viewer access is read-only for document synchronization.') {
    super(message);
    this.name = 'SyncForbiddenError';
  }
}

export class SyncValidationError extends Error {
  readonly code: SyncEngineErrorCode;
  readonly httpStatus: 400 | 413;

  constructor(code: SyncEngineErrorCode, message: string) {
    super(message);
    this.name = 'SyncValidationError';
    this.code = code;
    this.httpStatus =
      code === 'SNAPSHOT_TOO_LARGE' || code === 'OPERATION_BATCH_TOO_LARGE' ? 413 : 400;
  }
}

export class SyncAlreadyBootstrappedError extends Error {
  readonly documentHeadRevision: number;

  constructor(documentHeadRevision: number) {
    super('This cloud notebook document has already been bootstrapped.');
    this.name = 'SyncAlreadyBootstrappedError';
    this.documentHeadRevision = documentHeadRevision;
  }
}

export class SyncNotBootstrappedError extends Error {
  constructor(message = 'This cloud notebook document has not been bootstrapped yet.') {
    super(message);
    this.name = 'SyncNotBootstrappedError';
  }
}

export class SyncRevisionConflictError extends Error {
  readonly currentHeadRevision: number;
  readonly expectedBaseRevision: number;
  readonly missingOperations: readonly CommittedDocumentOperation[];

  constructor(
    currentHeadRevision: number,
    expectedBaseRevision: number,
    missingOperations: readonly CommittedDocumentOperation[],
  ) {
    super('Document head revision has advanced since baseRevision. Pull intervening operations first.');
    this.name = 'SyncRevisionConflictError';
    this.currentHeadRevision = currentHeadRevision;
    this.expectedBaseRevision = expectedBaseRevision;
    this.missingOperations = missingOperations;
  }
}

export class SyncPartialDuplicateBatchError extends Error {
  readonly duplicateClientOpIds: readonly string[];
  readonly documentHeadRevision: number;

  constructor(duplicateClientOpIds: readonly string[], documentHeadRevision: number) {
    super(
      'Some operations in this batch were already committed. Prune committed clientOpIds before retrying.',
    );
    this.name = 'SyncPartialDuplicateBatchError';
    this.duplicateClientOpIds = duplicateClientOpIds;
    this.documentHeadRevision = documentHeadRevision;
  }
}

export class SyncRevisionOverflowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncRevisionOverflowError';
  }
}

export class SyncIntegrityError extends Error {
  constructor(message = 'Stored document snapshot failed integrity verification.') {
    super(message);
    this.name = 'SyncIntegrityError';
  }
}

export interface CloudDocumentSyncRepository {
  getSyncState(input: {
    readonly userId: string;
    readonly notebookId: string;
  }): Promise<SyncStateRecord>;

  bootstrapDocument(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly rawEnvelope: unknown;
    readonly now?: Date;
  }): Promise<BootstrapDocumentResult>;

  getLatestSnapshot(input: {
    readonly userId: string;
    readonly notebookId: string;
  }): Promise<SyncSnapshotRecord>;

  listOperations(input: {
    readonly userId: string;
    readonly notebookId: string;
    readonly afterRevision: number;
    readonly limit: number;
  }): Promise<ListOperationsResult>;

  pushOperations(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly rawBatch: unknown;
    readonly now?: Date;
  }): Promise<PushOperationsResult>;
}

function canWriteSyncDocument(role: NotebookRole): boolean {
  return role === 'owner' || role === 'editor';
}

function assertUniqueClientOpIdsWithinBatch(batch: OperationBatchEnvelope): void {
  const seen = new Set<string>();
  for (const op of batch.operations) {
    if (seen.has(op.clientOpId)) {
      throw new SyncValidationError(
        'DUPLICATE_CLIENT_OP_ID',
        `Duplicate clientOpId '${op.clientOpId}' within the same operation batch.`,
      );
    }
    seen.add(op.clientOpId);
  }
}

function reconstructReplayOps(
  storedOps: readonly CommittedDocumentOperation[],
): DocumentOperation[] {
  const replayable: DocumentOperation[] = [];
  for (const op of storedOps) {
    if (op.opType === 'document.bootstrap') continue;
    const checked = validateDocumentOperation({
      protocolVersion: SYNC_PROTOCOL_VERSION,
      schemaVersion: SYNC_DOCUMENT_SCHEMA_VERSION,
      clientOpId: op.clientOpId,
      opType: op.opType,
      payload: op.payload,
    });
    if (!checked.ok) {
      throw new SyncIntegrityError('Committed operation failed schema verification during replay.');
    }
    replayable.push(checked.value);
  }
  return replayable;
}

interface ParentAccessRow {
  readonly id: string;
  readonly owner_user_id: string;
  readonly metadata_revision: number;
  readonly document_head_revision: number;
  readonly access_role: NotebookRole;
}

interface SnapshotDbRow {
  readonly id: string;
  readonly notebook_id: string;
  readonly revision: number;
  readonly schema_version: number;
  readonly content_sha256: string;
  readonly byte_size: number;
  readonly document_json: unknown;
  readonly created_by_user_id: string;
  readonly created_at: Date;
}

interface OperationDbRow {
  readonly notebook_id: string;
  readonly revision: number;
  readonly actor_user_id: string;
  readonly client_op_id: string;
  readonly op_type: StoredOperationType;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly created_at: Date;
}

function mapOperationRow(row: OperationDbRow): CommittedDocumentOperation {
  return Object.freeze({
    notebookId: row.notebook_id,
    revision: row.revision,
    actorUserId: row.actor_user_id,
    clientOpId: row.client_op_id,
    opType: row.op_type,
    payload: Object.freeze({ ...row.payload }),
    createdAt: row.created_at.toISOString(),
  });
}

function mapVerifiedSnapshotRow(row: SnapshotDbRow): SyncSnapshotRecord {
  const verified = verifySnapshotIntegrity(row.document_json, row.content_sha256);
  if (!verified.ok) {
    throw new SyncIntegrityError();
  }
  return Object.freeze({
    snapshotId: row.id,
    notebookId: row.notebook_id,
    revision: row.revision,
    schemaVersion: row.schema_version,
    contentSha256: verified.value.sha256,
    byteSize: row.byte_size,
    document: verified.value.document,
    createdByUserId: row.created_by_user_id,
    createdAt: row.created_at.toISOString(),
  });
}

/**
 * Production PostgreSQL repository for CLOUD-01A (`notebook_snapshots` & `notebook_operations`).
 *
 * Lock hierarchy invariant:
 * Every mutating transaction acquires `FOR UPDATE OF n` on the active parent `cloud_notebooks`
 * row FIRST, then checks active membership (`revoked_at IS NULL`), enforces role permissions,
 * checks idempotency and revision concurrency, replays & validates document invariants via
 * `syncDocumentEngine.ts`, writes child rows, updates `document_head_revision` (never
 * `metadata_revision`), and writes content-free `audit_events` atomically.
 */
export class PostgresCloudDocumentSyncRepository implements CloudDocumentSyncRepository {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  private async lockActiveParentWithMembership(
    client: PoolClient,
    userId: string,
    notebookId: string,
    forUpdate: boolean,
  ): Promise<ParentAccessRow> {
    const lockClause = forUpdate ? 'FOR UPDATE OF n' : '';
    const res = await client.query<ParentAccessRow>(
      `SELECT
         n.id,
         n.owner_user_id,
         n.metadata_revision,
         n.document_head_revision,
         m.role AS access_role
       FROM cloud_notebooks n
       INNER JOIN notebook_memberships m
         ON m.notebook_id = n.id
        AND m.user_id = $1
        AND m.revoked_at IS NULL
       WHERE n.id = $2
         AND n.deleted_at IS NULL
       ${lockClause}`,
      [userId, notebookId],
    );
    if (res.rows.length === 0) {
      throw new SyncNotebookNotFoundError();
    }
    return res.rows[0];
  }

  async getSyncState(input: {
    readonly userId: string;
    readonly notebookId: string;
  }): Promise<SyncStateRecord> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN TRANSACTION READ ONLY');
      const parent = await this.lockActiveParentWithMembership(
        client,
        input.userId,
        input.notebookId,
        false,
      );
      const snapRes = await client.query<{ revision: number }>(
        `SELECT revision
         FROM notebook_snapshots
         WHERE notebook_id = $1
         ORDER BY revision DESC
         LIMIT 1`,
        [input.notebookId],
      );
      await client.query('COMMIT');
      const latestSnapshotRevision = snapRes.rows.length > 0 ? snapRes.rows[0].revision : null;
      return Object.freeze({
        notebookId: parent.id,
        accessRole: parent.access_role,
        isOwner: parent.access_role === 'owner' && parent.owner_user_id === input.userId,
        metadataRevision: parent.metadata_revision,
        documentHeadRevision: parent.document_head_revision,
        latestSnapshotRevision,
        bootstrapped: parent.document_head_revision >= 1 && latestSnapshotRevision !== null,
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async bootstrapDocument(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly rawEnvelope: unknown;
    readonly now?: Date;
  }): Promise<BootstrapDocumentResult> {
    const validated = validateBootstrapSnapshot(input.rawEnvelope);
    if (!validated.ok) {
      throw new SyncValidationError(validated.error.code, validated.error.message);
    }
    const envelope: BootstrapSnapshotEnvelope = validated.value;
    const byteSize = encodeCanonicalSnapshotBytes(envelope.document).byteLength;
    if (byteSize > SYNC_ENGINE_LIMITS.maxSnapshotBytes) {
      throw new SyncValidationError(
        'SNAPSHOT_TOO_LARGE',
        `Canonical snapshot exceeds the ${SYNC_ENGINE_LIMITS.maxSnapshotBytes}-byte (4 MiB) limit.`,
      );
    }

    const nowDate = input.now ?? new Date();
    const nowIso = nowDate.toISOString();
    const snapshotId = crypto.randomUUID();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // 1. Lock parent cloud_notebooks row FIRST and verify active membership.
      const parent = await this.lockActiveParentWithMembership(
        client,
        input.actorUserId,
        input.notebookId,
        true,
      );
      if (!canWriteSyncDocument(parent.access_role)) {
        throw new SyncForbiddenError();
      }

      // 2. Check idempotency BEFORE checking ALREADY_BOOTSTRAPPED so retries of the
      //    winning bootstrap request succeed idempotently without consuming revisions.
      const existingOp = await client.query<{ revision: number; op_type: string }>(
        `SELECT revision, op_type
         FROM notebook_operations
         WHERE notebook_id = $1
           AND actor_user_id = $2
           AND client_op_id = $3`,
        [input.notebookId, input.actorUserId, envelope.clientOpId],
      );
      if (existingOp.rows.length > 0 && existingOp.rows[0].op_type === 'document.bootstrap') {
        const snapRes = await client.query<SnapshotDbRow>(
          `SELECT id, notebook_id, revision, schema_version, content_sha256, byte_size,
                  document_json, created_by_user_id, created_at
           FROM notebook_snapshots
           WHERE notebook_id = $1
             AND revision = $2`,
          [input.notebookId, existingOp.rows[0].revision],
        );
        if (snapRes.rows.length === 0) {
          throw new SyncIntegrityError('Committed bootstrap snapshot is missing.');
        }
        await client.query('COMMIT');
        return Object.freeze({
          created: false,
          documentHeadRevision: parent.document_head_revision,
          snapshot: mapVerifiedSnapshotRow(snapRes.rows[0]),
        });
      }

      // 3. Reject if already bootstrapped by another request/actor.
      if (parent.document_head_revision !== 0) {
        throw new SyncAlreadyBootstrappedError(parent.document_head_revision);
      }

      // 4. Commit revision 1 baseline snapshot, bootstrap op, head update, and content-free audit.
      const snapInserted = await client.query<SnapshotDbRow>(
        `INSERT INTO notebook_snapshots
           (id, notebook_id, revision, schema_version, content_sha256, byte_size, document_json, created_by_user_id, created_at)
         VALUES ($1, $2, 1, $3, $4, $5, $6::jsonb, $7, $8)
         RETURNING id, notebook_id, revision, schema_version, content_sha256, byte_size,
                   document_json, created_by_user_id, created_at`,
        [
          snapshotId,
          input.notebookId,
          envelope.schemaVersion,
          envelope.contentSha256,
          byteSize,
          JSON.stringify(envelope.document),
          input.actorUserId,
          nowIso,
        ],
      );

      const bootstrapOpPayload = {
        snapshotId,
        schemaVersion: envelope.schemaVersion,
        contentSha256: envelope.contentSha256,
        byteSize,
      };
      await client.query(
        `INSERT INTO notebook_operations
           (notebook_id, revision, actor_user_id, client_op_id, op_type, payload, created_at)
         VALUES ($1, 1, $2, $3, 'document.bootstrap', $4::jsonb, $5)`,
        [
          input.notebookId,
          input.actorUserId,
          envelope.clientOpId,
          JSON.stringify(bootstrapOpPayload),
          nowIso,
        ],
      );

      // Update ONLY document_head_revision (metadata_revision remains strictly separate, OQ-SYNC-04).
      await client.query(
        `UPDATE cloud_notebooks
         SET document_head_revision = 1,
             updated_at = $2
         WHERE id = $1
           AND deleted_at IS NULL
           AND document_head_revision = 0`,
        [input.notebookId, nowIso],
      );

      await insertAuditEventTx(client, {
        notebookId: input.notebookId,
        actorUserId: input.actorUserId,
        eventType: 'document.bootstrapped',
        metadata: {
          role: parent.access_role,
          documentRevision: 1,
          byteSize,
          snapshotId,
        },
        createdAt: nowDate,
      });

      await client.query('COMMIT');
      return Object.freeze({
        created: true,
        documentHeadRevision: 1,
        snapshot: mapVerifiedSnapshotRow(snapInserted.rows[0]),
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async getLatestSnapshot(input: {
    readonly userId: string;
    readonly notebookId: string;
  }): Promise<SyncSnapshotRecord> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN TRANSACTION READ ONLY');
      const parent = await this.lockActiveParentWithMembership(
        client,
        input.userId,
        input.notebookId,
        false,
      );
      if (parent.document_head_revision === 0) {
        throw new SyncNotBootstrappedError();
      }
      const snapRes = await client.query<SnapshotDbRow>(
        `SELECT id, notebook_id, revision, schema_version, content_sha256, byte_size,
                document_json, created_by_user_id, created_at
         FROM notebook_snapshots
         WHERE notebook_id = $1
         ORDER BY revision DESC
         LIMIT 1`,
        [input.notebookId],
      );
      await client.query('COMMIT');
      if (snapRes.rows.length === 0) {
        throw new SyncNotBootstrappedError();
      }
      return mapVerifiedSnapshotRow(snapRes.rows[0]);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async listOperations(input: {
    readonly userId: string;
    readonly notebookId: string;
    readonly afterRevision: number;
    readonly limit: number;
  }): Promise<ListOperationsResult> {
    const boundedLimit = Math.min(Math.max(1, input.limit), MAX_SYNC_OPS_PAGE_LIMIT);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN TRANSACTION READ ONLY');
      const parent = await this.lockActiveParentWithMembership(
        client,
        input.userId,
        input.notebookId,
        false,
      );
      const opsRes = await client.query<OperationDbRow>(
        `SELECT notebook_id, revision, actor_user_id, client_op_id, op_type, payload, created_at
         FROM notebook_operations
         WHERE notebook_id = $1
           AND revision > $2
         ORDER BY revision ASC
         LIMIT $3`,
        [input.notebookId, input.afterRevision, boundedLimit + 1],
      );
      await client.query('COMMIT');
      const hasMore = opsRes.rows.length > boundedLimit;
      const slice = hasMore ? opsRes.rows.slice(0, boundedLimit) : opsRes.rows;
      return Object.freeze({
        notebookId: parent.id,
        documentHeadRevision: parent.document_head_revision,
        afterRevision: input.afterRevision,
        operations: Object.freeze(slice.map(mapOperationRow)),
        hasMore,
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async pushOperations(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly rawBatch: unknown;
    readonly now?: Date;
  }): Promise<PushOperationsResult> {
    const validated = validateOperationBatch(input.rawBatch);
    if (!validated.ok) {
      throw new SyncValidationError(validated.error.code, validated.error.message);
    }
    const batch = validated.value;
    assertUniqueClientOpIdsWithinBatch(batch);

    const nowDate = input.now ?? new Date();
    const nowIso = nowDate.toISOString();
    const clientOpIds = batch.operations.map((op) => op.clientOpId);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // 1. Lock parent cloud_notebooks row FIRST and verify active write membership.
      const parent = await this.lockActiveParentWithMembership(
        client,
        input.actorUserId,
        input.notebookId,
        true,
      );
      if (!canWriteSyncDocument(parent.access_role)) {
        throw new SyncForbiddenError();
      }
      if (parent.document_head_revision === 0) {
        throw new SyncNotBootstrappedError();
      }

      // 2. Check idempotency BEFORE revision conflict check so ambiguous network retries
      //    of a fully committed batch succeed idempotently without consuming revisions.
      const existingRes = await client.query<OperationDbRow>(
        `SELECT notebook_id, revision, actor_user_id, client_op_id, op_type, payload, created_at
         FROM notebook_operations
         WHERE notebook_id = $1
           AND actor_user_id = $2
           AND client_op_id = ANY($3::text[])
         ORDER BY revision ASC`,
        [input.notebookId, input.actorUserId, clientOpIds],
      );
      if (existingRes.rows.length === batch.operations.length) {
        const committedOps = Object.freeze(existingRes.rows.map(mapOperationRow));
        const previousRevision = committedOps[0].revision - 1;
        await client.query('COMMIT');
        return Object.freeze({
          replayed: true,
          previousRevision,
          documentHeadRevision: parent.document_head_revision,
          committedOperations: committedOps,
        });
      }
      if (existingRes.rows.length > 0) {
        const dupIds = Object.freeze(existingRes.rows.map((r) => r.client_op_id));
        throw new SyncPartialDuplicateBatchError(dupIds, parent.document_head_revision);
      }

      // 3. Enforce optimistic baseRevision concurrency; return bounded intervening ops on 409.
      if (batch.baseRevision !== parent.document_head_revision) {
        const missingRes = await client.query<OperationDbRow>(
          `SELECT notebook_id, revision, actor_user_id, client_op_id, op_type, payload, created_at
           FROM notebook_operations
           WHERE notebook_id = $1
             AND revision > $2
           ORDER BY revision ASC
           LIMIT $3`,
          [input.notebookId, batch.baseRevision, MAX_SYNC_OPS_PAGE_LIMIT],
        );
        throw new SyncRevisionConflictError(
          parent.document_head_revision,
          batch.baseRevision,
          Object.freeze(missingRes.rows.map(mapOperationRow)),
        );
      }

      // 4. Enforce PostgreSQL INTEGER overflow ceiling (2,147,483,647) before any writes.
      const alloc = allocateNextDocumentRevision(
        parent.document_head_revision,
        batch.operations.length,
      );
      if (!alloc.ok) {
        if (alloc.error.code === 'REVISION_OVERFLOW') {
          throw new SyncRevisionOverflowError(alloc.error.message);
        }
        throw new SyncValidationError(alloc.error.code, alloc.error.message);
      }

      // 5. Reconstruct authoritative current document (latest snapshot + trailing ops)
      //    and validate full batch replay via syncDocumentEngine.ts before committing.
      const snapRes = await client.query<SnapshotDbRow>(
        `SELECT id, notebook_id, revision, schema_version, content_sha256, byte_size,
                document_json, created_by_user_id, created_at
         FROM notebook_snapshots
         WHERE notebook_id = $1
         ORDER BY revision DESC
         LIMIT 1`,
        [input.notebookId],
      );
      if (snapRes.rows.length === 0) {
        throw new SyncIntegrityError('Bootstrapped notebook is missing its baseline snapshot.');
      }
      const latestSnap = mapVerifiedSnapshotRow(snapRes.rows[0]);

      const trailingRes = await client.query<OperationDbRow>(
        `SELECT notebook_id, revision, actor_user_id, client_op_id, op_type, payload, created_at
         FROM notebook_operations
         WHERE notebook_id = $1
           AND revision > $2
         ORDER BY revision ASC`,
        [input.notebookId, latestSnap.revision],
      );
      const trailingCommitted = trailingRes.rows.map(mapOperationRow);
      const hydrateRes = replayDocumentOperations(
        latestSnap.document,
        reconstructReplayOps(trailingCommitted),
      );
      if (!hydrateRes.ok) {
        throw new SyncIntegrityError('Committed operation history failed deterministic replay.');
      }

      const replayBatchRes = replayDocumentOperations(hydrateRes.value.document, batch.operations);
      if (!replayBatchRes.ok) {
        throw new SyncValidationError(replayBatchRes.error.code, replayBatchRes.error.message);
      }

      // 6. Insert validated operations, advance document_head_revision, and write content-free audit.
      const committedRows: CommittedDocumentOperation[] = [];
      for (let i = 0; i < batch.operations.length; i += 1) {
        const op = batch.operations[i];
        const assignedRevision = alloc.value.assignedRevisions[i];
        const ins = await client.query<OperationDbRow>(
          `INSERT INTO notebook_operations
             (notebook_id, revision, actor_user_id, client_op_id, op_type, payload, created_at)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
           RETURNING notebook_id, revision, actor_user_id, client_op_id, op_type, payload, created_at`,
          [
            input.notebookId,
            assignedRevision,
            input.actorUserId,
            op.clientOpId,
            op.opType,
            JSON.stringify(op.payload),
            nowIso,
          ],
        );
        committedRows.push(mapOperationRow(ins.rows[0]));
      }

      await client.query(
        `UPDATE cloud_notebooks
         SET document_head_revision = $2,
             updated_at = $3
         WHERE id = $1
           AND deleted_at IS NULL
           AND document_head_revision = $4`,
        [input.notebookId, alloc.value.nextRevision, nowIso, parent.document_head_revision],
      );

      await insertAuditEventTx(client, {
        notebookId: input.notebookId,
        actorUserId: input.actorUserId,
        eventType: 'document.ops_committed',
        metadata: {
          role: parent.access_role,
          documentRevision: alloc.value.nextRevision,
          operationCount: batch.operations.length,
          byteSize: batch.encodedByteLength,
        },
        createdAt: nowDate,
      });

      await client.query('COMMIT');
      return Object.freeze({
        replayed: false,
        previousRevision: alloc.value.previousRevision,
        documentHeadRevision: alloc.value.nextRevision,
        committedOperations: Object.freeze(committedRows),
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}

/**
 * Isolated in-memory repository implementing the exact transactional, authorization,
 * validation, replay, idempotency, conflict, overflow, and content-free audit semantics
 * of `PostgresCloudDocumentSyncRepository` for database-free Vitest API tests.
 */
export class MemoryCloudDocumentSyncRepository implements CloudDocumentSyncRepository {
  private readonly notebookRepo: MemoryCloudNotebookRepository;
  private readonly snapshotsByNotebook = new Map<string, SyncSnapshotRecord[]>();
  private readonly operationsByNotebook = new Map<string, CommittedDocumentOperation[]>();

  constructor(notebookRepo: MemoryCloudNotebookRepository) {
    this.notebookRepo = notebookRepo;
  }

  /** Test helper to simulate notebooks near PostgreSQL INTEGER max (2,147,483,647) cleanly. */
  setDocumentHeadRevisionForTesting(notebookId: string, revision: number): void {
    const state = this.notebookRepo._getInternalStateForSharing();
    const row = state.notebooks.get(notebookId);
    if (!row) throw new SyncNotebookNotFoundError();
    if (!Number.isSafeInteger(revision) || revision < 0 || revision > MAX_POSTGRES_INTEGER_REVISION) {
      throw new Error('Invalid test revision.');
    }
    state.notebooks.set(
      notebookId,
      Object.freeze({
        ...row,
        documentHeadRevision: revision,
      }),
    );
  }

  private requireActiveAccess(
    userId: string,
    notebookId: string,
  ): { readonly row: StoredNotebookRow; readonly role: NotebookRole } {
    const state = this.notebookRepo._getInternalStateForSharing();
    const row = state.notebooks.get(notebookId);
    if (!row || row.deletedAt !== null) {
      throw new SyncNotebookNotFoundError();
    }
    const membership = state.memberships.find(
      (m) => m.notebookId === notebookId && m.userId === userId && m.revokedAt === null,
    );
    if (!membership) {
      throw new SyncNotebookNotFoundError();
    }
    return { row, role: membership.role };
  }

  async getSyncState(input: {
    readonly userId: string;
    readonly notebookId: string;
  }): Promise<SyncStateRecord> {
    const { row, role } = this.requireActiveAccess(input.userId, input.notebookId);
    const snaps = this.snapshotsByNotebook.get(input.notebookId) ?? [];
    const latestSnap = snaps.length > 0 ? snaps[snaps.length - 1] : null;
    return Object.freeze({
      notebookId: row.id,
      accessRole: role,
      isOwner: role === 'owner' && row.ownerUserId === input.userId,
      metadataRevision: row.metadataRevision,
      documentHeadRevision: row.documentHeadRevision,
      latestSnapshotRevision: latestSnap ? latestSnap.revision : null,
      bootstrapped: row.documentHeadRevision >= 1 && latestSnap !== null,
    });
  }

  async bootstrapDocument(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly rawEnvelope: unknown;
    readonly now?: Date;
  }): Promise<BootstrapDocumentResult> {
    const validated = validateBootstrapSnapshot(input.rawEnvelope);
    if (!validated.ok) {
      throw new SyncValidationError(validated.error.code, validated.error.message);
    }
    const envelope = validated.value;
    const byteSize = encodeCanonicalSnapshotBytes(envelope.document).byteLength;

    const { row, role } = this.requireActiveAccess(input.actorUserId, input.notebookId);
    if (!canWriteSyncDocument(role)) {
      throw new SyncForbiddenError();
    }

    const existingOps = this.operationsByNotebook.get(input.notebookId) ?? [];
    const existingIdem = existingOps.find(
      (op) =>
        op.actorUserId === input.actorUserId &&
        op.clientOpId === envelope.clientOpId &&
        op.opType === 'document.bootstrap',
    );
    if (existingIdem) {
      const snaps = this.snapshotsByNotebook.get(input.notebookId) ?? [];
      const snap = snaps.find((s) => s.revision === existingIdem.revision);
      if (!snap) throw new SyncIntegrityError();
      return Object.freeze({
        created: false,
        documentHeadRevision: row.documentHeadRevision,
        snapshot: snap,
      });
    }

    if (row.documentHeadRevision !== 0) {
      throw new SyncAlreadyBootstrappedError(row.documentHeadRevision);
    }

    const nowDate = input.now ?? new Date();
    const nowIso = nowDate.toISOString();
    const snapshotId = crypto.randomUUID();
    const snapshot: SyncSnapshotRecord = Object.freeze({
      snapshotId,
      notebookId: input.notebookId,
      revision: 1,
      schemaVersion: envelope.schemaVersion,
      contentSha256: envelope.contentSha256,
      byteSize,
      document: envelope.document,
      createdByUserId: input.actorUserId,
      createdAt: nowIso,
    });

    const op: CommittedDocumentOperation = Object.freeze({
      notebookId: input.notebookId,
      revision: 1,
      actorUserId: input.actorUserId,
      clientOpId: envelope.clientOpId,
      opType: 'document.bootstrap' as const,
      payload: Object.freeze({
        snapshotId,
        schemaVersion: envelope.schemaVersion,
        contentSha256: envelope.contentSha256,
        byteSize,
      }),
      createdAt: nowIso,
    });

    const state = this.notebookRepo._getInternalStateForSharing();
    state.notebooks.set(
      input.notebookId,
      Object.freeze({
        ...row,
        documentHeadRevision: 1,
        updatedAt: nowIso,
      }),
    );
    this.snapshotsByNotebook.set(input.notebookId, [snapshot]);
    this.operationsByNotebook.set(input.notebookId, [op]);
    state.auditEvents.push(
      buildAuditEventRecord({
        notebookId: input.notebookId,
        actorUserId: input.actorUserId,
        eventType: 'document.bootstrapped',
        metadata: { role, documentRevision: 1, byteSize, snapshotId },
        createdAt: nowDate,
      }),
    );

    return Object.freeze({
      created: true,
      documentHeadRevision: 1,
      snapshot,
    });
  }

  async getLatestSnapshot(input: {
    readonly userId: string;
    readonly notebookId: string;
  }): Promise<SyncSnapshotRecord> {
    const { row } = this.requireActiveAccess(input.userId, input.notebookId);
    if (row.documentHeadRevision === 0) {
      throw new SyncNotBootstrappedError();
    }
    const snaps = this.snapshotsByNotebook.get(input.notebookId) ?? [];
    if (snaps.length === 0) throw new SyncNotBootstrappedError();
    const latest = snaps[snaps.length - 1];
    const verified = verifySnapshotIntegrity(latest.document, latest.contentSha256);
    if (!verified.ok) throw new SyncIntegrityError();
    return latest;
  }

  async listOperations(input: {
    readonly userId: string;
    readonly notebookId: string;
    readonly afterRevision: number;
    readonly limit: number;
  }): Promise<ListOperationsResult> {
    const { row } = this.requireActiveAccess(input.userId, input.notebookId);
    const boundedLimit = Math.min(Math.max(1, input.limit), MAX_SYNC_OPS_PAGE_LIMIT);
    const allOps = (this.operationsByNotebook.get(input.notebookId) ?? []).filter(
      (op) => op.revision > input.afterRevision,
    );
    const hasMore = allOps.length > boundedLimit;
    const slice = hasMore ? allOps.slice(0, boundedLimit) : allOps;
    return Object.freeze({
      notebookId: row.id,
      documentHeadRevision: row.documentHeadRevision,
      afterRevision: input.afterRevision,
      operations: Object.freeze(slice),
      hasMore,
    });
  }

  async pushOperations(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly rawBatch: unknown;
    readonly now?: Date;
  }): Promise<PushOperationsResult> {
    const validated = validateOperationBatch(input.rawBatch);
    if (!validated.ok) {
      throw new SyncValidationError(validated.error.code, validated.error.message);
    }
    const batch = validated.value;
    assertUniqueClientOpIdsWithinBatch(batch);

    const { row, role } = this.requireActiveAccess(input.actorUserId, input.notebookId);
    if (!canWriteSyncDocument(role)) {
      throw new SyncForbiddenError();
    }
    if (row.documentHeadRevision === 0) {
      throw new SyncNotBootstrappedError();
    }

    const existingOps = this.operationsByNotebook.get(input.notebookId) ?? [];
    const submittedIds = new Set(batch.operations.map((o) => o.clientOpId));
    const matched = existingOps.filter(
      (op) => op.actorUserId === input.actorUserId && submittedIds.has(op.clientOpId),
    );
    if (matched.length === batch.operations.length) {
      return Object.freeze({
        replayed: true,
        previousRevision: matched[0].revision - 1,
        documentHeadRevision: row.documentHeadRevision,
        committedOperations: Object.freeze(matched),
      });
    }
    if (matched.length > 0) {
      throw new SyncPartialDuplicateBatchError(
        Object.freeze(matched.map((m) => m.clientOpId)),
        row.documentHeadRevision,
      );
    }

    if (batch.baseRevision !== row.documentHeadRevision) {
      const missing = existingOps
        .filter((op) => op.revision > batch.baseRevision)
        .slice(0, MAX_SYNC_OPS_PAGE_LIMIT);
      throw new SyncRevisionConflictError(
        row.documentHeadRevision,
        batch.baseRevision,
        Object.freeze(missing),
      );
    }

    const alloc = allocateNextDocumentRevision(row.documentHeadRevision, batch.operations.length);
    if (!alloc.ok) {
      if (alloc.error.code === 'REVISION_OVERFLOW') {
        throw new SyncRevisionOverflowError(alloc.error.message);
      }
      throw new SyncValidationError(alloc.error.code, alloc.error.message);
    }

    const snaps = this.snapshotsByNotebook.get(input.notebookId) ?? [];
    if (snaps.length === 0) throw new SyncIntegrityError();
    const latestSnap = snaps[snaps.length - 1];
    const trailing = existingOps.filter((op) => op.revision > latestSnap.revision);
    const hydrated = replayDocumentOperations(latestSnap.document, reconstructReplayOps(trailing));
    if (!hydrated.ok) throw new SyncIntegrityError();

    const replayRes = replayDocumentOperations(hydrated.value.document, batch.operations);
    if (!replayRes.ok) {
      throw new SyncValidationError(replayRes.error.code, replayRes.error.message);
    }

    const nowDate = input.now ?? new Date();
    const nowIso = nowDate.toISOString();
    const appended: CommittedDocumentOperation[] = batch.operations.map((op, idx) =>
      Object.freeze({
        notebookId: input.notebookId,
        revision: alloc.value.assignedRevisions[idx],
        actorUserId: input.actorUserId,
        clientOpId: op.clientOpId,
        opType: op.opType,
        payload: Object.freeze({ ...op.payload }),
        createdAt: nowIso,
      }),
    );

    const state = this.notebookRepo._getInternalStateForSharing();
    state.notebooks.set(
      input.notebookId,
      Object.freeze({
        ...row,
        documentHeadRevision: alloc.value.nextRevision,
        updatedAt: nowIso,
      }),
    );
    this.operationsByNotebook.set(input.notebookId, [...existingOps, ...appended]);
    state.auditEvents.push(
      buildAuditEventRecord({
        notebookId: input.notebookId,
        actorUserId: input.actorUserId,
        eventType: 'document.ops_committed',
        metadata: {
          role,
          documentRevision: alloc.value.nextRevision,
          operationCount: batch.operations.length,
          byteSize: batch.encodedByteLength,
        },
        createdAt: nowDate,
      }),
    );

    return Object.freeze({
      replayed: false,
      previousRevision: alloc.value.previousRevision,
      documentHeadRevision: alloc.value.nextRevision,
      committedOperations: Object.freeze(appended),
    });
  }
}
