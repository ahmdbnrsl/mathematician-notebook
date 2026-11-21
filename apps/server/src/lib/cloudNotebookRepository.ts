import crypto from 'node:crypto';
import type { Pool } from 'pg';
import {
  buildAuditEventRecord,
  insertAuditEventTx,
  type AuditEventRecord,
} from './audit';
import { allocateCloudNotebookTitle } from './cloudNotebookTitles';
import { encodeListCursor, type ListPaginationParams } from './validation';

export type NotebookRole = 'owner' | 'editor' | 'viewer';

export interface CloudNotebookRecord {
  readonly id: string;
  readonly ownerUserId: string;
  readonly title: string;
  readonly schemaVersion: number;
  readonly metadataRevision: number;
  readonly documentHeadRevision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
  readonly accessRole: NotebookRole;
  readonly isOwner: boolean;
  readonly contentSynced: false;
}

export interface ListAccessibleNotebooksResult {
  readonly notebooks: readonly CloudNotebookRecord[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

export interface CreateCloudNotebookResult {
  readonly notebook: CloudNotebookRecord;
  readonly created: boolean;
}

export interface SoftDeleteNotebookResult {
  readonly deletedId: string;
  readonly deletedAt: string;
  readonly metadataRevision: number;
}

export class RenameConflictError extends Error {
  readonly currentTitle: string;
  readonly currentMetadataRevision: number;
  readonly updatedAt: string;

  constructor(currentTitle: string, currentMetadataRevision: number, updatedAt: string) {
    super('Notebook metadata was modified by another request.');
    this.name = 'RenameConflictError';
    this.currentTitle = currentTitle;
    this.currentMetadataRevision = currentMetadataRevision;
    this.updatedAt = updatedAt;
  }
}

export class IdempotencyDeletedError extends Error {
  constructor() {
    super('A cloud notebook created with this idempotency key has already been deleted.');
    this.name = 'IdempotencyDeletedError';
  }
}

export class OwnershipProtectionError extends Error {
  constructor(message = 'The notebook owner cannot lose ownership through a membership mutation.') {
    super(message);
    this.name = 'OwnershipProtectionError';
  }
}

export class NotebookForbiddenError extends Error {
  constructor(message = 'You do not have owner permission to modify this cloud notebook.') {
    super(message);
    this.name = 'NotebookForbiddenError';
  }
}

export class NotebookNotFoundError extends Error {
  constructor(message = 'Cloud notebook not found.') {
    super(message);
    this.name = 'NotebookNotFoundError';
  }
}

export interface CloudNotebookRepository {
  listAccessibleNotebooks(
    userId: string,
    pagination: ListPaginationParams,
  ): Promise<ListAccessibleNotebooksResult>;

  createNotebook(input: {
    readonly ownerUserId: string;
    readonly title: string;
    readonly idempotencyKey: string;
    readonly now?: Date;
  }): Promise<CreateCloudNotebookResult>;

  getAccessibleNotebook(userId: string, notebookId: string): Promise<CloudNotebookRecord | null>;

  renameNotebook(input: {
    readonly userId: string;
    readonly notebookId: string;
    readonly title: string;
    readonly expectedMetadataRevision: number;
    readonly now?: Date;
  }): Promise<CloudNotebookRecord>;

  softDeleteNotebook(input: {
    readonly userId: string;
    readonly notebookId: string;
    readonly expectedMetadataRevision?: number;
    readonly now?: Date;
  }): Promise<SoftDeleteNotebookResult>;
}

interface JoinedNotebookRow {
  id: string;
  owner_user_id: string;
  title: string;
  schema_version: number;
  metadata_revision: number;
  document_head_revision: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  access_role: NotebookRole;
}

function mapNotebookRow(row: JoinedNotebookRow): CloudNotebookRecord {
  return Object.freeze({
    id: row.id,
    ownerUserId: row.owner_user_id,
    title: row.title,
    schemaVersion: row.schema_version,
    metadataRevision: row.metadata_revision,
    documentHeadRevision: row.document_head_revision,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    deletedAt: row.deleted_at ? row.deleted_at.toISOString() : null,
    accessRole: row.access_role,
    isOwner: row.access_role === 'owner' && row.owner_user_id !== '',
    contentSynced: false as const,
  });
}

/**
 * Production Neon PostgreSQL repository for `cloud_notebooks` and `notebook_memberships`.
 * Uses parameterized SQL exclusively and enforces ACID transactions on notebook creation,
 * optimistic concurrency on renames, and owner-only soft deletion.
 */
export class PostgresCloudNotebookRepository implements CloudNotebookRepository {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  async listAccessibleNotebooks(
    userId: string,
    pagination: ListPaginationParams,
  ): Promise<ListAccessibleNotebooksResult> {
    const fetchLimit = pagination.limit + 1;
    const params: unknown[] = [userId, fetchLimit];
    let cursorClause = '';

    if (pagination.cursor) {
      params.push(pagination.cursor.updatedAt, pagination.cursor.id);
      cursorClause = `AND (n.updated_at < $3 OR (n.updated_at = $3 AND n.id > $4))`;
    }

    const res = await this.pool.query<JoinedNotebookRow>(
      `SELECT
         n.id,
         n.owner_user_id,
         n.title,
         n.schema_version,
         n.metadata_revision,
         n.document_head_revision,
         n.created_at,
         n.updated_at,
         n.deleted_at,
         m.role AS access_role
       FROM cloud_notebooks n
       INNER JOIN notebook_memberships m
         ON m.notebook_id = n.id
        AND m.user_id = $1
        AND m.revoked_at IS NULL
       WHERE n.deleted_at IS NULL
         ${cursorClause}
       ORDER BY n.updated_at DESC, n.id ASC
       LIMIT $2`,
      params,
    );

    const hasMore = res.rows.length > pagination.limit;
    const slice = hasMore ? res.rows.slice(0, pagination.limit) : res.rows;
    const notebooks = Object.freeze(slice.map(mapNotebookRow));
    const last = slice.length > 0 ? slice[slice.length - 1] : null;
    const nextCursor =
      hasMore && last ? encodeListCursor(last.updated_at.toISOString(), last.id) : null;

    return Object.freeze({ notebooks, nextCursor, hasMore });
  }

  async createNotebook(input: {
    readonly ownerUserId: string;
    readonly title: string;
    readonly idempotencyKey: string;
    readonly now?: Date;
  }): Promise<CreateCloudNotebookResult> {
    const nowIso = (input.now ?? new Date()).toISOString();
    const candidateNotebookId = crypto.randomUUID();
    const membershipId = crypto.randomUUID();
    const titleLockKey = `mrn:cloud_notebook_title:${input.ownerUserId}`;

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Serialize cloud notebook title allocation and idempotency checks per owner
      // using a transaction-scoped 64-bit advisory lock (released automatically on
      // COMMIT/ROLLBACK). Distinct owners do not block one another, and acquiring this
      // lock before any `cloud_notebooks FOR UPDATE` preserves a cycle-free lock order.
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [titleLockKey]);

      // Check idempotency key first so retries/concurrent identical requests always
      // return the original notebook without allocating a new numbered title.
      const existing = await client.query<{
        id: string;
        owner_user_id: string;
        title: string;
        schema_version: number;
        metadata_revision: number;
        document_head_revision: number;
        created_at: Date;
        updated_at: Date;
        deleted_at: Date | null;
        access_role: NotebookRole | null;
      }>(
        `SELECT
           n.id,
           n.owner_user_id,
           n.title,
           n.schema_version,
           n.metadata_revision,
           n.document_head_revision,
           n.created_at,
           n.updated_at,
           n.deleted_at,
           m.role AS access_role
         FROM cloud_notebooks n
         LEFT JOIN notebook_memberships m
           ON m.notebook_id = n.id
          AND m.user_id = $1
          AND m.revoked_at IS NULL
         WHERE n.owner_user_id = $1
           AND n.creation_idempotency_key = $2`,
        [input.ownerUserId, input.idempotencyKey],
      );

      if (existing.rows.length > 0) {
        const row = existing.rows[0];
        if (row.deleted_at !== null) {
          await client.query('ROLLBACK');
          throw new IdempotencyDeletedError();
        }
        if (!row.access_role) {
          await client.query('ROLLBACK');
          throw new Error('Idempotent notebook lookup failed: active owner membership missing.');
        }
        await client.query('COMMIT');
        return Object.freeze({
          created: false,
          notebook: mapNotebookRow({ ...row, access_role: row.access_role }),
        });
      }

      // Scope duplicate-aware title allocation strictly to this owner's active owned notebooks.
      // Shared notebooks owned by other users and soft-deleted notebooks do not consume suffixes.
      const ownedTitlesRes = await client.query<{ title: string }>(
        `SELECT title
         FROM cloud_notebooks
         WHERE owner_user_id = $1
           AND deleted_at IS NULL`,
        [input.ownerUserId],
      );
      const allocatedTitle = allocateCloudNotebookTitle(
        input.title,
        ownedTitlesRes.rows.map((r) => r.title),
      );

      const inserted = await client.query<{
        id: string;
        owner_user_id: string;
        title: string;
        schema_version: number;
        metadata_revision: number;
        document_head_revision: number;
        created_at: Date;
        updated_at: Date;
        deleted_at: Date | null;
      }>(
        `INSERT INTO cloud_notebooks
           (id, owner_user_id, title, schema_version, metadata_revision, document_head_revision, creation_idempotency_key, created_at, updated_at)
         VALUES ($1, $2, $3, 2, 1, 0, $4, $5, $5)
         ON CONFLICT (owner_user_id, creation_idempotency_key) DO NOTHING
         RETURNING id, owner_user_id, title, schema_version, metadata_revision, document_head_revision, created_at, updated_at, deleted_at`,
        [candidateNotebookId, input.ownerUserId, allocatedTitle, input.idempotencyKey, nowIso],
      );

      if (inserted.rows.length > 0) {
        const row = inserted.rows[0];
        await client.query(
          `INSERT INTO notebook_memberships (id, notebook_id, user_id, role, created_at)
           VALUES ($1, $2, $3, 'owner', $4)`,
          [membershipId, row.id, input.ownerUserId, nowIso],
        );
        await insertAuditEventTx(client, {
          notebookId: row.id,
          actorUserId: input.ownerUserId,
          eventType: 'notebook.created',
          metadata: { role: 'owner', metadataRevision: row.metadata_revision, membershipId },
          createdAt: new Date(nowIso),
        });
        await client.query('COMMIT');
        return Object.freeze({
          created: true,
          notebook: mapNotebookRow({ ...row, access_role: 'owner' }),
        });
      }

      throw new Error('Idempotent notebook lookup failed after unique conflict.');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async getAccessibleNotebook(
    userId: string,
    notebookId: string,
  ): Promise<CloudNotebookRecord | null> {
    const res = await this.pool.query<JoinedNotebookRow>(
      `SELECT
         n.id,
         n.owner_user_id,
         n.title,
         n.schema_version,
         n.metadata_revision,
         n.document_head_revision,
         n.created_at,
         n.updated_at,
         n.deleted_at,
         m.role AS access_role
       FROM cloud_notebooks n
       INNER JOIN notebook_memberships m
         ON m.notebook_id = n.id
        AND m.user_id = $1
        AND m.revoked_at IS NULL
       WHERE n.id = $2
         AND n.deleted_at IS NULL`,
      [userId, notebookId],
    );
    if (res.rows.length === 0) return null;
    return mapNotebookRow(res.rows[0]);
  }

  async renameNotebook(input: {
    readonly userId: string;
    readonly notebookId: string;
    readonly title: string;
    readonly expectedMetadataRevision: number;
    readonly now?: Date;
  }): Promise<CloudNotebookRecord> {
    const nowIso = (input.now ?? new Date()).toISOString();
    const titleLockKey = `mrn:cloud_notebook_title:${input.userId}`;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Acquire owner title advisory lock BEFORE `cloud_notebooks FOR UPDATE` so the
      // global lock order (`advisory_xact_lock(owner)` -> `cloud_notebooks FOR UPDATE`)
      // stays strictly cycle-free across concurrent creates and renames.
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [titleLockKey]);

      const current = await client.query<JoinedNotebookRow>(
        `SELECT
           n.id,
           n.owner_user_id,
           n.title,
           n.schema_version,
           n.metadata_revision,
           n.document_head_revision,
           n.created_at,
           n.updated_at,
           n.deleted_at,
           m.role AS access_role
         FROM cloud_notebooks n
         INNER JOIN notebook_memberships m
           ON m.notebook_id = n.id
          AND m.user_id = $1
          AND m.revoked_at IS NULL
         WHERE n.id = $2
           AND n.deleted_at IS NULL
         FOR UPDATE OF n`,
        [input.userId, input.notebookId],
      );

      if (current.rows.length === 0) {
        await client.query('ROLLBACK');
        throw new NotebookNotFoundError();
      }

      const row = current.rows[0];
      if (row.access_role !== 'owner' || row.owner_user_id !== input.userId) {
        await client.query('ROLLBACK');
        throw new NotebookForbiddenError();
      }

      if (row.metadata_revision !== input.expectedMetadataRevision) {
        await client.query('ROLLBACK');
        throw new RenameConflictError(
          row.title,
          row.metadata_revision,
          row.updated_at.toISOString(),
        );
      }

      // Allocate duplicate-safe title against the owner's OTHER active owned notebooks,
      // so renaming this notebook to its own current title (or changing casing) succeeds
      // without appending a suffix, while colliding with another owned notebook allocates (2)+.
      const otherOwnedTitlesRes = await client.query<{ title: string }>(
        `SELECT title
         FROM cloud_notebooks
         WHERE owner_user_id = $1
           AND deleted_at IS NULL
           AND id <> $2`,
        [input.userId, input.notebookId],
      );
      const allocatedTitle = allocateCloudNotebookTitle(
        input.title,
        otherOwnedTitlesRes.rows.map((r) => r.title),
      );

      const updated = await client.query<{
        id: string;
        owner_user_id: string;
        title: string;
        schema_version: number;
        metadata_revision: number;
        document_head_revision: number;
        created_at: Date;
        updated_at: Date;
        deleted_at: Date | null;
      }>(
        `UPDATE cloud_notebooks
         SET title = $2,
             metadata_revision = metadata_revision + 1,
             updated_at = $3
         WHERE id = $1
           AND deleted_at IS NULL
           AND metadata_revision = $4
         RETURNING id, owner_user_id, title, schema_version, metadata_revision, document_head_revision, created_at, updated_at, deleted_at`,
        [input.notebookId, allocatedTitle, nowIso, input.expectedMetadataRevision],
      );

      await insertAuditEventTx(client, {
        notebookId: input.notebookId,
        actorUserId: input.userId,
        eventType: 'notebook.renamed',
        metadata: { metadataRevision: updated.rows[0].metadata_revision },
        createdAt: new Date(nowIso),
      });

      await client.query('COMMIT');
      return mapNotebookRow({ ...updated.rows[0], access_role: 'owner' });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async softDeleteNotebook(input: {
    readonly userId: string;
    readonly notebookId: string;
    readonly expectedMetadataRevision?: number;
    readonly now?: Date;
  }): Promise<SoftDeleteNotebookResult> {
    const nowIso = (input.now ?? new Date()).toISOString();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const current = await client.query<JoinedNotebookRow>(
        `SELECT
           n.id,
           n.owner_user_id,
           n.title,
           n.schema_version,
           n.metadata_revision,
           n.document_head_revision,
           n.created_at,
           n.updated_at,
           n.deleted_at,
           m.role AS access_role
         FROM cloud_notebooks n
         INNER JOIN notebook_memberships m
           ON m.notebook_id = n.id
          AND m.user_id = $1
          AND m.revoked_at IS NULL
         WHERE n.id = $2
           AND n.deleted_at IS NULL
         FOR UPDATE OF n`,
        [input.userId, input.notebookId],
      );

      if (current.rows.length === 0) {
        await client.query('ROLLBACK');
        throw new NotebookNotFoundError();
      }

      const row = current.rows[0];
      if (row.access_role !== 'owner' || row.owner_user_id !== input.userId) {
        await client.query('ROLLBACK');
        throw new NotebookForbiddenError();
      }

      if (
        input.expectedMetadataRevision !== undefined &&
        row.metadata_revision !== input.expectedMetadataRevision
      ) {
        await client.query('ROLLBACK');
        throw new RenameConflictError(
          row.title,
          row.metadata_revision,
          row.updated_at.toISOString(),
        );
      }

      const deleted = await client.query<{
        id: string;
        deleted_at: Date;
        metadata_revision: number;
      }>(
        `UPDATE cloud_notebooks
         SET deleted_at = $2,
             updated_at = $2,
             metadata_revision = metadata_revision + 1
         WHERE id = $1
           AND deleted_at IS NULL
         RETURNING id, deleted_at, metadata_revision`,
        [input.notebookId, nowIso],
      );

      await insertAuditEventTx(client, {
        notebookId: input.notebookId,
        actorUserId: input.userId,
        eventType: 'notebook.soft_deleted',
        metadata: { metadataRevision: deleted.rows[0].metadata_revision },
        createdAt: new Date(nowIso),
      });

      await client.query('COMMIT');
      return Object.freeze({
        deletedId: deleted.rows[0].id,
        deletedAt: deleted.rows[0].deleted_at.toISOString(),
        metadataRevision: deleted.rows[0].metadata_revision,
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}

export interface StoredNotebookRow {
  readonly id: string;
  readonly ownerUserId: string;
  readonly title: string;
  readonly schemaVersion: number;
  readonly metadataRevision: number;
  readonly documentHeadRevision: number;
  readonly creationIdempotencyKey: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

export interface StoredMembershipRow {
  readonly id: string;
  readonly notebookId: string;
  readonly userId: string;
  readonly role: NotebookRole;
  readonly createdAt: string;
  readonly revokedAt: string | null;
}

/**
 * Isolated in-memory repository implementing the exact relational constraints,
 * transactional atomicity, idempotency, optimistic concurrency, owner-membership
 * protection, and content-free audit trail of `cloud_notebooks` and `notebook_memberships`.
 */
export class MemoryCloudNotebookRepository implements CloudNotebookRepository {
  private readonly notebooks = new Map<string, StoredNotebookRow>();
  private readonly idempotencyIndex = new Map<string, string>();
  private readonly memberships: StoredMembershipRow[] = [];
  private readonly auditEvents: AuditEventRecord[] = [];

  /** Package-internal accessor so MemoryCloudSharingRepository operates over the same state. */
  _getInternalStateForSharing(): {
    readonly notebooks: Map<string, StoredNotebookRow>;
    readonly memberships: StoredMembershipRow[];
    readonly auditEvents: AuditEventRecord[];
  } {
    return {
      notebooks: this.notebooks,
      memberships: this.memberships,
      auditEvents: this.auditEvents,
    };
  }

  getAuditEvents(): readonly AuditEventRecord[] {
    return Object.freeze([...this.auditEvents]);
  }

  private findActiveMembership(notebookId: string, userId: string): StoredMembershipRow | null {
    return (
      this.memberships.find(
        (m) => m.notebookId === notebookId && m.userId === userId && m.revokedAt === null,
      ) ?? null
    );
  }

  private toRecord(row: StoredNotebookRow, role: NotebookRole): CloudNotebookRecord {
    return Object.freeze({
      id: row.id,
      ownerUserId: row.ownerUserId,
      title: row.title,
      schemaVersion: row.schemaVersion,
      metadataRevision: row.metadataRevision,
      documentHeadRevision: row.documentHeadRevision,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      deletedAt: row.deletedAt,
      accessRole: role,
      isOwner: role === 'owner' && row.ownerUserId !== '',
      contentSynced: false as const,
    });
  }

  /** Test helper to exercise editor/viewer/revoked permission boundaries cleanly. */
  grantMembershipForTesting(notebookId: string, userId: string, role: Exclude<NotebookRole, 'owner'>): void {
    const notebook = this.notebooks.get(notebookId);
    if (!notebook) throw new NotebookNotFoundError();
    if (notebook.ownerUserId === userId) {
      throw new OwnershipProtectionError();
    }
    const existing = this.findActiveMembership(notebookId, userId);
    if (existing) {
      throw new Error('User already has an active membership on this notebook.');
    }
    this.memberships.push(
      Object.freeze({
        id: crypto.randomUUID(),
        notebookId,
        userId,
        role,
        createdAt: new Date().toISOString(),
        revokedAt: null,
      }),
    );
  }

  /** Test helper verifying owner membership protection mirrors DB trigger behavior. */
  revokeMembershipForTesting(notebookId: string, userId: string, now: Date = new Date()): void {
    const notebook = this.notebooks.get(notebookId);
    const idx = this.memberships.findIndex(
      (m) => m.notebookId === notebookId && m.userId === userId && m.revokedAt === null,
    );
    if (idx < 0) return;
    const current = this.memberships[idx];
    if (current.role === 'owner' && notebook?.ownerUserId === userId) {
      throw new OwnershipProtectionError();
    }
    this.memberships[idx] = Object.freeze({ ...current, revokedAt: now.toISOString() });
  }

  async listAccessibleNotebooks(
    userId: string,
    pagination: ListPaginationParams,
  ): Promise<ListAccessibleNotebooksResult> {
    const active: Array<{ row: StoredNotebookRow; role: NotebookRole }> = [];
    for (const m of this.memberships) {
      if (m.userId !== userId || m.revokedAt !== null) continue;
      const row = this.notebooks.get(m.notebookId);
      if (!row || row.deletedAt !== null) continue;
      active.push({ row, role: m.role });
    }

    active.sort((a, b) => {
      if (a.row.updatedAt !== b.row.updatedAt) {
        return a.row.updatedAt > b.row.updatedAt ? -1 : 1;
      }
      return a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0;
    });

    const filtered = pagination.cursor
      ? active.filter(({ row }) => {
          const cur = pagination.cursor!;
          return row.updatedAt < cur.updatedAt || (row.updatedAt === cur.updatedAt && row.id > cur.id);
        })
      : active;

    const hasMore = filtered.length > pagination.limit;
    const page = filtered.slice(0, pagination.limit);
    const last = page.length > 0 ? page[page.length - 1].row : null;
    return Object.freeze({
      notebooks: Object.freeze(page.map(({ row, role }) => this.toRecord(row, role))),
      nextCursor: hasMore && last ? encodeListCursor(last.updatedAt, last.id) : null,
      hasMore,
    });
  }

  private getActiveOwnedTitles(ownerUserId: string, excludeNotebookId?: string): string[] {
    const titles: string[] = [];
    for (const row of this.notebooks.values()) {
      if (row.ownerUserId !== ownerUserId || row.deletedAt !== null) continue;
      if (excludeNotebookId && row.id === excludeNotebookId) continue;
      titles.push(row.title);
    }
    return titles;
  }

  async createNotebook(input: {
    readonly ownerUserId: string;
    readonly title: string;
    readonly idempotencyKey: string;
    readonly now?: Date;
  }): Promise<CreateCloudNotebookResult> {
    const key = `${input.ownerUserId}\u0000${input.idempotencyKey}`;
    const existingId = this.idempotencyIndex.get(key);
    if (existingId) {
      const existing = this.notebooks.get(existingId)!;
      if (existing.deletedAt !== null) {
        throw new IdempotencyDeletedError();
      }
      const membership = this.findActiveMembership(existing.id, input.ownerUserId);
      if (!membership) throw new NotebookNotFoundError();
      return Object.freeze({ created: false, notebook: this.toRecord(existing, membership.role) });
    }

    const allocatedTitle = allocateCloudNotebookTitle(
      input.title,
      this.getActiveOwnedTitles(input.ownerUserId),
    );
    const nowIso = (input.now ?? new Date()).toISOString();
    const row: StoredNotebookRow = Object.freeze({
      id: crypto.randomUUID(),
      ownerUserId: input.ownerUserId,
      title: allocatedTitle,
      schemaVersion: 2,
      metadataRevision: 1,
      documentHeadRevision: 0,
      creationIdempotencyKey: input.idempotencyKey,
      createdAt: nowIso,
      updatedAt: nowIso,
      deletedAt: null,
    });
    const membershipId = crypto.randomUUID();
    this.notebooks.set(row.id, row);
    this.idempotencyIndex.set(key, row.id);
    this.memberships.push(
      Object.freeze({
        id: membershipId,
        notebookId: row.id,
        userId: input.ownerUserId,
        role: 'owner',
        createdAt: nowIso,
        revokedAt: null,
      }),
    );
    this.auditEvents.push(
      buildAuditEventRecord({
        notebookId: row.id,
        actorUserId: input.ownerUserId,
        eventType: 'notebook.created',
        metadata: { role: 'owner', metadataRevision: row.metadataRevision, membershipId },
        createdAt: new Date(nowIso),
      }),
    );
    return Object.freeze({ created: true, notebook: this.toRecord(row, 'owner') });
  }

  async getAccessibleNotebook(
    userId: string,
    notebookId: string,
  ): Promise<CloudNotebookRecord | null> {
    const row = this.notebooks.get(notebookId);
    if (!row || row.deletedAt !== null) return null;
    const membership = this.findActiveMembership(notebookId, userId);
    if (!membership) return null;
    return this.toRecord(row, membership.role);
  }

  async renameNotebook(input: {
    readonly userId: string;
    readonly notebookId: string;
    readonly title: string;
    readonly expectedMetadataRevision: number;
    readonly now?: Date;
  }): Promise<CloudNotebookRecord> {
    const row = this.notebooks.get(input.notebookId);
    if (!row || row.deletedAt !== null) throw new NotebookNotFoundError();
    const membership = this.findActiveMembership(input.notebookId, input.userId);
    if (!membership) throw new NotebookNotFoundError();
    if (membership.role !== 'owner' || row.ownerUserId !== input.userId) {
      throw new NotebookForbiddenError();
    }
    if (row.metadataRevision !== input.expectedMetadataRevision) {
      throw new RenameConflictError(row.title, row.metadataRevision, row.updatedAt);
    }
    const allocatedTitle = allocateCloudNotebookTitle(
      input.title,
      this.getActiveOwnedTitles(input.userId, input.notebookId),
    );
    const updated: StoredNotebookRow = Object.freeze({
      ...row,
      title: allocatedTitle,
      metadataRevision: row.metadataRevision + 1,
      updatedAt: (input.now ?? new Date()).toISOString(),
    });
    this.notebooks.set(updated.id, updated);
    this.auditEvents.push(
      buildAuditEventRecord({
        notebookId: updated.id,
        actorUserId: input.userId,
        eventType: 'notebook.renamed',
        metadata: { metadataRevision: updated.metadataRevision },
        createdAt: new Date(updated.updatedAt),
      }),
    );
    return this.toRecord(updated, 'owner');
  }

  async softDeleteNotebook(input: {
    readonly userId: string;
    readonly notebookId: string;
    readonly expectedMetadataRevision?: number;
    readonly now?: Date;
  }): Promise<SoftDeleteNotebookResult> {
    const row = this.notebooks.get(input.notebookId);
    if (!row || row.deletedAt !== null) throw new NotebookNotFoundError();
    const membership = this.findActiveMembership(input.notebookId, input.userId);
    if (!membership) throw new NotebookNotFoundError();
    if (membership.role !== 'owner' || row.ownerUserId !== input.userId) {
      throw new NotebookForbiddenError();
    }
    if (
      input.expectedMetadataRevision !== undefined &&
      row.metadataRevision !== input.expectedMetadataRevision
    ) {
      throw new RenameConflictError(row.title, row.metadataRevision, row.updatedAt);
    }
    const nowIso = (input.now ?? new Date()).toISOString();
    const deleted: StoredNotebookRow = Object.freeze({
      ...row,
      deletedAt: nowIso,
      updatedAt: nowIso,
      metadataRevision: row.metadataRevision + 1,
    });
    this.notebooks.set(deleted.id, deleted);
    this.auditEvents.push(
      buildAuditEventRecord({
        notebookId: deleted.id,
        actorUserId: input.userId,
        eventType: 'notebook.soft_deleted',
        metadata: { metadataRevision: deleted.metadataRevision },
        createdAt: new Date(nowIso),
      }),
    );
    return Object.freeze({
      deletedId: deleted.id,
      deletedAt: nowIso,
      metadataRevision: deleted.metadataRevision,
    });
  }

  get activeNotebookCount(): number {
    let count = 0;
    for (const n of this.notebooks.values()) {
      if (n.deletedAt === null) count += 1;
    }
    return count;
  }

  get membershipCount(): number {
    return this.memberships.length;
  }
}
