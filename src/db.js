import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { config } from './config.js'

// One SQLite file holds every session, so a crash or restart loses nothing:
// on boot the engine reads this table and resumes unfinished downloads.
fs.mkdirSync(config.dataDir, { recursive: true })
const db = new DatabaseSync(path.join(config.dataDir, 'torrex.db'))

db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS sessions (
    id         TEXT PRIMARY KEY,
    info_hash  TEXT    NOT NULL,
    source     BLOB    NOT NULL,  -- .torrent bytes (metadata + trackers + web seeds)
    ip         TEXT    NOT NULL,
    name       TEXT    NOT NULL,
    size       INTEGER NOT NULL,
    files      TEXT    NOT NULL,  -- JSON: [{ name, path, size }]
    status     TEXT    NOT NULL,  -- downloading | done | error
    error      TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
`)

const insertStmt = db.prepare(`
  INSERT INTO sessions (id, info_hash, source, ip, name, size, files, status, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`)
const statusStmt = db.prepare('UPDATE sessions SET status = ?, error = ?, updated_at = ? WHERE id = ?')
const removeStmt = db.prepare('DELETE FROM sessions WHERE id = ?')
const allStmt = db.prepare('SELECT * FROM sessions')

export const store = {
  insert(s) {
    insertStmt.run(s.id, s.infoHash, s.source, s.ip, s.name, s.size, JSON.stringify(s.files), s.status, s.createdAt, s.updatedAt)
  },

  setStatus(id, status, error = null) {
    statusStmt.run(status, error, Date.now(), id)
  },

  remove(id) {
    removeStmt.run(id)
  },

  all() {
    return allStmt.all().map((row) => ({
      id: row.id,
      infoHash: row.info_hash,
      source: Buffer.from(row.source),
      ip: row.ip,
      name: row.name,
      size: row.size,
      files: JSON.parse(row.files),
      status: row.status,
      error: row.error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
  },
}
