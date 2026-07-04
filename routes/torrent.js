const express = require('express')
const router = express.Router()
const multer = require('multer')
const path = require('path')
const fs = require('fs')

// ─── Shared WebTorrent clients ─────────────────────────────
// We use a dynamic import because webtorrent is an ESM module
let client;
let metadataClient; // Separate client just for fetching metadata to avoid race conditions
import('webtorrent').then(module => {
  const WebTorrent = module.default
  client = new WebTorrent()
  metadataClient = new WebTorrent()
}).catch(err => {
  console.error('Failed to load WebTorrent:', err)
})


// ─── Multer config (same as Phase 1) ────────────────────────────
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, path.join(__dirname, '..', 'tmp', 'uploads'))
  },
  filename: (req, file, cb) => {
    cb(null, `${Date.now()}-${file.originalname}`)
  }
})

const upload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    if (path.extname(file.originalname).toLowerCase() === '.torrent') {
      cb(null, true)
    } else {
      cb(new Error('Only .torrent files are allowed'))
    }
  }
})

// ─── Helper: fetch metadata from a torrent source ────────────────
// This is the core of Phase 2. It takes a magnet link OR a .torrent
// file path, connects to the DHT network, waits for metadata, and
// returns the file list. Then it immediately removes the torrent
// so we're not downloading anything yet.
function fetchMetadata(source) {
  return new Promise((resolve, reject) => {
    // Timeout — if the DHT doesn't respond in 30 seconds, give up
    const timeout = setTimeout(() => {
      // Try to remove the torrent if it was added
      try { metadataClient.remove(source) } catch (e) {}
      reject(new Error('Timed out waiting for torrent metadata. The torrent may be dead.'))
    }, 30000)

    metadataClient.add(source, { path: path.join(__dirname, '..', 'tmp', 'sessions', 'metadata-temp') }, (torrent) => {
      // This callback fires when metadata is ready.
      // torrent.files now has the full file list with names and sizes.
      clearTimeout(timeout)

      const metadata = {
        name: torrent.name,
        infoHash: torrent.infoHash,
        totalSize: torrent.length,
        fileCount: torrent.files.length,
        files: torrent.files.map(f => ({
          name: f.name,
          size: f.length,
          path: f.path
        }))
      }

      // Done — remove the torrent immediately. We only wanted metadata.
      // destroyStore: true deletes any temp data it may have started writing.
      metadataClient.remove(torrent.infoHash, { destroyStore: true }, () => {
        resolve(metadata)
      })
    })

    // Listen for errors on the client (e.g. invalid magnet link)
    metadataClient.once('error', (err) => {
      clearTimeout(timeout)
      reject(err)
    })
  })
}

const { validateTorrent } = require('../lib/validateTorrent')
const { createSession, getSession, getActiveCount } = require('../lib/sessionManager')
const { cleanup } = require('../lib/cleanup')

// ─── Route 1: Magnet link ────────────────────────────────────────
router.post('/', async (req, res) => {
  // --- PHASE 10 Preview: Global Session Cap ---
  if (getActiveCount() >= 10) {
    return res.status(429).json({ error: 'Server is busy. Please try again in a few minutes.' })
  }

  const { magnetLink } = req.body

  if (!magnetLink || !magnetLink.startsWith('magnet:?')) {
    return res.status(400).json({ error: 'Invalid or missing magnet link' })
  }

  console.log('Received magnet link:', magnetLink)

  try {
    const metadata = await fetchMetadata(magnetLink)
    console.log('Got metadata:', metadata.name, `(${metadata.fileCount} files, ${(metadata.totalSize / 1024 / 1024).toFixed(1)} MB)`)
    
    // --- PHASE 3: Validation ---
    const validation = validateTorrent(metadata)
    if (!validation.valid) {
      // 413 Payload Too Large is a good status code for size limits, but 400 works too
      return res.status(400).json({ error: validation.reason })
    }

    // --- PHASE 4: Sessions ---
    const sessionId = createSession(metadata, magnetLink)
    res.json({ sessionId, files: metadata.files })
  } catch (err) {
    console.error('Metadata fetch failed:', err.message)
    res.status(500).json({ error: err.message })
  }
})

// ─── Route 2: .torrent file upload ───────────────────────────────
router.post('/upload', upload.single('torrent'), async (req, res) => {
  // --- PHASE 10 Preview: Global Session Cap ---
  if (getActiveCount() >= 10) {
    if (req.file) fs.unlinkSync(req.file.path) // Cleanup uploaded file before rejecting
    return res.status(429).json({ error: 'Server is busy. Please try again in a few minutes.' })
  }

  if (!req.file) {
    return res.status(400).json({ error: 'No .torrent file provided' })
  }

  console.log('Received .torrent file:', req.file.originalname)

  try {
    // Read the .torrent file as a buffer and pass it to WebTorrent
    const torrentBuffer = fs.readFileSync(req.file.path)
    const metadata = await fetchMetadata(torrentBuffer)
    console.log('Got metadata:', metadata.name, `(${metadata.fileCount} files, ${(metadata.totalSize / 1024 / 1024).toFixed(1)} MB)`)

    // Clean up the uploaded .torrent file — we don't need it anymore
    fs.unlinkSync(req.file.path)

    // --- PHASE 4: Sessions ---
    // The source here is the original uploaded filename or infoHash
    const sessionId = createSession(metadata, metadata.infoHash)
    res.json({ sessionId, files: metadata.files })
  } catch (err) {
    console.error('Metadata fetch failed:', err.message)
    res.status(500).json({ error: err.message })
  }
})

