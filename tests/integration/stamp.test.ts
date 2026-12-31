/** Integration tests for stamp() — canonical OTS protocol. */
import { describe, it, expect, onTestFinished } from 'vitest'
import { http, HttpResponse } from 'msw'
import { server } from '../mocks/server.js'
import { DetachedTimestampFile } from '@otskit/core'
import { OpenTimestampsClient } from '../../src/client.js'
import { NetworkError, StampError, ValidationError } from '../../src/errors.js'
import type { ClientOptions } from '../../src/types.js'
import { describeProof, recordRequests } from '../mocks/inspect.js'
import { pendingResponseFor } from '../mocks/handlers.js'

const TEST_HASH = '1f02d20a78657fab24c5028383f23a45e11a8a25c102a86c6e768855b5059e3a'
const ALICE = 'https://alice.btc.calendar.opentimestamps.org'
const BOB = 'https://bob.btc.calendar.opentimestamps.org'
const FINNEY = 'https://finney.calendar.eternitywall.com'
const CATALLAXY = 'https://btc.calendar.catallaxy.com'
const ALL = [ALICE, BOB, FINNEY, CATALLAXY]

// msw answers in place of the socket, so the handlers alone decide each scenario; where the
// client may connect has its own tests (destinations.test.ts). Retries are off so a 503 costs
// one request.
const clientWith = (calendars: string[], extra: ClientOptions = {}) =>
  new OpenTimestampsClient({
    calendars,
    resilience: { retries: { enabled: false } },
    ...extra,
  })

const down = (url: string) =>
  http.post(`${url}/digest`, () => new HttpResponse(null, { status: 503 }))

/** The message each calendar was asked to timestamp, as hex, by calendar URL. */
function recordSubmissions(): Record<string, string> {
  const sent: Record<string, string> = {}
  const listener = ({ request }: { request: Request }) => {
    void request
      .clone()
      .arrayBuffer()
      .then((body) => {
        sent[new URL(request.url).origin] = Buffer.from(body).toString('hex')
      })
  }
  server.events.on('request:start', listener)
  onTestFinished(() => {
    server.events.removeListener('request:start', listener)
  })
  return sent
}

/** The message every attestation of the proof commits to, as hex. */
const attestedMessages = (proof: Uint8Array) =>
  DetachedTimestampFile.deserialize(new Uint8Array(proof))
    .timestamp.allAttestations()
    .map(({ msg }) => Buffer.from(msg).toString('hex'))

describe('stamp() — a calendar that fails once', () => {
  it('is sent the digest again: the calendar treats every submission as a new one', async () => {
    server.use(
      http.post(`${ALICE}/digest`, () => new HttpResponse(null, { status: 503 }), { once: true })
    )
    const requests = recordRequests()
    const proof = await clientWith([ALICE, BOB], {
      resilience: { retries: { backoff: { initialDelayMs: 0 } } },
    }).stamp(TEST_HASH)
    expect(requests.sort()).toEqual([
      `POST ${ALICE}/digest`,
      `POST ${ALICE}/digest`,
      `POST ${BOB}/digest`,
    ])
    expect(describeProof(proof).attestations).toEqual([`pending ${ALICE}`, `pending ${BOB}`])
  })
})

