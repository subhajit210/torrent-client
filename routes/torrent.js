const express = require('express')
const router = express.Router()
const multer = require('multer')
const path = require('path')
const fs = require('fs')
const { ZipArchive } = require('archiver')

// ─── Shared WebTorrent clients ─────────────────────────────
// We use a dynamic import because webtorrent is an ESM module
let client;
let metadataClient; // Separate client just for fetching metadata to avoid race conditions

const ANNOUNCE_LIST = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://tracker.dler.org:6969/announce',
  'udp://open.tracker.cl:1337/announce',
  'udp://9.rarbg.com:2810/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.theoks.net:6969/announce'
]

let clientPromise = import('webtorrent').then(module => {
  const WebTorrent = module.default
  client = new WebTorrent({ maxConns: 200 })
  metadataClient = new WebTorrent({ maxConns: 200 })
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
async function fetchMetadata(source) {
  if (!metadataClient) await clientPromise;
  return new Promise((resolve, reject) => {
    let settled = false

    // Named error handler so we can remove it later to prevent listener leaks
    const onError = (err) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      reject(err)
    }

    // Timeout — if the DHT doesn't respond in 30 seconds, give up
    const timeout = setTimeout(() => {
      if (settled) return
      settled = true
      metadataClient.removeListener('error', onError)
      try { metadataClient.remove(source) } catch (e) {}
      reject(new Error('Timed out waiting for torrent metadata. The torrent may be dead.'))
    }, 30000)

    metadataClient.add(source, { 
      path: path.join(__dirname, '..', 'tmp', 'sessions', 'metadata-temp'),
      announce: ANNOUNCE_LIST
    }, (torrent) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      metadataClient.removeListener('error', onError)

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
    metadataClient.once('error', onError)
  })
}

const { validateTorrent } = require('../lib/validateTorrent')
const { createSession, getSession, updateLastActive, updateSessionStatus, getActiveCount, getDownloadingCountForIP, getAllSessions } = require('../lib/sessionManager')
const { cleanup } = require('../lib/cleanup')
const { checkRateLimit, recordDownload } = require('../lib/rateLimiter')
const { fetchTmdb } = require('../lib/tmdb')

const MAX_SESSIONS = parseInt(process.env.MAX_CONCURRENT_SESSIONS || '10', 10)
const MAX_CONCURRENT_PER_IP = parseInt(process.env.MAX_CONCURRENT_PER_IP || '1', 10)
const DEAD_TORRENT_TIMEOUT_MS = parseInt(process.env.DEAD_TORRENT_TIMEOUT_SECONDS || '60', 10) * 1000

// ─── Input Validation Helpers ────────────────────────────────────
// Prevents path traversal attacks via crafted session IDs.
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function isValidUUID(id) {
  return typeof id === 'string' && UUID_REGEX.test(id)
}

function isValidMagnetLink(link) {
  if (typeof link !== 'string') return false
  if (link.length > 2000) return false
  if (!link.startsWith('magnet:?')) return false
  if (!link.includes('xt=urn:btih:')) return false
  return true
}

async function cleanupStrandedPendingSessions(ip) {
  for (const [id, session] of getAllSessions()) {
    if (session.ip === ip && session.status === 'pending') {
      console.log(`[API] Cleaning up stranded pending session ${id.substring(0,6)} for IP ${ip}`)
      await cleanup(id)
    }
  }
}

// ─── Route 1: Magnet link ────────────────────────────────────────
router.post('/', async (req, res) => {
  // --- Abuse Protection ---
  if (getActiveCount() >= MAX_SESSIONS) {
    return res.status(429).json({ error: 'Server is busy. Please try again in a few minutes.' })
  }

  // Clear any abandoned "preview" sessions for this IP before counting limits
  await cleanupStrandedPendingSessions(req.ip)

  if (getDownloadingCountForIP(req.ip) >= MAX_CONCURRENT_PER_IP) {
    return res.status(429).json({ error: 'You already have an active download running. Please wait for it to finish before starting another.' })
  }

  const rateCheck = await checkRateLimit(req.ip)
  if (!rateCheck.allowed) {
    return res.status(429).json({
      error: `You've reached the limit of downloads in 24 hours. Try again in ${rateCheck.resetIn}.`
    })
  }

  const { magnetLink } = req.body

  if (!isValidMagnetLink(magnetLink)) {
    return res.status(400).json({ error: 'Invalid or missing magnet link' })
  }

  console.log('Received magnet link:', magnetLink)

  try {
    // Wait for the DHT network to resolve metadata before showing preview
    const metadata = await fetchMetadata(magnetLink)
    console.log('Got metadata:', metadata.name, `(${metadata.fileCount} files, ${(metadata.totalSize / 1024 / 1024).toFixed(1)} MB)`)
    
    // --- PHASE 3: Validation ---
    const validation = validateTorrent(metadata)
    if (!validation.valid) {
      recordDownload({ ip: req.ip, infoHash: metadata.infoHash, fileName: metadata.name, totalSizeBytes: metadata.totalSize, status: 'rejected' })
      return res.status(400).json({ error: validation.reason })
    }

    // --- PHASE 4: Sessions ---
    const sessionId = createSession(metadata, magnetLink, req.ip)
    
    // Fetch TMDB using the parsed name
    const tmdb = await fetchTmdb(metadata.name)
    
    res.json({
      sessionId,
      name: metadata.name,
      totalSize: metadata.totalSize,
      files: metadata.files,
      remaining: rateCheck.remaining - 1,
      tmdb
    })
  } catch (err) {
    console.error('Metadata fetch failed:', err.message)
    res.status(500).json({ error: err.message })
  }
})

// ─── Route 2: .torrent file upload ───────────────────────────────
router.post('/upload', upload.single('torrent'), async (req, res) => {
  // --- Abuse Protection ---
  if (getActiveCount() >= MAX_SESSIONS) {
    if (req.file) fs.unlinkSync(req.file.path)
    return res.status(429).json({ error: 'Server is busy. Please try again in a few minutes.' })
  }

  // Clear any abandoned "preview" sessions for this IP before counting limits
  await cleanupStrandedPendingSessions(req.ip)

  if (getDownloadingCountForIP(req.ip) >= MAX_CONCURRENT_PER_IP) {
    if (req.file) fs.unlinkSync(req.file.path)
    return res.status(429).json({ error: 'You already have an active download running. Please wait for it to finish before starting another.' })
  }

  const rateCheck = await checkRateLimit(req.ip)
  if (!rateCheck.allowed) {
    if (req.file) fs.unlinkSync(req.file.path)
    return res.status(429).json({
      error: `You've reached the limit of downloads in 24 hours. Try again in ${rateCheck.resetIn}.`
    })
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

    const validation = validateTorrent(metadata)
    if (!validation.valid) {
      recordDownload({ ip: req.ip, infoHash: metadata.infoHash, fileName: metadata.name, totalSizeBytes: metadata.totalSize, status: 'rejected' })
      return res.status(400).json({ error: validation.reason })
    }

    // --- PHASE 4: Sessions ---
    // Pass the full torrentBuffer as the source so WebTorrent uses the embedded trackers!
    const sessionId = createSession(metadata, torrentBuffer, req.ip)
    const tmdb = await fetchTmdb(metadata.name)
    res.json({
      sessionId,
      name: metadata.name,
      totalSize: metadata.totalSize,
      files: metadata.files,
      remaining: rateCheck.remaining - 1,
      tmdb
    })
  } catch (err) {
    console.error('Metadata fetch failed:', err.message)
    res.status(500).json({ error: err.message })
  }
})

// ─── Route 3: Debug endpoint for sessions ────────────────────────
// We will remove this in production, but it lets us look inside
// our in-memory Map to verify the session exists.
router.get('/session/:id', (req, res) => {
  if (!isValidUUID(req.params.id)) {
    return res.status(400).json({ error: 'Invalid session ID' })
  }

  const session = getSession(req.params.id)
  
  if (!session) {
    return res.status(404).json({ error: 'Session not found' })
  }

  res.json(session)
})

// ─── Route 3a: Cancel Download ────────────────────────────────────
// Explictly destroys a torrent and frees resources, triggered by 
// the user clicking "Cancel" in the UI.
router.post('/cancel/:id', async (req, res) => {
  if (!isValidUUID(req.params.id)) {
    return res.status(400).json({ error: 'Invalid session ID' })
  }

  const session = getSession(req.params.id)
  if (!session) {
    return res.status(404).json({ error: 'Session not found' })
  }

  console.log(`[API] User explicitly cancelled session ${req.params.id.substring(0, 6)}`)
  
  if (session.status === 'downloading') {
    recordDownload({ ip: session.ip, infoHash: session.infoHash, fileName: session.name, totalSizeBytes: session.totalSize, status: 'rejected' })
  }
  
  updateSessionStatus(session.id, 'error')
  await cleanup(session.id)
  
  res.json({ success: true, message: 'Download cancelled and cleaned up.' })
})

// ─── Route 3b: Status endpoint ──────────────────────────────────
// Returns a clean, frontend-friendly view of a session's download progress.
// Unlike /session/:id (which dumps the raw internal object), this returns
// only the data a UI would need to render a progress bar.
router.get('/status/:id', (req, res) => {
  if (!isValidUUID(req.params.id)) {
    return res.status(400).json({ error: 'Invalid session ID' })
  }

  const session = getSession(req.params.id)

  if (!session) {
    return res.status(404).json({ error: 'Session not found' })
  }

  updateLastActive(session.id)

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

// ─── Shared function to start/resume downloading ─────────────────


async function resumeDownload(session) {
  if (!client) await clientPromise;
  
  // --- Disk space check ---
  // Reject the download if there isn't enough room on the disk
  const tmpDir = path.join(__dirname, '..', 'tmp')
  try {
    const stats = fs.statfsSync(tmpDir)
    const availableBytes = stats.bavail * stats.bsize
    const requiredBytes = session.totalSize + (500 * 1024 * 1024) // file size + 500MB safety buffer
    if (availableBytes < requiredBytes) {
      console.error(`[${session.id.substring(0,6)}] Not enough disk space. Available: ${(availableBytes / 1024 / 1024 / 1024).toFixed(1)}GB, Required: ${(requiredBytes / 1024 / 1024 / 1024).toFixed(1)}GB`)
      updateSessionStatus(session.id, 'error')
      session.errorMessage = 'Server is low on disk space. Please try again later.'
      return
    }
  } catch (err) {
    // statfsSync may not be available on all platforms, proceed anyway
    console.warn(`[${session.id.substring(0,6)}] Could not check disk space:`, err.message)
  }

  updateSessionStatus(session.id, 'downloading')
  
  // Create a unique folder for this session so concurrent downloads don't collide
  const sessionPath = path.join(__dirname, '..', 'tmp', 'sessions', session.id)
  if (!fs.existsSync(sessionPath)) {
    fs.mkdirSync(sessionPath, { recursive: true })
  }

  // --- Dead torrent timeout ---
  let deadTorrentTimer = setTimeout(() => {
    console.error(`[${session.id.substring(0,6)}] Torrent timeout - no seeders.`)
    updateSessionStatus(session.id, 'error')
    recordDownload({ ip: session.ip, infoHash: session.infoHash, fileName: session.name, totalSizeBytes: session.totalSize, status: 'timed_out' })
    cleanup(session.id)
  }, DEAD_TORRENT_TIMEOUT_MS)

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
    let lastVerifiedProgressTime = Date.now()
    let lastEndgameAssistTime = 0
    let lastVerifiedBytesAtAssist = 0
    let lastSoftRestartTime = 0
    let lastSwarmCheckTime = 0
    let softRestartCount = 0

    // Prime the counter from any pieces that are already known as verified.
    for (let index = 0; index < torrent.pieces.length; index++) {
      if (torrent.bitfield?.get(index) && !verifiedPieces.has(index)) {
        verifiedPieces.add(index)
        verifiedBytes += (index === torrent.pieces.length - 1) ? torrent.lastPieceLength : torrent.pieceLength
      }
    }
    session.verifiedBytes = verifiedBytes

    // --- Stall detection & recovery ---
    // Three strategies based on download progress:
    // 1. softRestart (< 90%): pause/resume to find new peers. Safe, no critical().
    // 2. endgameAssist (>= 90%): mark remaining pieces as critical. Aggressive but
    //    safe when only a small number of pieces remain.
    // 3. checkSwarmHealth (diagnostic): logs whether missing pieces exist in swarm.

    function checkSwarmHealth() {
      const missingPieces = []
      for (let i = 0; i < torrent.pieces.length; i++) {
        if (!verifiedPieces.has(i)) missingPieces.push(i)
      }
      if (!missingPieces.length) return

      let availableCount = 0
      for (const idx of missingPieces) {
        for (const wire of torrent.wires) {
          if (wire.peerPieces && wire.peerPieces.get(idx)) {
            availableCount++
            break
          }
        }
      }

      console.log(`[${session.id.substring(0,6)}] Swarm Health: ${availableCount}/${missingPieces.length} missing pieces available from ${torrent.numPeers} peers`)
      if (availableCount < missingPieces.length) {
        console.log(`[${session.id.substring(0,6)}] ⚠️ ${missingPieces.length - availableCount} pieces NOT available in swarm. Torrent may be incomplete.`)
      }
    }

    function softRestart(reason) {
      if (torrent.done || session.status !== 'downloading') return
      softRestartCount++
      console.log(`[${session.id.substring(0,6)}] Soft Restart #${softRestartCount}: ${reason}`)

      torrent.pause()
      setTimeout(() => {
        if (!torrent.destroyed && session.status === 'downloading') {
          torrent.resume()
        }
      }, 2000)
    }

    function endgameAssist() {
      if (torrent.done || session.status !== 'downloading') return

      const now = Date.now()
      if (now - lastEndgameAssistTime < 15000) return
      lastEndgameAssistTime = now

      const missingPieces = []
      for (let i = 0; i < torrent.pieces.length; i++) {
        if (!verifiedPieces.has(i)) missingPieces.push(i)
      }
      if (!missingPieces.length) return

      console.log(`[${session.id.substring(0,6)}] Endgame Assist: prioritizing ${missingPieces.length} remaining pieces`)

      torrent.rescanFiles((err) => {
        if (err || torrent.done || session.status !== 'downloading') return
        for (const idx of missingPieces) {
          torrent.select(idx, idx, 1000)
          torrent.critical(idx, idx)
        }
        torrent.resume()
      })
    }

    const stallChecker = setInterval(() => {
      if (torrent.destroyed || session.status !== 'downloading') {
        clearInterval(stallChecker)
        return
      }

      // Check if we are stuck at 100% without firing done
      if (verifiedPieces.size >= torrent.pieces.length && !torrent.done) {
        finalizeTorrent()
        return
      }

      // Track raw byte receipt — but do NOT return early.
      // Returning here was the original bug: it bypassed all recovery logic
      // even when verified progress was completely stuck.
      if (torrent.received > lastReceivedBytes) {
        lastReceivedBytes = torrent.received
        lastProgressTime = Date.now()
      }

      const progressPercent = verifiedBytes / torrent.length
      const verifiedStalledFor = Date.now() - lastVerifiedProgressTime
      const rawStalledFor = Date.now() - lastProgressTime

      // Log when raw bytes stop arriving
      if (rawStalledFor > 30000) {
        console.log(`[${session.id.substring(0,6)}] No new bytes for ${(rawStalledFor / 1000).toFixed(0)}s`)
        lastProgressTime = Date.now()
      }

      // Strategy 1: Mid-download soft restart (below 90%)
      // Pause/resume to drop choking peers and discover new ones via DHT.
      if (progressPercent < 0.90 && verifiedStalledFor > 60000 && (Date.now() - lastSoftRestartTime > 60000)) {
        lastSoftRestartTime = Date.now()
        softRestart(`verified progress stalled for ${(verifiedStalledFor / 1000).toFixed(0)}s at ${(progressPercent * 100).toFixed(1)}%`)
      }

      // Strategy 2: Endgame assist (90% and above)
      // Mark remaining pieces as critical so peers prioritize them.
      if (progressPercent >= 0.90 && !torrent.done && verifiedStalledFor > 30000) {
        lastVerifiedBytesAtAssist = verifiedBytes
        endgameAssist()
      }

      // Strategy 3: Diagnostic — if stuck for 2+ minutes at any percentage
      if (verifiedStalledFor > 120000 && (Date.now() - lastSwarmCheckTime > 120000)) {
        lastSwarmCheckTime = Date.now()
        checkSwarmHealth()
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
      lastVerifiedProgressTime = Date.now()
      softRestartCount = 0

      // If we've verified every piece but WebTorrent hasn't fired 'done' yet,
      // nudge it with a rescan so it flushes to disk and triggers completion.
      finalizeTorrent()
    })

    function finalizeTorrent() {
      if (verifiedPieces.size >= torrent.pieces.length && !torrent.done) {
        if (!torrent._isFinalizing) {
          torrent._isFinalizing = true
          console.log(`[${session.id.substring(0,6)}] All ${verifiedPieces.size} pieces verified. Finalizing...`)
          torrent.rescanFiles(() => {
            if (session.status !== 'done') {
              console.log(`[${session.id.substring(0,6)}] rescan finished, forcing completion.`)
              torrent.emit('done')
            }
          })
        }
      }
    }

    torrent.on('download', () => {
      if (session.status !== 'downloading') return
      // If all pieces verified, stop logging — done event will handle the rest
      if (verifiedPieces.size >= torrent.pieces.length) return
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

        if (!torrent.done && verifiedBytes / torrent.length >= 0.90) {
          endgameAssist()
        }
      } catch (err) {
        // WebTorrent internal bug: silently skip this tick
      }
    })

    torrent.on('idle', () => {
      if (session.status !== 'downloading') return
      if (torrent.done) return
      if (verifiedBytes / torrent.length >= 0.90) {
        endgameAssist()
      }
    })

    // Listen for completion
    torrent.on('done', () => {
      clearInterval(stallChecker)
      if (deadTorrentTimer) clearTimeout(deadTorrentTimer)
      updateSessionStatus(session.id, 'done')
      updateLastActive(session.id)
      session.verifiedBytes = session.totalSize // Mark as 100%
      console.log(`[${session.id.substring(0,6)}] Download complete! Files are saved in tmp/sessions/${session.id}`)
      // Record the successful download in the database
      recordDownload({ ip: session.ip, infoHash: session.infoHash, fileName: session.name, totalSizeBytes: session.totalSize, status: 'completed' })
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
      updateSessionStatus(session.id, 'error')
      recordDownload({ ip: session.ip, infoHash: session.infoHash, fileName: session.name, totalSizeBytes: session.totalSize, status: 'failed' })
      cleanup(session.id)
    })
  }

  // Start the actual download from the internet to the disk
  client.add(session.source, { 
    path: sessionPath,
    announce: ANNOUNCE_LIST
  }, (torrent) => {
    wireUpTorrent(torrent, session, sessionPath)
  })
} // End of resumeDownload logic

// ─── Route 4: Start downloading ──────────────────────────────────
router.post('/start/:id', (req, res) => {
  if (!isValidUUID(req.params.id)) {
    return res.status(400).json({ error: 'Invalid session ID' })
  }

  const session = getSession(req.params.id)
  
  if (!session) {
    return res.status(404).json({ error: 'Session not found' })
  }

  if (session.status !== 'pending') {
    return res.status(400).json({ error: 'Download has already started or finished' })
  }

  resumeDownload(session)
  res.json({ success: true })
})



// ─── Route 5: Download completed file ────────────────────────────
// Streams the downloaded file directly to the browser. Never loads the
// whole file into memory — uses createReadStream + pipe so the server
// only holds one small chunk at a time.
router.get('/download/:id', (req, res) => {
  if (!isValidUUID(req.params.id)) {
    return res.status(400).json({ error: 'Invalid session ID' })
  }

  const session = getSession(req.params.id)

  if (!session) {
    return res.redirect('/?error=expired')
  }

  updateLastActive(session.id)

  if (session.status !== 'done') {
    return res.status(400).json({ error: 'Download is not complete yet' })
  }

  const sessionPath = path.join(__dirname, '..', 'tmp', 'sessions', session.id)

  if (session.files.length === 1) {
    // ── Single file: stream directly ──
    const file = session.files[0]
    const filePath = path.join(sessionPath, file.path)

    if (!fs.existsSync(filePath)) {
      return res.redirect('/?error=expired')
    }

    const stat = fs.statSync(filePath)
    const fileSize = stat.size

    // Support HTTP Range requests for resumable downloads and media seeking
    const range = req.headers.range
    if (range) {
      const parts = range.replace(/bytes=/, '').split('-')
      const start = parseInt(parts[0], 10)
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1
      const chunkSize = (end - start) + 1

      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize,
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${file.name}"`
      })

      console.log(`[${session.id.substring(0,6)}] Serving range ${start}-${end}/${fileSize} of: ${file.name}`)
      const readStream = fs.createReadStream(filePath, { start, end })
      readStream.on('error', (err) => {
        console.error(`[${session.id.substring(0,6)}] File stream error:`, err.message)
        if (!res.headersSent) {
          res.status(500).json({ error: 'Failed to stream file' })
        }
      })
      readStream.pipe(res)
    } else {
      // No Range header — serve the full file
      res.setHeader('Content-Type', 'application/octet-stream')
      res.setHeader('Content-Disposition', `attachment; filename="${file.name}"`)
      res.setHeader('Content-Length', fileSize)
      res.setHeader('Accept-Ranges', 'bytes')

      console.log(`[${session.id.substring(0,6)}] Serving file: ${file.name} (${(fileSize / 1024 / 1024).toFixed(1)} MB)`)
      const readStream = fs.createReadStream(filePath)
      readStream.on('error', (err) => {
        console.error(`[${session.id.substring(0,6)}] File stream error:`, err.message)
        if (!res.headersSent) {
          res.status(500).json({ error: 'Failed to stream file' })
        }
      })
      readStream.pipe(res)
    }
  } else {
    // ── Multi-file: zip on the fly ──
    // level: 0 = store only (no compression). Much faster for media files
    // which are already compressed. Saves CPU without losing anything.
    const archive = new ZipArchive({ zlib: { level: 0 } })

    res.setHeader('Content-Type', 'application/zip')
    res.setHeader('Content-Disposition', `attachment; filename="${session.name}.zip"`)

    console.log(`[${session.id.substring(0,6)}] Serving ${session.files.length} files as ZIP: ${session.name}.zip`)

    archive.on('error', (err) => {
      console.error(`[${session.id.substring(0,6)}] Archive error:`, err.message)
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to create zip' })
      }
    })

    archive.pipe(res)

    for (const file of session.files) {
      const filePath = path.join(sessionPath, file.path)
      if (fs.existsSync(filePath)) {
        archive.file(filePath, { name: file.name })
      }
    }

    archive.finalize()
  }

  // Once the response stream finishes successfully, the file has been fully sent.
  // Mark the session as served so the GC can clean it up faster (5 min instead of 30).
  res.on('finish', () => {
    console.log(`[${session.id.substring(0,6)}] Download streamed successfully. Short grace period started.`)
    session.servedAt = Date.now()
  })
})

// ─── Route 6: Stats endpoint ─────────────────────────────────────
// Returns download statistics from the database.
// Useful for the frontend to display a "X files downloaded" counter.
const { prisma } = require('../lib/db')

router.get('/stats', async (req, res) => {
  try {
    const [totalCompleted, totalFailed, totalRejected] = await Promise.all([
      prisma.download.count({ where: { status: 'completed' } }),
      prisma.download.count({ where: { status: { in: ['failed', 'timed_out'] } } }),
      prisma.download.count({ where: { status: 'rejected' } })
    ])

    res.json({
      totalCompleted,
      totalFailed,
      totalRejected,
      totalAll: totalCompleted + totalFailed + totalRejected
    })
  } catch (err) {
    console.error('[DB] Stats query failed:', err.message)
    res.status(500).json({ error: 'Failed to fetch stats' })
  }
})

module.exports = { router, resumeDownload }