// ─── Route 3: Debug endpoint for sessions ────────────────────────
// We will remove this in production, but it lets us look inside
// our in-memory Map to verify the session exists.
router.get('/session/:id', (req, res) => {
  const session = getSession(req.params.id)
  
  if (!session) {
    return res.status(404).json({ error: 'Session not found' })
  }

  res.json(session)
})

// ─── Route 3b: Status endpoint ──────────────────────────────────
// Returns a clean, frontend-friendly view of a session's download progress.
// Unlike /session/:id (which dumps the raw internal object), this returns
// only the data a UI would need to render a progress bar.
router.get('/status/:id', (req, res) => {
  const session = getSession(req.params.id)

  if (!session) {
    return res.status(404).json({ error: 'Session not found' })
  }

  const verifiedBytes = session.verifiedBytes || 0
  const totalBytes = session.totalSize || 0

  const response = {
    id: session.id,
    name: session.name,
    status: session.status,
    progress: totalBytes > 0 ? parseFloat(((verifiedBytes / totalBytes) * 100).toFixed(1)) : 0,
    verifiedBytes,
    totalBytes,
    files: session.files
  }

  // Add live network stats only if the torrent engine is active
  if (session.torrent && !session.torrent.destroyed) {
    try {
      response.speed = parseFloat((session.torrent.downloadSpeed / 1024 / 1024).toFixed(2))
      response.peers = session.torrent.numPeers
    } catch (err) {
      // Torrent might be in a transitional state, skip live stats
      response.speed = 0
      response.peers = 0
    }
  } else {
    response.speed = 0
    response.peers = 0
  }

  res.json(response)
})

