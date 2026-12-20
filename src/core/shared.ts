import { ValidationError } from '../errors.js'
import { hexToBytes } from '../utils/hex.js'

/** True for a real Uint8Array (a Buffer is one), including one created in another realm. */
function isBytes(value: unknown): value is Uint8Array {
  return (
    value instanceof Uint8Array ||
    (ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === '[object Uint8Array]')
  )
}

/**
 * Returns a private copy of `value`, which must be a Uint8Array. Arrays, array-likes and other
 * views are rejected rather than converted: converting them silently changes the bytes.
 */
export function copyBytes(value: unknown, what: string): Uint8Array {
  if (!isBytes(value)) throw new ValidationError(`${what} must be a Uint8Array`)
  // Not .slice(): on a Buffer that returns a view of the same memory.
  return new Uint8Array(value)
}

/** Validates a SHA-256 hash and returns it as a 32-byte Uint8Array. */
export function validateHash(hash: Uint8Array | string): Uint8Array {
  if (typeof hash === 'string') {
    const hex = hash.trim().toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(hex)) {
      throw new ValidationError('Hash must be a 64-character hex string (SHA-256)')
    }
    return hexToBytes(hex)
  }
  if (!isBytes(hash)) {
    throw new ValidationError('Hash must be a 32-byte Uint8Array or a 64-character hex string')
  }
  if (hash.length !== 32) {
    throw new ValidationError('Hash must be exactly 32 bytes (SHA-256)')
  }
  return new Uint8Array(hash)
}

/** Cryptographically secure nonce (no Math.random fallback). */
export function secureNonce(n: number): Uint8Array {
  const bytes = new Uint8Array(n)
  /* c8 ignore start */
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error('secure RNG unavailable: globalThis.crypto.getRandomValues is required')
  }
  /* c8 ignore stop */
  globalThis.crypto.getRandomValues(bytes)
  return bytes
}
