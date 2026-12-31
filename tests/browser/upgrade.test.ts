/** Integration tests for the browser client's upgrade() — same protocol path as Node, Uint8Array in/out. */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { http, HttpResponse } from 'msw'
import { server } from '../mocks/server.js'
import { OpenTimestampsBrowserClient } from '../../src/browser.js'
import { DetachedTimestampFile, OpSHA256, makePending } from '@otskit/core'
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
    const result = await new OpenTimestampsBrowserClient().upgrade(
      new Uint8Array(FAKE_INCOMPLETE_OTS)
    )
    expect(result).toMatchObject({ complete: true, changed: true, failures: [] })
    expect(Object.getPrototypeOf(result.proof)).toBe(Uint8Array.prototype)
    expect(describeProof(result.proof)).toEqual({
      fileDigest: 'aa'.repeat(32),
      attestations: [`bitcoin ${BITCOIN_HEIGHT}`, `pending ${ALICE}`, `pending ${BOB}`],
    })
  })

  it('resolves unchanged and not complete after asking both calendars when none has confirmed', async () => {
    server.use(
      ...[ALICE, BOB].map((url) =>
        http.get(`${url}/timestamp/:hex`, () => new HttpResponse(null, { status: 404 }))
      )
    )
    const requests = recordRequests()
    const result = await new OpenTimestampsBrowserClient().upgrade(
      new Uint8Array(FAKE_INCOMPLETE_OTS)
    )
    expect(result).toEqual({
      proof: new Uint8Array(FAKE_INCOMPLETE_OTS),
      complete: false,
      changed: false,
      failures: [],
    })
    expect(requests).toEqual([
      `GET ${ALICE}/timestamp/${COMMITMENT_HEX}`,
      `GET ${BOB}/timestamp/${COMMITMENT_HEX}`,
    ])
  })

  it('rejects with UpgradeError, naming the calendars, when they fail and nothing is new', async () => {
    server.use(
      ...[ALICE, BOB].map((url) =>
        http.get(`${url}/timestamp/:hex`, () => new HttpResponse(null, { status: 400 }))
      )
    )
    const error = await new OpenTimestampsBrowserClient()
      .upgrade(new Uint8Array(FAKE_INCOMPLETE_OTS))
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(UpgradeError)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_UPGRADE_FAILED',
      failures: [{ calendar: ALICE }, { calendar: BOB }],
    })
  })

  it('returns a copy equal to the proof, without requests, when it is already complete', async () => {
    const requests = recordRequests()
    const complete = new Uint8Array(FAKE_COMPLETE_OTS)
    const result = await new OpenTimestampsBrowserClient().upgrade(complete)
    expect(result).toMatchObject({ complete: true, changed: false })
    expect(Array.from(result.proof)).toEqual(Array.from(FAKE_COMPLETE_OTS))
    expect(result.proof).not.toBe(complete)
    expect(requests).toEqual([])
  })

  it('askPending runs the round on a complete proof: with no calendar named, NO_CALENDAR_TO_ASK', async () => {
    const error = await new OpenTimestampsBrowserClient()
      .upgrade(new Uint8Array(FAKE_COMPLETE_OTS), { askPending: true })
      .catch((e: unknown) => e)
    expect(error).toMatchObject({ code: 'OTS_CLIENT_NO_CALENDAR_TO_ASK' })
  })

  it('does not ask a calendar outside the public ones, whatever the proof names', async () => {
    const dtf = DetachedTimestampFile.fromHash(new OpSHA256(), new Uint8Array(32).fill(0x70))
    const leaf = dtf.timestamp.add(new OpSHA256())
    leaf.addAttestation(makePending('https://a.pool.opentimestamps.org'))
    leaf.addAttestation(makePending('http://192.168.1.1'))
    const requests = recordRequests()
    const error = await new OpenTimestampsBrowserClient()
      .upgrade(dtf.serializeToBytes())
      .catch((e: unknown) => e)
    expect(error).toMatchObject({ code: 'OTS_CLIENT_NO_CALENDAR_TO_ASK' })
    expect(requests).toEqual([])
  })

  it('lists the first 16 calendars it does not ask, and says in one warning how many more there are', async () => {
    const dtf = DetachedTimestampFile.fromHash(new OpSHA256(), new Uint8Array(32).fill(0x71))
    for (let i = 0; i < 17; i++) {
      dtf.timestamp.addAttestation(
        makePending(`https://c${String(i).padStart(2, '0')}.example.com`)
      )
    }
    const logger = recordingLogger()
    const error = await new OpenTimestampsBrowserClient({ logger })
      .upgrade(dtf.serializeToBytes())
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(UpgradeError)
    const { failures } = error as UpgradeError
    expect(failures).toHaveLength(16)
    expect(failures[15]).toMatchObject({
      calendar: 'https://c15.example.com',
      error: {
        code: 'OTS_CLIENT_CALENDAR_NOT_ALLOWED',
        message:
          'the calendar is not in the list this client may ask; ' +
          '1 more calendar the proof names was not asked and is not listed',
      },
    })
    expect(logger.lines.filter((line) => line.startsWith('warn: '))).toHaveLength(17)
    expect(logger.lines.at(-1)).toBe(
      'warn: Not listing 1 more calendar the proof names: 1 outside the list, 0 with a question left out'
    )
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

describe('OpenTimestampsBrowserClient.upgrade() — calendars a page gets no readable answer from', () => {
  afterEach(() => vi.unstubAllGlobals())

  /**
   * A page's fetch: `answers` says, per calendar, what its GET does. `'unreadable'` is what a page
   * sees of a calendar that is down and of one that answered without CORS permission: a rejection.
   */
  function pageFetch(answers: Record<string, 'unreadable' | Response>) {
    const double = vi.fn((url: string, _init: RequestInit) => {
      const answer = answers[new URL(url).origin]!
      return answer instanceof Response
        ? Promise.resolve(answer.clone())
        : Promise.reject(new TypeError('Failed to fetch'))
    })
    vi.stubGlobal('fetch', double)
    return double
  }

  it('resolves "nothing yet" when no calendar gave a readable answer, and says which ones', async () => {
    const fetch = pageFetch({ [ALICE]: 'unreadable', [BOB]: 'unreadable' })
    const result = await new OpenTimestampsBrowserClient().upgrade(
      new Uint8Array(FAKE_INCOMPLETE_OTS)
    )
    expect(result).toMatchObject({
      proof: new Uint8Array(FAKE_INCOMPLETE_OTS),
      complete: false,
      changed: false,
      failures: [
        { calendar: ALICE, error: { code: 'OTS_CLIENT_ANSWER_UNREADABLE' } },
        { calendar: BOB, error: { code: 'OTS_CLIENT_ANSWER_UNREADABLE' } },
      ],
    })
    // One request per calendar: no retry, and no second request to tell down from unreadable.
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls.map(([, init]) => init.mode)).toEqual([undefined, undefined])
  })

  it('still rejects when a calendar answered with an error next to an unreadable one, which is not counted as a failed query', async () => {
    pageFetch({ [ALICE]: 'unreadable', [BOB]: new Response(null, { status: 500 }) })
    const error: unknown = await new OpenTimestampsBrowserClient()
      .upgrade(new Uint8Array(FAKE_INCOMPLETE_OTS))
      .catch((e: unknown) => e)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_UPGRADE_FAILED',
      message: '1 calendar query failed and the proof is unchanged',
      failures: [
        { calendar: ALICE, error: { code: 'OTS_CLIENT_ANSWER_UNREADABLE' } },
        { calendar: BOB, error: { code: 'OTS_CLIENT_HTTP_ERROR' } },
      ],
    })
  })

  it('completes with the calendar that confirmed and lists the one it could not read', async () => {
    const confirmed = bitcoinResponseFor(INCOMPLETE_COMMITMENT, BITCOIN_HEIGHT)
    pageFetch({ [ALICE]: 'unreadable', [BOB]: new Response(new Uint8Array(confirmed)) })
    const result = await new OpenTimestampsBrowserClient().upgrade(
      new Uint8Array(FAKE_INCOMPLETE_OTS)
    )
    expect(result).toMatchObject({
      complete: true,
      changed: true,
      failures: [{ calendar: ALICE, error: { code: 'OTS_CLIENT_ANSWER_UNREADABLE' } }],
    })
  })
})
