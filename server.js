const express = require('express')
const fs = require('fs')
const path = require('path')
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
app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`)
})