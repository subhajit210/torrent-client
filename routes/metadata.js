const express = require('express')
const router = express.Router()
const { fetchTmdb } = require('../lib/tmdb')

/**
 * GET /api/metadata?name=Dune.Part.Two.2024.1080p.WEBRip
 */
router.get('/', async (req, res) => {
  const rawName = req.query.name

  if (!rawName) {
    return res.status(400).json({ error: 'Missing "name" query parameter' })
  }

  const tmdb = await fetchTmdb(rawName)
  res.json(tmdb)
})

module.exports = router
