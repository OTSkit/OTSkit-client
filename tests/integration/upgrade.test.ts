/** Integration tests for upgrade() — canonical OTS protocol. */
import { describe, it, expect } from 'vitest'
import { http, HttpResponse } from 'msw'
import { server } from '../mocks/server.js'
import { OpenTimestampsClient } from '../../src/client.js'
import { UpgradeError, ValidationError } from '../../src/errors.js'
import {
  DetachedTimestampFile,
  OpAppend,
  OpReverse,
  OpSHA256,
  Timestamp,
  makeBitcoin,
  makeLitecoin,
  makePending,
  makeUnknown,
} from '@otskit/core'
import {
  FAKE_INCOMPLETE_OTS,
  FAKE_COMPLETE_OTS,
  INCOMPLETE_COMMITMENT,
  bitcoinResponseFor,
  heavyResponseFor,
  COSTLY_OTS,
  pendingResponseFor,
  BITCOIN_HEIGHT,
} from '../mocks/handlers.js'
import { describeProof, recordRequests, recordingLogger } from '../mocks/inspect.js'

const ALICE = 'https://alice.btc.calendar.opentimestamps.org'
const BOB = 'https://bob.btc.calendar.opentimestamps.org'
const COMMITMENT_HEX = Buffer.from(INCOMPLETE_COMMITMENT).toString('hex')

const queryOf = (url: string, hex = COMMITMENT_HEX) => `GET ${url}/timestamp/${hex}`

const hexOf = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')
const bodyOf = (b: Uint8Array) =>
  HttpResponse.arrayBuffer(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer)

/** The calendar confirms with Bitcoin, but only for this exact commitment. */
const confirmsFor = (url: string, commitment: Uint8Array) =>
  http.get(`${url}/timestamp/${hexOf(commitment)}`, () =>
    bodyOf(bitcoinResponseFor(commitment, BITCOIN_HEIGHT))
  )
/** The same, for the commitment of the pending leaf of the shared incomplete proof. */
const confirms = (url: string) => confirmsFor(url, INCOMPLETE_COMMITMENT)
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
const proofOver = (fill: number) =>
  DetachedTimestampFile.fromHash(new OpSHA256(), new Uint8Array(32).fill(fill))
const bytesOf = (dtf: DetachedTimestampFile) => Buffer.from(dtf.serializeToBytes())

