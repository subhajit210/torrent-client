const fs = require('fs')
const path = require('path')
const { getSession, deleteSession } = require('./sessionManager')

/**
 * Completely cleans up a session by:
 * 1. Destroying the WebTorrent instance if it's running
 * 2. Optionally deleting the temp folder off the hard drive
 * 3. Removing the session from the in-memory Map
 * 
 * @param {string} sessionId 
 */
async function cleanup(sessionId, options = {}) {
  const { preserveFiles = false } = options
  const session = getSession(sessionId)
  if (!session) return

  console.log(`[${sessionId.substring(0,6)}] Cleaning up resources...`)

  // 1. Properly halt the torrent engine
  if (session.torrent && !session.torrent.destroyed) {
    try {
      // Set status to abandoned so event listeners bail immediately
      session.status = 'abandoned'
      
      // Use client.remove instead of torrent.destroy to ensure it's removed 
      // from the client's internal structures properly.
      if (session.torrent.client) {
        session.torrent.client.remove(session.infoHash, { destroyStore: !preserveFiles }, (err) => {
          if (err) console.error(`[${sessionId.substring(0,6)}] Error removing torrent:`, err.message)
        })
      } else {
        session.torrent.destroy({ destroyStore: !preserveFiles })
      }
    } catch (err) {
      console.error(`[${sessionId.substring(0,6)}] Error halting torrent:`, err.message)
    }
  }

  // 2. Delete the temp folder from disk unless the caller wants to keep files
  if (!preserveFiles) {
    const sessionPath = path.join(__dirname, '..', 'tmp', 'sessions', sessionId)
    if (fs.existsSync(sessionPath)) {
      try {
        await fs.promises.rm(sessionPath, { recursive: true, force: true })
        console.log(`[${sessionId.substring(0,6)}] Temp files deleted.`)
      } catch (err) {
        console.error(`[${sessionId.substring(0,6)}] Error deleting temp files:`, err.message)
      }
    }
  } else {
    console.log(`[${sessionId.substring(0,6)}] Temp files preserved on disk.`)
  }

  // 3. Remove from memory Map
  deleteSession(sessionId)
}

module.exports = { cleanup }
