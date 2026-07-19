// ─── Database-Backed IP Rate Limiter ─────────────────────────────
// Queries the Download table to check how many successful downloads
// an IP has made in the last 24 hours. This survives server restarts
// unlike the old in-memory Map approach.

const { prisma } = require('./db')

const MAX_DOWNLOADS = parseInt(process.env.RATE_LIMIT_PER_IP || '3', 10)
const WINDOW_HOURS = parseInt(process.env.RATE_LIMIT_WINDOW_HOURS || '24', 10)

/**
 * Checks whether an IP address is allowed to start a new download.
 * Queries the database for completed downloads in the last 24 hours.
 * 
 * @param {string} ip - The client's IP address
 * @returns {Promise<{ allowed: boolean, remaining: number, resetIn: string|null }>}
 */
async function checkRateLimit(ip) {
  const windowStart = new Date(Date.now() - WINDOW_HOURS * 60 * 60 * 1000)

  const recentCount = await prisma.download.count({
    where: {
      ipAddress: ip,
      status: 'completed',
      createdAt: { gte: windowStart }
    }
  })

  if (recentCount >= MAX_DOWNLOADS) {
    // Find the oldest download in the window to calculate reset time
    const oldest = await prisma.download.findFirst({
      where: {
        ipAddress: ip,
        status: 'completed',
        createdAt: { gte: windowStart }
      },
      orderBy: { createdAt: 'asc' }
    })

    let resetIn = 'soon'
    if (oldest) {
      const resetMs = oldest.createdAt.getTime() + (WINDOW_HOURS * 60 * 60 * 1000) - Date.now()
      const resetMin = Math.ceil(resetMs / 60000)
      resetIn = resetMin > 60
        ? `${Math.floor(resetMin / 60)}h ${resetMin % 60}m`
        : `${resetMin}m`
    }

    return { allowed: false, remaining: 0, resetIn }
  }

  return {
    allowed: true,
    remaining: MAX_DOWNLOADS - recentCount,
    resetIn: null
  }
}

/**
 * Records a download outcome in the database.
 * 
 * @param {Object} params
 * @param {string} params.ip - Client IP address
 * @param {string} params.infoHash - Torrent info hash
 * @param {string} params.fileName - Torrent/file name
 * @param {number|bigint} params.totalSizeBytes - Total size in bytes
 * @param {string} params.status - 'completed' | 'rejected' | 'failed' | 'timed_out'
 */
async function recordDownload({ ip, infoHash, fileName, totalSizeBytes, status }) {
  try {
    await prisma.download.create({
      data: {
        ipAddress: ip,
        infoHash: infoHash || 'unknown',
        fileName: fileName || 'unknown',
        totalSizeBytes: BigInt(totalSizeBytes || 0),
        status
      }
    })
  } catch (err) {
    // Database write failures should never crash the app — log and continue
    console.error('[DB] Failed to record download:', err.message)
  }
}

module.exports = { checkRateLimit, recordDownload }
