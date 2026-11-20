-- CLOUD-00B Identity & Session Foundation (Neon PostgreSQL)
-- Immutable application user IDs decoupled from mutable email addresses.
-- Google is the exclusive cloud identity provider (`provider = 'google'`).

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS app_users (
  id UUID PRIMARY KEY,
  display_name TEXT,
  primary_email TEXT,
  avatar_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS identity_links (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  provider TEXT NOT NULL CHECK (provider = 'google'),
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  email_at_link TEXT,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT identity_links_issuer_subject_unique UNIQUE (issuer, subject)
);

CREATE INDEX IF NOT EXISTS identity_links_user_id_idx
  ON identity_links (user_id);

CREATE TABLE IF NOT EXISTS cloud_sessions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS cloud_sessions_user_id_idx
  ON cloud_sessions (user_id);

CREATE INDEX IF NOT EXISTS cloud_sessions_expires_at_idx
  ON cloud_sessions (expires_at);
