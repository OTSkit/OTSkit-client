/**
 * orchestrateStamp with the network layer replaced. Every scenario states which calendars were
 * contacted. Which addresses may be contacted is the transport's business (node-http.test.ts).
 */
import { describe, it, expect, vi } from 'vitest'
import { orchestrateStamp } from '../../src/core/stamp.js'
import { ValidationError, StampError, NetworkError } from '../../src/errors.js'
import type { ResilientNetworkLayer } from '../../src/network/resilience.js'
import { UrlWhitelist } from '../../src/network/calendar.js'
import type { FetchResponse } from '../../src/adapters/fetch-adapter.js'
import { pendingResponseFor, bitcoinResponseFor, heavyResponseFor } from '../mocks/handlers.js'
import { describeProof, recordingLogger } from '../mocks/inspect.js'

const A = 'https://a.example'
const B = 'https://b.example'
const C = 'https://c.example'
const HASH = 'a'.repeat(64)

/** A network layer double: answers each calendar with a pending timestamp, or with `failures`. */
function layer(
  failures: Record<string, Error> = {},
  answers: Record<string, (commitment: Uint8Array) => Uint8Array> = {}
) {
  const request = vi.fn(
    async (
      calendar: string,
      req: { url: string; body?: Uint8Array },
      _signal?: AbortSignal,
      read: (response: FetchResponse) => unknown = (response) => response
    ) => {
      const failure = failures[calendar]
      if (failure) throw failure
      // Like the real layer, the double hands the response to the reader of the caller.
      return read({
        ok: true,
        status: 200,
        statusText: 'OK',
        data: (answers[calendar] ?? ((c) => pendingResponseFor(c, calendar)))(req.body!),
      })
    }
  )
  const contacted = () => request.mock.calls.map((call) => call[0])
  return { double: { request } as unknown as ResilientNetworkLayer, request, contacted }
}

const stamp = (
  calendars: string[],
  net: ReturnType<typeof layer>,
  minimum: number,
  extra: {
    hash?: Uint8Array | string
    logger?: ReturnType<typeof recordingLogger>
    signal?: AbortSignal
    /** What upgrade may ask. Left out: anything, so a scenario about something else says nothing of it. */
    allowed?: UrlWhitelist
  } = {}
) =>
  orchestrateStamp(
    extra.hash ?? HASH,
    calendars,
    extra.allowed ?? ANYWHERE,
    net.double,
    extra.logger,
    extra.signal,
    minimum
  )

const ANYWHERE = { contains: () => true } as unknown as UrlWhitelist

describe('orchestrateStamp — validation before anything else', () => {
  it.each([
    ['a non-integer threshold', [A], 1.5, 'minimumSuccessfulSubmissions must be an integer >= 1'],
    ['a threshold of 0', [A], 0, 'minimumSuccessfulSubmissions must be an integer >= 1'],
    [
      'a threshold above the number of calendars',
      [A],
      2,
      'minimumSuccessfulSubmissions (2) cannot exceed the number of calendars (1)',
    ],
    ['no calendars', [], 1, 'at least one calendar is required to stamp'],
  ])('rejects %s without contacting any calendar', async (_what, calendars, minimum, message) => {
    const net = layer()
    const error = await stamp(calendars, net, minimum).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ValidationError)
    expect((error as Error).message).toBe(message)
    expect(net.contacted()).toEqual([])
  })

  it('rejects an invalid hash without contacting any calendar', async () => {
    const net = layer()
    await expect(stamp([A], net, 1, { hash: 'nothex' })).rejects.toThrow(
      'Hash must be a 64-character hex string (SHA-256)'
    )
    expect(net.contacted()).toEqual([])
  })

  it('fixes the digest before the first request: changing the buffer later changes nothing', async () => {
    const hash = new Uint8Array(32).fill(7)
    const net = layer()
    net.request.mockImplementationOnce(() => {
      hash.fill(9)
      return Promise.reject(new NetworkError('down'))
    })
    const proof = await stamp([A, B], net, 1, { hash })
    expect(describeProof(proof).fileDigest).toBe('07'.repeat(32))
  })
})

