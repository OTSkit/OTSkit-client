/**
 * CalendarClient against a calendar double that only answers the exact request the protocol
 * defines; any other method, path, header or body gets a 400.
 */
import { createHash } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { describe, it, expect, vi } from 'vitest'
import { http, HttpResponse } from 'msw'
import { server } from '../mocks/server.js'
import { CalendarClient } from '../../src/network/calendar.js'
import {
  CommitmentNotFoundError,
  NetworkError,
  SizeLimitExceededError,
  ValidationError,
} from '../../src/errors.js'
import { ResilientNetworkLayer } from '../../src/network/resilience.js'
import { bitcoinResponseFor, pendingResponseFor } from '../mocks/handlers.js'
import { recordRequests, recordingLogger } from '../mocks/inspect.js'

const CAL = 'https://alice.btc.calendar.opentimestamps.org'
const DIGEST = new Uint8Array(32).fill(0xaa)
const DIGEST_HEX = 'aa'.repeat(32)
const ACCEPT = 'application/vnd.opentimestamps.v1'

const newClient = (url = CAL, logger?: ReturnType<typeof recordingLogger>) =>
  new CalendarClient(url, new ResilientNetworkLayer({ retries: { enabled: false } }), logger)

const bytes = (b: Uint8Array, init?: ResponseInit) =>
  HttpResponse.arrayBuffer(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    init
  )

/** A calendar that timestamps whatever digest it is sent, if the request is well-formed. */
const submitEndpoint = () =>
  http.post(`${CAL}/digest`, async ({ request }) => {
    const wellFormed =
      request.headers.get('accept') === ACCEPT &&
      request.headers.get('content-type') === 'application/x-www-form-urlencoded'
    if (!wellFormed) return new HttpResponse(null, { status: 400 })
    return bytes(pendingResponseFor(new Uint8Array(await request.arrayBuffer()), CAL))
  })

/** A calendar that has a Bitcoin confirmation for DIGEST only, at height 700000. */
const timestampEndpoint = () =>
  http.get(`${CAL}/timestamp/:hex`, ({ request, params }) => {
    const wellFormed =
      request.headers.get('accept') === ACCEPT && request.headers.get('content-type') === null
    if (!wellFormed) return new HttpResponse(null, { status: 400 })
    if (params.hex !== DIGEST_HEX) return new HttpResponse(null, { status: 404 })
    return bytes(bitcoinResponseFor(DIGEST, 700000))
  })

const kinds = (ts: Awaited<ReturnType<CalendarClient['submit']>>) =>
  ts
    .allAttestations()
    .map(({ attestation }) =>
      attestation.kind === 'pending'
        ? `pending ${attestation.uri}`
        : attestation.kind === 'bitcoin'
          ? `bitcoin ${attestation.height}`
          : attestation.kind
    )

