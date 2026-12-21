/**
 * orchestrateStamp with its two collaborators replaced: the calendar-URL validator and the
 * network layer. Every scenario states which calendars were validated and which were contacted.
 */
import { describe, it, expect, vi } from 'vitest'
import { orchestrateStamp } from '../../src/core/stamp.js'
import { ValidationError, StampError, NetworkError } from '../../src/errors.js'
import type { ResilientNetworkLayer } from '../../src/network/resilience.js'
import type { FetchResponse } from '../../src/adapters/fetch-adapter.js'
import { pendingResponseFor } from '../mocks/handlers.js'
import { describeProof, recordingLogger } from '../mocks/inspect.js'

const A = 'https://a.example'
const B = 'https://b.example'
const C = 'https://c.example'
const HASH = 'a'.repeat(64)

const allValid = () => vi.fn((_url: string) => Promise.resolve())
const rejecting = (bad: Record<string, Error>) =>
  vi.fn((url: string) => (bad[url] ? Promise.reject(bad[url]) : Promise.resolve()))

/** A network layer double: answers each calendar with a pending timestamp, or with `failures`. */
function layer(failures: Record<string, Error> = {}) {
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
        data: pendingResponseFor(req.body!, calendar),
      })
    }
  )
  const contacted = () => request.mock.calls.map((call) => call[0])
  return { double: { request } as unknown as ResilientNetworkLayer, request, contacted }
}

const stamp = (
  calendars: string[],
  net: ReturnType<typeof layer>,
  validate: (url: string) => Promise<void>,
  minimum: number,
  extra: {
    hash?: Uint8Array | string
    logger?: ReturnType<typeof recordingLogger>
    signal?: AbortSignal
  } = {}
) =>
  orchestrateStamp(
    extra.hash ?? HASH,
    calendars,
    net.double,
    validate,
    extra.logger,
    extra.signal,
    minimum
  )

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
  ])(
    'rejects %s without validating or contacting any calendar',
    async (_what, calendars, minimum, message) => {
      const net = layer()
      const validate = allValid()
      const error = await stamp(calendars, net, validate, minimum).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(ValidationError)
      expect((error as Error).message).toBe(message)
      expect(validate).not.toHaveBeenCalled()
      expect(net.contacted()).toEqual([])
    }
  )

  it('rejects an invalid hash without validating or contacting any calendar', async () => {
    const net = layer()
    const validate = allValid()
    await expect(stamp([A], net, validate, 1, { hash: 'nothex' })).rejects.toThrow(
      'Hash must be a 64-character hex string (SHA-256)'
    )
    expect(validate).not.toHaveBeenCalled()
    expect(net.contacted()).toEqual([])
  })

  it('fixes the digest before waiting for the calendar validator', async () => {
    const hash = new Uint8Array(32).fill(7)
    // The caller changes its buffer while the calendars are being validated.
    const validate = vi.fn(() => {
      hash.fill(9)
      return Promise.resolve()
    })
    const proof = await stamp([A, B], layer(), validate, 2, { hash })
    expect(describeProof(proof).fileDigest).toBe('07'.repeat(32))
  })
})

describe('orchestrateStamp — the injected URL validator gates the network', () => {
  it('validates each calendar once and then contacts each of them', async () => {
    const net = layer()
    const validate = allValid()
    const proof = await stamp([A, B], net, validate, 2)
    expect(validate.mock.calls).toEqual([[A], [B]])
    expect(net.contacted()).toEqual([A, B])
    expect(describeProof(proof).attestations).toEqual([`pending ${A}`, `pending ${B}`])
  })

  it('when no calendar passes validation, rejects with the first validation error and contacts nobody', async () => {
    const net = layer()
    const first = new Error('blocked calendar A')
    const validate = rejecting({ [A]: first, [B]: new Error('blocked calendar B') })
    await expect(stamp([A, B], net, validate, 1)).rejects.toBe(first)
    expect(validate).toHaveBeenCalledTimes(2)
    expect(net.contacted()).toEqual([])
  })

  it('stamps with the calendars that pass validation and never contacts the one that fails', async () => {
    const net = layer()
    const logger = recordingLogger()
    const validate = rejecting({ [B]: new ValidationError('could not be resolved') })
    const proof = await stamp([A, B, C], net, validate, 2, { logger })
    expect(validate).toHaveBeenCalledTimes(3)
    expect(net.contacted()).toEqual([A, C])
    expect(describeProof(proof).attestations).toEqual([`pending ${A}`, `pending ${C}`])
    expect(logger.lines).toContain(`warn: Skipping calendar ${B}: could not be resolved`)
  })

  it('fails before any request when the calendars left cannot meet the threshold', async () => {
    const net = layer()
    const unresolved = new ValidationError('could not be resolved')
    const error = await stamp([A, B], net, rejecting({ [B]: unresolved }), 2).catch(
      (e: unknown) => e
    )
    expect(error).toBeInstanceOf(StampError)
    expect(error).toMatchObject({
      message: 'Insufficient usable calendars (1/2 required)',
      successfulSubmissions: [],
      failedSubmissions: [{ calendar: B, error: unresolved }],
    })
    expect(net.contacted()).toEqual([])
  })
})

