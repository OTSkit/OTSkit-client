import { ValidationError } from '../errors.js'
import { byteCount, isBytes } from './hex.js'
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

const typedArray = Object.getPrototypeOf(Uint8Array.prototype) as object

/** True for memory the platform digest takes: an ArrayBuffer that is neither shared nor resizable. */
function isFixedBuffer(buffer: ArrayBufferLike): buffer is ArrayBuffer {
  try {
    // Read off the prototype: both getters throw for shared memory, in any realm.
    if (Object.hasOwn(ArrayBuffer.prototype, 'resizable')) {
      return Reflect.get(ArrayBuffer.prototype, 'resizable', buffer) === false
    }
    // An engine without resizable buffers: whatever is not shared is fixed.
    Reflect.get(ArrayBuffer.prototype, 'byteLength', buffer)
    return true
  } catch {
    return false
  }
}

/**
 * The bytes of `data` as a plain view both digests read the same way. Anything that is not a
 * Uint8Array is rejected, never converted. Shared or resizable memory is copied, since the
 * platform digest refuses it; any other is hashed where it is.
 */
function digestInput(data: Uint8Array): Uint8Array<ArrayBuffer> {
  if (!isBytes(data)) throw new ValidationError('data must be a Uint8Array')
  // A detached or out-of-bounds view would hash as empty input: refused here.
  Uint8Array.prototype.values.call(data)
  const buffer = Reflect.get(typedArray, 'buffer', data) as ArrayBufferLike
  if (!isFixedBuffer(buffer)) return new Uint8Array(data)
  // What the view holds, whatever properties of its own a subclass has.
  const offset = Reflect.get(typedArray, 'byteOffset', data) as number
  return new Uint8Array(buffer, offset, byteCount(data))
}

/** SHA-256 of the bytes: Web Crypto where the page has it, the same digest in JavaScript where not. */
export async function hashBytes(data: Uint8Array): Promise<Uint8Array> {
  const bytes = digestInput(data)
  const subtle = platformDigest()
  if (subtle === undefined) return hashInPieces(bytes)
  return new Uint8Array(await subtle.digest('SHA-256', bytes))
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
