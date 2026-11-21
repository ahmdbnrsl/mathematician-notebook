import crypto from 'node:crypto';
import type { Pool } from 'pg';
import {
  buildAuditEventRecord,
  insertAuditEventTx,
  type AuditEventRecord,
} from './audit';
import {
  MemoryCloudNotebookRepository,
  NotebookForbiddenError,
  NotebookNotFoundError,
  OwnershipProtectionError,
  type CloudNotebookRecord,
  type NotebookRole,
} from './cloudNotebookRepository';
import type { MemoryIdentityRepository } from './identityRepository';
import {
  MAX_ACTIVE_PENDING_INVITATIONS,
  type ShareableNotebookRole,
} from './validation';

export type InvitationStatus = 'pending' | 'accepted' | 'expired' | 'revoked';

export interface NotebookMemberRecord {
  readonly membershipId: string;
  readonly userId: string;
  readonly displayName: string;
  readonly role: NotebookRole;
  readonly isOwner: boolean;
  readonly isCurrentUser: boolean;
  readonly createdAt: string;
}

export interface NotebookInvitationRecord {
  readonly id: string;
  readonly notebookId: string;
  readonly targetRole: ShareableNotebookRole;
  readonly status: InvitationStatus;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly acceptedAt: string | null;
  readonly revokedAt: string | null;
  readonly acceptedByDisplayName: string | null;
}

export interface CreateInvitationResult {
  readonly invitation: NotebookInvitationRecord;
  readonly rawToken: string;
}

export interface AcceptInvitationResult {
  readonly notebook: CloudNotebookRecord;
  readonly membershipId: string;
  readonly role: ShareableNotebookRole;
}

export class InvalidInvitationError extends Error {
  constructor() {
    super('This invitation link or code is invalid or has expired.');
    this.name = 'InvalidInvitationError';
  }
}

export class AlreadyNotebookMemberError extends Error {
  readonly existingRole: NotebookRole;

  constructor(existingRole: NotebookRole) {
    super(
      existingRole === 'owner'
        ? 'You already own this cloud notebook.'
        : 'You already have active access to this cloud notebook.',
    );
    this.name = 'AlreadyNotebookMemberError';
    this.existingRole = existingRole;
  }
}

export class InvitationLimitExceededError extends Error {
  constructor() {
    super(
      `A notebook can have at most ${MAX_ACTIVE_PENDING_INVITATIONS} active pending invitations at a time. Revoke an unused invitation before creating another.`,
    );
    this.name = 'InvitationLimitExceededError';
  }
}

export class InvitationNotFoundError extends Error {
  constructor() {
    super('Invitation not found.');
    this.name = 'InvitationNotFoundError';
  }
}

export class InvitationAlreadyAcceptedError extends Error {
  constructor() {
    super('This invitation has already been accepted and cannot be revoked.');
    this.name = 'InvitationAlreadyAcceptedError';
  }
}

export class MembershipNotFoundError extends Error {
  constructor() {
    super('Active notebook membership not found.');
    this.name = 'MembershipNotFoundError';
  }
}

export function generateInvitationToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashInvitationToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

function computeInvitationStatus(
  row: { readonly acceptedAt: Date | string | null; readonly revokedAt: Date | string | null; readonly expiresAt: Date | string },
  now: Date,
): InvitationStatus {
  if (row.acceptedAt !== null) return 'accepted';
  if (row.revokedAt !== null) return 'revoked';
  const expiresMs =
    row.expiresAt instanceof Date ? row.expiresAt.getTime() : Date.parse(row.expiresAt);
  if (expiresMs <= now.getTime()) return 'expired';
  return 'pending';
}

function safeDisplayName(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim();
  return trimmed.length > 0 ? trimmed : 'Researcher';
}

export interface CloudSharingRepository {
  listMembers(actorUserId: string, notebookId: string): Promise<readonly NotebookMemberRecord[]>;

  updateMemberRole(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly membershipId: string;
    readonly role: ShareableNotebookRole;
    readonly now?: Date;
  }): Promise<NotebookMemberRecord>;

  revokeMember(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly membershipId: string;
    readonly now?: Date;
  }): Promise<{ readonly revokedMembershipId: string; readonly revokedAt: string }>;

  leaveNotebook(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly now?: Date;
  }): Promise<{ readonly leftNotebookId: string; readonly leftAt: string }>;

  listInvitations(
    actorUserId: string,
    notebookId: string,
    now?: Date,
  ): Promise<readonly NotebookInvitationRecord[]>;

  createInvitation(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly targetRole: ShareableNotebookRole;
    readonly expiresInHours: number;
    readonly now?: Date;
  }): Promise<CreateInvitationResult>;

  revokeInvitation(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly invitationId: string;
    readonly now?: Date;
  }): Promise<NotebookInvitationRecord>;

  acceptInvitation(input: {
    readonly actorUserId: string;
    readonly rawToken: string;
    readonly now?: Date;
  }): Promise<AcceptInvitationResult>;
}

/**
 * Production Neon PostgreSQL repository for CLOUD-00D private sharing,
 * membership lifecycle, atomic single-use invitation acceptance, and
 * transactional content-free `audit_events`.
 */
