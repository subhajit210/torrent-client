// Constants for our limits (keeps magic numbers out of the code)
const MAX_TOTAL_SIZE_BYTES = 1.5 * 1024 * 1024 * 1024 // 1.5 GB in bytes
const MAX_FILE_COUNT = 20

/**
 * Validates a torrent's metadata against our business rules.
 * 
 * @param {Object} metadata - The metadata object from Phase 2
 * @returns {Object} { valid: boolean, reason: string }
 */
function validateTorrent(metadata) {
  // Check 1: Is it too big?
  if (metadata.totalSize > MAX_TOTAL_SIZE_BYTES) {
    return {
      valid: false,
      reason: `File is too large. Maximum size is 1.5 GB.`
    }
  }

  // Check 2: Are there too many files?
  // (Prevents zip-bombing and CPU strain when we stream multiple files)
  if (metadata.fileCount > MAX_FILE_COUNT) {
    return {
      valid: false,
      reason: `Too many files in this torrent. Maximum is 20.`
    }
  }

  // If it passes all checks, it's good to go
  return {
    valid: true
  }
}

module.exports = { validateTorrent }