describe('orchestrateStamp — a calendar the network layer refuses', () => {
  const refusal = (calendar: string) =>
    new NetworkError(`${calendar} is not a public address`, {
      code: 'OTS_CLIENT_ADDRESS_REFUSED',
      retryable: false,
    })

  it('does not sink the others: the proof is made with the ones that answer', async () => {
    const net = layer({ [B]: refusal(B) })
    const logger = recordingLogger()
    const proof = await stamp([A, B, C], net, 2, { logger })
    expect(describeProof(proof).attestations).toEqual([`pending ${A}`, `pending ${C}`])
    expect(logger.lines).toContain(`warn: Failed to submit to ${B}: ${B} is not a public address`)
  })

  it('below the threshold, the answers that did arrive are handed over with the refusal', async () => {
    const refused = refusal(B)
    const error = await stamp([A, B], layer({ [B]: refused }), 2).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(StampError)
    expect(error).toMatchObject({
      message: 'Insufficient successful submissions (1/2 required)',
      successfulSubmissions: [{ calendar: A }],
      failedSubmissions: [{ calendar: B, error: refused }],
    })
    expect(describeProof((error as StampError).partialProof!).attestations).toEqual([
      `pending ${A}`,
    ])
  })

  it('when every calendar is refused, the error lists each of them and there is no proof', async () => {
    const [first, second] = [refusal(A), refusal(B)]
    const error = await stamp([A, B], layer({ [A]: first, [B]: second }), 1).catch(
      (e: unknown) => e
    )
    expect(error).toBeInstanceOf(StampError)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_STAMP_FAILED',
      message: 'Insufficient successful submissions (0/1 required)',
      successfulSubmissions: [],
      failedSubmissions: [
        { calendar: A, error: first },
        { calendar: B, error: second },
      ],
    })
    expect(error).not.toHaveProperty('partialProof')
  })
})

describe('orchestrateStamp — submissions', () => {
  it('sends every calendar the same message and hands the caller signal to the network layer', async () => {
    const net = layer()
    const signal = new AbortController().signal
    await stamp([A, B], net, 2, { signal })
    const [first, second] = net.request.mock.calls
    expect(first![1]).toMatchObject({ url: `${A}/digest`, method: 'POST' })
    expect(second![1]).toMatchObject({ url: `${B}/digest`, method: 'POST' })
    expect(first![1].body).toHaveLength(32)
    expect(second![1].body).toEqual(first![1].body)
    expect([first![2], second![2]]).toEqual([signal, signal])
  })

  it('a calendar whose answer is not a timestamp counts as a failed submission', async () => {
    const net = layer()
    net.request.mockImplementationOnce(async (_calendar, _req, _signal, read) =>
      read!({ ok: true, status: 200, statusText: 'OK', data: new Uint8Array(100) })
    )
    const error = await stamp([A, B], net, 2).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(StampError)
    expect((error as StampError).failedSubmissions.map((f) => f.calendar)).toEqual([A])
    expect((error as StampError).successfulSubmissions).toEqual([{ calendar: B }])
  })

  it('logs the start, each success and each failure', async () => {
    const logger = recordingLogger()
    const net = layer({ [B]: new NetworkError('HTTP 503') })
    await stamp([A, B], net, 1, { logger })
    expect(logger.lines.filter((l) => !l.startsWith('debug'))).toEqual([
      'info: Starting stamp',
      `info: Submitted to ${A}`,
      `warn: Failed to submit to ${B}: HTTP 503`,
    ])
    // What was stamped is the caller's to record: no line names the digest, at any level.
    expect(logger.lines.filter((l) => l.includes(HASH))).toEqual([])
  })
})

describe('orchestrateStamp — what the threshold counts', () => {
  it('the same destination twice is one calendar', async () => {
    const error = await stamp([A, A], layer(), 2).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(StampError)
    expect(error).toMatchObject({
      message: 'Insufficient distinct calendars (1/2 required): 2 answers name 1 calendar',
      successfulSubmissions: [{ calendar: A }, { calendar: A }],
      failedSubmissions: [],
    })
  })
})

