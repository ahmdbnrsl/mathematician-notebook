/**
 * WEB-015-PREP / CLOUD-01B — IndexedDB v2 Storage Schema & Validators for Explicit Cloud Sync.
 *
 * SAFE IMPLEMENTATION BOUNDARY:
 * - Defines and validates the IndexedDB `research-notebooks` v1 -> v2 upgrade path
 *   (`notebooks`, `cloud_links`, and `sync_outbox` object stores) plus strict
 *   validators for cloud-link and outbox records.
 * - Activated in `storage.ts` under CLOUD-01B with strict explicit opt-in consent:
 *   never creates cloud links on sign-in, never enqueues uploads for unlinked
 *   notebooks, never runs timers/polling/service workers, and never alters
 *   `NotebookV2` exact-key shape or Backup v2 portability.
 */

import { valid, type Notebook } from './storage';

export const RESEARCH_NOTEBOOKS_DB_NAME = 'research-notebooks' as const;
export const RESEARCH_NOTEBOOKS_V2_DB_VERSION = 2 as const;
export const RESEARCH_NOTEBOOKS_V3_DB_VERSION = 3 as const;

export const STORE_NOTEBOOKS = 'notebooks' as const;
export const STORE_CLOUD_LINKS = 'cloud_links' as const;
export const STORE_SYNC_OUTBOX = 'sync_outbox' as const;
export const STORE_BOOTSTRAP_ATTEMPTS = 'bootstrap_attempts' as const;

export const INDEX_CLOUD_LINKS_BY_CLOUD_ID = 'by_cloud_notebook_id' as const;
export const INDEX_OUTBOX_BY_NOTEBOOK_SEQ = 'by_notebook_seq' as const;
export const INDEX_BOOTSTRAP_BY_CLOUD_ID = 'by_cloud_notebook_id' as const;

export type CloudLinkSyncState = 'idle' | 'pending' | 'syncing' | 'conflict' | 'revoked' | 'error';

export interface CloudNotebookLink {
  readonly localNotebookId: string;
  readonly cloudNotebookId: string;
  readonly linkedAccountUserId: string;
  readonly syncConsentAt: string;
  readonly lastSyncedRemoteRevision: number;
  readonly lastSyncedLocalRevision: number;
  readonly syncState: CloudLinkSyncState;
}

export type DormantSyncOpType =
  | 'cell.upsert'
  | 'cell.delete'
  | 'cell.reorder'
  | 'edge.upsert'
  | 'edge.delete';

export interface DormantOperationEnvelope {
  readonly protocolVersion: 1;
  readonly schemaVersion: 2;
  readonly clientOpId: string;
  readonly opType: DormantSyncOpType;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface OutboxOperationRecord {
  readonly clientOpId: string;
  readonly localNotebookId: string;
  readonly cloudNotebookId: string;
  readonly localSeq: number;
  readonly baseRemoteRevision: number;
  readonly envelope: DormantOperationEnvelope;
  readonly createdAt: string;
  readonly attemptCount: number;
}

/**
 * Durable pending bootstrap attempt persisted in `bootstrap_attempts` (IndexedDB v3)
 * BEFORE submitting `POST /api/v1/notebooks/:id/sync/bootstrap`, enabling safe,
 * idempotent manual recovery after page reloads or lost network responses without
 * overloading `sync_outbox` or prematurely writing unverified `cloud_links`.
 */
export interface PendingBootstrapAttempt {
  readonly localNotebookId: string;
  readonly cloudNotebookId: string;
  readonly cloudNotebookTitle: string;
  readonly linkedAccountUserId: string;
  readonly clientOpId: string;
  readonly localRevision: number;
  readonly contentSha256: string;
  readonly snapshotByteSize: number;
  readonly createdAt: string;
  readonly lastAttemptAt: string;
  readonly attemptCount: number;
}

export class UnsupportedStorageVersionError extends Error {
  constructor(message = 'This notebook storage was written by a newer version of the app. Upgrade the app before opening.') {
    super(message);
    this.name = 'UnsupportedStorageVersionError';
  }
}

export class StorageUpgradeBlockedError extends Error {
  constructor(message = 'Storage upgrade blocked. Close other notebook tabs and retry.') {
    super(message);
    this.name = 'StorageUpgradeBlockedError';
  }
}

const LOCAL_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLIENT_OP_ID_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i;
const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024;

const ALLOWED_SYNC_STATES = new Set<CloudLinkSyncState>([
  'idle',
  'pending',
  'syncing',
  'conflict',
  'revoked',
  'error',
]);

const ALLOWED_OP_TYPES = new Set<DormantSyncOpType>([
  'cell.upsert',
  'cell.delete',
  'cell.reorder',
  'edge.upsert',
  'edge.delete',
]);

const FORBIDDEN_FIELDS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'owner',
  'ownerId',
  'ownerUserId',
  'role',
  'accessRole',
  'permissions',
  'session',
  'cookie',
  'accessToken',
  'refreshToken',
  'idToken',
  'outputs',
  'executionResult',
  'stdout',
  'stderr',
  'proofStatus',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasExactKeys(obj: Record<string, unknown>, sortedExpected: readonly string[]): boolean {
  const actual = Object.keys(obj).sort();
  if (actual.length !== sortedExpected.length) return false;
  for (let i = 0; i < sortedExpected.length; i += 1) {
    if (actual[i] !== sortedExpected[i]) return false;
  }
  return true;
}

function containsForbiddenKeys(value: unknown, depth = 0): boolean {
  if (depth > 6) return true;
  if (value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => containsForbiddenKeys(item, depth + 1));
  }
  if (!isPlainObject(value)) return true;
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_FIELDS.has(key)) return true;
    if (containsForbiddenKeys(value[key], depth + 1)) return true;
  }
  return false;
}

function isValidIsoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Validates a dormant `CloudNotebookLink` record strictly (exact keys, valid local ID,
 * strict UUIDs for cloud notebook & account user, zero privilege/credential injection).
 */
export function validateCloudNotebookLink(
  raw: unknown,
): { readonly ok: true; readonly value: CloudNotebookLink } | { readonly ok: false; readonly message: string } {
  if (!isPlainObject(raw) || containsForbiddenKeys(raw)) {
    return { ok: false, message: 'Cloud notebook link contains invalid or forbidden fields.' };
  }
  if (
    !hasExactKeys(raw, [
      'cloudNotebookId',
      'lastSyncedLocalRevision',
      'lastSyncedRemoteRevision',
      'linkedAccountUserId',
      'localNotebookId',
      'syncConsentAt',
      'syncState',
    ])
  ) {
    return { ok: false, message: 'Cloud notebook link has missing or unexpected fields.' };
  }
  if (typeof raw.localNotebookId !== 'string' || !LOCAL_ID_PATTERN.test(raw.localNotebookId)) {
    return { ok: false, message: 'Invalid localNotebookId.' };
  }
  if (typeof raw.cloudNotebookId !== 'string' || !UUID_PATTERN.test(raw.cloudNotebookId)) {
    return { ok: false, message: 'cloudNotebookId must be a valid UUID.' };
  }
  if (typeof raw.linkedAccountUserId !== 'string' || !UUID_PATTERN.test(raw.linkedAccountUserId)) {
    return { ok: false, message: 'linkedAccountUserId must be a valid UUID.' };
  }
  if (!isValidIsoTimestamp(raw.syncConsentAt)) {
    return { ok: false, message: 'syncConsentAt must be a valid ISO timestamp.' };
  }
  if (!isNonNegativeSafeInt(raw.lastSyncedRemoteRevision)) {
    return { ok: false, message: 'lastSyncedRemoteRevision must be a non-negative integer.' };
  }
  if (!isNonNegativeSafeInt(raw.lastSyncedLocalRevision)) {
    return { ok: false, message: 'lastSyncedLocalRevision must be a non-negative integer.' };
  }
  if (
    typeof raw.syncState !== 'string' ||
    !ALLOWED_SYNC_STATES.has(raw.syncState as CloudLinkSyncState)
  ) {
    return { ok: false, message: 'Invalid syncState.' };
  }

  return {
    ok: true,
    value: Object.freeze({
      localNotebookId: raw.localNotebookId,
      cloudNotebookId: raw.cloudNotebookId.toLowerCase(),
      linkedAccountUserId: raw.linkedAccountUserId.toLowerCase(),
      syncConsentAt: raw.syncConsentAt,
      lastSyncedRemoteRevision: raw.lastSyncedRemoteRevision,
      lastSyncedLocalRevision: raw.lastSyncedLocalRevision,
      syncState: raw.syncState as CloudLinkSyncState,
    }),
  };
}

