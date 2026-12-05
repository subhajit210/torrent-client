import { config } from './config.js'

const TMDB_SEARCH = 'https://api.themoviedb.org/3/search/multi'
const POSTER_BASE = 'https://image.tmdb.org/t/p/w300'
const CACHE_TTL_MS = 60 * 60 * 1000

const cache = new Map()

const QUALITY_TAGS = /[.\-\s_]*(19|20)\d{2}|\b(720p|1080p|2160p|4k|uhd|bluray|blu-ray|bdrip|brrip|webrip|web-dl|webdl|hdtv|dvdrip|x264|x265|h\.?26[45]|hevc|aac|ac3|dts|remux|repack|proper|extended|unrated|hdrip|hdr)\b/i
const EPISODE_TAGS = /\b(s\d{1,2}e\d{1,2}|s\d{1,2}|season\s*\d+|episode\s*\d+|\d{1,2}x\d{1,2})\b/i

/** "Dune.Part.Two.2024.1080p.WEBRip.x265" -> { title: "Dune Part Two", year: "2024" } */
export function parseTorrentName(rawName) {
  if (!rawName || typeof rawName !== 'string') return { title: '', year: '' }

  let name = rawName
    .replace(/^(www\.[a-z0-9-]+\.[a-z]+|\[.*?\])\s*[-_]?\s*/i, '') // [Group] or www.site.com prefix
    .replace(/\.(mkv|mp4|avi|mov|torrent)$/i, '')

  for (const tags of [EPISODE_TAGS, QUALITY_TAGS]) {
    const match = name.match(tags)
    if (match) name = name.slice(0, match.index)
  }

  const title = name.replace(/[._\-[\]()]/g, ' ').replace(/\s+/g, ' ').trim()
  const year = rawName.match(/\b(19|20)\d{2}\b/)?.[0] || ''
  return { title, year }
}

/** Looks a torrent name up on TMDB. Results (hits and misses) are cached for an hour. */
export async function lookup(rawName) {
  const { title, year } = parseTorrentName(rawName)
  const miss = { found: false, title: title || rawName, year }
  if (!title || !config.tmdbKey) return miss

  const key = `${title.toLowerCase()}|${year}`
  const cached = cache.get(key)
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.data

  let data = miss
  try {
    const url = new URL(TMDB_SEARCH)
    url.search = new URLSearchParams({ api_key: config.tmdbKey, query: title, include_adult: 'false', ...(year && { year }) })
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) })
    const hit = (await res.json()).results?.[0]
    if (hit) {
      data = {
        found: true,
        title: hit.title || hit.name || title,
        year: (hit.release_date || hit.first_air_date || '').slice(0, 4) || year,
        overview: hit.overview || '',
        rating: hit.vote_average ? Number(hit.vote_average.toFixed(1)) : null,
        poster: hit.poster_path ? POSTER_BASE + hit.poster_path : null,
      }
    }
  } catch (err) {
    console.error('[tmdb] lookup failed:', err.message)
    return miss // don't cache network errors
  }

  cache.set(key, { at: Date.now(), data })
  return data
}
