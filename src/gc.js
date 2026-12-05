import fs from 'node:fs'
import path from 'node:path'
import { config } from './config.js'
import { downloadsRoot, removeSession, sessions } from './engine.js'

/**
 * Frees disk space. Finished or failed sessions are deleted after the
 * retention window (or a short grace period once the file has been served),
 * and any folder on disk with no session behind it is removed as an orphan.
 */
export function sweep(now = Date.now()) {
  let removed = 0

  for (const s of sessions.values()) {
    if (s.status === 'downloading') continue
    const expired = s.servedAt
      ? now - s.servedAt > config.servedGraceMs
      : now - s.updatedAt > config.retentionMs
    if (expired && removeSession(s.id)) removed++
  }

  for (const dir of fs.readdirSync(downloadsRoot)) {
    if (!sessions.has(dir)) {
      fs.rmSync(path.join(downloadsRoot, dir), { recursive: true, force: true })
      removed++
    }
  }

  if (removed) console.log(`[gc] removed ${removed} expired or orphaned item(s)`)
}

export function startGc() {
  setInterval(() => {
    try {
      sweep()
    } catch (err) {
      console.error('[gc]', err.message)
    }
  }, config.gcIntervalMs).unref()
}
