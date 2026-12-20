import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyBytes } from '../core/shared.js'

/** SHA-256 of the bytes. Anything that is not a Uint8Array is rejected, never converted. */
export function hashBuffer(data: Uint8Array): Buffer {
  return createHash('sha256').update(copyBytes(data, 'data')).digest()
}

export function hashFile(path: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest()))
      .on('error', reject)
  })
}