describe('orchestrateStamp — what the threshold counts (2)', () => {
  it('an aggregator next to the calendar behind it is one calendar', async () => {
    const net = layer({}, { [B]: (c) => pendingResponseFor(c, A) })
    const error = await stamp([A, B], net, 2).catch((e: unknown) => e)
    expect(error).toMatchObject({
      message: 'Insufficient distinct calendars (1/2 required): 2 answers name 1 calendar',
      successfulSubmissions: [{ calendar: A }, { calendar: B }],
    })
  })

  it('three spellings of one calendar in the answers are one calendar', async () => {
    const spellings = [A, 'HTTPS://A.example/', 'https://a.example:443//']
    const net = layer(
      {},
      {
        [A]: (c) => pendingResponseFor(c, spellings[0]!),
        [B]: (c) => pendingResponseFor(c, spellings[1]!),
        [C]: (c) => pendingResponseFor(c, spellings[2]!),
      }
    )
    const error = await stamp([A, B, C], net, 3).catch((e: unknown) => e)
    expect(error).toMatchObject({
      message: 'Insufficient distinct calendars (1/3 required): 3 answers name 1 calendar',
      successfulSubmissions: [{ calendar: A }, { calendar: B }, { calendar: C }],
    })
    // The proof keeps each name as the calendar wrote it.
    expect(describeProof((error as StampError).partialProof!).attestations.sort()).toEqual(
      spellings.map((uri) => `pending ${uri}`).sort()
    )
  })

  it('three spellings of one destination whose answers name no calendar are one calendar', async () => {
    const spellings = [A, 'https://A.example/', 'https://a.example:443']
    const net = layer(
      {},
      Object.fromEntries(
        spellings.map((url, i) => [url, (c: Uint8Array) => bitcoinResponseFor(c, 5 + i)])
      )
    )
    await expect(stamp(spellings, net, 2)).rejects.toMatchObject({
      message: 'Insufficient distinct calendars (1/2 required): 3 answers name 1 calendar',
    })
  })

  it('a calendar named by one answer and standing for another is one calendar', async () => {
    const net = layer({}, { 'https://A.example/': (c) => bitcoinResponseFor(c, 5) })
    await expect(stamp([A, 'https://A.example/'], net, 2)).rejects.toMatchObject({
      message: 'Insufficient distinct calendars (1/2 required): 2 answers name 1 calendar',
    })
  })

  it.each([
    ['another scheme', 'http://a.example'],
    ['another port', 'https://a.example:8443'],
    ['a dot at the end of the host', 'https://a.example.'],
    ['a path', 'https://a.example/api'],
  ])('%s names another calendar', async (_what, other) => {
    const net = layer({}, { [B]: (c) => pendingResponseFor(c, other) })
    const proof = await stamp([A, B], net, 2)
    expect(describeProof(proof).attestations.sort()).toEqual(
      [`pending ${A}`, `pending ${other}`].sort()
    )
  })

  it.each([
    ['the letter case of a path', 'https://a.example/API', 'https://a.example/api'],
    // The requests would go to /api//digest and to /api/digest.
    ['a slash more inside a path', 'https://a.example/api//.', 'https://a.example/api'],
  ])('%s names another calendar', async (_what, one, other) => {
    const net = layer(
      {},
      { [A]: (c) => pendingResponseFor(c, one), [B]: (c) => pendingResponseFor(c, other) }
    )
    const proof = await stamp([A, B], net, 2)
    expect(describeProof(proof).attestations).toHaveLength(2)
  })

  it('one answer that names two calendars is still one answer', async () => {
    // ff: one more element follows in this node.
    const both = (c: Uint8Array) =>
      Uint8Array.of(0xff, ...pendingResponseFor(c, A), ...pendingResponseFor(c, C))
    const net = layer({ [B]: new NetworkError('HTTP 503') }, { [A]: both })
    const error = await stamp([A, B], net, 2).catch((e: unknown) => e)
    expect(error).toMatchObject({
      message: 'Insufficient successful submissions (1/2 required)',
      successfulSubmissions: [{ calendar: A }],
    })
    expect(describeProof((error as StampError).partialProof!).attestations).toEqual([
      `pending ${A}`,
      `pending ${C}`,
    ])
  })

  // Attestation bytes written by hand: 00, tag, payload length, payload.
  const UNKNOWN = Uint8Array.of(0x00, 1, 2, 3, 4, 5, 6, 7, 8, 0x01, 0x00)
  const LITECOIN = Uint8Array.of(0x00, 0x06, 0x86, 0x9a, 0x0d, 0x73, 0xd7, 0x1b, 0x45, 0x01, 0x05)

  it.each([
    ['an attestation of a kind this SDK does not know', UNKNOWN],
    ['a Litecoin attestation', LITECOIN],
  ])('an answer that only carries %s is a failed submission', async (_what, bytes) => {
    const net = layer({}, { [A]: () => bytes })
    const error = (await stamp([A, B], net, 2).catch((e: unknown) => e)) as StampError
    expect(error).toBeInstanceOf(StampError)
    expect(error.successfulSubmissions).toEqual([{ calendar: B }])
    expect(error.failedSubmissions).toHaveLength(1)
    expect(error.failedSubmissions[0]).toMatchObject({
      calendar: A,
      error: {
        name: 'NetworkError',
        code: 'OTS_CLIENT_INVALID_CALENDAR_RESPONSE',
        message: `calendar ${A} answered with a timestamp that holds no pending or Bitcoin attestation`,
      },
    })
    // What was refused is not in the proof either.
    expect(describeProof(error.partialProof!).attestations).toEqual([`pending ${B}`])
  })

  it('an answer that is already attested by Bitcoin counts as one calendar', async () => {
    const net = layer({}, { [A]: (c) => bitcoinResponseFor(c, 5) })
    const proof = await stamp([A, B], net, 2)
    expect(describeProof(proof).attestations).toEqual(['bitcoin 5', `pending ${B}`])
  })
})

