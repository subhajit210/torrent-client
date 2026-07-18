const express = require('express')
const fs = require('fs')
const path = require('path')
const { WebSocketServer } = require('ws')
const app = express()
const PORT = 3000

// ─── Startup Cleanup ──────────────────────────────────────────────
// If the server crashes and restarts, wipe out any leftover temp files.
const sessionsTmpDir = path.join(__dirname, 'tmp', 'sessions')
if (fs.existsSync(sessionsTmpDir)) {
  fs.rmSync(sessionsTmpDir, { recursive: true, force: true })
}
fs.mkdirSync(sessionsTmpDir, { recursive: true })

// ─── Global Error Safety Net ──────────────────────────────────────
// WebTorrent has known internal bugs where it accesses null pieces.
// Without this, those crashes kill the entire Node.js process.
// This catches them, logs them, and keeps the server alive.
let lastBugLogTime = 0
process.on('uncaughtException', (err) => {
  // Only suppress known WebTorrent internal crashes
  if (err.message && err.message.includes("Cannot read properties of null (reading '")) {
    const now = Date.now()
    if (now - lastBugLogTime > 5000) { // Only log once every 5 seconds
      console.error('[WebTorrent Bug] Suppressed (repeating):', err.message)
      lastBugLogTime = now
    }
  } else {
    // For any OTHER uncaught error, log it loudly. 
    // In production you'd want to restart the process here.
    console.error('[FATAL] Uncaught exception:', err)
  }
})

// ─── Middleware ───────────────────────────────────────────────────
// express.json() parses incoming JSON bodies → puts the result on req.body
// Without this, req.body would be undefined when someone sends JSON
app.use(express.json())

// Serve static files (HTML, CSS, JS) from the public/ folder
app.use(express.static('public'))

// ─── Routes ──────────────────────────────────────────────────────
// Mount the torrent routes under /api/torrent
// So POST /api/torrent and POST /api/torrent/upload
const torrentRoutes = require('./routes/torrent')
app.use('/api/torrent', torrentRoutes)

// Health & status
app.get('/', (req, res) => {
  res.json({ message: 'Torrent downloader is running' })
})

app.get('/health', (req, res) => {
  res.json({ status: 'ok' })
})

// ─── Start server ────────────────────────────────────────────────
const server = app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`)
})

// ─── WebSocket Server (Phase 6) ──────────────────────────────────
// Attaches to the same HTTP server on port 3000.
// Clients connect to ws://localhost:3000/ws/<sessionId>
// and receive live progress updates every second.
const { getSession } = require('./lib/sessionManager')
const { cleanup } = require('./lib/cleanup')

const wss = new WebSocketServer({ server })

wss.on('connection', (ws, req) => {
  // Extract session ID from the URL path: /ws/abc-123-def
  const urlParts = req.url.split('/')
  const sessionId = urlParts[urlParts.length - 1]

  const session = getSession(sessionId)
  if (!session) {
    ws.send(JSON.stringify({ error: 'Session not found' }))
    ws.close()
    return
  }

  console.log(`[WS] Client connected for session ${sessionId.substring(0, 6)}`)

  // Push progress every second
  const pushInterval = setInterval(() => {
    // Stop if the WebSocket is no longer open
    if (ws.readyState !== ws.OPEN) {
      clearInterval(pushInterval)
      return
    }

    const verifiedBytes = session.verifiedBytes || 0
    const totalBytes = session.totalSize || 0
    const progress = totalBytes > 0 ? parseFloat(((verifiedBytes / totalBytes) * 100).toFixed(1)) : 0

    // Calculate speed and ETA from the live torrent engine
    let speed = 0
    let peers = 0
    let eta = '—'

    if (session.torrent && !session.torrent.destroyed) {
      try {
        speed = session.torrent.downloadSpeed || 0
        peers = session.torrent.numPeers || 0

        if (speed > 0 && totalBytes > verifiedBytes) {
          const remainingBytes = totalBytes - verifiedBytes
          const etaSeconds = Math.round(remainingBytes / speed)
          if (etaSeconds < 60) {
            eta = `${etaSeconds}s`
          } else if (etaSeconds < 3600) {
            eta = `${Math.floor(etaSeconds / 60)}m ${etaSeconds % 60}s`
          } else {
            eta = `${Math.floor(etaSeconds / 3600)}h ${Math.floor((etaSeconds % 3600) / 60)}m`
          }
        }
      } catch (err) {
        // Torrent in transitional state, use defaults
      }
    }

    // Format speed for display
    const speedFormatted = speed >= 1024 * 1024
      ? `${(speed / 1024 / 1024).toFixed(2)} MB/s`
      : `${(speed / 1024).toFixed(0)} KB/s`

    const message = {
      status: session.status,
      progress,
      speed: speedFormatted,
      eta,
      peers,
      verifiedBytes,
      totalBytes
    }

    ws.send(JSON.stringify(message))

    // If download is done or errored, send final message and close
    if (session.status === 'done' || session.status === 'error') {
      clearInterval(pushInterval)
      ws.close()
      console.log(`[WS] Session ${sessionId.substring(0, 6)} ${session.status}. Connection closed.`)
    }
  }, 1000)

  // Clean up when client disconnects
  ws.on('close', () => {
    clearInterval(pushInterval)
    console.log(`[WS] Client disconnected for session ${sessionId.substring(0, 6)}`)
    
    // If the download isn't finished and the user disconnects, abandon the download
    if (session && session.status !== 'done' && session.status !== 'error') {
      console.log(`[WS] User abandoned session ${sessionId.substring(0, 6)} mid-download. Cleaning up...`)
      cleanup(sessionId)
    }
  })

  ws.on('error', (err) => {
    clearInterval(pushInterval)
    console.error(`[WS] Error for session ${sessionId.substring(0, 6)}:`, err.message)
  })
})