const fs = require('fs')
const path = require('path')
const { getAllSessions } = require('./sessionManager')
const { cleanup } = require('./cleanup')

// 30 minutes in milliseconds
const STALE_TIMEOUT_MS = 30 * 60 * 1000 
const GC_INTERVAL_MS = 15 * 60 * 1000 // Run every 15 minutes

let gcTimer = null

function startGarbageCollector() {
  if (gcTimer) return
  console.log('[GC] Garbage Collector started. Sweeping every 15 minutes.')
  
  gcTimer = setInterval(async () => {
    try {
      await runSweep()
    } catch (err) {
      console.error('[GC] Error during garbage collection:', err)
    }
  }, GC_INTERVAL_MS)
}

function stopGarbageCollector() {
  if (gcTimer) clearInterval(gcTimer)
  gcTimer = null
}

async function runSweep() {
  const now = Date.now()
  const sessions = getAllSessions()
  let cleanedCount = 0

  // 1. Sweep active sessions in memory
  for (const [id, session] of sessions) {
    const lastActive = session.lastActive || session.createdAt.getTime()
    
    if (now - lastActive > STALE_TIMEOUT_MS) {
      console.log(`[GC] Session ${id.substring(0,6)} has been inactive for >30 minutes. Evicting.`)
      await cleanup(id)
      cleanedCount++
    }
  }

  // 2. Sweep the filesystem for orphaned folders
  // If a folder exists in tmp/sessions but NOT in our memory map, it's an orphan.
  const sessionsTmpDir = path.join(__dirname, '..', 'tmp', 'sessions')
  if (fs.existsSync(sessionsTmpDir)) {
    const folders = fs.readdirSync(sessionsTmpDir)
    for (const folder of folders) {
      if (!sessions.has(folder)) {
        console.log(`[GC] Found orphaned folder ${folder.substring(0,6)}. Deleting.`)
        const folderPath = path.join(sessionsTmpDir, folder)
        await fs.promises.rm(folderPath, { recursive: true, force: true }).catch(() => {})
        cleanedCount++
      }
    }
  }

  if (cleanedCount > 0) {
    console.log(`[GC] Sweep complete. Cleaned ${cleanedCount} stale/orphaned items.`)
  }
}

module.exports = { startGarbageCollector, stopGarbageCollector }
