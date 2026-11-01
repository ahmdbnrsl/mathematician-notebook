# Backend Schema Documentation (BSD)

**Product:** Mathematical Research Notebook (working title)  
**Version:** 0.1.1 — Draft for review  
**Date:** 2026-11-01  
**Status:** Proposed data contract; not production migrations or implementation approval  
**Dependencies:** `PRD.md` v0.1.5; `TRD.md` v0.1.3; `AFD.md` v0.1.2; `DBD.md` v0.1.1  
**Progress journal:** `docs/LOGS/PROGRESS.md`

> **Boundary:** BSD governs persisted records, invariants, ownership, synchronization, retention, and migrations. PRD defines behavior; TRD owns runtime and API architecture; AFD defines interactions; DBD defines design; IPD will determine delivery order. This document is a design proposal, not executable SQL.

## 1. Confirmed invariants and deployment topology

- **Two deliverables:** a desktop local-host manager (process controls only) plus localhost notebook frontend/runtime; and an independently deployed cloud API/server.
- **Local database:** SQLite plus local content-addressed asset files and portable notebook exports. No Google account or internet connection is required for local research after initial toolchain setup.
- **Cloud database:** Neon PostgreSQL. **Cloud objects:** Neon Object Storage (S3-compatible), using private buckets by default. This is the selected cloud data platform, subject to deployment-scale benchmarking and pricing/region review.
- **Auth:** Google sign-in is the *only* account-provider path; anonymous guest is *local-only*, not a fake cloud account. Identity provider/service implementation remains an open decision.
- **Cloud must never run notebook Python or Lean.** Local execution runs are actor/device-owned; publishing a snapshot requires a deliberate operation.
- **Document mode is canonical default UI; canvas stores another layout of the same stable cell IDs.**
- **Data edges must be acyclic** and may connect optional typed ports; conceptual `reference` relationships may be bidirectional. No implicit cascade deletion of research cells.
- **Manual execution only.** Save/import/sync/merge and collaborator edits never trigger code execution.

## 2. Storage responsibility matrix

| Record / artifact | Local SQLite / files | Neon PostgreSQL | Neon Object Storage |
|---|---|---|---|
| Notebook ID, title, document/canvas metadata | Authoritative offline working copy | Linked notebook index, access control and sync metadata | Optional consistent export snapshot |
| Cell source, order, layout, edges | Local notebook model and change log | Cloud document materialization or sync-operation metadata | Periodic versioned snapshots for restore/export |
| Local environment manifests | Yes, pinned and recoverable | Optional nonsecret reproducibility metadata | Optional user-approved environment bundle |
| Python/Lean execution results | Device-owned metadata and local assets | Only explicitly published snapshot metadata (P2) | Published output attachments (P2) |
| Large input datasets/images | Local filesystem | Asset metadata and authorization | Private object bytes when user explicitly syncs |
| Account identity, membership, sharing | Locally cached nonsecret profile where necessary | Authoritative | Never |
| Sync outbox / cursor | Local authoritative pending queue | Server revisions/op IDs and membership | Snapshot/object references |

**Do not** store OAuth access/refresh tokens, Google secrets, Neon DB URLs, or storage credentials in notebook documents, synced logs, or browser-readable long-term plaintext. Secure local account tokens via OS credential storage when implemented.

## 3. Ownership, identities, and ID policy

1. Generate stable globally unique client-side IDs for notebooks, cells, edges, operations and assets (UUIDv7/UUIDv4 or equivalent; choose one during implementation). IDs persist through offline sessions; duplication/fork creates a **new** notebook identity with lineage metadata.
2. Use `local_profile_id` for guest runtime ownership, never as trusted remote authorization.
3. Associate `cloud_notebook_id` only on explicit account linking/sync. A local notebook remains local by default after Google sign-in.
4. Cloud users are identified by a stable application `user_id`, with separate unique Google subject (`issuer`, `sub`) mapping; do **not** use mutable email as the primary key.
5. Foreign keys should be scoped to notebook and tenant membership. Do not trust client-supplied `owner_id`, `actor_id`, or notebook permissions.

## 4. Portable notebook document schema (logical v1)

