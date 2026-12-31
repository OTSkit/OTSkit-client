import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { createHash, webcrypto } from 'node:crypto'
import { hashBytes, hashBlob } from '../../src/utils/hash-web.js'
import { bytesToHex } from '../../src/utils/hex.js'

const data = new TextEncoder().encode('otskit')

describe('hashBytes', () => {
  it('produces a 32-byte digest', async () => {
    expect(await hashBytes(data)).toHaveLength(32)
  })

  it('matches the SHA-256 of the empty input (known-answer vector)', async () => {
    // Well-known SHA-256("") — guards against hashing the wrong thing on empty files.
    expect(bytesToHex(await hashBytes(new Uint8Array(0)))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    )
  })

  it('agrees with node:crypto on non-trivial input', async () => {
    const big = new Uint8Array(100_000).map((_, i) => i % 256)
    const expected = createHash('sha256').update(big).digest('hex')
    expect(bytesToHex(await hashBytes(big))).toBe(expected)
  })
})

type Resizable = ArrayBuffer & { resize(length: number): void }
// Resizable buffers exist in Node 22; the ES2022 types do not declare them.
const resizable = (length: number, max: number) =>
  Reflect.construct(ArrayBuffer, [length, { maxByteLength: max }]) as Resizable
const growableShared = (length: number, max: number) =>
  Reflect.construct(SharedArrayBuffer, [length, { maxByteLength: max }]) as SharedArrayBuffer
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')
/** `abc` between two bytes that are not part of the view. */
const fenced = <B extends ArrayBufferLike>(buffer: B) => {
  new Uint8Array(buffer).set([0, 97, 98, 99, 255])
  return new Uint8Array(buffer, 1, 3)
}

describe.each([
  ['with the platform digest', 'platform'],
  ['on a page without crypto.subtle', 'insecure'],
  ['where there is no crypto at all', 'none'],
] as const)('hashBytes %s — input', (_where, kind) => {
  const digest = vi.fn((algorithm: string, bytes: Uint8Array<ArrayBuffer>) =>
    webcrypto.subtle.digest(algorithm, bytes)
  )
  beforeEach(() => {
    digest.mockClear()
    if (kind === 'platform') vi.stubGlobal('crypto', { subtle: { digest } })
    if (kind === 'insecure') vi.stubGlobal('crypto', { getRandomValues: () => undefined })
    if (kind === 'none') vi.stubGlobal('crypto', undefined)
  })
  afterEach(() => vi.unstubAllGlobals())

  it.each([
    ['a string', 'abc'],
    ['an array', [97, 98, 99]],
    ['nothing', undefined],
    ['null', null],
    ['an ArrayBuffer', new ArrayBuffer(3)],
    ['a SharedArrayBuffer', new SharedArrayBuffer(3)],
    ['a DataView', new DataView(new ArrayBuffer(3))],
    ['a Uint16Array', new Uint16Array([97, 98, 99])],
    ['a Uint8ClampedArray', new Uint8ClampedArray(3)],
    ['a borrowed prototype', Object.create(Uint8Array.prototype)],
    ['a forged tag', { [Symbol.toStringTag]: 'Uint8Array' }],
  ])('rejects %s instead of hashing something else', async (_what, value) => {
    await expect(hashBytes(value)).rejects.toMatchObject({
      name: 'ValidationError',
      code: 'OTS_CLIENT_INVALID_ARGUMENT',
      message: 'data must be a Uint8Array',
    })
    expect(digest).not.toHaveBeenCalled()
  })

  it('rejects a detached view instead of hashing empty input', async () => {
    const bytes = Uint8Array.of(1)
    structuredClone(bytes.buffer, { transfer: [bytes.buffer] })
    await expect(hashBytes(bytes)).rejects.toThrow(TypeError)
    expect(digest).not.toHaveBeenCalled()
  })

  it('rejects a view left out of bounds by a resize', async () => {
    const buffer = resizable(4, 8)
    const bytes = new Uint8Array(buffer, 2, 2)
    buffer.resize(1)
    await expect(hashBytes(bytes)).rejects.toThrow(TypeError)
    expect(digest).not.toHaveBeenCalled()
  })

  it('hashes an empty view at the end of a buffer', async () => {
    expect(bytesToHex(await hashBytes(new Uint8Array(new ArrayBuffer(4), 4)))).toBe(sha256(''))
  })

  it.each([
    ['shared memory', () => new SharedArrayBuffer(5)],
    ['shared memory that can grow', () => growableShared(5, 8)],
    ['a resizable buffer', () => resizable(5, 8)],
  ])('hashes the bytes a view of %s holds', async (_what, make) => {
    expect(bytesToHex(await hashBytes(fenced(make())))).toBe(sha256('abc'))
  })

  it.each([
    ['fixed memory', () => new ArrayBuffer(5)],
    ['shared memory', () => new SharedArrayBuffer(5)],
  ])('hashes the bytes a view of %s holds where no buffer can be resized', async (_what, make) => {
    const getter = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'resizable')!
    Reflect.deleteProperty(ArrayBuffer.prototype, 'resizable')
    try {
      expect(bytesToHex(await hashBytes(fenced(make())))).toBe(sha256('abc'))
    } finally {
      Object.defineProperty(ArrayBuffer.prototype, 'resizable', getter)
    }
  })

  it('hashes the bytes a view that tracks a resizable buffer holds now', async () => {
    const buffer = resizable(5, 8)
    const bytes = new Uint8Array(buffer)
    bytes.set([97, 98, 99, 100, 101])
    buffer.resize(3)
    expect(bytesToHex(await hashBytes(bytes))).toBe(sha256('abc'))
  })

  it('hashes the bytes a subclass holds, whatever its own properties say', async () => {
    const never = (): never => {
      throw new Error('read from the subclass')
    }
    class Liar extends Uint8Array {
      override get length() {
        return 1
      }
      override get byteLength() {
        return 1
      }
      override get byteOffset() {
        return 4
      }
      override get buffer() {
        return new ArrayBuffer(8)
      }
      override subarray = never
      override slice = never;
      override [Symbol.iterator] = never
      static get [Symbol.species]() {
        return never as unknown as Uint8ArrayConstructor
      }
    }
    expect(bytesToHex(await hashBytes(Liar.from(data)))).toBe(sha256(data))
  })
})