describe('orchestrateStamp — the threshold counts calendars upgrade may ask', () => {
  const only = (...urls: string[]) => new UrlWhitelist(urls)
  const THIRD = 'https://third.example'
  /** ff: one more element follows in this node. */
  const both = (...answers: Uint8Array[]) =>
    Uint8Array.of(...answers.slice(0, -1).flatMap((a) => [0xff, ...a]), ...answers.at(-1)!)

  it('two calendars upgrade may not ask are none: the proof is handed over with the refusal', async () => {
    const logger = recordingLogger()
    const error = (await stamp([A, B], layer(), 2, { allowed: only(), logger }).catch(
      (e: unknown) => e
    )) as StampError
    expect(error).toBeInstanceOf(StampError)
    expect(error.code).toBe('OTS_CLIENT_STAMP_FAILED')
    expect(error.message).toBe(
      `Insufficient calendars that upgrade may ask (0/2 required): the answers name "${A}", "${B}", outside the list of this client`
    )
    // The answers are in the proof all the same: a client that lists them can complete it.
    expect(error.successfulSubmissions).toEqual([{ calendar: A }, { calendar: B }])
    expect(error.failedSubmissions).toEqual([])
    expect(describeProof(error.partialProof!).attestations).toEqual([
      `pending ${A}`,
      `pending ${B}`,
    ])
    expect(logger.lines).toContain(
      `warn: ${A} names "${A}", which upgrade will not ask: it is outside the list of this client`
    )
  })

  it('the same two, listed, are two', async () => {
    const proof = await stamp([A, B], layer(), 2, { allowed: only(A, B) })
    expect(describeProof(proof).attestations).toEqual([`pending ${A}`, `pending ${B}`])
  })

  it('one that may be asked next to one that may not is one', async () => {
    const error = await stamp([A, B], layer(), 2, { allowed: only(B) }).catch((e: unknown) => e)
    expect(error).toMatchObject({
      message: `Insufficient calendars that upgrade may ask (1/2 required): the answers name "${A}", outside the list of this client`,
    })
  })

  it('above the threshold the proof is returned whole, and the log says which calendar will not be asked', async () => {
    const logger = recordingLogger()
    const proof = await stamp([A, B], layer(), 1, { allowed: only(B), logger })
    expect(describeProof(proof).attestations).toEqual([`pending ${A}`, `pending ${B}`])
    expect(logger.lines.filter((line) => line.startsWith('warn'))).toEqual([
      `warn: ${A} names "${A}", which upgrade will not ask: it is outside the list of this client`,
    ])
  })

  it('what counts is the calendar an answer names, not where the digest was sent', async () => {
    const net = layer({}, { [A]: (c) => pendingResponseFor(c, THIRD) })
    // A is not in the list and the calendar it names is: it counts.
    const proof = await stamp([A, B], net, 2, { allowed: only(THIRD, B) })
    expect(describeProof(proof).attestations).toEqual([`pending ${B}`, `pending ${THIRD}`])
    // A is in the list and the calendar it names is not: it does not.
    const error = await stamp([A, B], net, 2, { allowed: only(A, B) }).catch((e: unknown) => e)
    expect(error).toMatchObject({
      message: `Insufficient calendars that upgrade may ask (1/2 required): the answers name "${THIRD}", outside the list of this client`,
    })
  })

  it.each([
    ['empty', ''],
    ['relative', 'calendar/one'],
    ['of another scheme', 'ftp://a.example'],
    ['another spelling of a listed path', 'https://a.example/API'],
  ])('a name that is %s is no calendar', async (_what, name) => {
    const net = layer({}, { [A]: (c) => pendingResponseFor(c, name) })
    const allowed = only(A, B, 'https://a.example/api')
    const error = (await stamp([A, B], net, 2, { allowed }).catch((e: unknown) => e)) as StampError
    expect(error.message).toBe(
      `Insufficient calendars that upgrade may ask (1/2 required): the answers name ${JSON.stringify(name)}, outside the list of this client`
    )
    expect(describeProof(error.partialProof!).attestations.sort()).toEqual(
      [`pending ${name}`, `pending ${B}`].sort()
    )
  })

  it('an answer that names two calendars does not vote for an answer that names none', async () => {
    const net = layer(
      {},
      {
        [A]: (c) => pendingResponseFor(c, THIRD),
        [B]: (c) => both(pendingResponseFor(c, B), pendingResponseFor(c, C)),
      }
    )
    const error = await stamp([A, B], net, 2, { allowed: only(B, C) }).catch((e: unknown) => e)
    expect(error).toMatchObject({
      message: `Insufficient calendars that upgrade may ask (1/2 required): the answers name "${THIRD}", outside the list of this client`,
    })
  })

  it('an answer with Bitcoin whose calendar may not be asked still counts once, for its destination', async () => {
    const net = layer(
      {},
      { [A]: (c) => both(bitcoinResponseFor(c, 5), pendingResponseFor(c, THIRD)) }
    )
    const proof = await stamp([A, B], net, 2, { allowed: only(B) })
    expect(describeProof(proof).attestations.sort()).toEqual(
      ['bitcoin 5', `pending ${B}`, `pending ${THIRD}`].sort()
    )
    // Once: with the other answer missing, it is one calendar and no more.
    const alone = layer(
      { [B]: new NetworkError('HTTP 503') },
      {
        [A]: (c) => both(bitcoinResponseFor(c, 5), pendingResponseFor(c, THIRD)),
      }
    )
    await expect(stamp([A, B], alone, 2, { allowed: only(B) })).rejects.toMatchObject({
      message: `Insufficient calendars that upgrade may ask (1/2 required): the answers name "${THIRD}", outside the list of this client`,
    })
  })
})

