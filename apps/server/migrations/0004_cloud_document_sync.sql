-- CLOUD-01A Durable Shared Document Synchronization Foundation (Neon PostgreSQL)
-- Additive migration building atop 0001_identity_foundation.sql,
-- 0002_cloud_notebook_ownership.sql, and 0003_cloud_sharing_and_audit.sql.
--
-- Ratified owner invariants (DEC-023 / DEC-SYNC-07):
-- - OQ-SYNC-01: Revocation stops future sync without auto-deleting client local copies.
-- - OQ-SYNC-02: Snapshot UTF-8 byte cap <= 4,194,304 (4 MiB); op batch <= 262,144 B / 100 ops.
-- - OQ-SYNC-03: Document revisions use PostgreSQL INTEGER (max 2,147,483,647) with overflow guard.
-- - OQ-SYNC-04: Title changes stay on PATCH /api/v1/notebooks/:id (`metadata_revision`);
--               `notebook.meta_update` is excluded from `notebook_operations`.
-- - Never stores credentials, session tokens, execution outputs, or cell source in `audit_events`.

CREATE TABLE IF NOT EXISTS notebook_snapshots (
  id UUID PRIMARY KEY,
  notebook_id UUID NOT NULL REFERENCES cloud_notebooks(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  schema_version INTEGER NOT NULL DEFAULT 2 CHECK (schema_version >= 2),
  content_sha256 TEXT NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  byte_size INTEGER NOT NULL CHECK (byte_size > 0 AND byte_size <= 4194304),
  document_json JSONB NOT NULL CHECK (jsonb_typeof(document_json) = 'object'),
  created_by_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT notebook_snapshots_notebook_revision_unique UNIQUE (notebook_id, revision)
);

CREATE INDEX IF NOT EXISTS notebook_snapshots_notebook_latest_idx
  ON notebook_snapshots (notebook_id, revision DESC);

CREATE TABLE IF NOT EXISTS notebook_operations (
  notebook_id UUID NOT NULL REFERENCES cloud_notebooks(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  actor_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  client_op_id TEXT NOT NULL CHECK (char_length(client_op_id) BETWEEN 8 AND 128),
  op_type TEXT NOT NULL CHECK (
    op_type IN (
      'document.bootstrap',
      'cell.upsert',
      'cell.delete',
      'cell.reorder',
      'edge.upsert',
      'edge.delete'
    )
  ),
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (notebook_id, revision),
  CONSTRAINT notebook_operations_idempotency_unique
    UNIQUE (notebook_id, actor_user_id, client_op_id)
);

CREATE INDEX IF NOT EXISTS notebook_operations_notebook_created_idx
  ON notebook_operations (notebook_id, created_at DESC, revision DESC);

CREATE INDEX IF NOT EXISTS notebook_operations_actor_lookup_idx
  ON notebook_operations (notebook_id, actor_user_id, client_op_id);

-- Additively extend `audit_events.event_type` allowlist for structural document sync audit rows
-- without modifying historical migration 0003_cloud_sharing_and_audit.sql.
ALTER TABLE audit_events DROP CONSTRAINT IF EXISTS audit_events_event_type_check;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_event_type_check CHECK (
  event_type IN (
    'notebook.created',
    'notebook.renamed',
    'notebook.soft_deleted',
    'invitation.created',
    'invitation.accepted',
    'invitation.revoked',
    'membership.role_changed',
    'membership.revoked',
    'membership.left',
    'document.bootstrapped',
    'document.ops_committed'
  )
);
