-- CLOUD-00D Private Notebook Sharing, Membership Lifecycle & Content-Free Audit Events (Neon PostgreSQL)
-- Additive migration building atop 0001_identity_foundation.sql and 0002_cloud_notebook_ownership.sql.
-- Never stores raw invitation tokens, notebook document contents, emails, or credentials in audit_events.

CREATE TABLE IF NOT EXISTS notebook_invitations (
  id UUID PRIMARY KEY,
  notebook_id UUID NOT NULL REFERENCES cloud_notebooks(id) ON DELETE RESTRICT,
  invited_by_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  target_role TEXT NOT NULL CHECK (target_role IN ('editor', 'viewer')),
  token_hash TEXT NOT NULL UNIQUE CHECK (char_length(token_hash) = 64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL CHECK (expires_at > created_at),
  accepted_by_user_id UUID REFERENCES app_users(id) ON DELETE RESTRICT,
  accepted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  CONSTRAINT notebook_invitations_accept_fields_consistent
    CHECK ((accepted_at IS NULL) = (accepted_by_user_id IS NULL)),
  CONSTRAINT notebook_invitations_not_both_accepted_and_revoked
    CHECK (NOT (accepted_at IS NOT NULL AND revoked_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS notebook_invitations_notebook_created_idx
  ON notebook_invitations (notebook_id, created_at DESC, id ASC);

CREATE INDEX IF NOT EXISTS notebook_invitations_active_pending_idx
  ON notebook_invitations (notebook_id, expires_at DESC)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS audit_events (
  id UUID PRIMARY KEY,
  notebook_id UUID REFERENCES cloud_notebooks(id) ON DELETE RESTRICT,
  actor_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'notebook.created',
      'notebook.renamed',
      'notebook.soft_deleted',
      'invitation.created',
      'invitation.accepted',
      'invitation.revoked',
      'membership.role_changed',
      'membership.revoked',
      'membership.left'
    )
  ),
  target_user_id UUID REFERENCES app_users(id) ON DELETE RESTRICT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS audit_events_notebook_created_idx
  ON audit_events (notebook_id, created_at DESC, id ASC);

CREATE INDEX IF NOT EXISTS audit_events_actor_created_idx
  ON audit_events (actor_user_id, created_at DESC);
