const TMDB_API_KEY = process.env.TMDB_API_KEY
const TMDB_BASE = 'https://api.themoviedb.org/3'
const TMDB_IMG = 'https://image.tmdb.org/t/p/w300'
const CACHE_TTL_MS = 60 * 60 * 1000

const cache = new Map()

/**
 * Parses a torrent filename into a clean title + year.
 */
function parseTorrentName(rawName) {
  if (!rawName || typeof rawName !== 'string') return { title: '', year: '' }

  let cleaned = rawName

  // 1. Remove standard prefix tags: [AnimeTime] or www.domain.com -
  cleaned = cleaned.replace(/^(?:www\.[a-z0-9-]+\.[a-z]+|\[.*?\])\s*[-_]?\s*/i, '')
  
  // 2. Remove file extensions if present
  cleaned = cleaned.replace(/\.(mkv|mp4|avi|mov|torrent)$/i, '')
  
  // 3. Find episode/season markers and cut there
  const tvMatch = cleaned.match(/\b(s\d{1,2}e\d{1,2}|s\d{1,2}|e\d{1,2}|season\s*\d+|episode\s*\d+|\d{1,2}x\d{1,2})\b/i)
  if (tvMatch) {
    cleaned = cleaned.substring(0, tvMatch.index)
  }

  // 4. Find quality/source markers and cut there
  const stopwords = /[\.\-\s_]*(19|20)\d{2}|720p|1080p|2160p|4k|uhd|bluray|blu-ray|bdrip|brrip|webrip|web-dl|webdl|hdtv|dvdrip|x264|x265|h\.?264|h\.?265|hevc|aac|ac3|dts|remux|repack|proper|extended|unrated|directors\.?cut|fitgirl|resynced|cam|ts|hdrip|hdr/i
  const match = cleaned.match(stopwords)
  if (match) {
    cleaned = cleaned.substring(0, match.index)
  }

  // 5. Replace dots, underscores, hyphens, parentheses, and brackets with spaces
  cleaned = cleaned.replace(/[\.\-_\[\]\(\)]/g, ' ')
  
  // 6. Cleanup extra spaces and trim
  cleaned = cleaned.replace(/\s+/g, ' ').trim()
  
  // 7. If it's anime, it often looks like "Frieren 24". We can drop isolated numbers at the end.
  cleaned = cleaned.replace(/\s\d{1,4}$/, '')

  // 8. Extract year from original string just in case
  const yearMatch = rawName.match(/\b(19|20)\d{2}\b/)
  const year = yearMatch ? yearMatch[0] : ''

  // If title still has the year at the end, remove it
  if (year && cleaned.endsWith(year)) {
    cleaned = cleaned.substring(0, cleaned.length - 4).trim()
  }

  return { title: cleaned, year }
}

function cacheKey(title, year) {
  return `${title.toLowerCase()}|${year}`
}

function fallbackResult(rawName, title, year) {
  return { found: false, title: title || rawName, year: year || '' }
}

/**
 * Fetches TMDB metadata for a torrent name. Results are cached in memory.
 */
async function fetchTmdb(rawName) {
  const { title, year } = parseTorrentName(rawName)

  if (!title) {
    return fallbackResult(rawName, rawName, '')
  }

  const key = cacheKey(title, year)
  const cached = cache.get(key)
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.data
  }

  if (!TMDB_API_KEY) {
    const data = fallbackResult(rawName, title, year)
    cache.set(key, { at: Date.now(), data })
    return data
  }

  try {
    const searchUrl = `${TMDB_BASE}/search/multi?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(title)}${year ? `&year=${year}` : ''}&include_adult=false&page=1`

    const response = await fetch(searchUrl)
    const payload = await response.json()

    if (!payload.results || payload.results.length === 0) {
      const data = fallbackResult(rawName, title, year)
      cache.set(key, { at: Date.now(), data })
      return data
    }

    const result = payload.results[0]
    const mediaType = result.media_type || 'movie'

    const data = {
      found: true,
      title: result.title || result.name || title,
      year: (result.release_date || result.first_air_date || '').substring(0, 4) || year,
      overview: result.overview || '',
      rating: result.vote_average ? parseFloat(result.vote_average.toFixed(1)) : null,
      poster: result.poster_path ? `${TMDB_IMG}${result.poster_path}` : null,
      backdrop: result.backdrop_path ? `https://image.tmdb.org/t/p/w780${result.backdrop_path}` : null,
      mediaType
    }

    cache.set(key, { at: Date.now(), data })
    return data
  } catch (err) {
    console.error('[TMDB] API error:', err.message)
    const data = fallbackResult(rawName, title, year)
    cache.set(key, { at: Date.now(), data })
    return data
  }
}

module.exports = { parseTorrentName, fetchTmdb }