describe('orchestrateStamp — submissions', () => {
  it('sends every calendar the same message and hands the caller signal to the network layer', async () => {
    const net = layer()
    const signal = new AbortController().signal
    await stamp([A, B], net, allValid(), 2, { signal })
    const [first, second] = net.request.mock.calls
    expect(first![1]).toMatchObject({ url: `${A}/digest`, method: 'POST' })
    expect(second![1]).toMatchObject({ url: `${B}/digest`, method: 'POST' })
    expect(first![1].body).toHaveLength(32)
    expect(second![1].body).toEqual(first![1].body)
    expect([first![2], second![2]]).toEqual([signal, signal])
  })

  it('below the threshold, the error lists successes, network failures and calendars skipped by validation', async () => {
    const down = new NetworkError('HTTP 503', { status: 503 })
    const unresolved = new ValidationError('could not be resolved')
    const net = layer({ [B]: down })
    const error = await stamp([A, B, C], net, rejecting({ [C]: unresolved }), 2).catch(
      (e: unknown) => e
    )
    expect(error).toBeInstanceOf(StampError)
    expect(error).toMatchObject({
      message: 'Insufficient successful submissions (1/2 required)',
      successfulSubmissions: [{ calendar: A }],
      failedSubmissions: [
        { calendar: C, error: unresolved },
        { calendar: B, error: down },
      ],
    })
  })

  it('a calendar whose answer is not a timestamp counts as a failed submission', async () => {
    const net = layer()
    net.request.mockImplementationOnce(async (_calendar, _req, _signal, read) =>
      read!({ ok: true, status: 200, statusText: 'OK', data: new Uint8Array(100) })
    )
    const error = await stamp([A, B], net, allValid(), 2).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(StampError)
    expect((error as StampError).failedSubmissions.map((f) => f.calendar)).toEqual([A])
    expect((error as StampError).successfulSubmissions).toEqual([{ calendar: B }])
  })

  it('logs the start, each success and each failure', async () => {
    const logger = recordingLogger()
    const net = layer({ [B]: new NetworkError('HTTP 503') })
    await stamp([A, B], net, allValid(), 1, { logger })
    expect(logger.lines.filter((l) => !l.startsWith('debug'))).toEqual([
      `info: Starting stamp for ${HASH}`,
      `info: Submitted to ${A}`,
      `warn: Failed to submit to ${B}: HTTP 503`,
    ])
  })
})

describe('orchestrateStamp — the list is read once', () => {
  it('contacts the calendars that were validated when the caller swaps one during validation', async () => {
    const calendars = [A, B]
    const net = layer()
    // The validator stands for the DNS wait: the caller's code runs while it is pending.
    const validate = vi.fn((_url: string) => {
      calendars[0] = 'http://169.254.169.254'
      calendars.push(C)
      return Promise.resolve()
    })

    await stamp(calendars, net, validate, 2)

    expect(validate.mock.calls.map((call) => call[0])).toEqual([A, B])
    expect(net.contacted()).toEqual([A, B])
  })
})

describe('orchestrateStamp — cancellation', () => {
  const ABORTED = { name: 'AbortError', code: 'OTS_CLIENT_ABORTED' }

  it('a signal aborted beforehand validates no calendar and contacts none', async () => {
    const net = layer()
    const validate = allValid()
    await expect(
      stamp([A, B], net, validate, 1, { signal: AbortSignal.abort() })
    ).rejects.toMatchObject(ABORTED)
    expect(validate).not.toHaveBeenCalled()
    expect(net.contacted()).toEqual([])
  })

  it('an abort while the calendars are being validated contacts none of them', async () => {
    const net = layer()
    const controller = new AbortController()
    const validate = vi.fn((_url: string) => {
      controller.abort()
      return Promise.resolve()
    })
    await expect(
      stamp([A, B], net, validate, 1, { signal: controller.signal })
    ).rejects.toMatchObject(ABORTED)
    expect(net.contacted()).toEqual([])
  })
})