The portable format is a schema-versioned JSON document (working extension `.mathnb`, not yet approved). Minimum entities:

```typescript
interface NotebookDocumentV1 {
  format: 'mathnb';
  schemaVersion: 1;
  notebookId: string;
  title: string;
  cells: NotebookCell[];
  documentOrder: string[];
  canvasPositions: Record<string, {x:number; y:number; width?:number; height?:number}>;
  edges: NotebookEdge[];
  environmentRefs: {python?:string; lean?:string};
  assetRefs: string[];
}
interface NotebookCell {
  id:string;
  type:'markdown'|'plot'|'python'|'lean';
  source:string;
  config:unknown; // MUST validate by cell-type schema
  inputs: CellPort[];
  outputs: CellPort[];
  deletedAt?:string|null;
}
interface CellPort { id:string; name:string; valueType:string; }
interface NotebookEdge {
  id:string; kind:'data'|'reference';
  sourceCellId:string; targetCellId:string;
  sourcePortId?:string; targetPortId?:string;
  deletedAt?:string|null;
}
```

Rules: `documentOrder` holds each live cell ID **exactly once**; canvas positions are optional; both views map to the same cell records. Reject duplicate IDs, invalid ports, unsupported versions, and malicious oversized/corrupt payloads safely. Provide deterministic serialization, atomic file replacement, backup/recovery, and explicit schema migrations. Notebook contents and code are untrusted; opening a file is **never** execution consent.

## 5. Local SQLite proposed tables

| Table | Primary / notable columns | Constraints / policy |
|---|---|---|
| `local_profiles` | `id`, `created_at`, `display_label` | Device-local guest/profile; no cloud auth claims |
| `notebooks` | `id`, `local_profile_id`, `title`, `schema_version`, `document_revision`, `cloud_notebook_id?`, `deleted_at?`, `updated_at` | FK profile; stable IDs; soft delete |
| `cells` | `(notebook_id,id)`, `type`, `source`, `config_json`, `revision`, `deleted_at?` | FK notebook; validated discriminated source/config |
| `cell_order` | `notebook_id`, `cell_id`, `position_key` | Live order uniqueness; support reorder and concurrent merge later |
| `canvas_layout` | `notebook_id`, `cell_id`, `x`, `y`, `width?`, `height?` | Same cell IDs; rendering-only |
| `cell_ports` | `notebook_id`, `cell_id`, `id`, `direction`, `value_type`, `name` | Typed ports, unique per cell |
| `cell_edges` | `id`, `notebook_id`, `kind`, `source_cell_id`, `target_cell_id`, `source_port_id?`, `target_port_id?`, `deleted_at?` | Same-notebook endpoints; validate acyclicity for live data edges in transaction/service |
| `environments` | `id`, `notebook_id`, `runtime`, `manifest_json`, `lock_digest` | Pin versions; never store secrets |
| `execution_runs` | `id`, `notebook_id`, `cell_id`, `actor_local_id`, `device_id`, `source_revision`, `input_digest`, `status`, `started_at`, `finished_at?`, `result_ref?` | Local only by default; attributable; append runs rather than overwriting provenance |
| `assets` | `id`, `notebook_id`, `sha256`, `relative_path`, `mime`, `byte_size`, `deleted_at?` | Paths sandboxed; verify digest and quota |
| `sync_outbox` | `id`, `cloud_notebook_id`, `local_sequence`, `op_type`, `payload_ref`, `state`, `retry_count` | Durable, idempotent retry; never run code |
| `sync_cursors` | `cloud_notebook_id`, `last_server_revision`, `last_ack_op_id` | Advance only after acknowledged durable merge |

Do not implement `ON DELETE CASCADE` from parent cell to downstream cell. If an edge points to a tombstoned parent, display `missing_dependency` and preserve child source. Physical garbage collection requires retention windows and reachability checks.

## 6. Neon PostgreSQL proposed tables

