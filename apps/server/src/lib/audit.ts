import crypto from 'node:crypto';
import type { PoolClient } from 'pg';

export type AuditEventType =
  | 'notebook.created'
  | 'notebook.renamed'
  | 'notebook.soft_deleted'
  | 'invitation.created'
  | 'invitation.accepted'
  | 'invitation.revoked'
  | 'membership.role_changed'
  | 'membership.revoked'
  | 'membership.left'
  | 'document.bootstrapped'
  | 'document.ops_committed';

export interface AuditEventRecord {
  readonly id: string;
  readonly notebookId: string | null;
  readonly actorUserId: string;
  readonly eventType: AuditEventType;
  readonly targetUserId: string | null;
  readonly metadata: Readonly<Record<string, string | number | boolean>>;
  readonly createdAt: string;
}

export interface AuditEventInput {
  readonly notebookId: string | null;
  readonly actorUserId: string;
  readonly eventType: AuditEventType;
  readonly targetUserId?: string | null;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly createdAt?: Date;
}

const ALLOWED_METADATA_KEYS = new Set([
  'role',
  'targetRole',
  'previousRole',
  'newRole',
  'metadataRevision',
  'documentRevision',
  'operationCount',
  'byteSize',
  'expiresInHours',
  'invitationId',
  'membershipId',
  'snapshotId',
]);

const ALLOWED_ROLE_VALUES = new Set(['owner', 'editor', 'viewer']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Closed-schema allowlist sanitizer for `audit_events.metadata`.
 * Guarantees zero notebook titles, research cell content, raw emails,
 * invitation tokens, session cookies, or secrets are ever recorded.
 */
export function sanitizeAuditMetadata(
  raw?: Readonly<Record<string, unknown>>,
): Readonly<Record<string, string | number | boolean>> {
  const clean: Record<string, string | number | boolean> = {};
  if (!raw) return Object.freeze(clean);

  for (const [key, value] of Object.entries(raw)) {
    if (!ALLOWED_METADATA_KEYS.has(key)) continue;

    if (key === 'role' || key === 'targetRole' || key === 'previousRole' || key === 'newRole') {
      if (typeof value === 'string' && ALLOWED_ROLE_VALUES.has(value)) {
        clean[key] = value;
      }
      continue;
    }

    if (
      key === 'metadataRevision' ||
      key === 'documentRevision' ||
      key === 'operationCount' ||
      key === 'byteSize' ||
      key === 'expiresInHours'
    ) {
      if (
        typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= 2_147_483_647
      ) {
        clean[key] = value;
      }
      continue;
    }

    if (key === 'invitationId' || key === 'membershipId' || key === 'snapshotId') {
      if (typeof value === 'string' && UUID_PATTERN.test(value)) {
        clean[key] = value.toLowerCase();
      }
    }
  }

  return Object.freeze(clean);
}

export function buildAuditEventRecord(input: AuditEventInput): AuditEventRecord {
  return Object.freeze({
    id: crypto.randomUUID(),
    notebookId: input.notebookId,
    actorUserId: input.actorUserId,
    eventType: input.eventType,
    targetUserId: input.targetUserId ?? null,
    metadata: sanitizeAuditMetadata(input.metadata),
    createdAt: (input.createdAt ?? new Date()).toISOString(),
  });
}

export async function insertAuditEventTx(
  client: Pick<PoolClient, 'query'>,
  input: AuditEventInput,
): Promise<AuditEventRecord> {
  const record = buildAuditEventRecord(input);
  await client.query(
    `INSERT INTO audit_events (id, notebook_id, actor_user_id, event_type, target_user_id, metadata, created_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
    [
      record.id,
      record.notebookId,
      record.actorUserId,
      record.eventType,
      record.targetUserId,
      JSON.stringify(record.metadata),
      record.createdAt,
    ],
  );
  return record;
}
