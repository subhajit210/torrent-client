import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseRange } from '../src/stream.js'

describe('parseRange', () => {
  const size = 1000

  it('returns null when there is no header (send the whole file)', () => {
    assert.equal(parseRange(undefined, size), null)
  })

  it('parses a closed range', () => {
    assert.deepEqual(parseRange('bytes=0-99', size), { start: 0, end: 99 })
  })

  it('parses an open-ended range (resume from byte N)', () => {
    assert.deepEqual(parseRange('bytes=500-', size), { start: 500, end: 999 })
  })

  it('parses a suffix range (last N bytes)', () => {
    assert.deepEqual(parseRange('bytes=-200', size), { start: 800, end: 999 })
    assert.deepEqual(parseRange('bytes=-5000', size), { start: 0, end: 999 })
  })

  it('clamps an end past the file size', () => {
    assert.deepEqual(parseRange('bytes=900-5000', size), { start: 900, end: 999 })
  })

  it('flags ranges that start past the end as unsatisfiable', () => {
    assert.deepEqual(parseRange('bytes=1000-', size), { unsatisfiable: true })
    assert.deepEqual(parseRange('bytes=50-10', size), { unsatisfiable: true })
  })

  it('ignores malformed and multi-part ranges', () => {
    for (const header of ['bytes=-', 'items=0-10', 'bytes=0-10,20-30', 'garbage']) {
      assert.equal(parseRange(header, size), null)
    }
  })
})