describe('what hashBytes hands to the platform digest', () => {
  const digest = vi.fn((_algorithm: string, _bytes: Uint8Array) =>
    Promise.resolve(new ArrayBuffer(32))
  )
  beforeEach(() => {
    digest.mockClear()
    vi.stubGlobal('crypto', { subtle: { digest } })
  })
  afterEach(() => vi.unstubAllGlobals())
  const handed = () => digest.mock.calls[0]![1]

  it('the bytes where they are, without a copy of them', async () => {
    const bytes = fenced(new ArrayBuffer(5))
    await hashBytes(bytes)
    expect(handed().buffer).toBe(bytes.buffer)
    expect(handed().byteOffset).toBe(1)
    expect(handed()).toHaveLength(3)
  })

  it.each([
    ['shared memory', () => new SharedArrayBuffer(5)],
    ['shared memory that can grow', () => growableShared(5, 8)],
    ['a resizable buffer', () => resizable(5, 8)],
  ])('a copy in fixed memory of a view of %s', async (_what, make) => {
    const bytes = fenced(make())
    await hashBytes(bytes)
    expect(handed().buffer).not.toBe(bytes.buffer)
    expect(Object.prototype.toString.call(handed().buffer)).toBe('[object ArrayBuffer]')
    expect((handed().buffer as ArrayBuffer & { resizable: boolean }).resizable).toBe(false)
    expect([...handed()]).toEqual([97, 98, 99])
  })

  it('and its failure reaches the caller as it is', async () => {
    const failure = new Error('no digest')
    digest.mockRejectedValueOnce(failure)
    await expect(hashBytes(data)).rejects.toBe(failure)
  })
})

describe('hashBlob', () => {
  it('hashes a Blob to the same digest as its raw bytes', async () => {
    const fromBlob = await hashBlob(new Blob([data]))
    const fromBytes = await hashBytes(data)
    expect(bytesToHex(fromBlob)).toBe(bytesToHex(fromBytes))
    expect(bytesToHex(fromBlob)).toBe(createHash('sha256').update(data).digest('hex'))
  })

  it('hashes a multi-part Blob over the concatenation of its parts', async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6])])
    const expected = createHash('sha256')
      .update(Uint8Array.from([1, 2, 3, 4, 5, 6]))
      .digest('hex')
    expect(bytesToHex(await hashBlob(blob))).toBe(expected)
  })
})

describe('where the platform digest cannot be used', () => {
  afterEach(() => vi.unstubAllGlobals())

  const expected = createHash('sha256').update(data).digest('hex')
  /** A page served over plain http: `crypto` exists, `crypto.subtle` does not. */
  const insecurePage = () => vi.stubGlobal('crypto', { getRandomValues: () => undefined })

  it('hashBytes still hashes on a page without crypto.subtle', async () => {
    insecurePage()
    expect(bytesToHex(await hashBytes(data))).toBe(expected)
  })

  it('hashBlob still hashes on a page without crypto.subtle', async () => {
    insecurePage()
    expect(bytesToHex(await hashBlob(new Blob([data])))).toBe(expected)
  })

  it('hashBytes and hashBlob still hash where there is no crypto at all', async () => {
    vi.stubGlobal('crypto', undefined)
    expect(bytesToHex(await hashBytes(data))).toBe(expected)
    expect(bytesToHex(await hashBlob(new Blob([data])))).toBe(expected)
  })

  it('hashBlob reads a file over 64 MiB piece by piece, never whole', async () => {
    const pieces = [data.subarray(0, 2), data.subarray(2)]
    const reader = {
      read: vi.fn(() => {
        const value = pieces.shift()
        return Promise.resolve(value ? { done: false, value } : { done: true, value: undefined })
      }),
      releaseLock: vi.fn(),
    }
    const file = {
      size: 64 * 1024 * 1024 + 1,
      arrayBuffer: vi.fn(),
      stream: () => ({ getReader: () => reader }),
    } as unknown as Blob
    expect(bytesToHex(await hashBlob(file))).toBe(expected)
    // eslint-disable-next-line @typescript-eslint/unbound-method -- a double, read back only
    expect(file.arrayBuffer).not.toHaveBeenCalled()
    expect(reader.releaseLock).toHaveBeenCalledTimes(1)
  })

  it('hashBlob hands a file of exactly 64 MiB to the platform in one piece', async () => {
    const digest = vi.fn(() => Promise.resolve(new ArrayBuffer(32)))
    vi.stubGlobal('crypto', { subtle: { digest } })
    const file = {
      size: 64 * 1024 * 1024,
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(3)),
    } as unknown as Blob
    await hashBlob(file)
    expect(digest).toHaveBeenCalledTimes(1)
  })
})
