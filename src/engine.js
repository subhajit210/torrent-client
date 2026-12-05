import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import WebTorrent from 'webtorrent'
import Torrent from 'webtorrent/lib/torrent.js'
import { config } from './config.js'
import { store } from './db.js'
import { validateTorrent } from './guards.js'

const TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.tracker.cl:1337/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.theoks.net:6969/announce',
]

// WebTorrent 3 race: a peer's request-timeout timer can fire after its torrent
// was destroyed; the handler logs through `this.client`, which destroy() nulled,
// and the TypeError kills the process. Skip the log line once detached.
const debug = Torrent.prototype._debug
Torrent.prototype._debug = function (...args) {
  if (this.client) debug.apply(this, args)
}

// Two clients: `probe` only fetches metadata (no web seeds, nothing kept), so a
// rejected torrent can be dropped safely; `client` downloads validated torrents.
const client = new WebTorrent({ maxConns: 100 })
const probe = new WebTorrent({ maxConns: 50, webSeeds: false })
for (const c of [client, probe]) c.on('error', (err) => console.error('[engine]', err.message))

export const downloadsRoot = path.join(config.dataDir, 'downloads')
const probeRoot = path.join(config.dataDir, 'probe')
export const sessions = new Map() // id -> session (live state, mirrored to SQLite)
const pending = new Set() // requests still waiting for metadata; counted against limits

export const sessionDir = (id) => path.join(downloadsRoot, id)
const tag = (s) => `[${s.id.slice(0, 6)}]`

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function activeCount(ip) {
  let n = [...pending].filter((p) => !ip || p.ip === ip).length
  for (const s of sessions.values()) {
    if (s.status === 'downloading' && (!ip || s.ip === ip)) n++
  }
  return n
}

/**
 * Phase 1: resolve a magnet link or .torrent into metadata via the probe client.
 * Returns the full .torrent bytes, so the download (and any later crash
 * recovery) never has to ask the DHT for metadata again.
 */
function fetchMetadata(source) {
  return new Promise((resolve, reject) => {
    const torrent = probe.add(source, { path: probeRoot, announce: TRACKERS })
    const done = (err, meta) => {
      clearTimeout(timer)
      if (!torrent.destroyed) torrent.destroy({ destroyStore: true })
      err ? reject(err) : resolve(meta)
    }
    const timer = setTimeout(
      () => done(new HttpError(504, 'Could not fetch torrent metadata: no peers responded.')),
      config.metadataTimeoutMs,
    )
    torrent.once('error', (err) => done(err))
    torrent.once('metadata', () =>
      done(null, {
        infoHash: torrent.infoHash,
        torrentFile: Buffer.from(torrent.torrentFile),
        name: torrent.name,
        size: torrent.length,
        files: torrent.files.map((f) => ({ name: f.name, path: f.path, size: f.length })),
      }),
    )
  })
}

/** Validates, persists and starts a new download. Throws HttpError on rejection. */
export async function createSession(source, ip) {
  // Checks and the pending reservation run synchronously, so two parallel
  // requests can never both squeeze past a limit.
  if (activeCount() >= config.maxActive) throw new HttpError(503, 'Server is busy. Try again in a few minutes.')
  if (activeCount(ip) >= config.maxActivePerIp) throw new HttpError(429, 'You already have a download running.')

  const slot = { ip }
  pending.add(slot)
  try {
    let meta
    try {
      meta = await fetchMetadata(source)
    } catch (err) {
      if (/duplicate/i.test(err.message)) throw new HttpError(409, 'This torrent is already being fetched.')
      throw err.status ? err : new HttpError(400, `Invalid torrent: ${err.message}`)
    }

    const running = [...sessions.values()].some((s) => s.infoHash === meta.infoHash && s.status === 'downloading')
    if (running) throw new HttpError(409, 'This torrent is already being downloaded.')

    const check = validateTorrent(meta, config)
    if (!check.ok) throw new HttpError(413, check.reason)

    // Phase 2: hand the validated torrent to the download client
    const now = Date.now()
    const { torrentFile, ...info } = meta
    const session = { id: crypto.randomUUID(), ip, source: torrentFile, ...info, status: 'downloading', error: null, createdAt: now, updatedAt: now }
    sessions.set(session.id, session)
    store.insert(session)
    start(session)
    console.log(`${tag(session)} started "${session.name}" (${(session.size / 1024 ** 2).toFixed(1)} MB)`)
    return session
  } finally {
    pending.delete(slot)
  }
}

/** (Re)adds a session's torrent. Pieces already on disk are hash-checked and kept. */
function start(session) {
  const torrent = client.add(session.source, { path: sessionDir(session.id), announce: TRACKERS })
  watch(session, torrent)
}