describe('upgrade() - Integration', () => {
  it('merges the Bitcoin attestation a calendar returns and keeps everything the proof had', async () => {
    server.use(confirms(ALICE))
    const requests = recordRequests()
    const result = await client().upgrade(incomplete())
    expect(result.proof).toBeInstanceOf(Buffer)
    expect(describeProof(result.proof)).toEqual(UPGRADED)
    expect(result).toMatchObject({ complete: true, changed: true, failures: [] })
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

  it('resolves with the same proof, not complete and not changed, when every calendar answers 404', async () => {
    server.use(answers(ALICE, 404), answers(BOB, 404))
    const requests = recordRequests()
    const result = await client().upgrade(incomplete())
    expect(result).toEqual({
      proof: incomplete(),
      complete: false,
      changed: false,
      failures: [],
    })
    expect(result.proof).toBeInstanceOf(Buffer)
    expect(requests).toEqual([queryOf(ALICE), queryOf(BOB)])
  })

  it('returns an equal proof without any request when it is already complete', async () => {
    const requests = recordRequests()
    const logger = recordingLogger()
    const result = await client(logger).upgrade(Buffer.from(FAKE_COMPLETE_OTS))
    expect(result).toEqual({
      proof: Buffer.from(FAKE_COMPLETE_OTS),
      complete: true,
      changed: false,
      failures: [],
    })
    expect(requests).toEqual([])
    expect(logger.lines).toContain('info: Proof already complete; nothing to upgrade')
  })

  it('rejects with UPGRADE_FAILED, naming each calendar and its error, when nothing is new and a calendar failed', async () => {
    server.use(answers(ALICE, 503), answers(BOB, 503))
    const requests = recordRequests()
    const logger = recordingLogger()
    const error = await client(logger)
      .upgrade(incomplete())
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(UpgradeError)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_UPGRADE_FAILED',
      failures: [
        { calendar: ALICE, error: { code: 'OTS_CLIENT_HTTP_ERROR', status: 503 } },
        { calendar: BOB, error: { code: 'OTS_CLIENT_HTTP_ERROR', status: 503 } },
      ],
    })
    expect((error as Error).message).not.toMatch(/mined|confirmed/)
    expect(requests).toEqual([queryOf(ALICE), queryOf(BOB)])
    expect(logger.lines.filter((l) => l.startsWith('warn'))).toEqual([
      `warn: Failed to query ${ALICE}: HTTP 503`,
      `warn: Failed to query ${BOB}: HTTP 503`,
    ])
  })

  it.each([
    ['HTTP 500', () => new HttpResponse(null, { status: 500 }), 'OTS_CLIENT_HTTP_ERROR'],
    ['HTTP 429', () => new HttpResponse(null, { status: 429 }), 'OTS_CLIENT_HTTP_ERROR'],
    ['no connection', () => HttpResponse.error(), 'OTS_CLIENT_NETWORK_ERROR'],
    [
      'bytes that are not a timestamp',
      () => HttpResponse.arrayBuffer(new Uint8Array([0xff, 0xff, 0xff]).buffer),
      'OTS_CLIENT_INVALID_CALENDAR_RESPONSE',
    ],
    ['an empty body', () => new HttpResponse(null), 'OTS_CLIENT_INVALID_CALENDAR_RESPONSE'],
    [
      'a response over the size limit',
      () => HttpResponse.arrayBuffer(new Uint8Array(20_000).buffer),
      'OTS_CLIENT_RESPONSE_TOO_LARGE',
    ],
  ])('a calendar answering with %s is a failure with its own code', async (_what, answer, code) => {
    server.use(http.get(`${ALICE}/timestamp/:hex`, answer), answers(BOB, 404))
    const error = await client()
      .upgrade(incomplete())
      .catch((e: unknown) => e)
    expect(error).toMatchObject({
      name: 'UpgradeError',
      code: 'OTS_CLIENT_UPGRADE_FAILED',
      failures: [{ calendar: ALICE, error: { code } }],
    })
  })

  it('a calendar that does not answer in time is a failure, and the next one is still asked', async () => {
    server.use(
      http.get(`${ALICE}/timestamp/:hex`, () => new Promise<never>(() => {})),
      answers(BOB, 404)
    )
    const requests = recordRequests()
    const error = await new OpenTimestampsClient({
      resilience: { attemptTimeoutMs: 20, retries: { enabled: false } },
    })
      .upgrade(incomplete())
      .catch((e: unknown) => e)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_UPGRADE_FAILED',
      failures: [{ calendar: ALICE, error: { code: 'OTS_CLIENT_TIMEOUT' } }],
    })
    expect(requests).toEqual([queryOf(ALICE), queryOf(BOB)])
  })

  it('asks again a calendar that says "too many requests", after the wait it names', async () => {
    server.use(
      http.get(
        `${ALICE}/timestamp/:hex`,
        () => new HttpResponse(null, { status: 429, headers: { 'Retry-After': '0' } }),
        { once: true }
      ),
      confirms(ALICE),
      answers(BOB, 404)
    )
    const requests = recordRequests()
    const result = await new OpenTimestampsClient({
      resilience: { retries: { backoff: { initialDelayMs: 0 } } },
    }).upgrade(incomplete())
    expect(result).toMatchObject({ complete: true, changed: true, failures: [] })
    // Both are asked at once; Alice is asked a second time.
    expect([...requests].sort()).toEqual([queryOf(ALICE), queryOf(ALICE), queryOf(BOB)])
  })

  it('does not wait longer than the request may last: the failure says how long the calendar asked for', async () => {
    server.use(
      http.get(
        `${ALICE}/timestamp/:hex`,
        () => new HttpResponse(null, { status: 429, headers: { 'Retry-After': '3600' } })
      ),
      answers(BOB, 404)
    )
    const requests = recordRequests()
    const error = await new OpenTimestampsClient().upgrade(incomplete()).catch((e: unknown) => e)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_UPGRADE_FAILED',
      failures: [{ calendar: ALICE, error: { status: 429, retryAfterMs: 3_600_000 } }],
    })
    expect(requests).toEqual([queryOf(ALICE), queryOf(BOB)])
  })

  it('an open circuit is a failure of that calendar without a request', async () => {
    server.use(answers(ALICE, 500), answers(BOB, 404))
    const tripping = new OpenTimestampsClient({
      resilience: {
        retries: { enabled: false },
        circuitBreaker: { enabled: true, failureThreshold: 1 },
      },
    })
    await tripping.upgrade(incomplete()).catch(() => undefined)
    const requests = recordRequests()
    const error = await tripping.upgrade(incomplete()).catch((e: unknown) => e)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_UPGRADE_FAILED',
      failures: [{ calendar: ALICE, error: { code: 'OTS_CLIENT_CIRCUIT_OPEN' } }],
    })
    expect(requests).toEqual([queryOf(BOB)])
  })

  it.each([
    [404, 500],
    [500, 404],
  ])(
    'one calendar saying %i and the other %i is a failure: the one that failed may be the one that knows',
    async (alice, bob) => {
      server.use(answers(ALICE, alice), answers(BOB, bob))
      const error = await client()
        .upgrade(incomplete())
        .catch((e: unknown) => e)
      expect(error).toMatchObject({
        code: 'OTS_CLIENT_UPGRADE_FAILED',
        failures: [{ calendar: alice === 500 ? ALICE : BOB, error: { status: 500 } }],
      })
    }
  )

  it('a calendar that answers with what the proof already has changes nothing and is no failure', async () => {
    server.use(
      http.get(`${ALICE}/timestamp/:hex`, () =>
        bodyOf(pendingResponseFor(INCOMPLETE_COMMITMENT, ALICE))
      ),
      answers(BOB, 404)
    )
    const result = await client().upgrade(incomplete())
    expect(result).toEqual({ proof: incomplete(), complete: false, changed: false, failures: [] })
  })

  it('gives back the bytes it was given when no calendar adds anything, not a rewriting', async () => {
    // Two branches at the root, written here in the order a writer is not supposed to use:
    // the proof is read all the same, and "changed" is about what it holds, not how it is written.
    const dtf = proofOver(0xaa)
    dtf.timestamp.add(new OpAppend(new Uint8Array([1]))).addAttestation(makePending(ALICE))
    dtf.timestamp.add(new OpAppend(new Uint8Array([2]))).addAttestation(makePending(BOB))
    const ordered = bytesOf(dtf)
    const first = ordered.indexOf(Buffer.from([0xff, 0xf0, 0x01, 0x01])) + 1
    const second = ordered.indexOf(Buffer.from([0xf0, 0x01, 0x02]), first)
    const swapped = Buffer.concat([
      ordered.subarray(0, first),
      ordered.subarray(second),
      ordered.subarray(first, second),
    ])
    expect(swapped).toHaveLength(ordered.length)
    server.use(answers(ALICE, 404), answers(BOB, 404))

    const result = await client().upgrade(swapped)

    expect(result).toEqual({ proof: swapped, complete: false, changed: false, failures: [] })
  })

  it('names the calendar that failed, with its error, next to what another calendar gave', async () => {
    server.use(
      http.get(`${ALICE}/timestamp/:hex`, () =>
        HttpResponse.arrayBuffer(new Uint8Array([0xff, 0xff, 0xff]).buffer)
      ),
      confirms(BOB)
    )
    const requests = recordRequests()
    const result = await client().upgrade(incomplete())
    expect(describeProof(result.proof)).toEqual(UPGRADED)
    expect(result).toMatchObject({ complete: true, changed: true })
    expect(requests).toEqual([queryOf(ALICE), queryOf(BOB)])
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]).toMatchObject({
      calendar: ALICE,
      error: { name: 'NetworkError', code: 'OTS_CLIENT_INVALID_CALENDAR_RESPONSE' },
    })
  })

  it('a 404 is the quiet "not yet": logged at debug, never as a failed query', async () => {
    server.use(answers(ALICE, 404), confirms(BOB))
    const logger = recordingLogger()
    const result = await client(logger).upgrade(incomplete())
    expect(describeProof(result.proof)).toEqual(UPGRADED)
    expect(result.failures).toEqual([])
    expect(logger.lines).toContain(`debug: Calendar ${ALICE} has not confirmed yet`)
    expect(logger.lines.filter((l) => /^(warn|error)/.test(l))).toEqual([])
  })

  it('throws ValidationError, with the parser error as cause, for bytes that are not a proof', async () => {
    const error = await client()
      .upgrade(Buffer.from('invalid binary data'))
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ValidationError)
    expect(error).toHaveProperty('code', 'OTS_CLIENT_INVALID_PROOF')
    expect((error as ValidationError).cause).toBeInstanceOf(Error)
  })

  it('rejects a proof that costs more to read than core lets a read cost, saying so', async () => {
    const requests = recordRequests()
    const error = await client()
      .upgrade(COSTLY_OTS)
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ValidationError)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_PROOF_TOO_COSTLY',
      cause: { code: 'OTS_READ_BUDGET_EXCEEDED' },
    })
    expect(requests).toEqual([])
  })

  it('rejects a proof of more than 1 MiB before reading it; one of exactly 1 MiB is read', async () => {
    const tooLarge = await client()
      .upgrade(new Uint8Array(1024 * 1024 + 1))
      .catch((e: unknown) => e)
    expect(tooLarge).toBeInstanceOf(ValidationError)
    expect(tooLarge).toMatchObject({
      code: 'OTS_CLIENT_PROOF_TOO_LARGE',
      message: 'Proof of 1048577 bytes is over the limit of 1048576',
    })
    // The size is the one the bytes have, not the one a property of their own says.
    const disguised = Object.defineProperty(new Uint8Array(1024 * 1024 + 1), 'length', { value: 1 })
    await expect(client().upgrade(disguised)).rejects.toMatchObject({
      code: 'OTS_CLIENT_PROOF_TOO_LARGE',
    })
    // At the limit the bytes reach the parser, which says they are not a proof.
    await expect(client().upgrade(new Uint8Array(1024 * 1024))).rejects.toMatchObject({
      code: 'OTS_CLIENT_INVALID_PROOF',
    })
  })

  it('never queries a pending attestation outside the allowlist', async () => {
    const dtf = DetachedTimestampFile.fromHash(new OpSHA256(), new Uint8Array(32).fill(0x11))
    dtf.timestamp.add(new OpSHA256()).addAttestation(makePending('https://evil.example.com'))
    server.use(http.get('https://evil.example.com/timestamp/:hex', () => new HttpResponse(null)))
    const requests = recordRequests()
    const logger = recordingLogger()
    const error = await client(logger)
      .upgrade(Buffer.from(dtf.serializeToBytes()))
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(UpgradeError)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_NO_CALENDAR_TO_ASK',
      failures: [
        {
          calendar: 'https://evil.example.com',
          error: {
            name: 'ValidationError',
            code: 'OTS_CLIENT_CALENDAR_NOT_ALLOWED',
            message: 'the calendar is not in the list this client may ask',
          },
        },
      ],
    })
    expect(requests).toEqual([])
    expect(logger.lines).toContain(
      'warn: Not asking https://evil.example.com: the calendar is not in the list this client may ask'
    )
  })

  it('needs no logger for a 404 or for an attestation outside the allowlist', async () => {
    const dtf = DetachedTimestampFile.fromHash(new OpSHA256(), new Uint8Array(32).fill(0x22))
    const leaf = dtf.timestamp.add(new OpSHA256())
    leaf.addAttestation(makePending('https://evil.example.com'))
    leaf.addAttestation(makePending(ALICE))
    server.use(answers(ALICE, 404))
    const result = await new OpenTimestampsClient({ calendars: [ALICE, BOB] }).upgrade(
      Buffer.from(dtf.serializeToBytes())
    )
    // The calendar that was not asked is listed, and does not turn "not yet" into a failed call.
    expect(result).toMatchObject({
      complete: false,
      changed: false,
      failures: [
        {
          calendar: 'https://evil.example.com',
          error: { code: 'OTS_CLIENT_CALENDAR_NOT_ALLOWED' },
        },
      ],
    })
  })

  it('queries the pending attestation that sits next to one of an unknown kind', async () => {
    const dtf = DetachedTimestampFile.fromHash(new OpSHA256(), new Uint8Array(32).fill(0x33))
    const leaf = dtf.timestamp.add(new OpSHA256())
    leaf.addAttestation(
      makeUnknown(new Uint8Array([0xde, 0xad, 0, 0, 0, 0, 0, 0]), new Uint8Array(0))
    )
    leaf.addAttestation(makePending(ALICE))
    const requests = recordRequests()
    server.use(answers(ALICE, 404))
    const result = await client().upgrade(Buffer.from(dtf.serializeToBytes()))
    expect(result).toMatchObject({ complete: false, changed: false })
    expect(requests).toEqual([queryOf(ALICE, Buffer.from(leaf.getDigest()).toString('hex'))])
  })

  describe('what counts as complete', () => {
    it('a Litecoin attestation does not complete the proof: its pending calendar is still asked', async () => {
      const dtf = proofOver(0x41)
      const leaf = dtf.timestamp.add(new OpSHA256())
      leaf.addAttestation(makePending(ALICE))
      dtf.timestamp.add(new OpAppend(new Uint8Array([1]))).addAttestation(makeLitecoin(100))
      server.use(confirmsFor(ALICE, leaf.getDigest()))
      const requests = recordRequests()
      const { proof: upgraded } = await client().upgrade(bytesOf(dtf))
      expect(requests).toEqual([queryOf(ALICE, hexOf(leaf.getDigest()))])
      expect(describeProof(upgraded).attestations).toEqual([
        `bitcoin ${BITCOIN_HEIGHT}`,
        'litecoin',
        `pending ${ALICE}`,
      ])
    })

    it.each([
      ['Litecoin', makeLitecoin(100)],
      ['an unknown kind', makeUnknown(new Uint8Array(8).fill(7), new Uint8Array([1]))],
    ])(
      'a proof with nothing but %s has no calendar to ask: NO_CALENDAR_TO_ASK, no request',
      async (_kind, attestation) => {
        const dtf = proofOver(0x42)
        dtf.timestamp.add(new OpSHA256()).addAttestation(attestation)
        const requests = recordRequests()
        const error = await client()
          .upgrade(bytesOf(dtf))
          .catch((e: unknown) => e)
        expect(error).toBeInstanceOf(UpgradeError)
        expect(error).toMatchObject({ code: 'OTS_CLIENT_NO_CALENDAR_TO_ASK', failures: [] })
        expect(requests).toEqual([])
      }
    )

    it('Bitcoin anywhere in the tree completes it: pending attestations in other branches are not asked', async () => {
      const dtf = proofOver(0x43)
      dtf.timestamp.add(new OpSHA256()).addAttestation(makePending(ALICE))
      dtf.timestamp
        .add(new OpAppend(new Uint8Array([1])))
        .add(new OpSHA256())
        .addAttestation(makeBitcoin(BITCOIN_HEIGHT))
      const requests = recordRequests()
      const result = await client().upgrade(bytesOf(dtf))
      expect(result.proof.equals(bytesOf(dtf))).toBe(true)
      expect(result).toMatchObject({ complete: true, changed: false })
      expect(requests).toEqual([])
    })

    it('askPending asks the pending calendars of a proof that already holds Bitcoin and merges what they have', async () => {
      const dtf = proofOver(0x45)
      const leaf = dtf.timestamp.add(new OpSHA256())
      leaf.addAttestation(makePending(ALICE))
      dtf.timestamp.add(new OpAppend(new Uint8Array([1]))).addAttestation(makeBitcoin(100))
      server.use(confirmsFor(ALICE, leaf.getDigest()))
      const requests = recordRequests()
      const result = await client().upgrade(bytesOf(dtf), { askPending: true })
      expect(requests).toEqual([queryOf(ALICE, hexOf(leaf.getDigest()))])
      expect(result).toMatchObject({ complete: true, changed: true, failures: [] })
      expect(describeProof(result.proof).attestations).toEqual([
        'bitcoin 100',
        `bitcoin ${BITCOIN_HEIGHT}`,
        `pending ${ALICE}`,
      ])
    })

    it('askPending with a calendar that has nothing new returns the same proof, still complete', async () => {
      const dtf = proofOver(0x46)
      dtf.timestamp.add(new OpSHA256()).addAttestation(makePending(ALICE))
      dtf.timestamp.add(new OpAppend(new Uint8Array([1]))).addAttestation(makeBitcoin(100))
      server.use(answers(ALICE, 404))
      const result = await client().upgrade(bytesOf(dtf), { askPending: true })
      expect(result).toEqual({ proof: bytesOf(dtf), complete: true, changed: false, failures: [] })
    })

    it('askPending on a proof with Bitcoin and no pending calendar: NO_CALENDAR_TO_ASK', async () => {
      const requests = recordRequests()
      const error = await client()
        .upgrade(Buffer.from(FAKE_COMPLETE_OTS), { askPending: true })
        .catch((e: unknown) => e)
      expect(error).toBeInstanceOf(UpgradeError)
      expect(error).toMatchObject({ code: 'OTS_CLIENT_NO_CALENDAR_TO_ASK' })
      expect(requests).toEqual([])
    })

    describe('the message says why the round could say nothing', () => {
      const OUTSIDE = 'https://outside.example.com'
      const messageOf = async (dtf: DetachedTimestampFile, options?: { askPending: boolean }) => {
        const error = await client()
          .upgrade(bytesOf(dtf), options)
          .catch((e: unknown) => e)
        expect(error).toBeInstanceOf(UpgradeError)
        return (error as UpgradeError).message
      }

      it('askPending on a proof with Bitcoin and no pending calendar does not say Bitcoin is missing', async () => {
        const dtf = proofOver(0x50)
        dtf.timestamp.add(new OpSHA256()).addAttestation(makeBitcoin(100))
        expect(await messageOf(dtf, { askPending: true })).toBe(
          'The proof names no calendar to ask'
        )
      })

      it('a proof with no pending attestation says it names no calendar to ask', async () => {
        const dtf = proofOver(0x51)
        dtf.timestamp.add(new OpSHA256()).addAttestation(makeLitecoin(100))
        expect(await messageOf(dtf)).toBe('The proof names no calendar to ask')
      })

      it.each([
        ['without Bitcoin', false],
        ['with Bitcoin and askPending', true],
      ])(
        'a proof whose pending calendars are all outside the list says so, %s',
        async (_label, bitcoin) => {
          const dtf = proofOver(0x52)
          dtf.timestamp.add(new OpSHA256()).addAttestation(makePending(OUTSIDE))
          if (bitcoin) {
            dtf.timestamp.add(new OpAppend(new Uint8Array([1]))).addAttestation(makeBitcoin(100))
          }
          expect(await messageOf(dtf, { askPending: bitcoin })).toBe(
            'The proof names no calendar in the list this client may ask'
          )
        }
      )

      it('a calendar that was not asked is not counted as a failed query', async () => {
        const dtf = proofOver(0x53)
        const leaf = dtf.timestamp.add(new OpSHA256())
        leaf.addAttestation(makePending(ALICE))
        leaf.addAttestation(makePending(OUTSIDE))
        server.use(answers(ALICE, 503))
        expect(await messageOf(dtf)).toBe('1 calendar query failed and the proof is unchanged')
      })

      it('two commitments that fail at the same calendar are two failed queries', async () => {
        const dtf = proofOver(0x54)
        for (const step of [1, 2]) {
          dtf.timestamp.add(new OpAppend(new Uint8Array([step]))).addAttestation(makePending(ALICE))
        }
        server.use(answers(ALICE, 503))
        expect(await messageOf(dtf)).toBe('2 calendar queries failed and the proof is unchanged')
      })

      it('a commitment left out by the limit of 16 is not counted as a failed query', async () => {
        const dtf = proofOver(0x55)
        for (let step = 1; step <= 18; step++) {
          dtf.timestamp.add(new OpAppend(new Uint8Array([step]))).addAttestation(makePending(ALICE))
        }
        server.use(answers(ALICE, 503))
        expect(await messageOf(dtf)).toBe('16 calendar queries failed and the proof is unchanged')
      })
    })

    it('askPending must be a boolean', async () => {
      const error = await client()
        .upgrade(incomplete(), { askPending: 'yes' as unknown as boolean })
        .catch((e: unknown) => e)
      expect(error).toBeInstanceOf(ValidationError)
      expect(error).toMatchObject({ message: 'options.askPending must be a boolean' })
    })
  })

  describe('which pending attestations are asked', () => {
    it('asks a pending attestation that sits below another one, each with the commitment of its own node', async () => {
      const dtf = proofOver(0x44)
      const upper = dtf.timestamp.add(new OpSHA256())
      upper.addAttestation(makePending(ALICE))
      const lower = upper.add(new OpSHA256())
      lower.addAttestation(makePending(BOB))
      server.use(answers(ALICE, 404), confirmsFor(BOB, lower.getDigest()))
      const requests = recordRequests()
      const { proof: upgraded } = await client().upgrade(bytesOf(dtf))
      expect(requests).toEqual([
        queryOf(ALICE, hexOf(upper.getDigest())),
        queryOf(BOB, hexOf(lower.getDigest())),
      ])
      expect(describeProof(upgraded).attestations).toEqual([
        `bitcoin ${BITCOIN_HEIGHT}`,
        `pending ${ALICE}`,
        `pending ${BOB}`,
      ])
    })

    it('asks a pending attestation that sits below a node attested by something else', async () => {
      const dtf = proofOver(0x45)
      const upper = dtf.timestamp.add(new OpSHA256())
      upper.addAttestation(
        makeUnknown(new Uint8Array([0xde, 0xad, 0, 0, 0, 0, 0, 0]), new Uint8Array(0))
      )
      const lower = upper.add(new OpSHA256())
      lower.addAttestation(makePending(ALICE))
      server.use(confirmsFor(ALICE, lower.getDigest()))
      const requests = recordRequests()
      const { proof: upgraded } = await client().upgrade(bytesOf(dtf))
      expect(requests).toEqual([queryOf(ALICE, hexOf(lower.getDigest()))])
      expect(describeProof(upgraded).attestations).toEqual([
        `bitcoin ${BITCOIN_HEIGHT}`,
        `pending ${ALICE}`,
        'unknown',
      ])
    })

    it('asks once for a calendar and commitment the proof names twice, and gives the answer to both nodes', async () => {
      const dtf = proofOver(0x31)
      const twoSteps = dtf.timestamp
        .add(new OpAppend(new Uint8Array([0xaa])))
        .add(new OpAppend(new Uint8Array([0xbb])))
      const oneStep = dtf.timestamp.add(new OpAppend(new Uint8Array([0xaa, 0xbb])))
      twoSteps.addAttestation(makePending(ALICE))
      // The same calendar, written with a slash at the end.
      oneStep.addAttestation(makePending(`${ALICE}/`))
      const commitment = oneStep.getDigest()
      server.use(confirmsFor(ALICE, commitment))
      const requests = recordRequests()
      const result = await client().upgrade(bytesOf(dtf))
      expect(requests).toEqual([queryOf(ALICE, hexOf(commitment))])
      expect(describeProof(result.proof).attestations).toEqual([
        `bitcoin ${BITCOIN_HEIGHT}`,
        `bitcoin ${BITCOIN_HEIGHT}`,
        `pending ${ALICE}`,
        `pending ${ALICE}/`,
      ])
    })

    it.each([
      ['its host in capitals', 'https://ALICE.btc.calendar.opentimestamps.org'],
      ['the default port', `${ALICE}:443`],
    ])('asks once for a calendar the proof also names with %s', async (_label, spelled) => {
      const dtf = proofOver(0x33)
      const twoSteps = dtf.timestamp
        .add(new OpAppend(new Uint8Array([0xaa])))
        .add(new OpAppend(new Uint8Array([0xbb])))
      const oneStep = dtf.timestamp.add(new OpAppend(new Uint8Array([0xaa, 0xbb])))
      twoSteps.addAttestation(makePending(ALICE))
      oneStep.addAttestation(makePending(spelled))
      const commitment = oneStep.getDigest()
      server.use(confirmsFor(ALICE, commitment))
      const requests = recordRequests()
      const result = await client().upgrade(bytesOf(dtf))
      expect(requests).toEqual([queryOf(ALICE, hexOf(commitment))])
      // Both nodes get the answer, and the proof keeps the two spellings.
      expect(describeProof(result.proof).attestations).toEqual([
        `bitcoin ${BITCOIN_HEIGHT}`,
        `bitcoin ${BITCOIN_HEIGHT}`,
        ...[`pending ${ALICE}`, `pending ${spelled}`].sort(),
      ])
    })

    it('asks twice when the same commitment is under two calendars: another host is another question', async () => {
      const dtf = proofOver(0x34)
      const twoSteps = dtf.timestamp
        .add(new OpAppend(new Uint8Array([0xaa])))
        .add(new OpAppend(new Uint8Array([0xbb])))
      const oneStep = dtf.timestamp.add(new OpAppend(new Uint8Array([0xaa, 0xbb])))
      twoSteps.addAttestation(makePending(ALICE))
      oneStep.addAttestation(makePending(BOB))
      const hex = hexOf(oneStep.getDigest())
      server.use(answers(ALICE, 404), answers(BOB, 404))
      const requests = recordRequests()
      await client().upgrade(bytesOf(dtf))
      expect([...requests].sort()).toEqual([queryOf(ALICE, hex), queryOf(BOB, hex)])
    })

    it('asks 16 questions at most in one call: a calendar left out is listed once, and the call does not fail for it', async () => {
      const dtf = proofOver(0x32)
      const commitments = Array.from({ length: 18 }, (_, i) => {
        const node = dtf.timestamp.add(new OpAppend(new Uint8Array([i + 1])))
        node.addAttestation(makePending(ALICE))
        return hexOf(node.getDigest())
      })
      server.use(answers(ALICE, 404))
      const requests = recordRequests()
      const result = await client().upgrade(bytesOf(dtf))
      expect([...requests].sort()).toEqual(
        commitments
          .slice(0, 16)
          .map((hex) => queryOf(ALICE, hex))
          .sort()
      )
      expect(result).toMatchObject({ complete: false, changed: false })
      expect(result.failures).toMatchObject([
        {
          calendar: ALICE,
          error: {
            name: 'ValidationError',
            code: 'OTS_CLIENT_TOO_MANY_CALENDARS',
            message:
              'the proof holds more than the 16 questions of one call; this calendar has one left out',
          },
        },
      ])
    })

    it('asks the calendars at the same time: one that is slow does not hold back the next', async () => {
      let bobAsked!: () => void
      const bobWasAsked = new Promise<void>((resolve) => (bobAsked = resolve))
      server.use(
        // Alice only answers once Bob has been asked.
        http.get(`${ALICE}/timestamp/:hex`, async () => {
          await bobWasAsked
          return new HttpResponse(null, { status: 404 })
        }),
        http.get(`${BOB}/timestamp/:hex`, () => {
          bobAsked()
          return new HttpResponse(null, { status: 404 })
        })
      )
      const result = await client().upgrade(incomplete())
      expect(result).toMatchObject({ complete: false, changed: false, failures: [] })
    })

    it('keeps a pending attestation that arrives in a response for the next call instead of following it', async () => {
      const dtf = proofOver(0x46)
      const leaf = dtf.timestamp.add(new OpSHA256())
      leaf.addAttestation(makePending(ALICE))
      const commitment = hexOf(leaf.getDigest())
      server.use(
        http.get(`${ALICE}/timestamp/${commitment}`, () =>
          bodyOf(pendingResponseFor(leaf.getDigest(), BOB))
        ),
        answers(BOB, 404)
      )
      const first = recordRequests()
      const round = await client().upgrade(bytesOf(dtf))
      const partial = round.proof
      // Something new that is not Bitcoin: worth keeping, and not complete.
      expect(round).toMatchObject({ complete: false, changed: true, failures: [] })
      expect(first).toEqual([queryOf(ALICE, commitment)])
      expect(describeProof(partial).attestations).toEqual([`pending ${ALICE}`, `pending ${BOB}`])

      server.use(confirmsFor(BOB, leaf.getDigest()))
      const second = recordRequests()
      const { proof: upgraded } = await client().upgrade(partial)
      expect(second).toEqual([queryOf(ALICE, commitment), queryOf(BOB, commitment)])
      expect(describeProof(upgraded).attestations).toEqual([
        `bitcoin ${BITCOIN_HEIGHT}`,
        `pending ${ALICE}`,
        `pending ${BOB}`,
      ])
    })
  })

  describe('a calendar of your own', () => {
    const MINE = 'https://ots.mine.example'
    const quiet = { resilience: { retries: { enabled: false } } }
    const namedBy = (fill: number, ...uris: string[]) => {
      const dtf = proofOver(fill)
      const leaf = dtf.timestamp.add(new OpSHA256())
      for (const uri of uris) leaf.addAttestation(makePending(uri))
      return { proof: bytesOf(dtf), commitment: leaf.getDigest() }
    }

    it('is asked when the proof names it and the client lists it in upgradeCalendars', async () => {
      const { proof, commitment } = namedBy(0x60, MINE)
      server.use(confirmsFor(MINE, commitment))
      const requests = recordRequests()
      const result = await new OpenTimestampsClient({
        ...quiet,
        upgradeCalendars: [MINE],
      }).upgrade(proof)
      expect(requests).toEqual([queryOf(MINE, hexOf(commitment))])
      expect(result).toMatchObject({ complete: true, changed: true, failures: [] })
    })

    it.each([
      ['lists nothing', {}],
      ['only stamps with it', { calendars: [MINE, ALICE] }],
      ['stamps with it and lists another', { calendars: [MINE, ALICE], upgradeCalendars: [ALICE] }],
      ['only allows private calendars', { allowPrivateCalendars: true }],
      ['lists an empty upgradeCalendars', { upgradeCalendars: [] }],
    ])('is not asked by a client that %s', async (_label, options) => {
      const { proof } = namedBy(0x61, MINE)
      const requests = recordRequests()
      const error = await new OpenTimestampsClient({ ...quiet, ...options })
        .upgrade(proof)
        .catch((e: unknown) => e)
      expect(error).toMatchObject({ code: 'OTS_CLIENT_NO_CALENDAR_TO_ASK' })
      expect(requests).toEqual([])
    })

    it('is asked besides the public calendars, not instead of them', async () => {
      const { proof, commitment } = namedBy(0x62, ALICE, MINE)
      server.use(answers(ALICE, 404), answers(MINE, 404))
      const requests = recordRequests()
      const result = await new OpenTimestampsClient({
        ...quiet,
        upgradeCalendars: [MINE],
      }).upgrade(proof)
      expect(requests).toEqual([
        queryOf(ALICE, hexOf(commitment)),
        queryOf(MINE, hexOf(commitment)),
      ])
      expect(result).toMatchObject({ complete: false, changed: false, failures: [] })
    })

    it('is listed as one exact URL: another host, port, scheme or path is not asked', async () => {
      const { proof } = namedBy(
        0x63,
        'https://sub.ots.mine.example',
        'https://ots.mine.example:8443',
        'http://ots.mine.example',
        'https://ots.mine.example/other'
      )
      const requests = recordRequests()
      const error = await new OpenTimestampsClient({ ...quiet, upgradeCalendars: [MINE] })
        .upgrade(proof)
        .catch((e: unknown) => e)
      expect(error).toMatchObject({ code: 'OTS_CLIENT_NO_CALENDAR_TO_ASK' })
      expect(requests).toEqual([])
    })

    it('under a path is asked once, however many slashes end its name in the proof', async () => {
      const BASE = `${MINE}/ots`
      const { proof, commitment } = namedBy(0x65, BASE, `${BASE}/`, `${BASE}//`)
      server.use(answers(BASE, 404))
      const requests = recordRequests()
      const result = await new OpenTimestampsClient({
        ...quiet,
        upgradeCalendars: [`${BASE}/`],
      }).upgrade(proof)
      expect(requests).toEqual([queryOf(BASE, hexOf(commitment))])
      expect(result).toMatchObject({ complete: false, changed: false, failures: [] })
    })

    it('is not asked at a path with a slash more inside, which a dot segment leaves', async () => {
      const { proof } = namedBy(0x66, `${MINE}/ots//.`)
      const requests = recordRequests()
      const error = await new OpenTimestampsClient({
        ...quiet,
        upgradeCalendars: [`${MINE}/ots//`],
      })
        .upgrade(proof)
        .catch((e: unknown) => e)
      expect(error).toMatchObject({ code: 'OTS_CLIENT_NO_CALENDAR_TO_ASK' })
      expect(requests).toEqual([])
    })

    it('belongs to the client that listed it, as it was when the client was built', async () => {
      const { proof, commitment } = namedBy(0x64, MINE)
      server.use(answers(MINE, 404))
      const list = [MINE]
      const mine = new OpenTimestampsClient({ ...quiet, upgradeCalendars: list })
      const other = new OpenTimestampsClient(quiet)
      list[0] = 'https://elsewhere.example'
      const requests = recordRequests()

      const result = await mine.upgrade(proof)
      const error = await other.upgrade(proof).catch((e: unknown) => e)

      expect(result).toMatchObject({ complete: false, changed: false })
      expect(error).toMatchObject({ code: 'OTS_CLIENT_NO_CALENDAR_TO_ASK' })
      expect(requests).toEqual([queryOf(MINE, hexOf(commitment))])
    })

    describe('at a private address', () => {
      const LOCAL = 'https://127.0.0.1:8080'
      const noRetries = { resilience: { retries: { enabled: false } } }

      it('is not contacted unless the client allows private calendars: the round fails', async () => {
        const { proof } = namedBy(0x65, LOCAL)
        const requests = recordRequests()
        const error = await new OpenTimestampsClient({ ...noRetries, upgradeCalendars: [LOCAL] })
          .upgrade(proof)
          .catch((e: unknown) => e)
        expect(error).toBeInstanceOf(UpgradeError)
        expect(error).toMatchObject({ code: 'OTS_CLIENT_UPGRADE_FAILED' })
        expect((error as UpgradeError).failures).toMatchObject([
          {
            calendar: LOCAL,
            error: {
              name: 'NetworkError',
              code: 'OTS_CLIENT_ADDRESS_REFUSED',
              message: '127.0.0.1 is not a public address',
            },
          },
        ])
        expect(requests).toEqual([])
      })

      it('is asked when the client allows private calendars', async () => {
        const { proof, commitment } = namedBy(0x66, LOCAL)
        server.use(answers(LOCAL, 404))
        const requests = recordRequests()
        const result = await new OpenTimestampsClient({
          ...noRetries,
          allowPrivateCalendars: true,
          upgradeCalendars: [LOCAL],
        }).upgrade(proof)
        expect(requests).toEqual([queryOf(LOCAL, hexOf(commitment))])
        expect(result).toMatchObject({ complete: false, changed: false, failures: [] })
      })
    })
  })
})

