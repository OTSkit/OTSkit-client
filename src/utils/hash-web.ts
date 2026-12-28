import { sha256Stream } from './sha256.js'

/**
 * Above this a file is hashed piece by piece instead of being loaded whole: the platform digest
 * needs every byte in memory at once, and a browser refuses to load a file over 2 GB that way.
 */
const WHOLE_FILE_LIMIT = 64 * 1024 * 1024

/**
 * The platform digest, where there is one: only a secure context (https, localhost) has it, and
 * some runtimes have no `crypto` at all.
 */
const platformDigest = (): SubtleCrypto | undefined =>
  (globalThis.crypto as Crypto | undefined)?.subtle

function hashInPieces(data: Uint8Array): Uint8Array {
  const state = sha256Stream()
  state.update(data)
  return state.digest()
}

/** SHA-256 of the bytes: Web Crypto where the page has it, the same digest in JavaScript where not. */
export async function hashBytes(data: Uint8Array): Promise<Uint8Array> {
  const subtle = platformDigest()
  if (subtle === undefined) return hashInPieces(data)
  return new Uint8Array(await subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>))
}

/**
 * SHA-256 of a user-selected File/Blob of any size. Up to 64 MiB it is loaded whole and hashed as
 * `hashBytes` does; a larger one is read piece by piece with a fixed memory cost, about four
 * times slower.
 */
export async function hashBlob(blob: Blob): Promise<Uint8Array> {
  if (blob.size <= WHOLE_FILE_LIMIT) {
    return hashBytes(new Uint8Array(await blob.arrayBuffer()))
  }
  const state = sha256Stream()
  const reader = blob.stream().getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return state.digest()
      state.update(value)
    }
  } finally {
    reader.releaseLock()
  }
}
