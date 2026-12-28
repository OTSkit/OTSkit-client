import { describe, it, expect, vi } from 'vitest'
import { createHash, Hash } from 'crypto'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { hashBuffer, hashFile } from '../../src/index.js'

const sha256 = (data: string) => createHash('sha256').update(data).digest()

describe('hashBuffer', () => {
  it('returns SHA-256 of a Buffer as Buffer', () => {
    const input = Buffer.from('hello')
    const result = hashBuffer(input)
    expect(result).toBeInstanceOf(Buffer)
    expect(result.toString('hex')).toBe(sha256('hello').toString('hex'))
  })

  it('returns SHA-256 of a Uint8Array as Buffer', () => {
    const input = new TextEncoder().encode('hello')
    const result = hashBuffer(input)
    expect(result.toString('hex')).toBe(sha256('hello').toString('hex'))
  })

  it('hashes the bytes where they are, without a copy of them', () => {
    const bytes = Uint8Array.of(0, 97, 98, 99, 255)
    const view = bytes.subarray(1, 4)
    const update = vi.spyOn(Hash.prototype, 'update')
    try {
      expect(hashBuffer(view).toString('hex')).toBe(sha256('abc').toString('hex'))
      expect(update.mock.calls[0]?.[0]).toBe(view)
    } finally {
      update.mockRestore()
    }
  })

  it('hashes the bytes a subclass holds, whatever its own properties say', () => {
    class Liar extends Uint8Array {
      override get length() {
        return 1
      }
      override get byteLength() {
        return 1
      }
      override get byteOffset() {
        return 2
      }
      override get buffer() {
        return new ArrayBuffer(9)
      }
    }
    const result = hashBuffer(Liar.from(new TextEncoder().encode('hello')))
    expect(result.toString('hex')).toBe(sha256('hello').toString('hex'))
  })

  it('returns correct hash for empty input', () => {
    const result = hashBuffer(Buffer.alloc(0))
    // SHA-256 of the empty string
    expect(result.toString('hex')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    )
  })
})

describe('hashBuffer — input', () => {
  it.each([
    ['a string', 'abc'],
    ['an array', [1, 2, 3]],
    ['nothing', undefined],
    ['a DataView', new DataView(new ArrayBuffer(2))],
    ['a Uint16Array', new Uint16Array([1])],
    [
      'a Float64Array with the prototype of Uint8Array',
      Object.setPrototypeOf(new Float64Array([1.5, 300]), Uint8Array.prototype),
    ],
  ])('rejects %s instead of hashing something else', (_what, value) => {
    expect(() => hashBuffer(value as unknown as Uint8Array)).toThrow(
      expect.objectContaining({ name: 'ValidationError', code: 'OTS_CLIENT_INVALID_ARGUMENT' })
    )
  })
})

describe('hashBuffer — a view with no bytes behind it', () => {
  it('rejects a detached view instead of hashing empty input', () => {
    const bytes = Uint8Array.of(1)
    structuredClone(bytes.buffer, { transfer: [bytes.buffer] })
    expect(() => hashBuffer(bytes)).toThrow(TypeError)
  })

  it('rejects a view left out of bounds by a resize', () => {
    // Resizable buffers exist in Node 22; the ES2022 types do not declare them.
    const buffer = Reflect.construct(ArrayBuffer, [4, { maxByteLength: 8 }]) as ArrayBuffer & {
      resize(length: number): void
    }
    const bytes = new Uint8Array(buffer, 2, 2)
    buffer.resize(1)
    expect(() => hashBuffer(bytes)).toThrow(TypeError)
  })
})

describe('hashFile', () => {
  it('returns SHA-256 of a file as Buffer', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'otskit-'))
    const path = join(dir, 'hash.txt')
    writeFileSync(path, 'hello')
    try {
      const result = await hashFile(path)
      expect(result).toBeInstanceOf(Buffer)
      expect(result.toString('hex')).toBe(sha256('hello').toString('hex'))
    } finally {
      rmSync(dir, { recursive: true })
    }
  })

  it('rejects for a non-existent file', async () => {
    await expect(hashFile('/does/not/exist/otskit-test.txt')).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })
})