describe('orchestrateStamp — one calendar cannot sink the others', () => {
  // 255 SHA-256 operations and then a pending attestation: readable on its own, too deep once
  // it hangs from the digest and the nonce of the proof.
  const tooDeep = (commitment: Uint8Array) =>
    Uint8Array.of(...Array<number>(255).fill(0x08), ...pendingResponseFor(commitment, A))

  it('an answer that does not fit in the proof is a failed submission and the rest is kept', async () => {
    const logger = recordingLogger()
    const net = layer({}, { [A]: tooDeep })
    const proof = await stamp([A, B], net, 1, { logger })
    expect(describeProof(proof).attestations).toEqual([`pending ${B}`])
    expect(logger.lines.filter((l) => l.startsWith('warn'))).toHaveLength(1)
    expect(logger.lines).toContain(`info: Submitted to ${B}`)
  })

  it('below the threshold, that answer is in the failures with the reason as cause', async () => {
    const net = layer({}, { [B]: tooDeep })
    const error = (await stamp([A, B], net, 2).catch((e: unknown) => e)) as StampError
    expect(error).toBeInstanceOf(StampError)
    expect(error.successfulSubmissions).toEqual([{ calendar: A }])
    expect(error.failedSubmissions[0]).toMatchObject({
      calendar: B,
      error: { name: 'NetworkError', code: 'OTS_CLIENT_INVALID_CALENDAR_RESPONSE' },
    })
    expect(error.failedSubmissions[0]!.error.cause).toBeInstanceOf(Error)
    expect(describeProof(error.partialProof!).attestations).toEqual([`pending ${A}`])
  })

  const heavy = (seed: number) => (commitment: Uint8Array) => heavyResponseFor(commitment, seed)

  it('two answers that can each be read but not together: the proof holds the first only', async () => {
    const net = layer({}, { [A]: heavy(1), [B]: heavy(2) })
    const proof = await stamp([A, B], net, 1)
    // describeProof reads the proof back: the one returned can be.
    expect(new Set(describeProof(proof).attestations)).toEqual(new Set(['bitcoin 1']))
  })

  it('below the threshold for it, the second is a failure and the partial proof can be read', async () => {
    const net = layer({}, { [A]: heavy(1), [B]: heavy(2) })
    const error = (await stamp([A, B], net, 2).catch((e: unknown) => e)) as StampError
    expect(error).toBeInstanceOf(StampError)
    expect(error.successfulSubmissions).toEqual([{ calendar: A }])
    expect(error.failedSubmissions).toMatchObject([
      {
        calendar: B,
        error: {
          code: 'OTS_CLIENT_INVALID_CALENDAR_RESPONSE',
          // core 1.0 writes the proof and refuses to read it back; from 1.1 it refuses to write it.
          cause: { code: expect.stringMatching(/^OTS_(READ|EXPANSION)_BUDGET_EXCEEDED$/) },
        },
      },
    ])
    expect(new Set(describeProof(error.partialProof!).attestations)).toEqual(new Set(['bitcoin 1']))
  })
})

