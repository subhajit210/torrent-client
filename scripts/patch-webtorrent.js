/**
 * Patches WebTorrent's internal torrent.js to fix ALL null piece crashes.
 * 
 * WebTorrent sets pieces[index] = null when a piece is verified and written
 * to disk (line 2001), but multiple other code paths still try to access
 * properties on that piece without null checks. This patch adds guards
 * at EVERY crash site.
 * 
 * Runs automatically after `npm install` via the postinstall script.
 */

const fs = require('fs')
const path = require('path')

const torrentPath = path.join(__dirname, '..', 'node_modules', 'webtorrent', 'lib', 'torrent.js')

if (!fs.existsSync(torrentPath)) {
  console.log('[patch] webtorrent not installed yet, skipping patch.')
  process.exit(0)
}

let source = fs.readFileSync(torrentPath, 'utf8')
let patchCount = 0

// Helper: apply a patch only if the bug pattern exists and fix hasn't been applied
function patch(name, bugPattern, fixPattern) {
  if (source.includes(bugPattern) && !source.includes(fixPattern)) {
    source = source.replace(bugPattern, fixPattern)
    patchCount++
    console.log(`[patch] ${name} ✅`)
  } else if (source.includes(fixPattern)) {
    console.log(`[patch] ${name} (already patched)`)
  } else {
    console.log(`[patch] ${name} ⚠️ pattern not found, skipping`)
  }
}

// ─── Patch 1: `downloaded` getter (line ~227) ────────────────────
// Crash: piece.length when piece is null
patch(
  'downloaded getter (piece.length)',
  `downloaded += (piece.length - piece.missing)`,
  `if (piece) downloaded += (piece.length - piece.missing)`
)

// ─── Patch 2: `_request` method (line ~1941) ─────────────────────
// Crash: piece.reserveRemaining() / piece.reserve() when piece is null
patch(
  '_request method (piece.reserve)',
  `const piece = self.pieces[index]
    let reservation = isWebSeed ? piece.reserveRemaining() : piece.reserve()`,
  `const piece = self.pieces[index]
    if (!piece) return false
    let reservation = isWebSeed ? piece.reserveRemaining() : piece.reserve()`
)

// ─── Patch 3: `_hotswap` helper (line ~1705) ─────────────────────
// Crash: self.pieces[index].missing when piece is null
patch(
  '_hotswap helper (piece.missing)',
  `let missing = self.pieces[index].missing`,
  `if (!self.pieces[index]) return true\n        let missing = self.pieces[index].missing`
)

// ─── Patch 4: `_hotswap` cancel loop (line ~1913) ────────────────
// Crash: this.pieces[index].cancel() when piece is null
patch(
  '_hotswap cancel (piece.cancel)',
  `this.pieces[index].cancel((req.offset / Piece.BLOCK_LENGTH) | 0)`,
  `if (this.pieces[index]) this.pieces[index].cancel((req.offset / Piece.BLOCK_LENGTH) | 0)`
)

// ─── Patch 5: onChunk error handler (line ~1974) ─────────────────
// Crash: piece.cancelRemaining() / piece.cancel() when piece has been nulled
// The `piece` variable was captured earlier but may have been set to null since
patch(
  'onChunk error handler (piece.cancel)',
  `isWebSeed ? piece.cancelRemaining(reservation) : piece.cancel(reservation)
        onUpdateTick()`,
  `if (piece) { isWebSeed ? piece.cancelRemaining(reservation) : piece.cancel(reservation) }
        onUpdateTick()`
)

// ─── Patch 6: onChunk success handler (line ~1984) ───────────────
// Crash: piece.set() when piece has been nulled by concurrent verification
patch(
  'onChunk success (piece.set)',
  `if (!piece.set(reservation, chunk, wire)) return onUpdateTick()

      const buf = piece.flush()`,
  `if (!piece || !piece.set(reservation, chunk, wire)) return onUpdateTick()

      const buf = piece.flush()`
)

if (patchCount > 0) {
  fs.writeFileSync(torrentPath, source, 'utf8')
  console.log(`[patch] WebTorrent patched successfully! (${patchCount} fixes applied)`)
} else {
  console.log('[patch] All patches already applied or no changes needed.')
}