| Table | Key columns | Notes |
|---|---|---|
| `app_users` | `id PK`, `created_at`, `display_name?` | Application identity, independent of login provider |
| `identity_links` | `id PK`, `user_id FK`, `issuer`, `subject`, `created_at` | UNIQUE (`issuer`, `subject`); Google-only provider for product UI |
| `cloud_notebooks` | `id PK`, `owner_user_id FK`, `title`, `schema_version`, `head_revision`, `deleted_at?` | Server-authoritative membership and identity |
| `notebook_memberships` | `notebook_id FK`, `user_id FK`, `role`, `revoked_at?` | UNIQUE pair, server-enforced roles owner/editor/viewer |
| `document_operations` | `id PK`, `notebook_id FK`, `op_id`, `actor_user_id FK`, `base_revision`, `server_revision`, `payload_ref?`, `created_at` | UNIQUE (`notebook_id`,`op_id`), UNIQUE (`notebook_id`,`server_revision`); P2 sync protocol selection pending |
| `document_snapshots` | `id PK`, `notebook_id FK`, `revision`, `object_id FK`, `checksum`, `created_at` | Immutable recoverable snapshots and compaction |
| `cloud_assets` | `id PK`, `notebook_id FK`, `object_key`, `sha256`, `size_bytes`, `mime`, `state`, `created_at` | PRIVATE storage only; state staged/ready/deleting; keys scoped by tenant/notebook |
| `published_runs` | `id PK`, `notebook_id FK`, `cell_id`, `publisher_user_id FK`, `source_revision`, `environment_digest`, `asset_id?`, `created_at` | Explicit published snapshots; never interpreted as an executable command |
| `sync_devices` | `id PK`, `user_id FK`, `device_label?`, `last_seen_at`, `revoked_at?` | Authentication/rotation policy separate; no raw credentials |
| `sync_acknowledgements` | `notebook_id`, `device_id`, `server_revision`, `updated_at` | Compaction safety and reconnect cursor tracking |
| `audit_events` | `id PK`, `actor_user_id?`, `notebook_id?`, `action`, `created_at`, `redacted_metadata` | Permission changes and security events; avoid storing research content |

**Auth provider note:** If managed Neon Auth/Better Auth is selected later, its managed auth schema is authoritative for credentials/sessions; avoid duplicating session/password tables. Adapt `app_users` and `identity_links` through stable provider mappings. Google-only is a product decision, not an automatic choice of auth service.

## 7. Relational constraints and indexes

- Enforce ownership and membership in **cloud application authorization** for each notebook read/write, membership change, object request, and collaboration subscription. Database constraints are defense-in-depth, not complete authorization.
- Useful indexes: `cloud_notebooks(owner_user_id,deleted_at)`, `notebook_memberships(user_id,revoked_at)`, `document_operations(notebook_id,server_revision)`, `cloud_assets(notebook_id,state)`, `execution_runs(notebook_id,cell_id,started_at)`.
- Keep cell IDs notebook-scoped where FK design permits; ensure cross-notebook edges are rejected.
- Distinguish `null` (never linked) from a deleted/tombstoned relationship. Maintain explicit last-write/causal metadata if CRDT chosen.
- SQL foreign keys alone do **not** enforce DAG cycle freedom. Validate the proposed edge set using a deterministic graph validator before commit and after merging concurrent operations. On conflict, quarantine invalid edges rather than silently discarding edits.

## 8. Sync, offline-first, and conflict model (P2 proposal)

1. User explicitly links a local notebook to the Google-authenticated cloud identity; no silent upload.
2. Client writes local edits atomically to SQLite, appends stable operation IDs to durable outbox, and updates local UI immediately.
3. Online sync uploads operations idempotently; server validates user rights, notebook schema, payload size, and notebook/graph invariants. Server assigns monotonic revision or chosen causal version.
4. Server returns acknowledgments; client marks outbox entries delivered only after verified server acceptance, then downloads/merges remote edits.
5. Changes from multiple collaborators should use a chosen CRDT or well-defined operation protocol for source text/order; graph merge is separately validated. **Never** use blind last-write-wins for entire notebook content.
6. Sync conflicts must preserve recoverable sources, show explicit conflict state, and never execute code. Cloud outages leave local editing intact.
7. Revoke access server-side immediately for further sync; retention of existing offline copies and deletion policy require separate user-facing decisions.
8. Execution runs are not shared state. Any publication creates a new immutable, attributed snapshot with corresponding data access checks.