/**
 * Validates a dormant `OutboxOperationRecord` before persistence in `sync_outbox`.
 */
export function validateOutboxOperation(
  raw: unknown,
): { readonly ok: true; readonly value: OutboxOperationRecord } | { readonly ok: false; readonly message: string } {
  if (!isPlainObject(raw) || containsForbiddenKeys(raw)) {
    return { ok: false, message: 'Outbox operation contains invalid or forbidden fields.' };
  }
  if (
    !hasExactKeys(raw, [
      'attemptCount',
      'baseRemoteRevision',
      'clientOpId',
      'cloudNotebookId',
      'createdAt',
      'envelope',
      'localNotebookId',
      'localSeq',
    ])
  ) {
    return { ok: false, message: 'Outbox operation has missing or unexpected fields.' };
  }
  if (typeof raw.clientOpId !== 'string' || !CLIENT_OP_ID_PATTERN.test(raw.clientOpId)) {
    return { ok: false, message: 'Invalid clientOpId.' };
  }
  if (typeof raw.localNotebookId !== 'string' || !LOCAL_ID_PATTERN.test(raw.localNotebookId)) {
    return { ok: false, message: 'Invalid localNotebookId.' };
  }
  if (typeof raw.cloudNotebookId !== 'string' || !UUID_PATTERN.test(raw.cloudNotebookId)) {
    return { ok: false, message: 'cloudNotebookId must be a valid UUID.' };
  }
  if (typeof raw.localSeq !== 'number' || !Number.isSafeInteger(raw.localSeq) || raw.localSeq < 1) {
    return { ok: false, message: 'localSeq must be a positive safe integer.' };
  }
  if (!isNonNegativeSafeInt(raw.baseRemoteRevision)) {
    return { ok: false, message: 'baseRemoteRevision must be a non-negative safe integer.' };
  }
  if (!isNonNegativeSafeInt(raw.attemptCount)) {
    return { ok: false, message: 'attemptCount must be a non-negative safe integer.' };
  }
  if (!isValidIsoTimestamp(raw.createdAt)) {
    return { ok: false, message: 'createdAt must be a valid ISO timestamp.' };
  }
  if (!isPlainObject(raw.envelope)) {
    return { ok: false, message: 'Outbox envelope must be a plain object.' };
  }
  const env = raw.envelope;
  if (
    !hasExactKeys(env, ['clientOpId', 'opType', 'payload', 'protocolVersion', 'schemaVersion']) ||
    env.protocolVersion !== 1 ||
    env.schemaVersion !== 2 ||
    env.clientOpId !== raw.clientOpId ||
    typeof env.opType !== 'string' ||
    !ALLOWED_OP_TYPES.has(env.opType as DormantSyncOpType) ||
    !isPlainObject(env.payload)
  ) {
    return { ok: false, message: 'Outbox operation envelope is invalid.' };
  }

  return {
    ok: true,
    value: Object.freeze({
      clientOpId: raw.clientOpId,
      localNotebookId: raw.localNotebookId,
      cloudNotebookId: raw.cloudNotebookId.toLowerCase(),
      localSeq: raw.localSeq,
      baseRemoteRevision: raw.baseRemoteRevision,
      envelope: Object.freeze({
        protocolVersion: 1 as const,
        schemaVersion: 2 as const,
        clientOpId: raw.clientOpId,
        opType: env.opType as DormantSyncOpType,
        payload: Object.freeze(structuredClone(env.payload)),
      }),
      createdAt: raw.createdAt,
      attemptCount: raw.attemptCount,
    }),
  };
}

/**
 * Validates a durable `PendingBootstrapAttempt` record strictly before persistence
 * or recovery from `bootstrap_attempts` (IndexedDB v3).
 */
