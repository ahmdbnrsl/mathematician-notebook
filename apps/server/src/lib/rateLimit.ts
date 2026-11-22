/**
 * Lightweight bounded in-memory sliding-window rate limiter for security-sensitive
 * sharing endpoints (invitation creation & invitation acceptance).
 *
 * Uses caller-supplied `now` so tests remain deterministic without wall-clock sleeps.
 *
 * Operational limitation (SEC-005):
 * This limiter is strictly process-local (in-memory) and cannot enforce a shared
 * global quota across independently scaled server instances or serverless replicas.
 * Distributed quota enforcement (e.g. Redis or database-backed buckets) requires
 * separate architecture approval before multi-instance production scaling.
 */

export const INVITATION_CREATE_RATE_LIMIT = Object.freeze({
  bucket: 'invitation_create',
  maxRequests: 20,
  windowMs: 10 * 60 * 1000, // 10 minutes
});

export const INVITATION_ACCEPT_RATE_LIMIT = Object.freeze({
  bucket: 'invitation_accept',
  maxRequests: 15,
  windowMs: 10 * 60 * 1000, // 10 minutes
});

export const SYNC_BOOTSTRAP_RATE_LIMIT = Object.freeze({
  bucket: 'sync_bootstrap',
  maxRequests: 30,
  windowMs: 10 * 60 * 1000, // 10 minutes
});

export const SYNC_OPS_PUSH_RATE_LIMIT = Object.freeze({
  bucket: 'sync_ops_push',
  maxRequests: 120,
  windowMs: 60 * 1000, // 1 minute
});

export type RateLimitDecision =
  | Readonly<{ allowed: true; remaining: number }>
  | Readonly<{ allowed: false; retryAfterSeconds: number }>;

interface BucketEntry {
  readonly timestamps: number[];
  readonly windowMs: number;
}

export const MAX_TRACKED_RATE_LIMIT_KEYS = 2_000;
const buckets = new Map<string, BucketEntry>();

export function consumeRateLimit(
  policy: {
    readonly bucket: string;
    readonly maxRequests: number;
    readonly windowMs: number;
  },
  subjectKey: string,
  now: Date = new Date(),
): RateLimitDecision {
  const nowMs = now.getTime();
  const cutoff = nowMs - policy.windowMs;
  const fullKey = `${policy.bucket}:${subjectKey}`;

  if (buckets.size >= MAX_TRACKED_RATE_LIMIT_KEYS && !buckets.has(fullKey)) {
    for (const [k, entry] of buckets.entries()) {
      const entryCutoff = nowMs - entry.windowMs;
      const fresh = entry.timestamps.filter((t) => t > entryCutoff);
      if (fresh.length === 0) buckets.delete(k);
      else buckets.set(k, { timestamps: fresh, windowMs: entry.windowMs });
    }
    if (buckets.size >= MAX_TRACKED_RATE_LIMIT_KEYS) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey !== undefined) buckets.delete(oldestKey);
    }
  }

  const existing = buckets.get(fullKey)?.timestamps ?? [];
  const active = existing.filter((t) => t > cutoff);

  if (active.length >= policy.maxRequests) {
    buckets.set(fullKey, { timestamps: active, windowMs: policy.windowMs });
    const oldest = active[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + policy.windowMs - nowMs) / 1000));
    return Object.freeze({ allowed: false, retryAfterSeconds });
  }

  active.push(nowMs);
  buckets.set(fullKey, { timestamps: active, windowMs: policy.windowMs });
  return Object.freeze({
    allowed: true,
    remaining: Math.max(0, policy.maxRequests - active.length),
  });
}

/** Exposes current tracked key count for bounded-memory regression testing. */
export function getTrackedRateLimitKeyCountForTesting(): number {
  return buckets.size;
}

/** Clears rate-limit buckets between isolated test runs. */
export function resetRateLimiterForTesting(): void {
  buckets.clear();
}
