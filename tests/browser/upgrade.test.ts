/** Integration tests for the browser client's upgrade() — same protocol path as Node, Uint8Array in/out. */
import { describe, it, expect } from 'vitest'
import { http, HttpResponse } from 'msw'
import { server } from '../mocks/server.js'
import { OpenTimestampsBrowserClient } from '../../src/browser.js'
import { UpgradeError, ValidationError } from '../../src/errors.js'
import {
  FAKE_INCOMPLETE_OTS,
  FAKE_COMPLETE_OTS,
  INCOMPLETE_COMMITMENT,
  bitcoinResponseFor,
  BITCOIN_HEIGHT,
} from '../mocks/handlers.js'
import { describeProof, recordRequests, recordingLogger } from '../mocks/inspect.js'

const ALICE = 'https://alice.btc.calendar.opentimestamps.org'
const BOB = 'https://bob.btc.calendar.opentimestamps.org'
const COMMITMENT_HEX = Buffer.from(INCOMPLETE_COMMITMENT).toString('hex')

const confirms = (url: string) =>
  http.get(`${url}/timestamp/${COMMITMENT_HEX}`, () => {
    const b = bitcoinResponseFor(INCOMPLETE_COMMITMENT, BITCOIN_HEIGHT)
    return HttpResponse.arrayBuffer(
      b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
    )
  })

describe('OpenTimestampsBrowserClient.upgrade()', () => {
  it('merges the Bitcoin attestation and returns a plain Uint8Array, not a Buffer', async () => {
    server.use(confirms(ALICE))
    const upgraded = await new OpenTimestampsBrowserClient().upgrade(
      new Uint8Array(FAKE_INCOMPLETE_OTS)
    )
    expect(Object.getPrototypeOf(upgraded)).toBe(Uint8Array.prototype)
    expect(describeProof(upgraded)).toEqual({
      fileDigest: 'aa'.repeat(32),
      attestations: [`bitcoin ${BITCOIN_HEIGHT}`, `pending ${ALICE}`, `pending ${BOB}`],
    })
  })

  it('throws UpgradeError after asking both calendars when none has confirmed', async () => {
    const requests = recordRequests()
    await expect(
      new OpenTimestampsBrowserClient().upgrade(new Uint8Array(FAKE_INCOMPLETE_OTS))
    ).rejects.toThrow(UpgradeError)
    expect(requests).toEqual([
      `GET ${ALICE}/timestamp/${COMMITMENT_HEX}`,
      `GET ${BOB}/timestamp/${COMMITMENT_HEX}`,
    ])
  })

  it('returns a copy equal to the proof, without requests, when it is already complete', async () => {
    const requests = recordRequests()
    const complete = new Uint8Array(FAKE_COMPLETE_OTS)
    const result = await new OpenTimestampsBrowserClient().upgrade(complete)
    expect(Array.from(result)).toEqual(Array.from(FAKE_COMPLETE_OTS))
    expect(result).not.toBe(complete)
    expect(requests).toEqual([])
  })

  it('throws ValidationError for an invalid .ots format', async () => {
    await expect(
      new OpenTimestampsBrowserClient().upgrade(new TextEncoder().encode('invalid binary data'))
    ).rejects.toThrow(ValidationError)
  })

  it('writes to the logger it is given', async () => {
    const logger = recordingLogger()
    await new OpenTimestampsBrowserClient({ logger }).upgrade(new Uint8Array(FAKE_COMPLETE_OTS))
    expect(logger.lines).toEqual(['info: Proof already complete; nothing to upgrade'])
  })
})