export function validatePendingBootstrapAttempt(
  raw: unknown,
):
  | { readonly ok: true; readonly value: PendingBootstrapAttempt }
  | { readonly ok: false; readonly message: string } {
  if (!isPlainObject(raw) || containsForbiddenKeys(raw)) {
    return { ok: false, message: 'Pending bootstrap attempt contains invalid or forbidden fields.' };
  }
  if (
    !hasExactKeys(raw, [
      'attemptCount',
      'clientOpId',
      'cloudNotebookId',
      'cloudNotebookTitle',
      'contentSha256',
      'createdAt',
      'lastAttemptAt',
      'linkedAccountUserId',
      'localNotebookId',
      'localRevision',
      'snapshotByteSize',
    ])
  ) {
    return { ok: false, message: 'Pending bootstrap attempt has missing or unexpected fields.' };
  }
  if (typeof raw.localNotebookId !== 'string' || !LOCAL_ID_PATTERN.test(raw.localNotebookId)) {
    return { ok: false, message: 'Invalid localNotebookId.' };
  }
  if (typeof raw.cloudNotebookId !== 'string' || !UUID_PATTERN.test(raw.cloudNotebookId)) {
    return { ok: false, message: 'cloudNotebookId must be a valid UUID.' };
  }
  if (
    typeof raw.cloudNotebookTitle !== 'string' ||
    raw.cloudNotebookTitle.trim().length === 0 ||
    raw.cloudNotebookTitle.length > 200
  ) {
    return { ok: false, message: 'cloudNotebookTitle must be 1..200 characters.' };
  }
  if (typeof raw.linkedAccountUserId !== 'string' || !UUID_PATTERN.test(raw.linkedAccountUserId)) {
    return { ok: false, message: 'linkedAccountUserId must be a valid UUID.' };
  }
  if (typeof raw.clientOpId !== 'string' || !CLIENT_OP_ID_PATTERN.test(raw.clientOpId)) {
    return { ok: false, message: 'Invalid bootstrap clientOpId.' };
  }
  if (typeof raw.localRevision !== 'number' || !Number.isSafeInteger(raw.localRevision) || raw.localRevision < 1) {
    return { ok: false, message: 'localRevision must be a positive safe integer.' };
  }
  if (typeof raw.contentSha256 !== 'string' || !SHA256_HEX_PATTERN.test(raw.contentSha256)) {
    return { ok: false, message: 'contentSha256 must be a valid 64-character hex digest.' };
  }
  if (
    typeof raw.snapshotByteSize !== 'number' ||
    !Number.isSafeInteger(raw.snapshotByteSize) ||
    raw.snapshotByteSize < 1 ||
    raw.snapshotByteSize > MAX_SNAPSHOT_BYTES
  ) {
    return { ok: false, message: 'snapshotByteSize must be between 1 and 4,194,304 bytes.' };
  }
  if (!isValidIsoTimestamp(raw.createdAt) || !isValidIsoTimestamp(raw.lastAttemptAt)) {
    return { ok: false, message: 'Bootstrap timestamps must be valid ISO strings.' };
  }
  if (typeof raw.attemptCount !== 'number' || !Number.isSafeInteger(raw.attemptCount) || raw.attemptCount < 1) {
    return { ok: false, message: 'attemptCount must be a positive safe integer.' };
  }

  return {
    ok: true,
    value: Object.freeze({
      localNotebookId: raw.localNotebookId,
      cloudNotebookId: raw.cloudNotebookId.toLowerCase(),
      cloudNotebookTitle: raw.cloudNotebookTitle.trim(),
      linkedAccountUserId: raw.linkedAccountUserId.toLowerCase(),
      clientOpId: raw.clientOpId,
      localRevision: raw.localRevision,
      contentSha256: raw.contentSha256.toLowerCase(),
      snapshotByteSize: raw.snapshotByteSize,
      createdAt: raw.createdAt,
      lastAttemptAt: raw.lastAttemptAt,
      attemptCount: raw.attemptCount,
    }),
  };
}

/**
 * Idempotent, non-destructive IndexedDB schema upgrade handler (`v0 -> v2` or `v1 -> v2`).
 * Never rewrites or deletes existing records in `notebooks`.
 */
