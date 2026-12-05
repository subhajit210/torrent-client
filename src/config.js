import path from 'node:path'

const int = (name, fallback) => Number.parseInt(process.env[name] ?? '', 10) || fallback

// Every tunable lives here, so the rest of the code never reads process.env.
export const config = {
  port: int('PORT', 3000),
  dataDir: path.resolve(process.env.DATA_DIR || 'data'),
  trustProxy: process.env.TRUST_PROXY === 'true',

  // Abuse limits
  maxSizeBytes: Number(process.env.MAX_TORRENT_SIZE_GB || 10) * 1024 ** 3,
  maxFiles: int('MAX_FILE_COUNT', 20),
  maxActive: int('MAX_CONCURRENT_SESSIONS', 10),
  maxActivePerIp: int('MAX_CONCURRENT_PER_IP', 1),
  rateLimit: int('RATE_LIMIT_PER_IP', 5),
  rateWindowMs: int('RATE_LIMIT_WINDOW_HOURS', 24) * 60 * 60 * 1000,

  // Torrent engine
  metadataTimeoutMs: int('METADATA_TIMEOUT_SECONDS', 30) * 1000,
  stallTimeoutMs: int('STALL_TIMEOUT_SECONDS', 60) * 1000,
  maxRestarts: int('MAX_STALL_RESTARTS', 3),

  // Disk cleanup
  retentionMs: int('FILE_RETENTION_MINUTES', 30) * 60 * 1000,
  servedGraceMs: 5 * 60 * 1000,
  gcIntervalMs: int('GC_INTERVAL_MINUTES', 5) * 60 * 1000,

  tmdbKey: process.env.TMDB_API_KEY?.trim() || null,
}
