const { v4: uuidv4 } = require('uuid')
const { prisma } = require('./db')

// A Map is better than a plain {} object for this because it's built
// specifically for storing arbitrary key-value pairs where keys are frequently
// added and removed, and it keeps things in insertion order.
const sessions = new Map()

/**
 * Creates a new session in memory and syncs to DB.
 * 
 * @param {Object} metadata - The validated torrent metadata
 * @param {string|Buffer} source - The original magnet link or path to .torrent file
 * @param {string} ip - The client's IP address (for rate limiting records)
 * @returns {string} The newly generated session ID
 */
function createSession(metadata, source, ip) {
  const sessionId = uuidv4()

  const sessionObj = {
    id: sessionId,
    status: 'pending',        // pending → downloading → done → error
    source: source,           // We keep the magnet link so we can start downloading it later
    ip: ip || 'unknown',      // Client IP for database records
    infoHash: metadata.infoHash,
    name: metadata.name,
    files: metadata.files,
    totalSize: metadata.totalSize,
    createdAt: new Date(),
    lastActive: Date.now(),
    torrent: null             // This will hold the live WebTorrent object in Phase 5
  }

  sessions.set(sessionId, sessionObj)

  // Sync to database in the background
  let magnetLink = null
  let torrentFile = null
  if (Buffer.isBuffer(source)) {
    torrentFile = source
  } else {
    magnetLink = source
  }

  prisma.activeSession.create({
    data: {
      id: sessionId,
      status: 'pending',
      magnetLink,
      torrentFile,
      ipAddress: sessionObj.ip,
      infoHash: metadata.infoHash,
      name: metadata.name,
      files: metadata.files,
      totalSizeBytes: BigInt(metadata.totalSize)
    }
  }).catch(err => console.error('[DB] Failed to save active session:', err.message))

  return sessionId
}

/**
 * Gets a session by ID.
 * 
 * @param {string} id 
 * @returns {Object|undefined}
 */
function getSession(id) {
  return sessions.get(id)
}

/**
 * Updates the last active timestamp for a session.
 * 
 * @param {string} id 
 */
function updateLastActive(id) {
  const session = sessions.get(id)
  if (session) {
    session.lastActive = Date.now()
    prisma.activeSession.update({
      where: { id },
      data: { lastActive: new Date() }
    }).catch(() => {})
  }
}

/**
 * Updates the status for a session.
 * 
 * @param {string} id 
 * @param {string} newStatus 
 */
function updateSessionStatus(id, newStatus) {
  const session = sessions.get(id)
  if (session) {
    session.status = newStatus
    prisma.activeSession.update({
      where: { id },
      data: { status: newStatus }
    }).catch(() => {})
  }
}

/**
 * Deletes a session by ID. (We'll use this in cleanup later)
 * 
 * @param {string} id 
 */
function deleteSession(id) {
  sessions.delete(id)
  prisma.activeSession.delete({
    where: { id }
  }).catch(() => {})
}

/**
 * Gets the number of currently active downloads.
 * 
 * @returns {number}
 */
function getActiveCount() {
  let count = 0
  for (const session of sessions.values()) {
    if (session.status === 'downloading') {
      count++
    }
  }
  return count
}

/**
 * Returns the number of sessions currently downloading OR pending for a specific IP.
 * 
 * @param {string} ip
 * @returns {number}
 */
function getDownloadingCountForIP(ip) {
  let count = 0
  for (const session of sessions.values()) {
    if (session.ip === ip && (session.status === 'downloading' || session.status === 'pending')) {
      count++
    }
  }
  return count
}

/**
 * Returns the entire sessions Map (for iteration during shutdown).
 * 
 * @returns {Map}
 */
function getAllSessions() {
  return sessions
}

module.exports = {
  createSession,
  getSession,
  updateLastActive,
  updateSessionStatus,
  deleteSession,
  getActiveCount,
  getDownloadingCountForIP,
  getAllSessions,
  prisma,
  sessions
}