describe('CalendarClient.submit', () => {
  it('POSTs the raw digest to /digest and returns the timestamp the calendar built on it', async () => {
    server.use(submitEndpoint())
    const requests = recordRequests()
    const ts = await newClient().submit(DIGEST)
    expect(Array.from(ts.getDigest())).toEqual(Array.from(DIGEST))
    expect(kinds(ts)).toEqual([`pending ${CAL}`])
    expect(requests).toEqual([`POST ${CAL}/digest`])
  })

  it('the timestamp is committed to the digest that was sent, not to a fixed one', async () => {
    server.use(submitEndpoint())
    const other = new Uint8Array(32).fill(0x5c)
    const ts = await newClient().submit(other)
    expect(Array.from(ts.getDigest())).toEqual(Array.from(other))
  })

  it('a trailing slash in the calendar URL does not double the slash of the path', async () => {
    server.use(submitEndpoint())
    const requests = recordRequests()
    await newClient(`${CAL}//`).submit(DIGEST)
    expect(requests).toEqual([`POST ${CAL}/digest`])
  })

  it('the log names the URL the digest is sent to, not the base as written', async () => {
    server.use(submitEndpoint())
    const logger = recordingLogger()
    await newClient(`${CAL}//`, logger).submit(DIGEST)
    expect(logger.lines).toContain(`debug: Submitting digest to ${CAL}/digest`)
  })

  it('reads at most 10 000 bytes: one more is refused with the status and both sizes', async () => {
    const respondWith = (size: number) =>
      server.use(http.post(`${CAL}/digest`, () => bytes(new Uint8Array(size))))

    respondWith(10_001)
    const tooLarge = await newClient()
      .submit(DIGEST)
      .catch((e: unknown) => e)
    expect(tooLarge).toBeInstanceOf(SizeLimitExceededError)
    expect(tooLarge).toMatchObject({
      code: 'OTS_CLIENT_RESPONSE_TOO_LARGE',
      status: 200,
      maxBytes: 10_000,
      actualBytes: 10_001,
    })

    respondWith(10_000) // within the limit: it now fails as a malformed timestamp instead
    const malformed = await newClient()
      .submit(DIGEST)
      .catch((e: unknown) => e)
    expect(malformed).toHaveProperty('code', 'OTS_CLIENT_INVALID_CALENDAR_RESPONSE')
  })

  it('a lower limit configured by the caller still applies to a calendar', async () => {
    server.use(http.post(`${CAL}/digest`, () => bytes(new Uint8Array(51))))
    const layer = new ResilientNetworkLayer({ retries: { enabled: false }, maxResponseBytes: 50 })
    const error = await new CalendarClient(CAL, layer).submit(DIGEST).catch((e: unknown) => e)
    expect(error).toMatchObject({ maxBytes: 50, actualBytes: 51 })
  })

  it.each([201, 202, 203, 206])(
    'a %d is not the answer of a calendar, even with a valid timestamp in it',
    async (status) => {
      server.use(
        http.post(`${CAL}/digest`, () => bytes(pendingResponseFor(DIGEST, CAL), { status }))
      )
      const error = await newClient()
        .submit(DIGEST)
        .catch((e: unknown) => e)
      expect(error).toBeInstanceOf(NetworkError)
      expect(error).toMatchObject({
        code: 'OTS_CLIENT_HTTP_ERROR',
        status,
        retryable: false,
        message: `calendar ${CAL} answered HTTP ${status}; only 200 carries a timestamp`,
      })
    }
  )

  it('rejects a response with bytes after the timestamp', async () => {
    const valid = pendingResponseFor(DIGEST, CAL)
    const withTrailing = new Uint8Array(valid.length + 1)
    withTrailing.set(valid)
    server.use(http.post(`${CAL}/digest`, () => bytes(withTrailing)))
    const error = await newClient()
      .submit(DIGEST)
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(NetworkError)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_INVALID_CALENDAR_RESPONSE',
      cause: { name: 'TrailingGarbageError' },
    })
  })

  it.each([
    ['an array', [1, 2, 3], 'commitment must be a Uint8Array'],
    [
      'an object with the prototype of Uint8Array',
      Object.create(Uint8Array.prototype, { length: { value: 32 } }),
      'commitment must be a Uint8Array',
    ],
    [
      '65 bytes that say they are 32',
      Object.defineProperty(new Uint8Array(65), 'length', { value: 32 }),
      'commitment length 65 is out of range (1..64)',
    ],
    ['empty', new Uint8Array(0), 'commitment length 0 is out of range (1..64)'],
    ['65 bytes', new Uint8Array(65), 'commitment length 65 is out of range (1..64)'],
  ])('rejects a commitment that is %s without any request', async (_w, value, message) => {
    const requests = recordRequests()
    const error = await newClient()
      .submit(value as Uint8Array)
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ValidationError)
    expect(error).toHaveProperty('code', 'OTS_CLIENT_INVALID_ARGUMENT')
    expect((error as Error).message).toBe(message)
    expect(requests).toEqual([])
  })

  it.each([1, 64])('accepts a digest of %d bytes, what a calendar takes', async (length) => {
    server.use(submitEndpoint())
    const commitment = new Uint8Array(length).fill(3)
    const ts = await newClient().submit(commitment)
    expect(Array.from(ts.getDigest())).toEqual(Array.from(commitment))
  })

  it('accepts a digest created in another realm', async () => {
    server.use(submitEndpoint())
    const foreign = runInNewContext('new Uint8Array(32).fill(3)') as Uint8Array
    expect(foreign instanceof Uint8Array).toBe(false)
    const ts = await newClient().submit(foreign)
    expect(Array.from(ts.getDigest())).toEqual(Array(32).fill(3))
  })

  it('logs the endpoint at debug', async () => {
    server.use(submitEndpoint())
    const logger = recordingLogger()
    await newClient(CAL, logger).submit(DIGEST)
    expect(logger.lines).toContain(`debug: Submitting digest to ${CAL}/digest`)
  })
})