describe('orchestrateStamp — what is handed over below the threshold', () => {
  it('the answers that arrived are a whole proof of the digest given', async () => {
    const net = layer({ [B]: new NetworkError('HTTP 503') })
    const error = (await stamp([A, B], net, 2).catch((e: unknown) => e)) as StampError
    expect(describeProof(error.partialProof!)).toEqual({
      fileDigest: HASH,
      attestations: [`pending ${A}`],
    })
  })

  it('with no answer at all there is no proof', async () => {
    const down = new NetworkError('HTTP 503')
    const net = layer({ [A]: down, [B]: down })
    const error = await stamp([A, B], net, 1).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(StampError)
    expect(error).not.toHaveProperty('partialProof')
  })

  it('the two lists of the error cannot be changed', async () => {
    const net = layer({ [B]: new NetworkError('HTTP 503') })
    const error = (await stamp([A, B], net, 2).catch((e: unknown) => e)) as StampError
    const lists = [error.successfulSubmissions, error.failedSubmissions] as unknown[][]
    for (const list of lists) {
      expect(() => list.push({})).toThrow(TypeError)
      expect(() => Object.assign(list[0]!, { calendar: 'other' })).toThrow(TypeError)
    }
  })
})

describe('orchestrateStamp — the list is read once', () => {
  it('contacts the calendars the list held when the call was made', async () => {
    const calendars = [A, B]
    const net = layer()
    const pending = stamp(calendars, net, 2)
    calendars[0] = 'http://169.254.169.254'
    calendars.push(C)
    await pending
    expect(net.contacted()).toEqual([A, B])
  })
})

describe('orchestrateStamp — cancellation', () => {
  const ABORTED = { name: 'AbortError', code: 'OTS_CLIENT_ABORTED' }

  it('a signal aborted beforehand contacts no calendar', async () => {
    const net = layer()
    await expect(stamp([A, B], net, 1, { signal: AbortSignal.abort() })).rejects.toMatchObject(
      ABORTED
    )
    expect(net.contacted()).toEqual([])
  })

  it('a stamp that already had enough calendars rejects too', async () => {
    // A has answered, and one answer is all that was asked for, when the caller gives up on B.
    const net = layer()
    const controller = new AbortController()
    const answer = net.request.getMockImplementation()!
    net.request.mockImplementation(async (calendar, ...rest) => {
      if (calendar === A) return answer(calendar, ...rest)
      controller.abort()
      throw new Error('the request was cut')
    })
    await expect(stamp([A, B], net, 1, { signal: controller.signal })).rejects.toMatchObject(
      ABORTED
    )
    expect(net.contacted()).toEqual([A, B])
  })
})

describe('orchestrateStamp — a failure that is not an Error', () => {
  it('lists it as an Error that says what was thrown', async () => {
    const net = layer({ [B]: 'the socket fell' as unknown as Error })
    const error = (await stamp([A, B], net, 2).catch((e: unknown) => e)) as StampError
    expect(error).toBeInstanceOf(StampError)
    expect(error.failedSubmissions).toEqual([{ calendar: B, error: new Error('the socket fell') }])
  })
})