describe('stamp() - Integration', () => {
  it('returns a proof of the given hash with one pending attestation per calendar', async () => {
    const requests = recordRequests()
    const proof = await clientWith([ALICE, BOB]).stamp(TEST_HASH)
    expect(proof).toBeInstanceOf(Buffer)
    expect(describeProof(proof)).toEqual({
      fileDigest: TEST_HASH,
      attestations: [`pending ${ALICE}`, `pending ${BOB}`],
    })
    expect(requests.sort()).toEqual([`POST ${ALICE}/digest`, `POST ${BOB}/digest`])
  })

  it('sends every calendar the same 32-byte message, which is what the attestations commit to', async () => {
    const sent = recordSubmissions()
    const proof = await clientWith([ALICE, BOB]).stamp(TEST_HASH)
    expect(sent[ALICE]).toMatch(/^[0-9a-f]{64}$/)
    expect(sent[BOB]).toBe(sent[ALICE])
    expect(attestedMessages(proof)).toEqual([sent[ALICE], sent[ALICE]])
    expect(sent[ALICE]).not.toBe(TEST_HASH) // the calendars never see the file hash itself
  })

  it('a second stamp of the same hash submits a different message (fresh nonce)', async () => {
    const sent = recordSubmissions()
    const client = clientWith([ALICE, BOB])
    await client.stamp(TEST_HASH)
    const first = sent[ALICE]
    await client.stamp(TEST_HASH)
    expect(sent[ALICE]).not.toBe(first)
  })

  it.each([
    ['a Buffer', Buffer.from(TEST_HASH, 'hex')],
    ['a Uint8Array', new Uint8Array(Buffer.from(TEST_HASH, 'hex'))],
    ['uppercase hex with surrounding whitespace', `  ${TEST_HASH.toUpperCase()}\n`],
  ])('accepts the hash as %s', async (_form, hash) => {
    const proof = await clientWith([ALICE, BOB]).stamp(hash)
    expect(describeProof(proof).fileDigest).toBe(TEST_HASH)
  })

  it('names itself to every calendar as otskit-client, without a version', async () => {
    const agents: (string | null)[] = []
    const listener = ({ request }: { request: Request }) => {
      agents.push(request.headers.get('user-agent'))
    }
    server.events.on('request:start', listener)
    onTestFinished(() => {
      server.events.removeListener('request:start', listener)
    })
    await clientWith([ALICE, BOB]).stamp(TEST_HASH)
    expect(agents).toEqual(['otskit-client', 'otskit-client'])
  })

  it('with 2 of 4 calendars down, the default threshold of 2 is met by the other two', async () => {
    server.use(down(FINNEY), down(CATALLAXY))
    const proof = await clientWith(ALL).stamp(TEST_HASH)
    expect(describeProof(proof).attestations).toEqual([`pending ${ALICE}`, `pending ${BOB}`])
  })

  it('with 3 of 4 calendars down, the default threshold fails and the error lists who did what', async () => {
    server.use(down(ALICE), down(BOB), down(FINNEY))
    const error = await clientWith(ALL)
      .stamp(TEST_HASH)
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(StampError)
    const stampError = error as StampError
    expect(stampError.message).toBe('Insufficient successful submissions (1/2 required)')
    // A configured calendar is named as the URL parser writes it: with the root path.
    expect(stampError.successfulSubmissions).toEqual([{ calendar: `${CATALLAXY}/` }])
    expect(stampError.failedSubmissions.map((f) => f.calendar)).toEqual([
      `${ALICE}/`,
      `${BOB}/`,
      `${FINNEY}/`,
    ])
    for (const { error: cause } of stampError.failedSubmissions) {
      expect(cause).toBeInstanceOf(NetworkError)
      expect(cause).toMatchObject({ status: 503 })
    }
  })

  it('a calendar that answers with bytes that are not a timestamp is a failed submission of that calendar, with the parser error as cause', async () => {
    const garbage = () => HttpResponse.arrayBuffer(Uint8Array.of(0x55, 0x55, 0x55).buffer)
    server.use(http.post(`${ALICE}/digest`, garbage), http.post(`${BOB}/digest`, garbage))
    const error = await clientWith([ALICE, BOB])
      .stamp(TEST_HASH)
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(StampError)
    expect(error).toHaveProperty('code', 'OTS_CLIENT_STAMP_FAILED')
    for (const { error: failure } of (error as StampError).failedSubmissions) {
      expect(failure).toBeInstanceOf(NetworkError)
      expect(failure).toMatchObject({
        code: 'OTS_CLIENT_INVALID_CALENDAR_RESPONSE',
        cause: { name: 'UnknownOperationError' },
      })
    }
  })

  it('an aggregator and the calendar behind it do not meet a threshold of 2: the proof would depend on one calendar', async () => {
    const error = await clientWith(['https://a.pool.opentimestamps.org', ALICE])
      .stamp(TEST_HASH)
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(StampError)
    expect((error as StampError).message).toBe(
      'Insufficient distinct calendars (1/2 required): 2 answers name 1 calendar'
    )
  })

  it('below the threshold, the proof kept in the error is a whole .ots that upgrade() takes', async () => {
    server.use(down(BOB))
    const client = clientWith([ALICE, BOB])
    const error = (await client.stamp(TEST_HASH).catch((e: unknown) => e)) as StampError
    expect(describeProof(error.partialProof!)).toEqual({
      fileDigest: TEST_HASH,
      attestations: [`pending ${ALICE}`],
    })
    const requests = recordRequests()
    const result = await client.upgrade(error.partialProof!)
    expect(result).toMatchObject({ complete: false, changed: false })
    expect(requests).toHaveLength(1)
    const start = `GET ${ALICE}/timestamp/`
    expect(requests[0]?.slice(0, start.length)).toBe(start)
    expect(requests[0]?.slice(start.length)).toMatch(/^[0-9a-f]+$/)
  })

  it('minimumSuccessfulSubmissions 3 is met by exactly 3 successes', async () => {
    server.use(down(CATALLAXY))
    const proof = await clientWith(ALL, { minimumSuccessfulSubmissions: 3 }).stamp(TEST_HASH)
    expect(describeProof(proof).attestations).toEqual([
      `pending ${ALICE}`,
      `pending ${BOB}`,
      `pending ${FINNEY}`,
    ])
  })

  it('minimumSuccessfulSubmissions 3 is not met by 2 successes', async () => {
    server.use(down(FINNEY), down(CATALLAXY))
    await expect(
      clientWith(ALL, { minimumSuccessfulSubmissions: 3 }).stamp(TEST_HASH)
    ).rejects.toThrow('Insufficient successful submissions (2/3 required)')
  })

  it('minimumSuccessfulSubmissions 1 is met by a single success', async () => {
    server.use(down(BOB))
    const proof = await clientWith([ALICE, BOB], { minimumSuccessfulSubmissions: 1 }).stamp(
      TEST_HASH
    )
    expect(describeProof(proof).attestations).toEqual([`pending ${ALICE}`])
  })

  it.each([
    ['too short', 'abcd1234', 'Hash must be a 64-character hex string (SHA-256)'],
    ['not hex', 'z'.repeat(64), 'Hash must be a 64-character hex string (SHA-256)'],
    ['16 bytes', Buffer.alloc(16), 'Hash must be exactly 32 bytes (SHA-256)'],
  ])('rejects a hash that is %s before any request', async (_what, hash, message) => {
    const requests = recordRequests()
    const error = await clientWith([ALICE, BOB])
      .stamp(hash)
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ValidationError)
    expect((error as Error).message).toBe(message)
    expect(requests).toEqual([])
  })
})