describe('CalendarClient.getTimestamp', () => {
  it('GETs /timestamp/{hex of the commitment} and returns what the calendar has for it', async () => {
    server.use(timestampEndpoint())
    const requests = recordRequests()
    const ts = await newClient().getTimestamp(DIGEST)
    expect(Array.from(ts.getDigest())).toEqual(Array.from(DIGEST))
    expect(kinds(ts)).toEqual(['bitcoin 700000'])
    expect(requests).toEqual([`GET ${CAL}/timestamp/${DIGEST_HEX}`])
  })

  it('writes the commitment in the path as lowercase hex, two digits per byte, of the view it was given', async () => {
    const commitment = Uint8Array.of(0xee, 0x00, 0x0f, 0xa0, 0xff, 0xee).subarray(1, 5)
    server.use(http.get(`${CAL}/timestamp/:hex`, () => bytes(bitcoinResponseFor(commitment, 1))))
    const requests = recordRequests()
    await newClient().getTimestamp(commitment)
    expect(requests).toEqual([`GET ${CAL}/timestamp/000fa0ff`])
  })

  it('reads a tree written by hand: SHA-256 of the commitment, attested by Bitcoin at 700000', async () => {
    // 08 = sha256 · 00 = attestation · 8-byte Bitcoin tag · 03 = payload length · varuint 700000
    const tree = Uint8Array.from(
      Buffer.from('08' + '00' + '0588960d73d71901' + '03' + 'e0dc2a', 'hex')
    )
    server.use(http.get(`${CAL}/timestamp/:hex`, () => bytes(tree)))
    const ts = await newClient().getTimestamp(DIGEST)
    expect(Array.from(ts.getDigest())).toEqual(Array.from(DIGEST))
    const attested = ts.allAttestations()
    expect(kinds(ts)).toEqual(['bitcoin 700000'])
    expect(Buffer.from(attested[0]!.msg).toString('hex')).toBe(
      createHash('sha256').update(DIGEST).digest('hex')
    )
  })

  it('rejects a response with bytes after the timestamp', async () => {
    const valid = bitcoinResponseFor(DIGEST, 700000)
    const withTrailing = new Uint8Array(valid.length + 1)
    withTrailing.set(valid)
    server.use(http.get(`${CAL}/timestamp/:hex`, () => bytes(withTrailing)))
    const error = await newClient()
      .getTimestamp(DIGEST)
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(NetworkError)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_INVALID_CALENDAR_RESPONSE',
      cause: { name: 'TrailingGarbageError' },
    })
  })

  it('rejects a response cut short before the end of the timestamp', async () => {
    const cut = bitcoinResponseFor(DIGEST, 700000).slice(0, -1)
    server.use(http.get(`${CAL}/timestamp/:hex`, () => bytes(cut)))
    const error = await newClient()
      .getTimestamp(DIGEST)
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(NetworkError)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_INVALID_CALENDAR_RESPONSE',
      cause: { name: 'TruncatedStreamError' },
    })
  })

  it('404 → CommitmentNotFoundError that names the calendar and keeps the HTTP error as cause', async () => {
    server.use(timestampEndpoint())
    const error = await newClient()
      .getTimestamp(new Uint8Array(32).fill(0x01))
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CommitmentNotFoundError)
    expect((error as Error).message).toBe(`calendar ${CAL} has no timestamp for the commitment yet`)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_COMMITMENT_NOT_FOUND',
      status: 404,
      retryable: false,
    })
    expect((error as CommitmentNotFoundError).cause).toMatchObject({
      code: 'OTS_CLIENT_HTTP_ERROR',
      status: 404,
    })
  })

  it.each([400, 500, 503])(
    '%d → plain NetworkError with that status, not "not found"',
    async (code) => {
      server.use(http.get(`${CAL}/timestamp/:hex`, () => new HttpResponse(null, { status: code })))
      const error = await newClient()
        .getTimestamp(DIGEST)
        .catch((e: unknown) => e)
      expect(error).toBeInstanceOf(NetworkError)
      expect(error).not.toBeInstanceOf(CommitmentNotFoundError)
      expect(error).toMatchObject({ status: code })
    }
  )

  it.each([
    ['empty', 0],
    ['longer than any message of a proof', 4097],
  ])('rejects a commitment that is %s without any request', async (_w, length) => {
    const requests = recordRequests()
    await expect(newClient().getTimestamp(new Uint8Array(length))).rejects.toThrow(
      `commitment length ${length} is out of range (1..4096)`
    )
    expect(requests).toEqual([])
  })

  it.each([65, 4096])(
    'asks for a commitment of %d bytes: a pending node may hold any message of a proof',
    async (length) => {
      // fetch itself is replaced: the request matcher of the calendar double stops at 8 192 characters.
      const fetch = vi.fn((_url: string) => Promise.resolve(new Response(null, { status: 404 })))
      vi.stubGlobal('fetch', fetch)
      try {
        await expect(newClient().getTimestamp(new Uint8Array(length).fill(0xab))).rejects.toThrow(
          CommitmentNotFoundError
        )
      } finally {
        vi.unstubAllGlobals()
      }
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([
        `${CAL}/timestamp/${'ab'.repeat(length)}`,
      ])
    }
  )

  it('a 404 is "not yet" whatever the size of its body', async () => {
    server.use(
      http.get(`${CAL}/timestamp/:hex`, () => bytes(new Uint8Array(200_000), { status: 404 }))
    )
    await expect(newClient().getTimestamp(DIGEST)).rejects.toThrow(CommitmentNotFoundError)
  })

  it('a 206 is not the answer of a calendar, even with a valid timestamp in it', async () => {
    server.use(
      http.get(`${CAL}/timestamp/:hex`, () =>
        bytes(bitcoinResponseFor(DIGEST, 700000), { status: 206 })
      )
    )
    const error = await newClient()
      .getTimestamp(DIGEST)
      .catch((e: unknown) => e)
    expect(error).toMatchObject({ code: 'OTS_CLIENT_HTTP_ERROR', status: 206, retryable: false })
  })

  it('rejects a response over the size limit', async () => {
    server.use(http.get(`${CAL}/timestamp/:hex`, () => bytes(new Uint8Array(10_001))))
    await expect(newClient().getTimestamp(DIGEST)).rejects.toMatchObject({
      name: 'SizeLimitExceededError',
      maxBytes: 10_000,
    })
  })

  it('logs the query at debug, naming the calendar and not the commitment', async () => {
    server.use(timestampEndpoint())
    const logger = recordingLogger()
    await newClient(CAL, logger).getTimestamp(DIGEST)
    expect(logger.lines).toContain(`debug: Querying ${CAL}`)
    expect(logger.lines.filter((l) => l.includes(DIGEST_HEX))).toEqual([])
  })
})