export class PostgresCloudSharingRepository implements CloudSharingRepository {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  async listMembers(
    actorUserId: string,
    notebookId: string,
  ): Promise<readonly NotebookMemberRecord[]> {
    // Single atomic query eliminates any TOCTOU window between membership check and member listing.
    const res = await this.pool.query<{
      membership_id: string;
      user_id: string;
      display_name: string | null;
      role: NotebookRole;
      owner_user_id: string;
      created_at: Date;
    }>(
      `SELECT
         m.id AS membership_id,
         m.user_id,
         u.display_name,
         m.role,
         n.owner_user_id,
         m.created_at
       FROM notebook_memberships m
       INNER JOIN cloud_notebooks n ON n.id = m.notebook_id
       INNER JOIN app_users u ON u.id = m.user_id
       WHERE m.notebook_id = $1
         AND n.deleted_at IS NULL
         AND m.revoked_at IS NULL
       ORDER BY
         CASE m.role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END ASC,
         m.created_at ASC,
         m.id ASC`,
      [notebookId],
    );

    if (!res.rows.some((row) => row.user_id === actorUserId)) {
      throw new NotebookNotFoundError();
    }

    return Object.freeze(
      res.rows.map((row) =>
        Object.freeze({
          membershipId: row.membership_id,
          userId: row.user_id,
          displayName: safeDisplayName(row.display_name),
          role: row.role,
          isOwner: row.role === 'owner' && row.user_id === row.owner_user_id,
          isCurrentUser: row.user_id === actorUserId,
          createdAt: row.created_at.toISOString(),
        }),
      ),
    );
  }

