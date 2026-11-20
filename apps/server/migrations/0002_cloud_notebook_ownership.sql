-- CLOUD-00C Cloud Notebook Ownership & Membership Foundation (Neon PostgreSQL)
-- Stores cloud notebook metadata and role-based access memberships.
-- Notebook document contents and synchronization remain deferred (document_head_revision = 0).

CREATE TABLE IF NOT EXISTS cloud_notebooks (
  id UUID PRIMARY KEY,
  owner_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  schema_version INTEGER NOT NULL DEFAULT 2 CHECK (schema_version >= 1),
  metadata_revision INTEGER NOT NULL DEFAULT 1 CHECK (metadata_revision >= 1),
  document_head_revision INTEGER NOT NULL DEFAULT 0 CHECK (document_head_revision >= 0),
  creation_idempotency_key TEXT NOT NULL CHECK (char_length(creation_idempotency_key) BETWEEN 8 AND 128),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  CONSTRAINT cloud_notebooks_owner_idempotency_unique UNIQUE (owner_user_id, creation_idempotency_key)
);

CREATE INDEX IF NOT EXISTS cloud_notebooks_owner_active_idx
  ON cloud_notebooks (owner_user_id, updated_at DESC, id ASC)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS notebook_memberships (
  id UUID PRIMARY KEY,
  notebook_id UUID NOT NULL REFERENCES cloud_notebooks(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ
);

-- At most one active membership per (notebook, user).
CREATE UNIQUE INDEX IF NOT EXISTS notebook_memberships_active_unique
  ON notebook_memberships (notebook_id, user_id)
  WHERE revoked_at IS NULL;

-- Exactly one active owner per notebook.
CREATE UNIQUE INDEX IF NOT EXISTS notebook_memberships_single_active_owner_idx
  ON notebook_memberships (notebook_id)
  WHERE role = 'owner' AND revoked_at IS NULL;

-- Fast authorization lookups by authenticated user.
CREATE INDEX IF NOT EXISTS notebook_memberships_user_active_idx
  ON notebook_memberships (user_id, notebook_id)
  WHERE revoked_at IS NULL;

-- Enforce owner_user_id immutability on cloud_notebooks (ownership transfer requires explicit future protocol).
CREATE OR REPLACE FUNCTION mrn_prevent_notebook_owner_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id THEN
    RAISE EXCEPTION 'cloud_notebooks.owner_user_id is immutable';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS cloud_notebooks_immutable_owner_trg ON cloud_notebooks;
CREATE TRIGGER cloud_notebooks_immutable_owner_trg
  BEFORE UPDATE OF owner_user_id ON cloud_notebooks
  FOR EACH ROW
  EXECUTE FUNCTION mrn_prevent_notebook_owner_mutation();

-- Prevent accidental revocation, demotion, or deletion of the notebook owner's active membership.
CREATE OR REPLACE FUNCTION mrn_protect_notebook_owner_membership()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_owner_id UUID;
BEGIN
  SELECT owner_user_id INTO v_owner_id
  FROM cloud_notebooks
  WHERE id = OLD.notebook_id;

  IF TG_OP = 'DELETE' THEN
    IF OLD.role = 'owner' AND OLD.revoked_at IS NULL AND v_owner_id = OLD.user_id THEN
      RAISE EXCEPTION 'Cannot delete active owner membership for notebook %', OLD.notebook_id;
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.role = 'owner' AND OLD.revoked_at IS NULL AND v_owner_id = OLD.user_id THEN
    IF NEW.role <> 'owner' OR NEW.revoked_at IS NOT NULL OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.notebook_id IS DISTINCT FROM OLD.notebook_id THEN
      RAISE EXCEPTION 'Cannot revoke or demote active owner membership for notebook %', OLD.notebook_id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS notebook_memberships_protect_owner_trg ON notebook_memberships;
CREATE TRIGGER notebook_memberships_protect_owner_trg
  BEFORE UPDATE OR DELETE ON notebook_memberships
  FOR EACH ROW
  EXECUTE FUNCTION mrn_protect_notebook_owner_membership();