describe('CalendarClient — what the circuit breaker of the calendar learns', () => {
  const watched = () => {
    const layer = new ResilientNetworkLayer({
      retries: { enabled: false },
      circuitBreaker: { enabled: true, failureThreshold: 1 },
    })
    return { layer, client: new CalendarClient(CAL, layer) }
  }

  it.each<[string, () => Response]>([
    ['bytes that are not a timestamp', () => bytes(new Uint8Array([1, 2, 3]))],
    ['a 206', () => bytes(bitcoinResponseFor(DIGEST, 700000), { status: 206 })],
  ])('%s count against the calendar, on submit and on getTimestamp', async (_name, answer) => {
    server.use(http.post(`${CAL}/digest`, answer), http.get(`${CAL}/timestamp/:hex`, answer))
    for (const call of ['submit', 'getTimestamp'] as const) {
      const { layer, client } = watched()
      await expect(client[call](DIGEST)).rejects.toBeInstanceOf(NetworkError)
      expect(layer.getCircuitState(CAL)).toBe('OPEN')
    }
  })

  it('"not yet" (404) does not: the calendar answered', async () => {
    server.use(http.get(`${CAL}/timestamp/:hex`, () => new HttpResponse(null, { status: 404 })))
    const { layer, client } = watched()
    await expect(client.getTimestamp(DIGEST)).rejects.toThrow(CommitmentNotFoundError)
    expect(layer.getCircuitState(CAL)).toBe('CLOSED')
  })
})
