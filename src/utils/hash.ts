import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { ValidationError } from '../errors.js'
import { isBytes } from './hex.js'

/** SHA-256 of the bytes. Anything that is not a Uint8Array is rejected, never converted. */
export function hashBuffer(data: Uint8Array): Buffer {
  if (!isBytes(data)) throw new ValidationError('data must be a Uint8Array')
  // A detached or out-of-bounds view would hash as empty input: refused here, as a copy would.
  Uint8Array.prototype.values.call(data)
  return createHash('sha256').update(data).digest()
}

/**
 * SHA-256 of a file, read as a stream: a large file is never held in memory whole. Rejects with
 * the error of `node:fs` when the file cannot be read.
 */
export function hashFile(path: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest()))
      .on('error', reject)
  })
}