**Open design:** CRDT implementation, offline identity/session expiration, op log compaction, single source-of-truth representation, and conflict UI. Do not implement a purported real-time protocol from this BSD alone.

## 9. Neon Object Storage contract

- Private buckets as default; separate development/preview/production resources and use branch-aware configuration.
- Proposed object key form: `notebooks/{cloudNotebookId}/assets/{assetId}/{sha256}` and `notebooks/{cloudNotebookId}/snapshots/{revision}/{snapshotId}.mathnb` (never treat user-supplied filenames as trusted keys).
- Upload sequence: authorize intent → create `cloud_assets` staged row → issue narrowly scoped short-lived upload permission (or server proxy) → upload bytes → server verifies content length, MIME as advisory, checksum and membership → mark ready. Object is not referenced as ready before verification.
- Download: perform server-side membership checks; return proxied bytes or bounded-time signed URL; do not expose bucket credentials or Neon DB connection strings in distributed clients.
- Object key should be immutable after ready; replacement creates new object version/key. Add quotas, size caps, retry cleanup, retention, tombstone GC and orphan reconciliation job.
- Database row and S3 upload are **not** one atomic SQL transaction. Implement recovery for dangling staged rows and unreferenced uploaded objects.
- Browser upload CORS, scoped URL functionality, branch inheritance, regional availability and costs must be verified in target deployment before committing to exact transport.

## 10. Portable export, disaster recovery and migrations

- Every stored notebook carries `schema_version`; migrations must be forward-only in production with tested rollback/restore snapshots and explicit compatibility gates.
- Exporting a notebook from local or cloud must include necessary source metadata and a manifest of assets; avoid silently dropping canvas or edges in `.ipynb` export. Report lossy conversions.
- Use atomic local writes and recovery checks after interrupted shutdown; backup local data separately from cloud sync.
- Server snapshots and object assets have retention/restore tests. Neon branching is useful for preview environments but is **not** an application-level substitute for backups, version history, or user recovery guarantees.
- Version negotiation includes local host version, notebook schema, API version, and synchronization protocol version. Old clients can continue offline even when they must upgrade to sync.

## 11. Security/privacy and misuse safeguards

- Never put Neon Postgres credentials, unrestricted object credentials, Google client secrets, or signing secrets inside the installer or localhost static frontend.
- Restrict local agent to loopback; require origin/host checks, per-session authorization, anti-CSRF protections and strict CORS. A random local port is not by itself authentication.
- Reject unexpected executable payloads and path traversal; cap file sizes; scan or validate uploaded content as appropriate. No auto-run from imported/shared/updated notebook contents.
- Separate local guest identity from authenticated cloud claims. Use Google issuer+subject identity validation and short-lived, scoped tokens, with server-side session revocation where supported.
- Avoid persisting sensitive research content in audit logs or debugging output. Store minimal, redacted structured service events; encryption/key-management is an implementation decision with a threat-model review.
- Cloud data is not end-to-end encrypted by default; do not promise E2EE or confidentiality against cloud operators without a deliberate cryptographic design.

## 12. Schema and integration acceptance checks

- [ ] Guest can create/save/reopen local notebook while disconnected after setup; no cloud tables or requests required.
- [ ] Same cell IDs survive document/canvas switching, save/reopen and sync serialization.
- [ ] Data graph cycle attempt is rejected; reference links can be reciprocal without triggering execution.
- [ ] Parent delete tombstones it and displays missing dependency on child; child source is preserved.
- [ ] Editing parent makes downstream result stale; execution only occurs from user-initiated commands.
- [ ] Concurrent offline edits eventually reconcile without silent data loss; invalid edges are quarantined and explainable.
- [ ] Unauthenticated or revoked user cannot retrieve notebook metadata or private objects through any API or URL.
- [ ] Duplicate sync `op_id` is idempotent; interrupted upload is repairable without dangling visible asset.
- [ ] Published run snapshot records actor and provenance and is not interpreted as live local state.
- [ ] Restore/import validates schema, content digest, asset reachability, size limits and path safety.
- [ ] Migrations tested on representative older notebook/database fixtures; rejected newer versions fail safely.

