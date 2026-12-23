import { ValidationError } from '../errors.js'

/** True for a real Uint8Array (a Buffer is one), including one created in another realm. */
export function isBytes(value: unknown): value is Uint8Array {
  return (
    value instanceof Uint8Array ||
    (ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === '[object Uint8Array]')
  )
}

/** Neutral hex <-> bytes, so the stamp path needs neither Buffer nor node:crypto. */
export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase()
  if (clean.length % 2 !== 0 || !/^[0-9a-f]*$/.test(clean))
    throw new ValidationError('Invalid hex string')
  const out = new Uint8Array(clean.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  return out
}

/** The bytes as lowercase hex. Anything that is not a Uint8Array is rejected. */
export function bytesToHex(bytes: Uint8Array): string {
  // A string or an array would print as something that looks like hex and is not the input.
  if (!isBytes(bytes)) throw new ValidationError('bytes must be a Uint8Array')
  let s = ''
  for (const b of bytes) s += b.toString(16).padStart(2, '0')
  return s
}