export function upgradeResearchNotebooksToV2(db: IDBDatabase): void {
  if (!db.objectStoreNames.contains(STORE_NOTEBOOKS)) {
    db.createObjectStore(STORE_NOTEBOOKS, { keyPath: 'id' });
  }
  if (!db.objectStoreNames.contains(STORE_CLOUD_LINKS)) {
    const linkStore = db.createObjectStore(STORE_CLOUD_LINKS, { keyPath: 'localNotebookId' });
    linkStore.createIndex(INDEX_CLOUD_LINKS_BY_CLOUD_ID, 'cloudNotebookId', { unique: true });
  }
  if (!db.objectStoreNames.contains(STORE_SYNC_OUTBOX)) {
    const outboxStore = db.createObjectStore(STORE_SYNC_OUTBOX, { keyPath: 'clientOpId' });
    outboxStore.createIndex(INDEX_OUTBOX_BY_NOTEBOOK_SEQ, ['localNotebookId', 'localSeq'], {
      unique: true,
    });
  }
}

/**
 * Idempotent, non-destructive IndexedDB schema upgrade handler (`v0/v1/v2 -> v3`).
 * Adds dedicated `bootstrap_attempts` store without altering existing `notebooks`,
 * `cloud_links`, or `sync_outbox` records.
 */
export function upgradeResearchNotebooksToV3(db: IDBDatabase): void {
  upgradeResearchNotebooksToV2(db);
  if (!db.objectStoreNames.contains(STORE_BOOTSTRAP_ATTEMPTS)) {
    const attemptStore = db.createObjectStore(STORE_BOOTSTRAP_ATTEMPTS, {
      keyPath: 'localNotebookId',
    });
    attemptStore.createIndex(INDEX_BOOTSTRAP_BY_CLOUD_ID, 'cloudNotebookId', { unique: true });
  }
}

/**
 * Opens the IndexedDB database at version 2 safely, handling upgrades, cross-tab
 * `versionchange` / `blocked` events, and refusing to touch unsupported future versions.
 */
export function openResearchNotebooksV2(
  dbName: string = RESEARCH_NOTEBOOKS_DB_NAME,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, RESEARCH_NOTEBOOKS_V2_DB_VERSION);
    request.onupgradeneeded = () => {
      upgradeResearchNotebooksToV2(request.result);
    };
    request.onblocked = () => {
      reject(new StorageUpgradeBlockedError());
    };
    request.onerror = () => {
      const err = request.error;
      if (err && err.name === 'VersionError') {
        reject(new UnsupportedStorageVersionError());
        return;
      }
      reject(err ?? new Error('Could not open notebook storage v2.'));
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
      };
      resolve(db);
    };
  });
}

/**
 * Opens the IndexedDB database at version 3 safely (`notebooks`, `cloud_links`,
 * `sync_outbox`, `bootstrap_attempts`), handling `v0/v1/v2 -> v3` upgrades cleanly
 * while refusing unsupported future versions (`v4+`) and cross-tab blocks.
 */
export function openResearchNotebooksV3(
  dbName: string = RESEARCH_NOTEBOOKS_DB_NAME,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, RESEARCH_NOTEBOOKS_V3_DB_VERSION);
    request.onupgradeneeded = () => {
      upgradeResearchNotebooksToV3(request.result);
    };
    request.onblocked = () => {
      reject(new StorageUpgradeBlockedError());
    };
    request.onerror = () => {
      const err = request.error;
      if (err && err.name === 'VersionError') {
        reject(new UnsupportedStorageVersionError());
        return;
      }
      reject(err ?? new Error('Could not open notebook storage v3.'));
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
      };
      resolve(db);
    };
  });
}

/** Dormant helper (future CLOUD-01B): persists a validated explicit cloud link. */
export async function putDormantCloudLink(
  db: IDBDatabase,
  rawLink: CloudNotebookLink,
): Promise<CloudNotebookLink> {
  const checked = validateCloudNotebookLink(rawLink);
  if (!checked.ok) throw new Error(checked.message);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CLOUD_LINKS, 'readwrite');
    tx.objectStore(STORE_CLOUD_LINKS).put(checked.value);
    tx.oncomplete = () => resolve(checked.value);
    tx.onabort = () => reject(tx.error ?? new Error('Failed to store cloud notebook link.'));
    tx.onerror = () => {};
  });
}