describe('upgrade() - an answer that does not fit in the proof', () => {
  const serves = (url: string, commitment: Uint8Array, body: Uint8Array) =>
    http.get(`${url}/timestamp/${hexOf(commitment)}`, () => bodyOf(body))

  it('too deep once it hangs from its node: that calendar failed, and what another gave is kept', async () => {
    const detached = DetachedTimestampFile.fromHash(new OpSHA256(), new Uint8Array(32).fill(0xaa))
    detached.timestamp.addAttestation(makePending(BOB))
    let low = detached.timestamp
    for (let i = 0; i < 250; i++) low = low.add(new OpSHA256())
    low.addAttestation(makePending(ALICE))
    // Ten operations: readable on its own, 260 deep under the node that asks for it.
    const answer = new Timestamp(low.getDigest())
    let tip = answer
    for (let i = 0; i < 10; i++) tip = tip.add(new OpSHA256())
    tip.addAttestation(makeBitcoin(7))
    server.use(
      serves(ALICE, low.getDigest(), answer.serializeToBytes()),
      confirmsFor(BOB, detached.timestamp.getDigest())
    )

    const result = await client().upgrade(detached.serializeToBytes())

    expect(result).toMatchObject({ complete: true, changed: true })
    expect(describeProof(result.proof).attestations).toEqual([
      `bitcoin ${BITCOIN_HEIGHT}`,
      `pending ${ALICE}`,
      `pending ${BOB}`,
    ])
    expect(result.failures).toMatchObject([
      {
        calendar: ALICE,
        error: {
          name: 'NetworkError',
          code: 'OTS_CLIENT_INVALID_CALENDAR_RESPONSE',
          cause: { code: 'OTS_TREE_TOO_DEEP' },
        },
      },
    ])
  })

  /** A proof with one pending attestation at the root and filler up to `filler` bytes of tail. */
  const padded = (tail: number) => {
    const detached = DetachedTimestampFile.fromHash(new OpSHA256(), new Uint8Array(32).fill(0xaa))
    detached.timestamp.addAttestation(makePending(ALICE))
    const filler = (i: number, bytes: number) =>
      detached.timestamp
        .add(new OpAppend(new Uint8Array(4000).fill(i)))
        .addAttestation(makeUnknown(new Uint8Array(8).fill(7), new Uint8Array(bytes).fill(i)))
    for (let i = 0; i < 148; i++) filler(i, 3000)
    filler(200, tail)
    return detached
  }
  const withAnswer = (detached: DetachedTimestampFile) => {
    const copy = DetachedTimestampFile.deserialize(detached.serializeToBytes())
    copy.timestamp.merge(
      Timestamp.deserialize(
        bitcoinResponseFor(copy.timestamp.getDigest(), BITCOIN_HEIGHT),
        copy.timestamp.getDigest()
      )
    )
    return copy.serializeToBytes().length
  }
  /** The proof that, with the answer of the calendar merged, takes exactly `total` bytes. */
  const upgradingTo = (total: number) => padded(1000 + total - withAnswer(padded(1000)))
  const MIB = 1024 * 1024

  it('a proof that the answer takes to exactly 1 MiB is returned with it', async () => {
    const detached = upgradingTo(MIB)
    server.use(confirmsFor(ALICE, detached.timestamp.getDigest()))
    const result = await client().upgrade(detached.serializeToBytes())
    expect(result).toMatchObject({ complete: true, changed: true, failures: [] })
    expect(result.proof).toHaveLength(MIB)
  })

  it('one byte more and the answer is refused: a failed query, and the proof is unchanged', async () => {
    const detached = upgradingTo(MIB + 1)
    server.use(confirmsFor(ALICE, detached.timestamp.getDigest()))
    const error = (await client()
      .upgrade(detached.serializeToBytes())
      .catch((e: unknown) => e)) as UpgradeError
    expect(error).toBeInstanceOf(UpgradeError)
    expect(error.message).toBe('1 calendar query failed and the proof is unchanged')
    expect(error.failures).toMatchObject([
      {
        calendar: ALICE,
        error: {
          code: 'OTS_CLIENT_INVALID_CALENDAR_RESPONSE',
          cause: { code: 'OTS_CLIENT_PROOF_TOO_LARGE' },
        },
      },
    ])
  })

  it('two answers that can each be read but not together: the first stays, the second failed', async () => {
    const detached = DetachedTimestampFile.fromHash(new OpSHA256(), new Uint8Array(32).fill(0xaa))
    detached.timestamp.addAttestation(makePending(ALICE))
    detached.timestamp.addAttestation(makePending(BOB))
    const commitment = detached.timestamp.getDigest()
    server.use(
      serves(ALICE, commitment, heavyResponseFor(commitment, 1)),
      serves(BOB, commitment, heavyResponseFor(commitment, 2))
    )

    const result = await client().upgrade(detached.serializeToBytes())

    expect(result).toMatchObject({ complete: true, changed: true })
    // describeProof reads the proof back: the one returned can be.
    expect(new Set(describeProof(result.proof).attestations)).toEqual(
      new Set(['bitcoin 1', `pending ${ALICE}`, `pending ${BOB}`])
    )
    expect(result.failures).toMatchObject([
      {
        calendar: BOB,
        error: {
          code: 'OTS_CLIENT_INVALID_CALENDAR_RESPONSE',
          // core 1.0 writes the proof and refuses to read it back; from 1.1 it refuses to write it.
          cause: { code: expect.stringMatching(/^OTS_(READ|EXPANSION)_BUDGET_EXCEEDED$/) },
        },
      },
    ])
  })

  it('an answer asked for by two nodes that fits only one of them is left out of both', async () => {
    const detached = DetachedTimestampFile.fromHash(new OpSHA256(), new Uint8Array(32).fill(0xaa))
    detached.timestamp.addAttestation(makePending(ALICE))
    // Reversed an even number of times, the node holds the commitment of the root again.
    let low = detached.timestamp
    for (let i = 0; i < 250; i++) low = low.add(new OpReverse())
    low.addAttestation(makePending(ALICE))
    low.addAttestation(makePending(BOB))
    const commitment = detached.timestamp.getDigest()
    const answer = new Timestamp(commitment)
    let tip = answer
    for (let i = 0; i < 10; i++) tip = tip.add(new OpSHA256())
    tip.addAttestation(makeBitcoin(7))
    server.use(
      serves(ALICE, commitment, answer.serializeToBytes()),
      serves(BOB, commitment, bitcoinResponseFor(commitment, 9))
    )
    const requests = recordRequests()

    const result = await client().upgrade(detached.serializeToBytes())

    expect(requests).toEqual([queryOf(ALICE, hexOf(commitment)), queryOf(BOB, hexOf(commitment))])
    expect(describeProof(result.proof).attestations).toEqual([
      'bitcoin 9',
      `pending ${ALICE}`,
      `pending ${ALICE}`,
      `pending ${BOB}`,
    ])
    expect(result.failures).toMatchObject([
      { calendar: ALICE, error: { cause: { code: 'OTS_TREE_TOO_DEEP' } } },
    ])
  })
})

