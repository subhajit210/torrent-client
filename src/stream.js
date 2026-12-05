import fs from 'node:fs'
import path from 'node:path'
import { ZipArchive } from 'archiver'

/**
 * Parses a single-range `Range` header (RFC 9110).
 * Returns null to send the whole file, { start, end } for a partial
 * response, or { unsatisfiable: true } when the range is out of bounds.
 */
export function parseRange(header, size) {
  if (!header) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match || (match[1] === '' && match[2] === '')) return null // malformed or multi-range: ignore

  let start, end
  if (match[1] === '') {
    // Suffix range "bytes=-500": the last 500 bytes
    start = Math.max(size - Number(match[2]), 0)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1)
  }

  if (start >= size || start > end) return { unsatisfiable: true }
  return { start, end }
}

/** Streams one file, honouring Range so downloads resume and media can seek. */
export function sendFile(req, res, filePath, fileName) {
  const size = fs.statSync(filePath).size
  const range = parseRange(req.headers.range, size)

  res.attachment(fileName)
  res.setHeader('Accept-Ranges', 'bytes')

  if (range?.unsatisfiable) {
    res.setHeader('Content-Range', `bytes */${size}`)
    return res.status(416).end()
  }

  const { start = 0, end = size - 1 } = range || {}
  if (range) {
    res.status(206).setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
  }
  res.setHeader('Content-Length', end - start + 1)

  fs.createReadStream(filePath, { start, end })
    .on('error', () => res.destroy())
    .pipe(res)
}

/**
 * Streams several files as one ZIP, built on the fly: bytes go to the client
 * as they are read, so no temporary archive is ever written to disk.
 */
export function sendZip(res, dir, files, zipName) {
  const archive = new ZipArchive({ store: true }) // media is already compressed; skip deflate CPU cost
  res.attachment(`${zipName}.zip`)
  archive.on('error', () => res.destroy())
  archive.pipe(res)
  for (const file of files) {
    archive.file(path.join(dir, file.path), { name: file.path })
  }
  archive.finalize()
}
