// Best-effort fixed-window rate limiter for the public tracking routes. Per
// instance memory only: on serverless each warm instance has its own window,
// so this caps bursts from one client rather than enforcing a global quota.
// The real protection is elsewhere: every value sent to Meta is read from the
// database, and each session can produce at most one event per type.

const buckets = new Map<string, { count: number; resetAt: number }>()

export function rateLimit(key: string, limit: number, windowMs: number, now: number = Date.now()): boolean {
  const bucket = buckets.get(key)
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs })
    if (buckets.size > 5000) {
      for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k)
    }
    return true
  }
  bucket.count += 1
  return bucket.count <= limit
}
