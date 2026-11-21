/**
 * Lightweight bounded in-memory sliding-window rate limiter for security-sensitive
 * sharing endpoints (invitation creation & invitation acceptance).
 *
 * Uses caller-supplied `now` so tests remain deterministic without wall-clock sleeps.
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

export type RateLimitDecision =
  | Readonly<{ allowed: true; remaining: number }>
  | Readonly<{ allowed: false; retryAfterSeconds: number }>;

const MAX_TRACKED_KEYS = 2_000;
const buckets = new Map<string, number[]>();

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

  if (buckets.size >= MAX_TRACKED_KEYS && !buckets.has(fullKey)) {
    for (const [k, stamps] of buckets.entries()) {
      const fresh = stamps.filter((t) => t > cutoff);
      if (fresh.length === 0) buckets.delete(k);
      else buckets.set(k, fresh);
    }
    if (buckets.size >= MAX_TRACKED_KEYS) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey !== undefined) buckets.delete(oldestKey);
    }
  }

  const existing = buckets.get(fullKey) ?? [];
  const active = existing.filter((t) => t > cutoff);

  if (active.length >= policy.maxRequests) {
    buckets.set(fullKey, active);
    const oldest = active[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + policy.windowMs - nowMs) / 1000));
    return Object.freeze({ allowed: false, retryAfterSeconds });
  }

  active.push(nowMs);
  buckets.set(fullKey, active);
  return Object.freeze({
    allowed: true,
    remaining: Math.max(0, policy.maxRequests - active.length),
  });
}

/** Clears rate-limit buckets between isolated test runs. */
export function resetRateLimiterForTesting(): void {
  buckets.clear();
}
