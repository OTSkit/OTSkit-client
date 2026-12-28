import { describe, it, expect } from 'vitest'
import { OpenTimestampsClient } from '../../src/client.js'
import { OpenTimestampsBrowserClient } from '../../src/browser.js'
import { ValidationError } from '../../src/errors.js'

const notBytes: Array<[string, unknown]> = [
  ['an array of numbers', [0, 79, 112]],
  ['a string', 'abc'],
  ['a number', 5],
  ['an ArrayBuffer', new ArrayBuffer(4)],
  ['a Uint16Array', new Uint16Array(4)],
  ['null', null],
  ['undefined', undefined],
  // Values that look like a Uint8Array to `instanceof` or to `Object.prototype.toString`.
  ['an object with the prototype of Uint8Array', Object.create(Uint8Array.prototype)],
  [
    'a Float64Array with the prototype of Uint8Array',
    Object.setPrototypeOf(new Float64Array(4), Uint8Array.prototype),
  ],
  [
    'a DataView that names itself Uint8Array',
    Object.defineProperty(new DataView(new ArrayBuffer(4)), Symbol.toStringTag, {
      value: 'Uint8Array',
    }),
  ],
  ['a Proxy of a Uint8Array', new Proxy(new Uint8Array(4), {})],
]

describe('a proof is a Uint8Array', () => {
  const node = new OpenTimestampsClient()
  const browser = new OpenTimestampsBrowserClient()
  const rejected = new ValidationError('Proof must be a Uint8Array')

  it.each(notBytes)('upgrade rejects %s', async (_label, value) => {
    await expect(node.upgrade(value as never)).rejects.toThrow(rejected)
  })

  it.each(notBytes)('verify rejects %s', async (_label, value) => {
    await expect(node.verify(value as never)).rejects.toThrow(rejected)
  })

  it.each(notBytes)('the browser upgrade rejects %s', async (_label, value) => {
    await expect(browser.upgrade(value as never)).rejects.toThrow(rejected)
  })

  it('bytes that are not an .ots file are reported as a bad proof format, with the cause', async () => {
    const error: unknown = await node.upgrade(Buffer.from([1, 2, 3])).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ValidationError)
    expect(error).toHaveProperty('code', 'OTS_CLIENT_INVALID_PROOF')
    expect((error as ValidationError).cause).toBeInstanceOf(Error)
  })
})

describe('the expected hash of verify', () => {
  const node = new OpenTimestampsClient()

  it('a malformed expected hash is reported before the proof is parsed', async () => {
    await expect(node.verify(Buffer.from([1, 2, 3]), 'zz')).rejects.toThrow(/Hash must be/)
  })

  it.each([
    ['null', null],
    ['an array of numbers', Array(32).fill(0)],
    ['a number', 5],
  ])('%s is not an expected hash', async (_label, value) => {
    await expect(node.verify(Buffer.from([1, 2, 3]), value as never)).rejects.toThrow(
      /Hash must be/
    )
  })
})
