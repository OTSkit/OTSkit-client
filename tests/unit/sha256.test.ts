/** The chunked SHA-256 the browser entry uses where the platform digest cannot be. */
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { sha256Stream } from '../../src/utils/sha256.js'

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')
const reference = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

describe('sha256Stream', () => {
  it('gives the FIPS 180-4 digest of "abc"', () => {
    const state = sha256Stream()
    state.update(new TextEncoder().encode('abc'))
    expect(hex(state.digest())).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    )
  })

  // The sizes around the padding and block boundaries, each cut where a piece can end.
  it.each([0, 1, 55, 56, 63, 64, 65, 119, 120, 127, 128, 1000, 65537])(
    'agrees with node:crypto on %i bytes however they are cut in two',
    (size) => {
      const message = new Uint8Array(size).map((_, i) => i * 7 + size)
      for (const cut of [0, 1, 63, 64, 65, size >> 1].map((at) => Math.min(at, size))) {
        const state = sha256Stream()
        state.update(message.subarray(0, cut))
        state.update(message.subarray(cut))
        expect(hex(state.digest()), `cut at ${cut}`).toBe(reference(message))
      }
    }
  )

  // See tests/fixtures/nist-shavs/README.md. A zero-length message is written `00`.
  it.each([
    { file: 'SHA256ShortMsg.rsp', count: 65 },
    { file: 'SHA256LongMsg.rsp', count: 64 },
  ])('gives the NIST digest of every message of $file, whole and in pieces', ({ file, count }) => {
    const text = readFileSync(new URL(`../fixtures/nist-shavs/${file}`, import.meta.url), 'utf8')
    const vectors = [
      ...text.matchAll(/Len = (?<len>\d+)\r?\nMsg = (?<msg>[0-9a-f]+)\r?\nMD = (?<md>[0-9a-f]+)/g),
    ].map(({ groups }) => groups as { len: string; msg: string; md: string })
    expect(vectors).toHaveLength(count)
    for (const { len, msg, md } of vectors) {
      const message = Buffer.from(len === '0' ? '' : msg, 'hex')
      expect(message).toHaveLength(Number(len) / 8)
      for (const piece of [message.length || 1, 1, 63, 64, 65]) {
        const state = sha256Stream()
        for (let at = 0; at < message.length; at += piece) {
          state.update(message.subarray(at, at + piece))
        }
        expect(hex(state.digest()), `${len} bits in pieces of ${piece}`).toBe(md)
      }
    }
  })

  it('reads a piece that is a view into a larger buffer from its own offset', () => {
    const whole = new Uint8Array(300).map((_, i) => i)
    const state = sha256Stream()
    state.update(whole.subarray(100, 250))
    expect(hex(state.digest())).toBe(reference(whole.slice(100, 250)))
  })

  // A message over 512 MB, whose bit count passes 32 bits, is hashed in scripts/browser-smoke.mjs:
  // here the coverage instrumentation makes that take minutes.
})