// ─── Route 4: Start downloading ──────────────────────────────────
router.post('/start/:id', (req, res) => {
  const session = getSession(req.params.id)
  
  if (!session) {
    return res.status(404).json({ error: 'Session not found' })
  }

  if (session.status !== 'pending') {
    return res.status(400).json({ error: 'Download has already started or finished' })
  }

  session.status = 'downloading'
  
  // Create a unique folder for this session so concurrent downloads don't collide
  const sessionPath = path.join(__dirname, '..', 'tmp', 'sessions', session.id)
  if (!fs.existsSync(sessionPath)) {
    fs.mkdirSync(sessionPath, { recursive: true })
  }

  // --- PHASE 10 Preview: Dead torrent timeout ---
  let deadTorrentTimer = setTimeout(() => {
    console.error(`[${session.id.substring(0,6)}] Torrent timeout - no seeders.`)
    session.status = 'error'
    cleanup(session.id)
  }, 30000)

  // Helper function to wire up a torrent's event listeners.
  // We extract this so we can call it again if we need to restart the torrent.
  function wireUpTorrent(torrent, session, sessionPath) {
    session.torrent = torrent

    // Track verified pieces ourselves so the displayed progress stays monotonic.
    // WebTorrent's internal downloaded/progress values can move around while it
    // re-verifies pieces, which makes the UI look like it is going backwards.
    const verifiedPieces = new Set()
    let verifiedBytes = 0
    let lastReceivedBytes = torrent.received
    let lastProgressTime = Date.now()
    let lastEndgameAssistTime = 0
    let lastVerifiedBytesAtAssist = 0

    // Prime the counter from any pieces that are already known as verified.
    for (let index = 0; index < torrent.pieces.length; index++) {
      if (torrent.bitfield?.get(index) && !verifiedPieces.has(index)) {
        verifiedPieces.add(index)
        verifiedBytes += (index === torrent.pieces.length - 1) ? torrent.lastPieceLength : torrent.pieceLength
      }
    }
    session.verifiedBytes = verifiedBytes

    // --- Stall detection ---
    // Use received bytes, not downloaded/progress, because received is the
    // safer signal that the swarm is still transferring data.
    function forceMissingPiecesToFront() {
      const missingPieces = []
      for (let index = 0; index < torrent.pieces.length; index++) {
        if (!verifiedPieces.has(index)) {
          missingPieces.push(index)
        }
      }

      if (!missingPieces.length) return false

      for (const index of missingPieces) {
        torrent.select(index, index, 1000)
        torrent.critical(index, index)
      }

      torrent.resume()

      console.log(`[${session.id.substring(0,6)}] Endgame assist: prioritized ${missingPieces.length} remaining pieces.`)
      return true
    }

    function recoverEndgame() {
      if (torrent.done || session.status !== 'downloading') return

      torrent.rescanFiles((err) => {
        if (err) {
          console.log(`[${session.id.substring(0,6)}] Endgame rescan failed: ${err.message}`)
          return
        }

        if (torrent.done || session.status !== 'downloading') return
        forceMissingPiecesToFront()
      })
    }

    const stallChecker = setInterval(() => {
      if (torrent.destroyed) {
        clearInterval(stallChecker)
        return
      }
      if (session.status !== 'downloading') {
        clearInterval(stallChecker)
        return
      }
      if (torrent.received > lastReceivedBytes) {
        lastReceivedBytes = torrent.received
        lastProgressTime = Date.now()
        return
      }

      const stalledFor = Date.now() - lastProgressTime
      if (stalledFor > 30000) { // 30 seconds without new bytes
        console.log(`[${session.id.substring(0,6)}] Stall detected (no new bytes for 30s). Keeping torrent alive; peers may still be working on rare pieces.`)
        lastProgressTime = Date.now()
      }

      const progressPercent = verifiedBytes / torrent.length
      const endgameStalled = verifiedBytes === lastVerifiedBytesAtAssist
      const shouldBoostTail = progressPercent >= 0.98 && !torrent.done && (
        Date.now() - lastEndgameAssistTime > 5000 || endgameStalled
      )
      if (shouldBoostTail) {
        lastEndgameAssistTime = Date.now()
        lastVerifiedBytesAtAssist = verifiedBytes
        recoverEndgame()
      }
    }, 10000)

    // Listen for progress (throttled to once every 2 seconds)
    let lastLogTime = 0
    torrent.on('verified', (index) => {
      if (session.status !== 'downloading') return
      if (verifiedPieces.has(index)) return
      verifiedPieces.add(index)
      verifiedBytes += (index === torrent.pieces.length - 1) ? torrent.lastPieceLength : torrent.pieceLength
      session.verifiedBytes = verifiedBytes
      lastProgressTime = Date.now()
    })

    torrent.on('download', () => {
      if (session.status !== 'downloading') return
      // If we got real data, it's not dead. Clear the initial timeout.
      if (deadTorrentTimer && torrent.received > 0) {
        clearTimeout(deadTorrentTimer)
        deadTorrentTimer = null
      }

      const now = Date.now()
      if (now - lastLogTime < 2000) return
      lastLogTime = now

      try {
        const progressPercent = ((verifiedBytes / torrent.length) * 100).toFixed(1)
        const speed = (torrent.downloadSpeed / 1024 / 1024).toFixed(2)
        const downloaded = (verifiedBytes / 1024 / 1024).toFixed(1)
        const total = (torrent.length / 1024 / 1024).toFixed(1)
        console.log(`[${session.id.substring(0,6)}] ${progressPercent}% | ${downloaded}/${total} MB | ${speed} MB/s | Peers: ${torrent.numPeers}`)

        if (!torrent.done && verifiedBytes / torrent.length >= 0.98) {
          if (Date.now() - lastEndgameAssistTime > 3000) {
            lastEndgameAssistTime = Date.now()
            lastVerifiedBytesAtAssist = verifiedBytes
            recoverEndgame()
          }
        }
      } catch (err) {
        // WebTorrent internal bug: silently skip this tick
      }
    })

    torrent.on('idle', () => {
      if (session.status !== 'downloading') return
      if (torrent.done) return
      if (verifiedBytes / torrent.length >= 0.98) {
        lastEndgameAssistTime = Date.now()
        lastVerifiedBytesAtAssist = verifiedBytes
        recoverEndgame()
      }
    })

    // Listen for completion
    torrent.on('done', () => {
      clearInterval(stallChecker)
      if (deadTorrentTimer) clearTimeout(deadTorrentTimer)
      session.status = 'done'
      session.verifiedBytes = session.totalSize // Mark as 100%
      console.log(`[${session.id.substring(0,6)}] ✅ Download complete! Files are saved in tmp/sessions/${session.id}`)
      // Destroy the torrent engine to free memory/network, but keep the
      // session in our Map so the user can still query /status/:id.
      // Files stay on disk for streaming later (Phase 7).
      if (session.torrent && !session.torrent.destroyed) {
        try { session.torrent.destroy() } catch (e) {}
      }
      session.torrent = null
    })

    // Listen for errors
    torrent.on('error', (err) => {
      clearInterval(stallChecker)
      if (deadTorrentTimer) clearTimeout(deadTorrentTimer)
      console.error(`[${session.id.substring(0,6)}] Torrent error:`, err.message)
      session.status = 'error'
      cleanup(session.id)
    })
  }

  // Start the actual download from the internet to the disk
  client.add(session.source, { path: sessionPath }, (torrent) => {
    wireUpTorrent(torrent, session, sessionPath)
  })

  res.json({ success: true, message: 'Download started' })
})

module.exports = router
