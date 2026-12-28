import { DetachedTimestampFile } from '@otskit/core'
import { ValidationError } from '../errors.js'
import { byteCount, hexToBytes, isBytes } from '../utils/hex.js'

/**
 * Returns a private copy of `value`, which must be a Uint8Array. Arrays, array-likes and other
 * views are rejected rather than converted: converting them silently changes the bytes.
 */
export function copyBytes(value: unknown, what: string): Uint8Array {
  if (!isBytes(value)) throw new ValidationError(`${what} must be a Uint8Array`)
  // Not .slice(): on a Buffer that returns a view of the same memory.
  return new Uint8Array(value)
}

/**
 * The largest proof `upgrade` and `verify` read. Real proofs are a few kilobytes; the limit keeps
 * the work a proof from elsewhere can ask for (parsing, requests) bounded. SingleFile uses the same.
 */
export const MAX_PROOF_BYTES = 1024 * 1024

/** Why `proof` is too large to be read, if it is. Asked before copying it. */
export function oversize(proof: unknown): string | undefined {
  return isBytes(proof) && byteCount(proof) > MAX_PROOF_BYTES
    ? `Proof of ${byteCount(proof)} bytes is over the limit of ${MAX_PROOF_BYTES}`
    : undefined
}

/**
 * Reads `bytes` as a proof this client would take back: within the size limit and readable from
 * the root. What `stamp` and `upgrade` hand out passes through here first: an answer can fit its
 * node and still make the whole too deep, too large or too costly to read. Throws what says why.
 */
export function readProof(bytes: Uint8Array): DetachedTimestampFile {
  const tooLarge = oversize(bytes)
  if (tooLarge !== undefined) {
    throw new ValidationError(tooLarge, { code: 'OTS_CLIENT_PROOF_TOO_LARGE' })
  }
  return DetachedTimestampFile.deserialize(bytes)
}

/** Whether core stopped reading a proof for what the reading would cost, not for what it holds. */
export function tooCostly(cause: unknown): cause is Error {
  return (cause as { code?: unknown } | null)?.code === 'OTS_READ_BUDGET_EXCEEDED'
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
  if (byteCount(hash) !== 32) {
    throw new ValidationError('Hash must be exactly 32 bytes (SHA-256)')
  }
  return new Uint8Array(hash)
}

/** Cryptographically secure nonce (no Math.random fallback). */
export function secureNonce(n: number): Uint8Array {
  const bytes = new Uint8Array(n)
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error('secure RNG unavailable: globalThis.crypto.getRandomValues is required')
  }
  globalThis.crypto.getRandomValues(bytes)
  return bytes
}