describe('upgrade() - calendars that are not asked, past what one call lists', () => {
  const NOT_ALLOWED = 'the calendar is not in the list this client may ask'
  // Same length and in order: a proof keeps the attestations of a node sorted.
  const outside = (i: number) => `https://c${String(i).padStart(5, '0')}.example.com`
  /** A proof whose root names `count` different calendars outside the list. */
  const naming = (count: number, fill: number) => {
    const dtf = proofOver(fill)
    for (let i = 0; i < count; i++) dtf.timestamp.addAttestation(makePending(outside(i)))
    return dtf
  }
  const warnings = (logger: { lines: string[] }) =>
    logger.lines.filter((line) => line.startsWith('warn: '))
  const upgradeError = async (run: Promise<unknown>) => {
    const error = await run.catch((e: unknown) => e)
    expect(error).toBeInstanceOf(UpgradeError)
    return error as UpgradeError
  }

  it('lists 16 calendars that were not asked as they are', async () => {
    const error = await upgradeError(client().upgrade(bytesOf(naming(16, 0x41))))
    expect(error.failures.map(({ calendar }) => calendar)).toEqual(
      Array.from({ length: 16 }, (_, i) => outside(i))
    )
    expect(error.failures.map(({ error: { message } }) => message)).toEqual(
      Array.from({ length: 16 }, () => NOT_ALLOWED)
    )
  })

  it('lists the first 16 when the proof names more, and the last one says how many are not listed', async () => {
    const error = await upgradeError(client().upgrade(bytesOf(naming(17, 0x42))))
    expect(error.failures.map(({ calendar }) => calendar)).toEqual(
      Array.from({ length: 16 }, (_, i) => outside(i))
    )
    expect(error.failures[14]!.error.message).toBe(NOT_ALLOWED)
    expect(error.failures[15]).toMatchObject({
      calendar: outside(15),
      error: {
        name: 'ValidationError',
        code: 'OTS_CLIENT_CALENDAR_NOT_ALLOWED',
        message: `${NOT_ALLOWED}; 1 more calendar the proof names was not asked and is not listed`,
      },
    })
  })

  it('logs one warning for each calendar it lists and one for all the rest', async () => {
    const few = recordingLogger()
    await upgradeError(client(few).upgrade(bytesOf(naming(16, 0x43))))
    expect(warnings(few)).toEqual(
      Array.from({ length: 16 }, (_, i) => `warn: Not asking ${outside(i)}: ${NOT_ALLOWED}`)
    )
    const many = recordingLogger()
    await upgradeError(client(many).upgrade(bytesOf(naming(18, 0x43))))
    expect(warnings(many)).toEqual([
      ...warnings(few),
      'warn: Not listing 2 more calendars the proof names: 2 outside the list, 0 with a question left out',
    ])
  })

  it('reads a proof that names 40,000 calendars outside the list without a request, 16 entries and 17 warnings', async () => {
    const requests = recordRequests()
    const logger = recordingLogger()
    // Short names: 40,000 of them fit in the 1 MiB a proof may take.
    const dtf = proofOver(0x44)
    for (let i = 0; i < 40_000; i++) {
      dtf.timestamp.addAttestation(makePending(String(i).padStart(5, '0')))
    }
    const error = await upgradeError(client(logger).upgrade(bytesOf(dtf)))
    expect(error.code).toBe('OTS_CLIENT_NO_CALENDAR_TO_ASK')
    expect(error.failures).toHaveLength(16)
    expect(error.failures[15]!.error.message).toBe(
      `${NOT_ALLOWED}; 39984 more calendars the proof names were not asked and are not listed`
    )
    expect(warnings(logger)).toHaveLength(17)
    expect(warnings(logger)[16]).toBe(
      'warn: Not listing 39984 more calendars the proof names: 39984 outside the list, 0 with a question left out'
    )
    expect(requests).toEqual([])
  })

  it('says of a calendar that is asked 16 questions that one was left out, not that it is not asked', async () => {
    const dtf = proofOver(0x45)
    for (let i = 0; i < 18; i++) {
      dtf.timestamp.add(new OpAppend(new Uint8Array([i + 1]))).addAttestation(makePending(ALICE))
    }
    server.use(answers(ALICE, 404))
    const logger = recordingLogger()
    const result = await client(logger).upgrade(bytesOf(dtf))
    expect(warnings(logger)).toEqual([
      `warn: Left out a question for ${ALICE}: the proof holds more than the 16 questions of one call`,
    ])
    expect(result.failures).toMatchObject([
      { calendar: ALICE, error: { code: 'OTS_CLIENT_TOO_MANY_CALENDARS' } },
    ])
  })

  it('counts a calendar once, however many nodes of the proof name it', async () => {
    const dtf = naming(16, 0x46)
    for (let i = 0; i < 50; i++) {
      dtf.timestamp
        .add(new OpAppend(new Uint8Array([i + 1])))
        .addAttestation(makePending(outside(3)))
    }
    const logger = recordingLogger()
    const error = await upgradeError(client(logger).upgrade(bytesOf(dtf)))
    expect(error.failures).toHaveLength(16)
    expect(error.failures[15]!.error.message).toBe(NOT_ALLOWED)
    expect(warnings(logger)).toHaveLength(16)
  })

  it('still asks a calendar of the list that comes after thousands outside it, and lists its failure', async () => {
    const dtf = naming(2000, 0x47)
    const leaf = dtf.timestamp.add(new OpAppend(new Uint8Array([1])))
    leaf.addAttestation(makePending(ALICE))
    server.use(answers(ALICE, 500))
    const requests = recordRequests()
    const error = await upgradeError(client().upgrade(bytesOf(dtf)))
    expect(requests).toEqual([queryOf(ALICE, hexOf(leaf.getDigest()))])
    expect(error.message).toBe('1 calendar query failed and the proof is unchanged')
    expect(error.failures).toHaveLength(17)
    expect(error.failures[16]).toMatchObject({ calendar: ALICE, error: { status: 500 } })
  })

  it('shares the 16 between calendars outside the list and questions left out, and counts each kind', async () => {
    // Ten outside the list, then one calendar of the list spelled in 24 ways over 40 commitments.
    const dtf = naming(10, 0x48)
    const spelled = (i: number) =>
      ALICE.replace('alice', (name) =>
        [...name].map((c, bit) => ((i >> bit) & 1 ? c.toUpperCase() : c)).join('')
      )
    for (let i = 0; i < 40; i++) {
      dtf.timestamp
        .add(new OpAppend(new Uint8Array([i + 1])))
        .addAttestation(makePending(spelled(Math.max(0, i - 15))))
    }
    server.use(answers(ALICE, 404))
    const requests = recordRequests()
    const logger = recordingLogger()
    const result = await client(logger).upgrade(bytesOf(dtf))
    expect(requests).toHaveLength(16)
    expect(result).toMatchObject({ complete: false, changed: false })
    expect(result.failures).toHaveLength(16)
    expect(result.failures.map(({ error }) => (error as ValidationError).code)).toEqual([
      ...Array.from({ length: 10 }, () => 'OTS_CLIENT_CALENDAR_NOT_ALLOWED'),
      ...Array.from({ length: 6 }, () => 'OTS_CLIENT_TOO_MANY_CALENDARS'),
    ])
    expect(result.failures[15]!.error.message).toBe(
      'the proof holds more than the 16 questions of one call; this calendar has one left out; ' +
        '18 more calendars the proof names were not asked and are not listed'
    )
    expect(warnings(logger)).toHaveLength(17)
    expect(warnings(logger)[16]).toBe(
      'warn: Not listing 18 more calendars the proof names: 0 outside the list, 18 with a question left out'
    )
  })

  it('gives the same list without a logger, and starts the count again in the next call', async () => {
    const silent = new OpenTimestampsClient({ calendars: [ALICE, BOB] })
    const proof = bytesOf(naming(20, 0x49))
    const first = await upgradeError(silent.upgrade(proof))
    const second = await upgradeError(silent.upgrade(proof))
    for (const error of [first, second]) {
      expect(error.failures).toHaveLength(16)
      expect(error.failures[15]!.error.message).toBe(
        `${NOT_ALLOWED}; 4 more calendars the proof names were not asked and are not listed`
      )
    }
  })
})