  async updateMemberRole(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly membershipId: string;
    readonly role: ShareableNotebookRole;
    readonly now?: Date;
  }): Promise<NotebookMemberRecord> {
    const now = input.now ?? new Date();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const actorAccess = await client.query<{ owner_user_id: string; role: NotebookRole }>(
        `SELECT n.owner_user_id, m.role
         FROM cloud_notebooks n
         INNER JOIN notebook_memberships m
           ON m.notebook_id = n.id
          AND m.user_id = $1
          AND m.revoked_at IS NULL
         WHERE n.id = $2
           AND n.deleted_at IS NULL
         FOR UPDATE OF n`,
        [input.actorUserId, input.notebookId],
      );
      if (actorAccess.rows.length === 0) {
        await client.query('ROLLBACK');
        throw new NotebookNotFoundError();
      }
      if (
        actorAccess.rows[0].role !== 'owner' ||
        actorAccess.rows[0].owner_user_id !== input.actorUserId
      ) {
        await client.query('ROLLBACK');
        throw new NotebookForbiddenError();
      }

      const target = await client.query<{
        id: string;
        user_id: string;
        role: NotebookRole;
        created_at: Date;
        display_name: string | null;
      }>(
        `SELECT m.id, m.user_id, m.role, m.created_at, u.display_name
         FROM notebook_memberships m
         INNER JOIN app_users u ON u.id = m.user_id
         WHERE m.id = $1
           AND m.notebook_id = $2
           AND m.revoked_at IS NULL
         FOR UPDATE OF m`,
        [input.membershipId, input.notebookId],
      );
      if (target.rows.length === 0) {
        await client.query('ROLLBACK');
        throw new MembershipNotFoundError();
      }

      const row = target.rows[0];
      if (row.role === 'owner' || row.user_id === actorAccess.rows[0].owner_user_id) {
        await client.query('ROLLBACK');
        throw new OwnershipProtectionError();
      }

      if (row.role !== input.role) {
        await client.query(
          `UPDATE notebook_memberships
           SET role = $2
           WHERE id = $1 AND revoked_at IS NULL`,
          [row.id, input.role],
        );
        await insertAuditEventTx(client, {
          notebookId: input.notebookId,
          actorUserId: input.actorUserId,
          eventType: 'membership.role_changed',
          targetUserId: row.user_id,
          metadata: {
            previousRole: row.role,
            newRole: input.role,
            membershipId: row.id,
          },
          createdAt: now,
        });
      }

      await client.query('COMMIT');
      return Object.freeze({
        membershipId: row.id,
        userId: row.user_id,
        displayName: safeDisplayName(row.display_name),
        role: input.role,
        isOwner: false,
        isCurrentUser: row.user_id === input.actorUserId,
        createdAt: row.created_at.toISOString(),
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async revokeMember(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly membershipId: string;
    readonly now?: Date;
  }): Promise<{ readonly revokedMembershipId: string; readonly revokedAt: string }> {
    const now = input.now ?? new Date();
    const nowIso = now.toISOString();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const actorAccess = await client.query<{ owner_user_id: string; role: NotebookRole }>(
        `SELECT n.owner_user_id, m.role
         FROM cloud_notebooks n
         INNER JOIN notebook_memberships m
           ON m.notebook_id = n.id
          AND m.user_id = $1
          AND m.revoked_at IS NULL
         WHERE n.id = $2
           AND n.deleted_at IS NULL
         FOR UPDATE OF n`,
        [input.actorUserId, input.notebookId],
      );
      if (actorAccess.rows.length === 0) {
        await client.query('ROLLBACK');
        throw new NotebookNotFoundError();
      }
      if (
        actorAccess.rows[0].role !== 'owner' ||
        actorAccess.rows[0].owner_user_id !== input.actorUserId
      ) {
        await client.query('ROLLBACK');
        throw new NotebookForbiddenError();
      }

      const target = await client.query<{ id: string; user_id: string; role: NotebookRole }>(
        `SELECT id, user_id, role
         FROM notebook_memberships
         WHERE id = $1
           AND notebook_id = $2
           AND revoked_at IS NULL
         FOR UPDATE`,
        [input.membershipId, input.notebookId],
      );
      if (target.rows.length === 0) {
        await client.query('ROLLBACK');
        throw new MembershipNotFoundError();
      }

      const row = target.rows[0];
      if (row.role === 'owner' || row.user_id === actorAccess.rows[0].owner_user_id) {
        await client.query('ROLLBACK');
        throw new OwnershipProtectionError();
      }

      await client.query(
        `UPDATE notebook_memberships
         SET revoked_at = $2
         WHERE id = $1 AND revoked_at IS NULL`,
        [row.id, nowIso],
      );
      await insertAuditEventTx(client, {
        notebookId: input.notebookId,
        actorUserId: input.actorUserId,
        eventType: 'membership.revoked',
        targetUserId: row.user_id,
        metadata: {
          previousRole: row.role,
          membershipId: row.id,
        },
        createdAt: now,
      });

      await client.query('COMMIT');
      return Object.freeze({ revokedMembershipId: row.id, revokedAt: nowIso });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async leaveNotebook(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly now?: Date;
  }): Promise<{ readonly leftNotebookId: string; readonly leftAt: string }> {
    const now = input.now ?? new Date();
    const nowIso = now.toISOString();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Canonical lock order: lock parent cloud_notebooks row FIRST, then child notebook_memberships.
      const notebookLock = await client.query<{ id: string; owner_user_id: string }>(
        `SELECT id, owner_user_id
         FROM cloud_notebooks
         WHERE id = $1
           AND deleted_at IS NULL
         FOR UPDATE`,
        [input.notebookId],
      );
      if (notebookLock.rows.length === 0) {
        await client.query('ROLLBACK');
        throw new NotebookNotFoundError();
      }

      const current = await client.query<{
        id: string;
        role: NotebookRole;
      }>(
        `SELECT id, role
         FROM notebook_memberships
         WHERE notebook_id = $1
           AND user_id = $2
           AND revoked_at IS NULL
         FOR UPDATE`,
        [input.notebookId, input.actorUserId],
      );
      if (current.rows.length === 0) {
        await client.query('ROLLBACK');
        throw new NotebookNotFoundError();
      }

      const row = current.rows[0];
      if (row.role === 'owner' || notebookLock.rows[0].owner_user_id === input.actorUserId) {
        await client.query('ROLLBACK');
        throw new OwnershipProtectionError(
          'Notebook owners cannot leave their own cloud notebook.',
        );
      }

      await client.query(
        `UPDATE notebook_memberships
         SET revoked_at = $2
         WHERE id = $1 AND revoked_at IS NULL`,
        [row.id, nowIso],
      );
      await insertAuditEventTx(client, {
        notebookId: input.notebookId,
        actorUserId: input.actorUserId,
        eventType: 'membership.left',
        targetUserId: input.actorUserId,
        metadata: {
          previousRole: row.role,
          membershipId: row.id,
        },
        createdAt: now,
      });

      await client.query('COMMIT');
      return Object.freeze({ leftNotebookId: input.notebookId, leftAt: nowIso });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async listInvitations(
    actorUserId: string,
    notebookId: string,
    now: Date = new Date(),
  ): Promise<readonly NotebookInvitationRecord[]> {
    // Consistent REPEATABLE READ READ ONLY snapshot prevents TOCTOU race between owner check and list.
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const access = await client.query<{ owner_user_id: string; role: NotebookRole }>(
        `SELECT n.owner_user_id, m.role
         FROM cloud_notebooks n
         INNER JOIN notebook_memberships m
           ON m.notebook_id = n.id
          AND m.user_id = $1
          AND m.revoked_at IS NULL
         WHERE n.id = $2
           AND n.deleted_at IS NULL`,
        [actorUserId, notebookId],
      );
      if (access.rows.length === 0) {
        await client.query('ROLLBACK');
        throw new NotebookNotFoundError();
      }
      if (access.rows[0].role !== 'owner' || access.rows[0].owner_user_id !== actorUserId) {
        await client.query('ROLLBACK');
        throw new NotebookForbiddenError();
      }

      const res = await client.query<{
        id: string;
        notebook_id: string;
        target_role: ShareableNotebookRole;
        created_at: Date;
        expires_at: Date;
        accepted_at: Date | null;
        revoked_at: Date | null;
        accepted_by_display_name: string | null;
      }>(
        `SELECT
           i.id,
           i.notebook_id,
           i.target_role,
           i.created_at,
           i.expires_at,
           i.accepted_at,
           i.revoked_at,
           u.display_name AS accepted_by_display_name
         FROM notebook_invitations i
         LEFT JOIN app_users u ON u.id = i.accepted_by_user_id
         WHERE i.notebook_id = $1
         ORDER BY i.created_at DESC, i.id ASC
         LIMIT 50`,
        [notebookId],
      );
      await client.query('COMMIT');

      return Object.freeze(
        res.rows.map((row) =>
          Object.freeze({
            id: row.id,
            notebookId: row.notebook_id,
            targetRole: row.target_role,
            status: computeInvitationStatus(
              { acceptedAt: row.accepted_at, revokedAt: row.revoked_at, expiresAt: row.expires_at },
              now,
            ),
            createdAt: row.created_at.toISOString(),
            expiresAt: row.expires_at.toISOString(),
            acceptedAt: row.accepted_at ? row.accepted_at.toISOString() : null,
            revokedAt: row.revoked_at ? row.revoked_at.toISOString() : null,
            acceptedByDisplayName: row.accepted_at
              ? safeDisplayName(row.accepted_by_display_name)
              : null,
          }),
        ),
      );
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async createInvitation(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly targetRole: ShareableNotebookRole;
    readonly expiresInHours: number;
    readonly now?: Date;
  }): Promise<CreateInvitationResult> {
    const now = input.now ?? new Date();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + input.expiresInHours * 60 * 60 * 1000);
    const expiresIso = expiresAt.toISOString();
    const invitationId = crypto.randomUUID();
    const rawToken = generateInvitationToken();
    const tokenHash = hashInvitationToken(rawToken);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const access = await client.query<{ owner_user_id: string; role: NotebookRole }>(
        `SELECT n.owner_user_id, m.role
         FROM cloud_notebooks n
         INNER JOIN notebook_memberships m
           ON m.notebook_id = n.id
          AND m.user_id = $1
          AND m.revoked_at IS NULL
         WHERE n.id = $2
           AND n.deleted_at IS NULL
         FOR UPDATE OF n`,
        [input.actorUserId, input.notebookId],
      );
      if (access.rows.length === 0) {
        await client.query('ROLLBACK');
        throw new NotebookNotFoundError();
      }
      if (
        access.rows[0].role !== 'owner' ||
        access.rows[0].owner_user_id !== input.actorUserId
      ) {
        await client.query('ROLLBACK');
        throw new NotebookForbiddenError();
      }

      const pendingCount = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM notebook_invitations
         WHERE notebook_id = $1
           AND accepted_at IS NULL
           AND revoked_at IS NULL
           AND expires_at > $2`,
        [input.notebookId, nowIso],
      );
      if ((pendingCount.rows[0]?.cnt ?? 0) >= MAX_ACTIVE_PENDING_INVITATIONS) {
        await client.query('ROLLBACK');
        throw new InvitationLimitExceededError();
      }

      await client.query(
        `INSERT INTO notebook_invitations
           (id, notebook_id, invited_by_user_id, target_role, token_hash, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          invitationId,
          input.notebookId,
          input.actorUserId,
          input.targetRole,
          tokenHash,
          nowIso,
          expiresIso,
        ],
      );

      await insertAuditEventTx(client, {
        notebookId: input.notebookId,
        actorUserId: input.actorUserId,
        eventType: 'invitation.created',
        metadata: {
          targetRole: input.targetRole,
          expiresInHours: input.expiresInHours,
          invitationId,
        },
        createdAt: now,
      });

      await client.query('COMMIT');
      return Object.freeze({
        rawToken,
        invitation: Object.freeze({
          id: invitationId,
          notebookId: input.notebookId,
          targetRole: input.targetRole,
          status: 'pending' as const,
          createdAt: nowIso,
          expiresAt: expiresIso,
          acceptedAt: null,
          revokedAt: null,
          acceptedByDisplayName: null,
        }),
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async revokeInvitation(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly invitationId: string;
    readonly now?: Date;
  }): Promise<NotebookInvitationRecord> {
    const now = input.now ?? new Date();
    const nowIso = now.toISOString();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const access = await client.query<{ owner_user_id: string; role: NotebookRole }>(
        `SELECT n.owner_user_id, m.role
         FROM cloud_notebooks n
         INNER JOIN notebook_memberships m
           ON m.notebook_id = n.id
          AND m.user_id = $1
          AND m.revoked_at IS NULL
         WHERE n.id = $2
           AND n.deleted_at IS NULL
         FOR UPDATE OF n`,
        [input.actorUserId, input.notebookId],
      );
      if (access.rows.length === 0) {
        await client.query('ROLLBACK');
        throw new NotebookNotFoundError();
      }
      if (
        access.rows[0].role !== 'owner' ||
        access.rows[0].owner_user_id !== input.actorUserId
      ) {
        await client.query('ROLLBACK');
        throw new NotebookForbiddenError();
      }

      const invite = await client.query<{
        id: string;
        notebook_id: string;
        target_role: ShareableNotebookRole;
        created_at: Date;
        expires_at: Date;
        accepted_at: Date | null;
        revoked_at: Date | null;
      }>(
        `SELECT id, notebook_id, target_role, created_at, expires_at, accepted_at, revoked_at
         FROM notebook_invitations
         WHERE id = $1 AND notebook_id = $2
         FOR UPDATE`,
        [input.invitationId, input.notebookId],
      );
      if (invite.rows.length === 0) {
        await client.query('ROLLBACK');
        throw new InvitationNotFoundError();
      }

      const row = invite.rows[0];
      if (row.accepted_at !== null) {
        await client.query('ROLLBACK');
        throw new InvitationAlreadyAcceptedError();
      }

      let revokedAtIso = row.revoked_at ? row.revoked_at.toISOString() : null;
      if (revokedAtIso === null) {
        await client.query(
          `UPDATE notebook_invitations
           SET revoked_at = $2
           WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL`,
          [row.id, nowIso],
        );
        revokedAtIso = nowIso;
        await insertAuditEventTx(client, {
          notebookId: input.notebookId,
          actorUserId: input.actorUserId,
          eventType: 'invitation.revoked',
          metadata: {
            targetRole: row.target_role,
            invitationId: row.id,
          },
          createdAt: now,
        });
      }

      await client.query('COMMIT');
      return Object.freeze({
        id: row.id,
        notebookId: row.notebook_id,
        targetRole: row.target_role,
        status: 'revoked' as const,
        createdAt: row.created_at.toISOString(),
        expiresAt: row.expires_at.toISOString(),
        acceptedAt: null,
        revokedAt: revokedAtIso,
        acceptedByDisplayName: null,
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async acceptInvitation(input: {
    readonly actorUserId: string;
    readonly rawToken: string;
    readonly now?: Date;
  }): Promise<AcceptInvitationResult> {
    const now = input.now ?? new Date();
    const nowIso = now.toISOString();
    const tokenHash = hashInvitationToken(input.rawToken);
    const membershipId = crypto.randomUUID();

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Step 1: Resolve parent notebook_id without locking child first (prevents deadlocks with
      // owner mutations that lock cloud_notebooks -> notebook_invitations -> notebook_memberships).
      const lookup = await client.query<{ id: string; notebook_id: string }>(
        `SELECT id, notebook_id
         FROM notebook_invitations
         WHERE token_hash = $1`,
        [tokenHash],
      );
      if (lookup.rows.length === 0) {
        await client.query('ROLLBACK');
        throw new InvalidInvitationError();
      }
      const { notebook_id: notebookId } = lookup.rows[0];

      // Step 2: Lock parent cloud_notebooks row FIRST so concurrent soft-delete, invitation
      // revocation, or simultaneous dual-invite acceptance serialize cleanly without deadlocks.
      const notebookRes = await client.query<{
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
        `SELECT
           id,
           owner_user_id,
           title,
           schema_version,
           metadata_revision,
           document_head_revision,
           created_at,
           updated_at,
           deleted_at
         FROM cloud_notebooks
         WHERE id = $1
         FOR UPDATE`,
        [notebookId],
      );
      if (notebookRes.rows.length === 0 || notebookRes.rows[0].deleted_at !== null) {
        await client.query('ROLLBACK');
        throw new InvalidInvitationError();
      }
      const notebookRow = notebookRes.rows[0];

      // Step 3: Lock child notebook_invitations row under parent lock and re-verify single-use state.
      const found = await client.query<{
        id: string;
        notebook_id: string;
        target_role: ShareableNotebookRole;
        expires_at: Date;
        accepted_at: Date | null;
        revoked_at: Date | null;
      }>(
        `SELECT
           id,
           notebook_id,
           target_role,
           expires_at,
           accepted_at,
           revoked_at
         FROM notebook_invitations
         WHERE token_hash = $1
           AND notebook_id = $2
         FOR UPDATE`,
        [tokenHash, notebookId],
      );

      if (found.rows.length === 0) {
        await client.query('ROLLBACK');
        throw new InvalidInvitationError();
      }

      const row = found.rows[0];
      if (
        row.revoked_at !== null ||
        row.accepted_at !== null ||
        row.expires_at.getTime() <= now.getTime()
      ) {
        await client.query('ROLLBACK');
        throw new InvalidInvitationError();
      }

      if (notebookRow.owner_user_id === input.actorUserId) {
        await client.query('ROLLBACK');
        throw new AlreadyNotebookMemberError('owner');
      }

      // Step 4: Lock any existing active membership row for this actor on this notebook.
      const existingMembership = await client.query<{ id: string; role: NotebookRole }>(
        `SELECT id, role
         FROM notebook_memberships
         WHERE notebook_id = $1
           AND user_id = $2
           AND revoked_at IS NULL
         FOR UPDATE`,
        [notebookId, input.actorUserId],
      );
      if (existingMembership.rows.length > 0) {
        await client.query('ROLLBACK');
        throw new AlreadyNotebookMemberError(existingMembership.rows[0].role);
      }

      await client.query(
        `INSERT INTO notebook_memberships (id, notebook_id, user_id, role, created_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [membershipId, notebookId, input.actorUserId, row.target_role, nowIso],
      );

      const consumed = await client.query(
        `UPDATE notebook_invitations
         SET accepted_by_user_id = $2,
             accepted_at = $3
         WHERE id = $1
           AND accepted_at IS NULL
           AND revoked_at IS NULL`,
        [row.id, input.actorUserId, nowIso],
      );
      if ((consumed.rowCount ?? 0) !== 1) {
        await client.query('ROLLBACK');
        throw new InvalidInvitationError();
      }

      await insertAuditEventTx(client, {
        notebookId,
        actorUserId: input.actorUserId,
        eventType: 'invitation.accepted',
        targetUserId: input.actorUserId,
        metadata: {
          targetRole: row.target_role,
          invitationId: row.id,
          membershipId,
        },
        createdAt: now,
      });

      await client.query('COMMIT');
      return Object.freeze({
        membershipId,
        role: row.target_role,
        notebook: Object.freeze({
          id: notebookRow.id,
          ownerUserId: notebookRow.owner_user_id,
          title: notebookRow.title,
          schemaVersion: notebookRow.schema_version,
          metadataRevision: notebookRow.metadata_revision,
          documentHeadRevision: notebookRow.document_head_revision,
          createdAt: notebookRow.created_at.toISOString(),
          updatedAt: notebookRow.updated_at.toISOString(),
          deletedAt: null,
          accessRole: row.target_role,
          isOwner: false,
          contentSynced: false as const,
        }),
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}

interface StoredInvitationRow {
  readonly id: string;
  readonly notebookId: string;
  readonly invitedByUserId: string;
  readonly targetRole: ShareableNotebookRole;
  readonly tokenHash: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly acceptedByUserId: string | null;
  readonly acceptedAt: string | null;
  readonly revokedAt: string | null;
}

/**
 * Isolated in-memory repository mirroring `PostgresCloudSharingRepository` semantics,
 * single-use atomic consumption, owner-protection invariants, and content-free audit trail.
 */
export class MemoryCloudSharingRepository implements CloudSharingRepository {
  private readonly notebookRepo: MemoryCloudNotebookRepository;
  private readonly identityRepo: MemoryIdentityRepository;
  private readonly invitations = new Map<string, StoredInvitationRow>();
  private readonly invitationIdByTokenHash = new Map<string, string>();
  private readonly acceptInFlightByTokenHash = new Set<string>();

  constructor(
    notebookRepo: MemoryCloudNotebookRepository,
    identityRepo: MemoryIdentityRepository,
  ) {
    this.notebookRepo = notebookRepo;
    this.identityRepo = identityRepo;
  }

  private get state() {
    return this.notebookRepo._getInternalStateForSharing();
  }

  private findActiveMembership(notebookId: string, userId: string) {
    return (
      this.state.memberships.find(
        (m) => m.notebookId === notebookId && m.userId === userId && m.revokedAt === null,
      ) ?? null
    );
  }

  private toInvitationRecord(row: StoredInvitationRow, now: Date): NotebookInvitationRecord {
    return Object.freeze({
      id: row.id,
      notebookId: row.notebookId,
      targetRole: row.targetRole,
      status: computeInvitationStatus(
        { acceptedAt: row.acceptedAt, revokedAt: row.revokedAt, expiresAt: row.expiresAt },
        now,
      ),
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      acceptedAt: row.acceptedAt,
      revokedAt: row.revokedAt,
      acceptedByDisplayName: row.acceptedByUserId
        ? safeDisplayName(this.identityRepo.getUserDisplayName(row.acceptedByUserId))
        : null,
    });
  }

  /** Test inspection helper verifying raw tokens are never stored in memory/DB records. */
  getStoredTokenHashesForTesting(): readonly string[] {
    return Object.freeze(Array.from(this.invitations.values()).map((i) => i.tokenHash));
  }

  getAuditEvents(): readonly AuditEventRecord[] {
    return this.notebookRepo.getAuditEvents();
  }

  async listMembers(
    actorUserId: string,
    notebookId: string,
  ): Promise<readonly NotebookMemberRecord[]> {
    const nb = this.state.notebooks.get(notebookId);
    if (!nb || nb.deletedAt !== null) throw new NotebookNotFoundError();
    const actor = this.findActiveMembership(notebookId, actorUserId);
    if (!actor) throw new NotebookNotFoundError();

    const roleOrder: Record<NotebookRole, number> = { owner: 0, editor: 1, viewer: 2 };
    const active = this.state.memberships
      .filter((m) => m.notebookId === notebookId && m.revokedAt === null)
      .sort((a, b) => {
        if (roleOrder[a.role] !== roleOrder[b.role]) return roleOrder[a.role] - roleOrder[b.role];
        if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });

    return Object.freeze(
      active.map((m) =>
        Object.freeze({
          membershipId: m.id,
          userId: m.userId,
          displayName: safeDisplayName(this.identityRepo.getUserDisplayName(m.userId)),
          role: m.role,
          isOwner: m.role === 'owner' && m.userId === nb.ownerUserId,
          isCurrentUser: m.userId === actorUserId,
          createdAt: m.createdAt,
        }),
      ),
    );
  }

  async updateMemberRole(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly membershipId: string;
    readonly role: ShareableNotebookRole;
    readonly now?: Date;
  }): Promise<NotebookMemberRecord> {
    const now = input.now ?? new Date();
    const nb = this.state.notebooks.get(input.notebookId);
    if (!nb || nb.deletedAt !== null) throw new NotebookNotFoundError();
    const actor = this.findActiveMembership(input.notebookId, input.actorUserId);
    if (!actor) throw new NotebookNotFoundError();
    if (actor.role !== 'owner' || nb.ownerUserId !== input.actorUserId) {
      throw new NotebookForbiddenError();
    }

    const idx = this.state.memberships.findIndex(
      (m) => m.id === input.membershipId && m.notebookId === input.notebookId && m.revokedAt === null,
    );
    if (idx < 0) throw new MembershipNotFoundError();

    const target = this.state.memberships[idx];
    if (target.role === 'owner' || target.userId === nb.ownerUserId) {
      throw new OwnershipProtectionError();
    }

    if (target.role !== input.role) {
      this.state.memberships[idx] = Object.freeze({ ...target, role: input.role });
      this.state.auditEvents.push(
        buildAuditEventRecord({
          notebookId: input.notebookId,
          actorUserId: input.actorUserId,
          eventType: 'membership.role_changed',
          targetUserId: target.userId,
          metadata: {
            previousRole: target.role,
            newRole: input.role,
            membershipId: target.id,
          },
          createdAt: now,
        }),
      );
    }

    return Object.freeze({
      membershipId: target.id,
      userId: target.userId,
      displayName: safeDisplayName(this.identityRepo.getUserDisplayName(target.userId)),
      role: input.role,
      isOwner: false,
      isCurrentUser: target.userId === input.actorUserId,
      createdAt: target.createdAt,
    });
  }

  async revokeMember(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly membershipId: string;
    readonly now?: Date;
  }): Promise<{ readonly revokedMembershipId: string; readonly revokedAt: string }> {
    const now = input.now ?? new Date();
    const nowIso = now.toISOString();
    const nb = this.state.notebooks.get(input.notebookId);
    if (!nb || nb.deletedAt !== null) throw new NotebookNotFoundError();
    const actor = this.findActiveMembership(input.notebookId, input.actorUserId);
    if (!actor) throw new NotebookNotFoundError();
    if (actor.role !== 'owner' || nb.ownerUserId !== input.actorUserId) {
      throw new NotebookForbiddenError();
    }

    const idx = this.state.memberships.findIndex(
      (m) => m.id === input.membershipId && m.notebookId === input.notebookId && m.revokedAt === null,
    );
    if (idx < 0) throw new MembershipNotFoundError();

    const target = this.state.memberships[idx];
    if (target.role === 'owner' || target.userId === nb.ownerUserId) {
      throw new OwnershipProtectionError();
    }

    this.state.memberships[idx] = Object.freeze({ ...target, revokedAt: nowIso });
    this.state.auditEvents.push(
      buildAuditEventRecord({
        notebookId: input.notebookId,
        actorUserId: input.actorUserId,
        eventType: 'membership.revoked',
        targetUserId: target.userId,
        metadata: {
          previousRole: target.role,
          membershipId: target.id,
        },
        createdAt: now,
      }),
    );

    return Object.freeze({ revokedMembershipId: target.id, revokedAt: nowIso });
  }

  async leaveNotebook(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly now?: Date;
  }): Promise<{ readonly leftNotebookId: string; readonly leftAt: string }> {
    const now = input.now ?? new Date();
    const nowIso = now.toISOString();
    const nb = this.state.notebooks.get(input.notebookId);
    if (!nb || nb.deletedAt !== null) throw new NotebookNotFoundError();
    const idx = this.state.memberships.findIndex(
      (m) =>
        m.notebookId === input.notebookId &&
        m.userId === input.actorUserId &&
        m.revokedAt === null,
    );
    if (idx < 0) throw new NotebookNotFoundError();

    const current = this.state.memberships[idx];
    if (current.role === 'owner' || nb.ownerUserId === input.actorUserId) {
      throw new OwnershipProtectionError(
        'Notebook owners cannot leave their own cloud notebook.',
      );
    }

    this.state.memberships[idx] = Object.freeze({ ...current, revokedAt: nowIso });
    this.state.auditEvents.push(
      buildAuditEventRecord({
        notebookId: input.notebookId,
        actorUserId: input.actorUserId,
        eventType: 'membership.left',
        targetUserId: input.actorUserId,
        metadata: {
          previousRole: current.role,
          membershipId: current.id,
        },
        createdAt: now,
      }),
    );
    return Object.freeze({ leftNotebookId: input.notebookId, leftAt: nowIso });
  }

  async listInvitations(
    actorUserId: string,
    notebookId: string,
    now: Date = new Date(),
  ): Promise<readonly NotebookInvitationRecord[]> {
    const nb = this.state.notebooks.get(notebookId);
    if (!nb || nb.deletedAt !== null) throw new NotebookNotFoundError();
    const actor = this.findActiveMembership(notebookId, actorUserId);
    if (!actor) throw new NotebookNotFoundError();
    if (actor.role !== 'owner' || nb.ownerUserId !== actorUserId) {
      throw new NotebookForbiddenError();
    }

    const rows = Array.from(this.invitations.values())
      .filter((i) => i.notebookId === notebookId)
      .sort((a, b) => {
        if (a.createdAt !== b.createdAt) return a.createdAt > b.createdAt ? -1 : 1;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      })
      .slice(0, 50);

    return Object.freeze(rows.map((r) => this.toInvitationRecord(r, now)));
  }

  async createInvitation(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly targetRole: ShareableNotebookRole;
    readonly expiresInHours: number;
    readonly now?: Date;
  }): Promise<CreateInvitationResult> {
    const now = input.now ?? new Date();
    const nowIso = now.toISOString();
    const nb = this.state.notebooks.get(input.notebookId);
    if (!nb || nb.deletedAt !== null) throw new NotebookNotFoundError();
    const actor = this.findActiveMembership(input.notebookId, input.actorUserId);
    if (!actor) throw new NotebookNotFoundError();
    if (actor.role !== 'owner' || nb.ownerUserId !== input.actorUserId) {
      throw new NotebookForbiddenError();
    }

    let pendingCount = 0;
    for (const inv of this.invitations.values()) {
      if (
        inv.notebookId === input.notebookId &&
        inv.acceptedAt === null &&
        inv.revokedAt === null &&
        Date.parse(inv.expiresAt) > now.getTime()
      ) {
        pendingCount += 1;
      }
    }
    if (pendingCount >= MAX_ACTIVE_PENDING_INVITATIONS) {
      throw new InvitationLimitExceededError();
    }

    const rawToken = generateInvitationToken();
    const tokenHash = hashInvitationToken(rawToken);
    const expiresIso = new Date(
      now.getTime() + input.expiresInHours * 60 * 60 * 1000,
    ).toISOString();
    const row: StoredInvitationRow = Object.freeze({
      id: crypto.randomUUID(),
      notebookId: input.notebookId,
      invitedByUserId: input.actorUserId,
      targetRole: input.targetRole,
      tokenHash,
      createdAt: nowIso,
      expiresAt: expiresIso,
      acceptedByUserId: null,
      acceptedAt: null,
      revokedAt: null,
    });
    this.invitations.set(row.id, row);
    this.invitationIdByTokenHash.set(tokenHash, row.id);

    this.state.auditEvents.push(
      buildAuditEventRecord({
        notebookId: input.notebookId,
        actorUserId: input.actorUserId,
        eventType: 'invitation.created',
        metadata: {
          targetRole: input.targetRole,
          expiresInHours: input.expiresInHours,
          invitationId: row.id,
        },
        createdAt: now,
      }),
    );

    return Object.freeze({
      rawToken,
      invitation: this.toInvitationRecord(row, now),
    });
  }

  async revokeInvitation(input: {
    readonly actorUserId: string;
    readonly notebookId: string;
    readonly invitationId: string;
    readonly now?: Date;
  }): Promise<NotebookInvitationRecord> {
    const now = input.now ?? new Date();
    const nowIso = now.toISOString();
    const nb = this.state.notebooks.get(input.notebookId);
    if (!nb || nb.deletedAt !== null) throw new NotebookNotFoundError();
    const actor = this.findActiveMembership(input.notebookId, input.actorUserId);
    if (!actor) throw new NotebookNotFoundError();
    if (actor.role !== 'owner' || nb.ownerUserId !== input.actorUserId) {
      throw new NotebookForbiddenError();
    }

    const existing = this.invitations.get(input.invitationId);
    if (!existing || existing.notebookId !== input.notebookId) {
      throw new InvitationNotFoundError();
    }
    if (existing.acceptedAt !== null) {
      throw new InvitationAlreadyAcceptedError();
    }
    if (existing.revokedAt !== null) {
      return this.toInvitationRecord(existing, now);
    }

    const updated: StoredInvitationRow = Object.freeze({ ...existing, revokedAt: nowIso });
    this.invitations.set(updated.id, updated);
    this.state.auditEvents.push(
      buildAuditEventRecord({
        notebookId: input.notebookId,
        actorUserId: input.actorUserId,
        eventType: 'invitation.revoked',
        metadata: {
          targetRole: updated.targetRole,
          invitationId: updated.id,
        },
        createdAt: now,
      }),
    );
    return this.toInvitationRecord(updated, now);
  }

  async acceptInvitation(input: {
    readonly actorUserId: string;
    readonly rawToken: string;
    readonly now?: Date;
  }): Promise<AcceptInvitationResult> {
    const now = input.now ?? new Date();
    const nowIso = now.toISOString();
    const tokenHash = hashInvitationToken(input.rawToken);

    // Atomic single-use lock mirroring PostgreSQL `SELECT ... FOR UPDATE`
    if (this.acceptInFlightByTokenHash.has(tokenHash)) {
      throw new InvalidInvitationError();
    }
    this.acceptInFlightByTokenHash.add(tokenHash);
    try {
      const inviteId = this.invitationIdByTokenHash.get(tokenHash);
      if (!inviteId) throw new InvalidInvitationError();
      const row = this.invitations.get(inviteId);
      if (!row) throw new InvalidInvitationError();

      const nb = this.state.notebooks.get(row.notebookId);
      if (
        !nb ||
        nb.deletedAt !== null ||
        row.revokedAt !== null ||
        row.acceptedAt !== null ||
        Date.parse(row.expiresAt) <= now.getTime()
      ) {
        throw new InvalidInvitationError();
      }

      if (nb.ownerUserId === input.actorUserId) {
        throw new AlreadyNotebookMemberError('owner');
      }
      const existingMembership = this.findActiveMembership(row.notebookId, input.actorUserId);
      if (existingMembership) {
        throw new AlreadyNotebookMemberError(existingMembership.role);
      }

      const membershipId = crypto.randomUUID();
      this.state.memberships.push(
        Object.freeze({
          id: membershipId,
          notebookId: row.notebookId,
          userId: input.actorUserId,
          role: row.targetRole,
          createdAt: nowIso,
          revokedAt: null,
        }),
      );

      this.invitations.set(
        row.id,
        Object.freeze({
          ...row,
          acceptedByUserId: input.actorUserId,
          acceptedAt: nowIso,
        }),
      );

      this.state.auditEvents.push(
        buildAuditEventRecord({
          notebookId: row.notebookId,
          actorUserId: input.actorUserId,
          eventType: 'invitation.accepted',
          targetUserId: input.actorUserId,
          metadata: {
            targetRole: row.targetRole,
            invitationId: row.id,
            membershipId,
          },
          createdAt: now,
        }),
      );

      return Object.freeze({
        membershipId,
        role: row.targetRole,
        notebook: Object.freeze({
          id: nb.id,
          ownerUserId: nb.ownerUserId,
          title: nb.title,
          schemaVersion: nb.schemaVersion,
          metadataRevision: nb.metadataRevision,
          documentHeadRevision: nb.documentHeadRevision,
          createdAt: nb.createdAt,
          updatedAt: nb.updatedAt,
          deletedAt: null,
          accessRole: row.targetRole,
          isOwner: false,
          contentSynced: false as const,
        }),
      });
    } finally {
      this.acceptInFlightByTokenHash.delete(tokenHash);
    }
  }
}
