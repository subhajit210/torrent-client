require('dotenv').config()
const express = require('express')
const fs = require('fs')
const path = require('path')
const helmet = require('helmet')
const cors = require('cors')
const { WebSocketServer } = require('ws')

const app = express()
const PORT = process.env.PORT || 3000

// ─── Startup Cleanup ──────────────────────────────────────────────
// If the server crashes and restarts, wipe out any leftover temp files.
const sessionsTmpDir = path.join(__dirname, 'tmp', 'sessions')
if (fs.existsSync(sessionsTmpDir)) {
  fs.rmSync(sessionsTmpDir, { recursive: true, force: true })
}
fs.mkdirSync(sessionsTmpDir, { recursive: true })

const { startGarbageCollector } = require('./lib/garbageCollector')
startGarbageCollector()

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

// ─── Security Middleware ─────────────────────────────────────────
// Trust proxy: required when deployed behind a reverse proxy (Railway, Render, Nginx).
// Without this, req.ip returns the proxy's IP instead of the user's real IP,
// which completely breaks rate limiting.
app.set('trust proxy', 1)

// Helmet: sets 15+ security HTTP headers automatically.
// CSP, X-Frame-Options, X-Content-Type-Options, HSTS, etc.
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "https://image.tmdb.org", "data:"],
      connectSrc: ["'self'", "ws:", "wss:"],
    }
  }
}))

// CORS: controls which domains can call your API.
// In development: allow all origins. In production: restrict to your frontend domain.
app.use(cors({
  origin: process.env.CORS_ORIGIN || '*',
  methods: ['GET', 'POST']
}))

// ─── Body Parsing ────────────────────────────────────────────────
// express.json() parses incoming JSON bodies → puts the result on req.body
// Limit to 1MB to prevent oversized payloads from crashing the server.

app.use(express.json({ limit: '1mb' }))

// Serve static files (HTML, CSS, JS) from the public/ folder
app.use(express.static('public'))

// ─── Routes ──────────────────────────────────────────────────────
// Mount the torrent routes under /api/torrent
// So POST /api/torrent and POST /api/torrent/upload
const { router: torrentRouter, resumeDownload } = require('./routes/torrent')
app.use('/api/torrent', torrentRouter)

// Mount the TMDB metadata route under /api/metadata
const metadataRoutes = require('./routes/metadata')
app.use('/api/metadata', metadataRoutes)

// Health & status
app.get('/health', (req, res) => {
  res.json({ status: 'ok' })
})

// ─── Start server ────────────────────────────────────────────────
const server = app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`)
  recoverActiveSessions()
})

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n[ERROR] Port ${PORT} is already in use.`)
    console.error(`[ERROR] Another instance of the server (or another app) is running on this port.`)
    console.error(`[ERROR] Kill it with: Get-Process -Id (Get-NetTCPConnection -LocalPort ${PORT}).OwningProcess | Stop-Process -Force`)
    process.exit(1)
  } else {
    throw err
  }
})

const { prisma, sessions } = require('./lib/sessionManager')

async function recoverActiveSessions() {
  try {
    const activeSessions = await prisma.activeSession.findMany({
      where: { status: 'downloading' }
    })
    
    if (activeSessions.length > 0) {
      console.log(`[Boot] Found ${activeSessions.length} interrupted downloads. Resuming them now...`)
      
      for (const dbSession of activeSessions) {
        const source = dbSession.magnetLink || dbSession.torrentFile
        
        const sessionObj = {
          id: dbSession.id,
          status: 'pending', // Will be set to 'downloading' by resumeDownload
          source: source,
          ip: dbSession.ipAddress,
          infoHash: dbSession.infoHash,
          name: dbSession.name,
          files: dbSession.files,
          totalSize: Number(dbSession.totalSizeBytes),
          createdAt: dbSession.createdAt,
          lastActive: Date.now(),
          torrent: null,
          verifiedBytes: 0
        }
        
        sessions.set(dbSession.id, sessionObj)
        resumeDownload(sessionObj)
      }
    }
  } catch (err) {
    console.error('[Boot] Failed to recover active sessions:', err)
  }
}

// ─── WebSocket Server (Phase 6) ──────────────────────────────────
// Attaches to the same HTTP server on port 3000.
// Clients connect to ws://localhost:3000/ws/<sessionId>
// and receive live progress updates every second.
const { getSession, getAllSessions, updateLastActive } = require('./lib/sessionManager')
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

  updateLastActive(sessionId)
  console.log(`[WS] Client connected for session ${sessionId.substring(0, 6)}`)

  function sendProgress() {
    // Stop if the WebSocket is no longer open
    if (ws.readyState !== ws.OPEN) {
      if (pushInterval) clearInterval(pushInterval)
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

    // If download is done, errored, or abandoned, send final message and close
    if (session.status === 'done' || session.status === 'error' || session.status === 'abandoned') {
      if (pushInterval) clearInterval(pushInterval)
      ws.close()
      console.log(`[WS] Session ${sessionId.substring(0, 6)} ${session.status}. Connection closed.`)
    }
  }

  // Declare interval before first use so sendProgress() can reference it
  let pushInterval = null

  // Send initial state immediately, then every second
  sendProgress()
  if (ws.readyState === ws.OPEN && session.status !== 'done' && session.status !== 'error' && session.status !== 'abandoned') {
    pushInterval = setInterval(sendProgress, 1000)
  }

  // Clean up when client disconnects
  ws.on('close', () => {
    clearInterval(pushInterval)
    if (session.status === 'downloading' || session.status === 'pending') {
      console.log(`[WS] Client disconnected for session ${sessionId.substring(0, 6)}. Download continues in background.`)
    }
  })

  ws.on('error', (err) => {
    clearInterval(pushInterval)
    console.error(`[WS] Error for session ${sessionId.substring(0, 6)}:`, err.message)
  })
})

// ─── Graceful Shutdown ───────────────────────────────────────────
// When deploying to Railway/Render/etc., the platform sends SIGTERM
// before killing the process. We need to clean up properly.
function gracefulShutdown(signal) {
  console.log(`\n[Server] ${signal} received. Shutting down gracefully...`)

  // 1. Stop accepting new HTTP connections
  server.close(() => {
    console.log('[Server] HTTP server closed.')
  })

  // 2. Close all WebSocket connections cleanly
  for (const client of wss.clients) {
    client.send(JSON.stringify({ status: 'shutdown', message: 'Server is shutting down' }))
    client.close()
  }
  console.log(`[Server] Closed ${wss.clients.size} WebSocket connections.`)

  // 3. Clean up all active sessions (stop downloads, delete temp files)
  const sessions = getAllSessions()
  let cleanedCount = 0
  for (const [id, session] of sessions) {
    if (session.status === 'downloading') {
      cleanup(id, { preserveFiles: true })
      cleanedCount++
    }
  }
  if (cleanedCount > 0) {
    console.log(`[Server] Cleaned up ${cleanedCount} active downloads.`)
  }

  // 4. Give cleanup a moment to finish, then exit
  setTimeout(() => {
    console.log('[Server] Goodbye.')
    process.exit(0)
  }, 2000)
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'))
process.on('SIGINT', () => gracefulShutdown('SIGINT'))