import { ValidationError } from '../errors.js'

// The getters are taken off the prototype on purpose, to be called on any value: what they read
// is recorded by the engine, and no property of the value can change it.
const typedArray = Object.getPrototypeOf(Uint8Array.prototype) as object
const intrinsicGetter = (name: string | symbol) =>
  // eslint-disable-next-line @typescript-eslint/unbound-method
  Object.getOwnPropertyDescriptor(typedArray, name)!.get as (this: unknown) => unknown
const typedArrayName = intrinsicGetter(Symbol.toStringTag)
const typedArrayLength = intrinsicGetter('length') as (this: unknown) => number

/**
 * True for a Uint8Array of any realm (a Buffer is one). `instanceof` fails for bytes made in an
 * iframe or a test sandbox and passes for an object that borrows the prototype, and the name
 * `Object.prototype.toString` prints is a property anyone can set; this reads the type the engine
 * recorded (ECMA-262, get %TypedArray%.prototype[@@toStringTag]). Same check as @otskit/core.
 */
export function isBytes(value: unknown): value is Uint8Array {
  return typedArrayName.call(value) === 'Uint8Array'
}

/** How many bytes `bytes` holds, whatever a `length` property of its own says. */
export function byteCount(bytes: Uint8Array): number {
  return typedArrayLength.call(bytes)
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
  // By index: the iterator of a subclass can yield anything.
  for (let i = 0, n = byteCount(bytes); i < n; i++) s += bytes[i]!.toString(16).padStart(2, '0')
  return s
}