## 13. Open decisions and approval gate

| ID | Decision pending | Proposed owner / validation |
|---|---|---|
| BSD-OPEN-01 | First supported OS and application DB location | TRD/IPD feasibility spike |
| BSD-OPEN-02 | Cloud auth provider: managed Neon Auth vs independently hosted OIDC implementation | Security review and Google OAuth test |
| BSD-OPEN-03 | CRDT vs operation log, snapshot frequency and compaction | Multi-device sync prototype |
| BSD-OPEN-04 | Exact `.mathnb` JSON schema, artifact packaging and export compatibility | Versioned schema fixtures |
| BSD-OPEN-05 | Data retention, private sharing, offline access after revocation | Product/legal/privacy decision |
| BSD-OPEN-06 | Neon object-region, upload URL capability, limits, quotas and pricing | Deployment research and measured pilot |
| BSD-OPEN-07 | Cloud snapshot source-of-truth model and ownership of cell materialization | End-to-end sync spike |
| BSD-OPEN-08 | Exact SQL DDL, migration tool, ORM and idempotency constraints | Implementation plan after approval |

**Do not generate production migrations merely from illustrative table rows above.** Begin with fixtures, invariants and threat model. Schema authorization and cross-device correctness must be verified before public cloud release.

## 14. Cross-document traceability

| Concern | Primary authority | BSD interpretation |
|---|---|---|
| Four cells / manual run / research-first | PRD §§1, 6, 8 | `cells`, `execution_runs`, explicit editor source |
| Local runtime agent / cloud boundary | TRD §§2, 6, 8 | SQLite local vs Neon DB and objects remote |
| Guest login/sync journeys | AFD §§1A, 13–15 | Local-only guest and explicit cloud association |
| Desktop host UX vs localhost UI | DBD §3 | No notebook/auth tables owned by launcher UI |
| Progress evidence / decisions | `docs/LOGS/PROGRESS.md` | Record schema changes and tests as actual work |
| Delivery/migrations order | IPD (planned) | No assumption of implementation complete |

## 15. External references (verification, not normative specs)

- Neon Object Storage GA / branch-aware S3-compatible architecture: https://neon.com/blog/building-neon-object-storage
- Neon Object Storage + backend release details: https://neon.com/blog/when-a-file-is-uploaded-run-the-job-on-neon
- Neon Auth implementation is a possible choice, **not an agreed provider**: https://neon.com/blog/handling-auth-in-a-staging-environment

**Review status:** Awaiting product-owner review. This is a proposal for Codex planning, not authorization to deploy infrastructure or execute migrations.


## Approved cloud bucket strategy and repository ownership

**Initial storage topology:** exactly **one private Neon Object Storage bucket** for notebook-related binary/large objects, configured via `S3_BUCKET_NOTEBOOK_ASSETS=notebook-assets`. This is an initial deployment decision, not a permanent prohibition on future buckets. Key prefixes are logical organization, **not security boundaries**:

```text
notebooks/{notebookId}/snapshots/{revisionId}.mathnb
notebooks/{notebookId}/assets/{assetId}
notebooks/{notebookId}/datasets/{datasetId}
notebooks/{notebookId}/published-outputs/{runId}/{artifactId}
```

Use generated opaque object identifiers, database-backed authorization, private-by-default reads, checksums, staged/idempotent uploads and garbage collection. Never trust an object key, user-supplied path or notebook ID alone to authorize access. Upload/download access is mediated by `apps/server/` or carefully scoped, expiring URLs. **Neon credentials remain server-side only.** Separate dev/test/production branches and secrets; verify branch/storage environment behavior before using production data.

**Schema ownership in the monorepo:** `apps/local-agent/` owns local SQLite/runtime state; `apps/server/` owns cloud Neon migrations/storage operations; `packages/` owns versioned portable notebook and API contracts; `apps/web/` and `apps/desktop/` consume contracts but do not reach directly into cloud storage. `apps/desktop/` manages processes only, never user notebook business logic.
