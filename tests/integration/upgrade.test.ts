/** Integration tests for upgrade() — canonical OTS protocol. */
import { describe, it, expect } from 'vitest'
import { http, HttpResponse } from 'msw'
import { server } from '../mocks/server.js'
import { OpenTimestampsClient } from '../../src/client.js'
import { UpgradeError, ValidationError } from '../../src/errors.js'
import { DetachedTimestampFile, OpSHA256, makePending, makeUnknown } from '@otskit/core'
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
const NOT_YET = 'No calendar has confirmed the timestamp yet (Bitcoin not yet mined)'

const queryOf = (url: string, hex = COMMITMENT_HEX) => `GET ${url}/timestamp/${hex}`

/** The calendar confirms with Bitcoin, but only for the exact commitment of the pending leaf. */
const confirms = (url: string) =>
  http.get(`${url}/timestamp/${COMMITMENT_HEX}`, () => {
    const b = bitcoinResponseFor(INCOMPLETE_COMMITMENT, BITCOIN_HEIGHT)
    return HttpResponse.arrayBuffer(
      b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
    )
  })
const answers = (url: string, status: number) =>
  http.get(`${url}/timestamp/:hex`, () => new HttpResponse(null, { status }))

const INCOMPLETE = {
  fileDigest: 'aa'.repeat(32),
  attestations: [`pending ${ALICE}`, `pending ${BOB}`],
}
const UPGRADED = {
  fileDigest: 'aa'.repeat(32),
  attestations: [`bitcoin ${BITCOIN_HEIGHT}`, `pending ${ALICE}`, `pending ${BOB}`],
}

const client = (logger = recordingLogger()) =>
  new OpenTimestampsClient({
    calendars: [ALICE, BOB],
    logger,
    resilience: { retries: { enabled: false } },
  })
const incomplete = () => Buffer.from(FAKE_INCOMPLETE_OTS)

