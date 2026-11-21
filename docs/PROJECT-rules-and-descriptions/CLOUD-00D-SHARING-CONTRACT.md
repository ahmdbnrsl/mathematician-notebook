# CLOUD-00D — Cloud Notebook Sharing, Membership Lifecycle & Audit Preparation Contract

**Status:** Merged (`PR #39`, `b5309f0`) and hardened in `SEC-005 + CLOUD-DB-01` (`feature/cloud-ci-01-sec-005-sync-prep`); disposable PostgreSQL integration suite added to `.github/workflows/server.yml`. Live Migration Gate 1 (`0002`) and Gate 2 (`0003`) await explicit owner authorization on Neon `mathematician-notebook / development`.
**Date:** 2026-11-21
**Depends on:** `CLOUD-00B` (merged & live-verified), `CLOUD-00C` (merged; migration `0002` Gate 1 awaiting explicit owner approval), `CLOUD-FOUNDATION-ARCHITECTURE.md`, `BSD.md`

---

## 1. Scope & Non-Goals

`CLOUD-00D` introduces **owner-controlled private sharing** for cloud notebook metadata records built directly atop `cloud_notebooks` and `notebook_memberships`:

- **In scope (when approved):** Owner-created single-use expiring sharing invitations, authenticated acceptance binding `app_users.id`, member list inspection, role updates (`editor` ↔ `viewer`), member revocation, immutable owner protection, and content-free structured audit logging (`audit_events`).
- **Explicitly deferred beyond `CLOUD-00D`:** Document cell/edge synchronization (`CLOUD-01`), Neon Object Storage uploads, public anonymous links, email delivery infrastructure (manual copyable invite link first), and real-time WebSocket/CRDT presence.
- **UI Rule:** No "Share" button may be rendered in `apps/web` until `CLOUD-00D` server endpoints and migrations are implemented and tested end-to-end.

---

## 2. Role & Permission Matrix

| Capability | Owner | Editor | Viewer | Non-Member |
|---|---|---|---|---|
| List & view notebook metadata | Yes | Yes | Yes | `404` |
| Rename notebook metadata | Yes | `403` | `403` | `404` |
| Soft-delete notebook | Yes | `403` | `403` | `404` |
| View active member list (non-secret display name + role) | Yes | Yes | Yes | `404` |
| Create / revoke sharing invitation | Yes | `403` | `403` | `404` |
| Change member role (`editor` ↔ `viewer`) | Yes | `403` | `403` | `404` |
| Revoke non-owner membership | Yes | `403` | `403` | `404` |
| Leave shared notebook (self-revoke) | No (must transfer or delete) | Yes | Yes | `404` |
| Transfer ownership (two-step explicit protocol) | Yes (future sub-milestone) | `403` | `403` | `404` |

---

## 3. Schema Additions (`apps/server/migrations/0003_cloud_sharing_and_audit.sql` — Dry-Run Validated; Gate 2 Pending Owner Approval)

1. **`notebook_invitations`:**
   - `id UUID PRIMARY KEY`
   - `notebook_id UUID NOT NULL REFERENCES cloud_notebooks(id) ON DELETE RESTRICT`
   - `invited_by_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT`
   - `target_role TEXT NOT NULL CHECK (target_role IN ('editor', 'viewer'))` (never `'owner'`)
   - `token_hash TEXT NOT NULL UNIQUE CHECK (char_length(token_hash) = 64)` (SHA-256 hex digest of 256-bit random opaque invite token; raw token returned **once** at creation and never stored in plaintext)
   - `expires_at TIMESTAMPTZ NOT NULL CHECK (expires_at > created_at)` (bounded TTL, default 72 hours, max 7 days)
   - `accepted_by_user_id UUID REFERENCES app_users(id) ON DELETE RESTRICT`
   - `accepted_at TIMESTAMPTZ`, `revoked_at TIMESTAMPTZ`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
