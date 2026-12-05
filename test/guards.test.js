import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { RateLimiter, isMagnet, validateTorrent } from '../src/guards.js'

describe('isMagnet', () => {
  it('accepts v1 and v2 magnet links', () => {
    assert.ok(isMagnet('magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel'))
    assert.ok(isMagnet('  magnet:?xt=urn:btmh:1220caf1e1c30e81cb361b9ee167c4aa64228a7fa4fa9f6105232b28ad099f3a302e  '))
  })

  it('rejects anything else', () => {
    for (const bad of ['', 'http://example.com', 'magnet:?xt=urn:btih:short', null, 42]) {
      assert.equal(isMagnet(bad), false)
    }
  })
})

describe('validateTorrent', () => {
  const limits = { maxSizeBytes: 1000, maxFiles: 2 }
  const files = (n) => Array.from({ length: n }, (_, i) => ({ name: `f${i}` }))

  it('passes a torrent within limits', () => {
    assert.deepEqual(validateTorrent({ size: 1000, files: files(2) }, limits), { ok: true })
  })

  it('rejects a torrent that is too large', () => {
    assert.match(validateTorrent({ size: 1001, files: files(1) }, limits).reason, /too large/)
  })

  it('rejects a torrent with too many files', () => {
    assert.match(validateTorrent({ size: 10, files: files(3) }, limits).reason, /too many files/)
  })
})

describe('RateLimiter', () => {
  it('allows `limit` hits per window, then blocks until the oldest expires', () => {
    let now = 0
    const limiter = new RateLimiter(2, 1000, () => now)

    limiter.hit('ip')
    now = 100
    limiter.hit('ip')
    assert.equal(limiter.check('ip').allowed, false)
    assert.equal(limiter.check('ip').retryAfterMs, 900)
    assert.equal(limiter.check('other-ip').allowed, true)

    now = 1001 // first hit has left the window
    assert.deepEqual(limiter.check('ip'), { allowed: true, remaining: 1 })
  })

  it('forgets keys whose hits have all expired', () => {
    let now = 0
    const limiter = new RateLimiter(1, 1000, () => now)
    limiter.hit('ip')
    now = 5000
    limiter.check('ip')
    assert.equal(limiter.hits.size, 0)
  })
})