describe('upgrade() - Integration', () => {
  it('merges the Bitcoin attestation a calendar returns and keeps everything the proof had', async () => {
    server.use(confirms(ALICE))
    const requests = recordRequests()
    const upgraded = await client().upgrade(incomplete())
    expect(upgraded).toBeInstanceOf(Buffer)
    expect(describeProof(upgraded)).toEqual(UPGRADED)
    // Every pending attestation is queried, with the commitment of the leaf that holds it.
    expect(requests).toEqual([queryOf(ALICE), queryOf(BOB)])
  })

  it('does not modify the proof it was given', async () => {
    server.use(confirms(ALICE))
    const input = incomplete()
    await client().upgrade(input)
    expect(describeProof(input)).toEqual(INCOMPLETE)
    expect(input.equals(Buffer.from(FAKE_INCOMPLETE_OTS))).toBe(true)
  })

  it('throws UpgradeError when every calendar answers and none has confirmed', async () => {
    const requests = recordRequests()
    const error = await client()
      .upgrade(incomplete())
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(UpgradeError)
    expect((error as Error).message).toBe(NOT_YET)
    expect(error).toHaveProperty('code', 'OTS_CLIENT_UPGRADE_FAILED')
    expect(requests).toEqual([queryOf(ALICE), queryOf(BOB)])
  })

  it('returns an equal proof without any request when it is already complete', async () => {
    const requests = recordRequests()
    const logger = recordingLogger()
    const result = await client(logger).upgrade(Buffer.from(FAKE_COMPLETE_OTS))
    expect(result.equals(Buffer.from(FAKE_COMPLETE_OTS))).toBe(true)
    expect(requests).toEqual([])
    expect(logger.lines).toContain('info: Proof already complete; nothing to upgrade')
  })

  it('reports calendars that fail with 503 the same way as "not yet" (today: see U2)', async () => {
    server.use(answers(ALICE, 503), answers(BOB, 503))
    const requests = recordRequests()
    const logger = recordingLogger()
    const error = await client(logger)
      .upgrade(incomplete())
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(UpgradeError)
    expect((error as Error).message).toBe(NOT_YET)
    expect(error).toHaveProperty('code', 'OTS_CLIENT_UPGRADE_FAILED')
    expect(requests).toEqual([queryOf(ALICE), queryOf(BOB)])
    expect(logger.lines.filter((l) => l.startsWith('warn'))).toEqual([
      `warn: Failed to query ${ALICE}: HTTP 503: Service Unavailable`,
      `warn: Failed to query ${BOB}: HTTP 503: Service Unavailable`,
    ])
  })

  it('skips a corrupt calendar response and still merges the valid one', async () => {
    server.use(
      http.get(`${ALICE}/timestamp/:hex`, () =>
        HttpResponse.arrayBuffer(new Uint8Array([0xff, 0xff, 0xff]).buffer)
      ),
      confirms(BOB)
    )
    const requests = recordRequests()
    const logger = recordingLogger()
    const upgraded = await client(logger).upgrade(incomplete())
    expect(describeProof(upgraded)).toEqual(UPGRADED)
    expect(requests).toEqual([queryOf(ALICE), queryOf(BOB)])
    expect(logger.lines.filter((l) => l.startsWith('warn: Failed to query'))).toHaveLength(1)
  })

  it('a 404 is the quiet "not yet": logged at debug, never as a failed query', async () => {
    server.use(answers(ALICE, 404), confirms(BOB))
    const logger = recordingLogger()
    const upgraded = await client(logger).upgrade(incomplete())
    expect(describeProof(upgraded)).toEqual(UPGRADED)
    expect(logger.lines).toContain(`debug: Calendar ${ALICE} has not confirmed yet`)
    expect(logger.lines.filter((l) => l.startsWith('warn'))).toEqual([])
  })

  it('throws UpgradeError when both calendars answer 404', async () => {
    server.use(answers(ALICE, 404), answers(BOB, 404))
    await expect(client().upgrade(incomplete())).rejects.toThrow(NOT_YET)
  })

  it('throws ValidationError, with the parser error as cause, for bytes that are not a proof', async () => {
    const error = await client()
      .upgrade(Buffer.from('invalid binary data'))
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ValidationError)
    expect(error).toHaveProperty('code', 'OTS_CLIENT_INVALID_PROOF')
    expect((error as ValidationError).cause).toBeInstanceOf(Error)
  })

  it('never queries a pending attestation outside the allowlist', async () => {
    const dtf = DetachedTimestampFile.fromHash(new OpSHA256(), new Uint8Array(32).fill(0x11))
    dtf.timestamp.add(new OpSHA256()).addAttestation(makePending('https://evil.example.com'))
    server.use(http.get('https://evil.example.com/timestamp/:hex', () => new HttpResponse(null)))
    const requests = recordRequests()
    const logger = recordingLogger()
    await expect(client(logger).upgrade(Buffer.from(dtf.serializeToBytes()))).rejects.toThrow(
      NOT_YET
    )
    expect(requests).toEqual([])
    expect(logger.lines).toContain(
      'warn: Ignoring attestation from non-whitelisted calendar https://evil.example.com'
    )
  })

  it('needs no logger for a 404 or for an attestation outside the allowlist', async () => {
    const dtf = DetachedTimestampFile.fromHash(new OpSHA256(), new Uint8Array(32).fill(0x22))
    const leaf = dtf.timestamp.add(new OpSHA256())
    leaf.addAttestation(makePending('https://evil.example.com'))
    leaf.addAttestation(makePending(ALICE))
    server.use(answers(ALICE, 404))
    await expect(
      new OpenTimestampsClient({ calendars: [ALICE, BOB] }).upgrade(
        Buffer.from(dtf.serializeToBytes())
      )
    ).rejects.toThrow(NOT_YET)
  })

  it('queries the pending attestation that sits next to one of an unknown kind', async () => {
    const dtf = DetachedTimestampFile.fromHash(new OpSHA256(), new Uint8Array(32).fill(0x33))
    const leaf = dtf.timestamp.add(new OpSHA256())
    leaf.addAttestation(
      makeUnknown(new Uint8Array([0xde, 0xad, 0, 0, 0, 0, 0, 0]), new Uint8Array(0))
    )
    leaf.addAttestation(makePending(ALICE))
    const requests = recordRequests()
    await expect(client().upgrade(Buffer.from(dtf.serializeToBytes()))).rejects.toThrow(NOT_YET)
    expect(requests).toEqual([queryOf(ALICE, Buffer.from(leaf.getDigest()).toString('hex'))])
  })
})
