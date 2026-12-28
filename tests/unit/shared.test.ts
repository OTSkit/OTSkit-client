import { describe, it, expect, vi, afterEach } from 'vitest'
import { validateHash, copyBytes, secureNonce } from '../../src/core/shared.js'
import { runInNewContext } from 'node:vm'
import { ValidationError } from '../../src/errors.js'

describe('validateHash', () => {
  it('decodes a hex string to the exact bytes it represents', () => {
    const out = validateHash('00ff10'.padEnd(64, '0'))
    expect(out).toHaveLength(32)
    expect([out[0], out[1], out[2]]).toEqual([0, 255, 16])
  })

  it('accepts uppercase and surrounding whitespace', () => {
    const lower = validateHash('a'.repeat(64))
    const upper = validateHash(`  ${'A'.repeat(64)}\n`)
    expect(upper).toEqual(lower)
  })

  it('returns an independent copy of a Uint8Array input (no aliasing)', () => {
    const input = new Uint8Array(32).fill(7)
    const out = validateHash(input)
    out[0] = 99
    expect(input[0]).toBe(7) // mutating the result must not touch the caller's buffer
  })

  it('rejects a 63-char hex string with ValidationError', () => {
    expect(() => validateHash('a'.repeat(63))).toThrow(ValidationError)
  })

  it('rejects non-hex characters with ValidationError', () => {
    expect(() => validateHash('z'.repeat(64))).toThrow(ValidationError)
  })

  it('rejects a 31-byte Uint8Array with ValidationError', () => {
    expect(() => validateHash(new Uint8Array(31))).toThrow(ValidationError)
  })

  it('rejects a 33-byte Uint8Array with ValidationError', () => {
    expect(() => validateHash(new Uint8Array(33))).toThrow(ValidationError)
  })
})

describe('what counts as bytes', () => {
  it.each([
    ['an array of numbers', Array(32).fill(7)],
    ['a sparse array', new Array(32)],
    ['an object with a length', { length: 32 }],
    ['a Uint16Array', new Uint16Array(32)],
    ['an ArrayBuffer', new ArrayBuffer(32)],
    ['a DataView', new DataView(new ArrayBuffer(32))],
    ['an object with the prototype of Uint8Array', Object.create(Uint8Array.prototype)],
    [
      'an object with the prototype of Uint8Array and a length',
      Object.create(Uint8Array.prototype, { length: { value: 32 } }),
    ],
    [
      'a Float64Array with the prototype of Uint8Array',
      Object.setPrototypeOf(new Float64Array(32), Uint8Array.prototype),
    ],
    [
      'a Uint16Array that names itself Uint8Array',
      Object.defineProperty(new Uint16Array(32), Symbol.toStringTag, { value: 'Uint8Array' }),
    ],
    ['a Proxy of a Uint8Array', new Proxy(new Uint8Array(32), {})],
    ['a String object', new String('a'.repeat(64))],
    ['a number', 32],
    ['null', null],
    ['undefined', undefined],
  ])('%s is not a hash', (_label, value) => {
    expect(() => validateHash(value as never)).toThrow(ValidationError)
    expect(() => validateHash(value as never)).toThrow(/Hash must be/)
  })

  it('a Buffer of 32 bytes is a hash', () => {
    expect(validateHash(Buffer.alloc(32, 7))).toEqual(new Uint8Array(32).fill(7))
  })

  it('a hash taken from a view uses only the bytes of that view', () => {
    const backing = new Uint8Array(64).fill(1)
    backing.fill(9, 16, 48)
    expect(validateHash(backing.subarray(16, 48))).toEqual(new Uint8Array(32).fill(9))
  })

  it('a Uint8Array created in another realm is a hash', () => {
    const foreign = runInNewContext('new Uint8Array(32).fill(5)') as Uint8Array
    expect(foreign instanceof Uint8Array).toBe(false)
    expect(validateHash(foreign)).toEqual(new Uint8Array(32).fill(5))
  })

  it('a Uint8Array that lost its prototype is still a hash', () => {
    const bare = Object.setPrototypeOf(new Uint8Array(32).fill(5), null) as Uint8Array
    expect(validateHash(bare)).toEqual(new Uint8Array(32).fill(5))
  })

  it('the length of a hash is the one it has, not the one a property of its own says', () => {
    const short = Object.defineProperty(new Uint8Array(31), 'length', { value: 32 })
    expect(() => validateHash(short)).toThrow(/exactly 32 bytes/)
    const long = Object.defineProperty(new Uint8Array(32).fill(5), 'length', { value: 1 })
    expect(validateHash(long)).toEqual(new Uint8Array(32).fill(5))
  })

  it.each([
    ['a 0x prefix', `0x${'a'.repeat(64)}`],
    ['a space inside', `${'a'.repeat(32)} ${'a'.repeat(32)}`],
  ])('a hex hash with %s is rejected', (_label, value) => {
    expect(() => validateHash(value)).toThrow(ValidationError)
  })

  it('copyBytes names what was rejected', () => {
    expect(() => copyBytes([1, 2, 3], 'Proof')).toThrow(
      new ValidationError('Proof must be a Uint8Array')
    )
  })

  it('copyBytes of a Buffer does not alias the Buffer', () => {
    const input = Buffer.from([1, 2, 3])
    const out = copyBytes(input, 'Proof')
    out[0] = 99
    expect(input[0]).toBe(1)
  })
})

describe('secureNonce', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('returns exactly the n bytes the random source of the platform wrote', () => {
    const getRandomValues = vi.fn((bytes: Uint8Array) => bytes.fill(7))
    vi.stubGlobal('crypto', { getRandomValues })
    expect(secureNonce(4)).toEqual(new Uint8Array([7, 7, 7, 7]))
    expect(secureNonce(0)).toHaveLength(0)
    expect(getRandomValues).toHaveBeenCalledTimes(2)
  })

  it.each([undefined, {}])(
    'throws rather than give predictable bytes when crypto is %j',
    (crypto) => {
      vi.stubGlobal('crypto', crypto)
      expect(() => secureNonce(16)).toThrow(
        'secure RNG unavailable: globalThis.crypto.getRandomValues is required'
      )
    }
  )
})
