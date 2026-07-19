// ─── In-Memory IP Rate Limiter ───────────────────────────────────
// Tracks download requests per IP address within a rolling time window.
// Uses a Map<string, number[]> where keys are IPs and values are
// arrays of timestamps (ms) when downloads were initiated.
//
// This is an in-memory implementation — it resets when the server restarts.
// For production with multiple server instances, you'd use Redis instead.

const MAX_DOWNLOADS = parseInt(process.env.RATE_LIMIT_PER_IP || '3', 10)
const WINDOW_MS = parseInt(process.env.RATE_LIMIT_WINDOW_HOURS || '24', 10) * 60 * 60 * 1000

const ipRecords = new Map()

/**
 * Checks whether an IP address is allowed to start a new download.
 * Automatically prunes expired timestamps from the window.
 * 
 * @param {string} ip - The client's IP address
 * @returns {{ allowed: boolean, remaining: number, resetIn: string }}
 */
function checkRateLimit(ip) {
  const now = Date.now()
  const windowStart = now - WINDOW_MS

  // Get existing timestamps for this IP, or empty array
  let timestamps = ipRecords.get(ip) || []

  // Prune timestamps outside the current window
  timestamps = timestamps.filter(t => t > windowStart)
  ipRecords.set(ip, timestamps)

  if (timestamps.length >= MAX_DOWNLOADS) {
    // Calculate when the oldest timestamp in the window expires
    const oldestInWindow = timestamps[0]
    const resetMs = oldestInWindow + WINDOW_MS - now
    const resetMin = Math.ceil(resetMs / 60000)
    const resetIn = resetMin > 60
      ? `${Math.floor(resetMin / 60)}h ${resetMin % 60}m`
      : `${resetMin}m`

    return {
      allowed: false,
      remaining: 0,
      resetIn
    }
  }

  return {
    allowed: true,
    remaining: MAX_DOWNLOADS - timestamps.length,
    resetIn: null
  }
}

/**
 * Records a download for an IP address.
 * Call this AFTER a successful session creation, not before.
 * 
 * @param {string} ip 
 */
function recordDownload(ip) {
  const timestamps = ipRecords.get(ip) || []
  timestamps.push(Date.now())
  ipRecords.set(ip, timestamps)
}

module.exports = { checkRateLimit, recordDownload }