describe('stamp() — a calendar of your own', () => {
  const MINE = 'https://ots.mine.example'
  const OTHER = 'https://ots.other.example'
  const mine = (url: string) => [
    http.post(`${url}/digest`, async ({ request }) =>
      HttpResponse.arrayBuffer(
        pendingResponseFor(new Uint8Array(await request.arrayBuffer()), url).slice().buffer
      )
    ),
    http.get(`${url}/timestamp/:hex`, () => new HttpResponse(null, { status: 404 })),
  ]

  it('counts when the client also lists it in upgradeCalendars, and upgrade then asks it', async () => {
    server.use(...mine(MINE), ...mine(OTHER))
    const client = clientWith([MINE, OTHER], { upgradeCalendars: [MINE, OTHER] })
    const proof = await client.stamp(TEST_HASH)
    const requests = recordRequests()
    await expect(client.upgrade(proof)).resolves.toMatchObject({ complete: false, failures: [] })
    expect(requests.map((r) => new URL(r.split(' ')[1]!).origin).sort()).toEqual([MINE, OTHER])
  })

  it('upgrade asks every one of the 16 calendars a client may stamp with', async () => {
    const sixteen = Array.from({ length: 16 }, (_, i) => `https://ots${i}.mine.example`)
    server.use(...sixteen.flatMap(mine))
    const client = clientWith(sixteen, {
      upgradeCalendars: sixteen,
      minimumSuccessfulSubmissions: 16,
    })
    const proof = await client.stamp(TEST_HASH)
    const requests = recordRequests()
    await expect(client.upgrade(proof)).resolves.toMatchObject({ complete: false, failures: [] })
    expect(requests.map((r) => new URL(r.split(' ')[1]!).origin).sort()).toEqual(sixteen.sort())
  })

  it('is sent to and counted under the URL the parser reads, whatever surrounds or capitalises it', async () => {
    const API = `${OTHER}/api`
    server.use(...mine(MINE), ...mine(API))
    // A space after the host used to end up inside it once the path was joined; capitals in the
    // scheme used to leave the calendar out of the list of upgrade without a word.
    const written = [`${MINE} `, `${API.replace('https', 'HTTPS')} \n`]
    const requests = recordRequests()
    const proof = await clientWith(written, { upgradeCalendars: written }).stamp(TEST_HASH)
    expect(requests.sort()).toEqual([`POST ${MINE}/digest`, `POST ${API}/digest`])
    expect(describeProof(proof).attestations.sort()).toEqual([`pending ${MINE}`, `pending ${API}`])
  })

  it.each([
    ['with a slash at the end, and the calendar names itself without it', '/ots/', '/ots'],
    ['without a slash at the end, and the calendar names itself with it', '/ots', '/ots/'],
  ])('under a path counts and is asked by upgrade when listed %s', async (_what, listed, named) => {
    const BASE = `${MINE}/ots`
    server.use(
      http.post(`${BASE}/digest`, async ({ request }) =>
        HttpResponse.arrayBuffer(
          pendingResponseFor(new Uint8Array(await request.arrayBuffer()), MINE + named).slice()
            .buffer
        )
      ),
      http.get(`${BASE}/timestamp/:hex`, () => new HttpResponse(null, { status: 404 }))
    )
    const client = clientWith([MINE + listed], {
      upgradeCalendars: [MINE + listed],
      minimumSuccessfulSubmissions: 1,
    })
    const proof = await client.stamp(TEST_HASH)
    expect(describeProof(proof).attestations).toEqual([`pending ${MINE}${named}`])
    const requests = recordRequests()
    await expect(client.upgrade(proof)).resolves.toMatchObject({ complete: false, failures: [] })
    expect(requests.map((r) => r.replace(/[0-9a-f]+$/, ''))).toEqual([`GET ${BASE}/timestamp/`])
  })

  it('does not count when only calendars lists it; what arrived completes with a client that does', async () => {
    server.use(...mine(MINE), ...mine(OTHER))
    const error = (await clientWith([MINE, OTHER])
      .stamp(TEST_HASH)
      .catch((e: unknown) => e)) as StampError
    expect(error).toBeInstanceOf(StampError)
    expect(error.message).toBe(
      `Insufficient calendars that upgrade may ask (0/2 required): the answers name "${MINE}", "${OTHER}", outside the list of this client`
    )
    const requests = recordRequests()
    const result = await clientWith([ALICE, BOB], { upgradeCalendars: [MINE, OTHER] }).upgrade(
      error.partialProof!
    )
    expect(result).toMatchObject({ complete: false, changed: false, failures: [] })
    expect(requests).toHaveLength(2)
  })
})
