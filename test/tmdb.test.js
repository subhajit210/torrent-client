import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseTorrentName } from '../src/tmdb.js'

describe('parseTorrentName', () => {
  const cases = [
    ['Dune.Part.Two.2024.1080p.WEBRip.x265', { title: 'Dune Part Two', year: '2024' }],
    ['The.Matrix.1999.REMASTERED.2160p.UHD.BluRay', { title: 'The Matrix', year: '1999' }],
    ['Breaking.Bad.S05E14.720p.HDTV.x264', { title: 'Breaking Bad', year: '' }],
    ['[SubsPlease] Frieren - Season 2 [1080p]', { title: 'Frieren', year: '' }],
    ['www.example.org - Big Buck Bunny (2008).mkv', { title: 'Big Buck Bunny', year: '2008' }],
    ['Sintel', { title: 'Sintel', year: '' }],
  ]

  for (const [input, expected] of cases) {
    it(`parses "${input}"`, () => assert.deepEqual(parseTorrentName(input), expected))
  }

  it('handles empty input', () => {
    assert.deepEqual(parseTorrentName(''), { title: '', year: '' })
    assert.deepEqual(parseTorrentName(null), { title: '', year: '' })
  })
})