2. **`audit_events`:**
   - `id UUID PRIMARY KEY`, `notebook_id UUID REFERENCES cloud_notebooks(id) ON DELETE RESTRICT`, `actor_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT`
   - `event_type TEXT NOT NULL` (`notebook.created`, `notebook.renamed`, `notebook.soft_deleted`, `invitation.created`, `invitation.accepted`, `invitation.revoked`, `membership.role_changed`, `membership.revoked`, `membership.left`)
   - `target_user_id UUID`, `metadata JSONB NOT NULL DEFAULT '{}'::jsonb` (strictly allowlisted via `sanitizeAuditMetadata`: roles/IDs/revisions/expiry hours only — **never** notebook titles, research content, raw emails, tokens, or credentials)
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`

---

## 4. Security & Privacy Invariants

1. **Single-use atomic acceptance & canonical lock ordering (`SEC-005`):** `POST /api/v1/invitations/accept` verifies the active server session, hashes the submitted token, resolves `notebook_id`, locks parent `cloud_notebooks` (`FOR UPDATE`) **first**, then locks `notebook_invitations` (`FOR UPDATE`) and `notebook_memberships` (`FOR UPDATE`) in strict parent-before-child order across all mutating transactions (`acceptInvitation`, `leaveNotebook`, `revokeInvitation`, `createInvitation`, `updateMemberRole`, `revokeMember`, `renameNotebook`, `softDeleteNotebook`). This prevents deadlocks, soft-delete/accept races, and concurrent dual-invite crashes, and writes `audit_events` inside the same PostgreSQL transaction.
2. **Cross-user privacy & anti-enumeration:**
   - Non-members calling `/api/v1/notebooks/:id/members` or `/api/v1/notebooks/:id/invitations` receive `404 NOTEBOOK_NOT_FOUND`. `listMembers` runs as a single atomic SQL query and `listInvitations` runs in `REPEATABLE READ READ ONLY` to eliminate TOCTOU read races.
   - Invalid, expired, revoked, or already-used invite tokens return a uniform `400 INVITATION_INVALID_OR_EXPIRED` response without disclosing notebook title, owner email, or existence.
   - Owner-only invitation creation does not require entering another user's email address into a directory lookup (zero user-directory email enumeration).
3. **Owner protection:** Existing DB triggers `cloud_notebooks_immutable_owner_trg` and `notebook_memberships_protect_owner_trg` (from migration `0002`) remain active; no member management endpoint can demote, revoke, or delete the active owner.
4. **Revocation immediacy:** Setting `notebook_memberships.revoked_at = NOW()` immediately revokes access on the very next API request (`GET`/`PATCH`/`DELETE` all check `revoked_at IS NULL`).
5. **Rate limiting & CSRF (`SEC-005`):** All state-changing invitation/membership endpoints require exact `Origin` CSRF validation (or explicit `Sec-Fetch-Site: same-origin` when `Origin` is absent; `Sec-Fetch-Site: none` is rejected), strict bounded JSON validation, and per-user invitation caps (max 20 active pending invitations per notebook). *Operational limitation:* the sliding-window rate limiter in `apps/server/src/lib/rateLimit.ts` is process-local (in-memory) and does not enforce a global quota across multiple server replicas without a future separately approved distributed store.

---

## 5. Future Content-Sharing Prerequisites

Before enabling shared document editing (`CLOUD-01`), `CLOUD-00D` membership checks must gate:
- `GET/POST /api/v1/notebooks/:id/ops` (`viewer+` read, `editor+` write),
- `POST /api/v1/notebooks/:id/assets/presign` (`viewer+` read, `editor+` write), and
- Client-side guarantee that syncing remote edits from another collaborator **never** triggers automatic local Python or Lean execution (marks downstream cells stale only).

---

## 6. Risk Assessment

| Risk | Severity | Mitigation |
|---|---|---|
| Leaked invite URL forwarded to unintended user | Medium | Short default TTL (72h), single-use atomic lock, owner can revoke before acceptance, and owner sees accepted member immediately in member list with one-click revoke. |
| Race condition where two users submit same invite token simultaneously | High | `SELECT ... FOR UPDATE` inside single PostgreSQL transaction ensures at most one acceptance succeeds; second caller gets `400 INVITATION_INVALID_OR_EXPIRED`. |
| Accidental owner lockout via role update or self-leave | High | Enforced in both `authorization.ts` and PostgreSQL trigger `notebook_memberships_protect_owner_trg`. |
| Audit log leaking sensitive math research content or secrets | Medium | Closed schema allowlist on `audit_events.metadata` (roles, IDs, revision integers only). |