/** Bytes of real payload on disk (verified pieces + received blocks). */
function payloadBytes(torrent) {
  try {
    return torrent.downloaded
  } catch {
    return 0 // WebTorrent can briefly hold a null piece while re-verifying
  }
}

/**
 * Wires a torrent to its session: completion, errors, and a stall watchdog.
 * If no payload arrives for `stallTimeoutMs`, the torrent is removed and re-added,
 * which re-announces to trackers/DHT for fresh peers while keeping verified
 * pieces on disk. After `maxRestarts` fruitless restarts the session fails.
 * (Payload, not `torrent.received`: that also counts protocol chatter, which a
 * dead web seed keeps producing forever.)
 */
function watch(session, torrent) {
  session.torrent = torrent
  session.restarts ??= 0
  let lastProgressAt = Date.now()

  const watchdog = setInterval(() => {
    // Compare with the best value ever seen, so re-verifying pieces already on
    // disk after a restart does not count as new progress.
    const payload = payloadBytes(torrent)
    if (payload > (session.downloaded || 0)) {
      session.downloaded = payload
      lastProgressAt = Date.now()
      session.restarts = 0
      return
    }
    if (Date.now() - lastProgressAt < config.stallTimeoutMs) return

    clearInterval(watchdog)
    if (session.restarts >= config.maxRestarts) {
      return fail(session, 'Download stalled: no peers are sending data.')
    }
    session.restarts++
    console.log(`${tag(session)} stalled, restarting (${session.restarts}/${config.maxRestarts})`)
    torrent.destroy(() => {
      if (session.status === 'downloading') start(session)
    })
  }, 5000)

  torrent.once('done', () => {
    clearInterval(watchdog)
    setStatus(session, 'done')
    torrent.destroy() // close peers and file handles; files stay on disk
    console.log(`${tag(session)} complete`)
  })

  torrent.once('error', (err) => {
    clearInterval(watchdog)
    fail(session, err.message)
  })

  session.stopWatching = () => clearInterval(watchdog)
}

function setStatus(session, status, error = null) {
  Object.assign(session, { status, error, updatedAt: Date.now() })
  store.setStatus(session.id, status, error)
}

function fail(session, message) {
  console.error(`${tag(session)} failed: ${message}`)
  setStatus(session, 'error', message)
  stopTorrent(session)
  fs.rmSync(sessionDir(session.id), { recursive: true, force: true })
}

function stopTorrent(session) {
  session.stopWatching?.()
  if (session.torrent && !session.torrent.destroyed) session.torrent.destroy()
  session.torrent = null
}

/** Stops a session and deletes its files and record. Used by cancel and the GC. */
export function removeSession(id) {
  const session = sessions.get(id)
  if (!session) return false
  session.status = 'removed'
  stopTorrent(session)
  sessions.delete(id)
  store.remove(id)
  fs.rmSync(sessionDir(id), { recursive: true, force: true })
  return true
}

/** Live progress for the API and WebSocket feed. */
export function snapshot(session) {
  const t = session.torrent
  const live = session.status === 'downloading' && t && !t.destroyed
  const downloaded = session.status === 'done' ? session.size : live ? payloadBytes(t) : 0
  // Never report progress going backwards (re-checks after a restart can dip)
  session.downloaded = Math.max(session.downloaded || 0, downloaded)

  const speed = live ? t.downloadSpeed : 0
  const remaining = session.size - session.downloaded
  return {
    id: session.id,
    name: session.name,
    size: session.size,
    fileCount: session.files.length,
    status: session.status,
    error: session.error,
    downloaded: session.downloaded,
    progress: session.size ? session.downloaded / session.size : 0,
    speed,
    peers: live ? t.numPeers : 0,
    eta: speed > 0 ? Math.round(remaining / speed) : null,
  }
}

/** On boot: reload every saved session and resume the ones that were mid-download. */
export function recover() {
  fs.mkdirSync(downloadsRoot, { recursive: true })
  let resumed = 0
  for (const session of store.all()) {
    if (session.status === 'done' && !fs.existsSync(sessionDir(session.id))) {
      store.remove(session.id)
      continue
    }
    sessions.set(session.id, session)
    if (session.status === 'downloading') {
      start(session)
      resumed++
    }
  }
  if (resumed) console.log(`[engine] resumed ${resumed} interrupted download(s)`)
}

/** Closes all peers. Sessions stay "downloading" in SQLite so the next boot resumes them. */
export function shutdown() {
  return Promise.all([client, probe].map((c) => new Promise((resolve) => c.destroy(() => resolve()))))
}
