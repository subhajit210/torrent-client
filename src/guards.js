// Pure input checks and rate limiting. No I/O, so they are easy to unit test.

const MAGNET_RE = /^magnet:\?xt=urn:bt(ih|mh):[a-z0-9]{32,}/i

export function isMagnet(value) {
  return typeof value === 'string' && MAGNET_RE.test(value.trim())
}

export function validateTorrent({ size, files }, { maxSizeBytes, maxFiles }) {
  if (size > maxSizeBytes) {
    return { ok: false, reason: `Torrent is too large (limit ${(maxSizeBytes / 1024 ** 3).toFixed(0)} GB).` }
  }
  if (files.length > maxFiles) {
    return { ok: false, reason: `Torrent has too many files (limit ${maxFiles}).` }
  }
  return { ok: true }
}

// Sliding-window log: remembers when each key last made a request and allows
// at most `limit` of them within any `windowMs` span.
export class RateLimiter {
  constructor(limit, windowMs, now = Date.now) {
    this.limit = limit
    this.windowMs = windowMs
    this.now = now
    this.hits = new Map()
  }

  #recent(key) {
    const cutoff = this.now() - this.windowMs
    const recent = (this.hits.get(key) || []).filter((t) => t > cutoff)
    if (recent.length) this.hits.set(key, recent)
    else this.hits.delete(key)
    return recent
  }

  check(key) {
    const recent = this.#recent(key)
    if (recent.length < this.limit) return { allowed: true, remaining: this.limit - recent.length }
    return { allowed: false, remaining: 0, retryAfterMs: recent[0] + this.windowMs - this.now() }
  }

  hit(key) {
    this.hits.set(key, [...this.#recent(key), this.now()])
  }
}