export async function getDormantCloudLink(
  db: IDBDatabase,
  localNotebookId: string,
): Promise<CloudNotebookLink | null> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CLOUD_LINKS, 'readonly');
    const req = tx.objectStore(STORE_CLOUD_LINKS).get(localNotebookId);
    tx.oncomplete = () => {
      if (req.result === undefined) {
        resolve(null);
        return;
      }
      const checked = validateCloudNotebookLink(req.result);
      resolve(checked.ok ? checked.value : null);
    };
    tx.onerror = () => reject(tx.error ?? new Error('Failed to read cloud notebook link.'));
  });
}

/**
 * Pure dormant state transition for `OQ-SYNC-01` (RETAIN LOCAL COPY, ratified 2026-11-21):
 * transitions an active cloud link to `syncState: 'revoked'` so future sync stops immediately
 * while preserving the local notebook ID and last-synced revision markers without deleting
 * any already-downloaded local notebook data.
 */
export function transitionCloudLinkOnRevocation(link: CloudNotebookLink): CloudNotebookLink {
  return Object.freeze({
    ...link,
    syncState: 'revoked' as const,
  });
}

/**
 * Dormant helper (future CLOUD-01B): insert-only (`add`) outbox persistence ensuring
 * duplicate `clientOpId` or duplicate `(localNotebookId, localSeq)` fail atomically.
 */
export async function enqueueDormantOutboxOp(
  db: IDBDatabase,
  rawOp: OutboxOperationRecord,
): Promise<OutboxOperationRecord> {
  const checked = validateOutboxOperation(rawOp);
  if (!checked.ok) throw new Error(checked.message);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_SYNC_OUTBOX, 'readwrite');
    tx.objectStore(STORE_SYNC_OUTBOX).add(checked.value);
    tx.oncomplete = () => resolve(checked.value);
    tx.onabort = () => reject(tx.error ?? new Error('Duplicate or invalid outbox operation.'));
    tx.onerror = () => {};
  });
}

/**
 * Dormant helper (future CLOUD-01B): lists pending outbox operations for a single notebook
 * in deterministic `localSeq` order via `by_notebook_seq`.
 */
export async function listDormantOutboxOpsForNotebook(
  db: IDBDatabase,
  localNotebookId: string,
): Promise<readonly OutboxOperationRecord[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_SYNC_OUTBOX, 'readonly');
    const idx = tx.objectStore(STORE_SYNC_OUTBOX).index(INDEX_OUTBOX_BY_NOTEBOOK_SEQ);
    const range = IDBKeyRange.bound([localNotebookId, 0], [localNotebookId, Number.MAX_SAFE_INTEGER]);
    const req = idx.getAll(range);
    tx.oncomplete = () => {
      const results: OutboxOperationRecord[] = [];
      for (const item of (req.result as unknown[]) ?? []) {
        const checked = validateOutboxOperation(item);
        if (checked.ok) results.push(checked.value);
      }
      resolve(Object.freeze(results));
    };
    tx.onerror = () => reject(tx.error ?? new Error('Failed to list outbox operations.'));
  });
}

/**
 * Dormant helper (future CLOUD-01B): proves single multi-store transaction atomicity
 * across `notebooks` and `sync_outbox` — if either write fails, BOTH roll back cleanly.
 */
export async function atomicSaveNotebookAndEnqueueOutbox(
  db: IDBDatabase,
  notebook: Notebook,
  rawOp: OutboxOperationRecord,
): Promise<void> {
  if (!valid(notebook)) {
    throw new Error('Cannot atomically commit an invalid notebook record.');
  }
  const checkedOp = validateOutboxOperation(rawOp);
  if (!checkedOp.ok) throw new Error(checkedOp.message);

  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_NOTEBOOKS, STORE_SYNC_OUTBOX], 'readwrite');
    tx.objectStore(STORE_NOTEBOOKS).put(structuredClone(notebook));
    tx.objectStore(STORE_SYNC_OUTBOX).add(checkedOp.value);
    tx.oncomplete = () => resolve();
    tx.onabort = () =>
      reject(tx.error ?? new Error('Atomic notebook + outbox transaction aborted; no data mutated.'));
    tx.onerror = () => {};
  });
}
