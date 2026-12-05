import fs from 'node:fs'
import path from 'node:path'
import express from 'express'
import multer from 'multer'
import { config } from './config.js'
import { createSession, removeSession, sessionDir, sessions, snapshot } from './engine.js'
import { RateLimiter, isMagnet } from './guards.js'
import { sendFile, sendZip } from './stream.js'
import { lookup } from './tmdb.js'

export const router = express.Router()
const limiter = new RateLimiter(config.rateLimit, config.rateWindowMs)

const upload = multer({
  storage: multer.memoryStorage(), // .torrent files are tiny; keep them in memory
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, path.extname(file.originalname).toLowerCase() === '.torrent'),
})

function findSession(req, res) {
  const session = sessions.get(req.params.id)
  if (!session) res.status(404).json({ error: 'Session not found or expired.' })
  return session
}

// Start a download from a magnet link (JSON) or an uploaded .torrent file (multipart)
router.post('/torrents', upload.single('torrent'), async (req, res) => {
  const source = req.file ? req.file.buffer : req.body?.magnet?.trim()
  if (!req.file && !isMagnet(source)) {
    return res.status(400).json({ error: 'Send a valid magnet link or a .torrent file.' })
  }

  const quota = limiter.check(req.ip)
  if (!quota.allowed) {
    const minutes = Math.ceil(quota.retryAfterMs / 60000)
    return res.status(429).json({ error: `Download limit reached. Try again in ${minutes} min.` })
  }

  try {
    const session = await createSession(source, req.ip)
    limiter.hit(req.ip)
    res.status(201).json(snapshot(session))
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message })
  }
})

router.get('/torrents/:id', (req, res) => {
  const session = findSession(req, res)
  if (session) res.json(snapshot(session))
})

router.delete('/torrents/:id', (req, res) => {
  if (findSession(req, res)) {
    removeSession(req.params.id)
    res.status(204).end()
  }
})

// Single file: streamed with Range support. Several files: zipped on the fly.
router.get('/torrents/:id/file', (req, res) => {
  const session = findSession(req, res)
  if (!session) return
  if (session.status !== 'done') return res.status(409).json({ error: 'Download is not finished yet.' })

  const dir = sessionDir(session.id)
  if (!fs.existsSync(dir)) return res.status(410).json({ error: 'Files have expired.' })

  res.on('finish', () => (session.servedAt = Date.now())) // GC then frees it sooner
  if (session.files.length === 1) {
    const [file] = session.files
    sendFile(req, res, path.join(dir, file.path), file.name)
  } else {
    sendZip(res, dir, session.files, session.name)
  }
})

// Poster, rating and plot for the torrent's title, from TMDB
router.get('/metadata', async (req, res) => {
  const name = String(req.query.name || '').slice(0, 300)
  if (!name) return res.status(400).json({ error: 'Missing "name" query parameter.' })
  res.json(await lookup(name))
})
