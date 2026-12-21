/**
 * withRetry on a controlled clock: every delay is measured exactly, nothing sleeps for real.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { withRetry } from '../../src/network/retry.js'
import { NetworkError } from '../../src/errors.js'
import type { RetryOptions } from '../../src/types.js'

type Backoff = RetryOptions['backoff']

const options = (backoff: Partial<Backoff> = {}, maxAttempts = 5): RetryOptions => ({
  enabled: true,
  maxAttempts,
  backoff: { strategy: 'constant', initialDelayMs: 100, jitter: 'none', ...backoff },
})

const logger = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() })

/** An operation that fails `failures` times and then succeeds, recording when it was called. */
function flaky(failures: number) {
  const calledAt: number[] = []
  const errors = Array.from({ length: failures }, (_, i) => new Error(`failure ${i + 1}`))
  const fn = vi.fn(() => {
    calledAt.push(Date.now())
    const error = errors[calledAt.length - 1]
    return error ? Promise.reject(error) : Promise.resolve('ok')
  })
  /** Milliseconds waited before each retry. */
  const delays = () => calledAt.slice(1).map((t, i) => t - calledAt[i]!)
  return { fn, errors, delays }
}

/** Runs to completion on the fake clock and returns the settled outcome. */
async function settle<T>(promise: Promise<T>): Promise<{ value?: T; error?: unknown }> {
  const outcome = promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error })
  )
  await vi.runAllTimersAsync()
  return outcome
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('withRetry — attempts', () => {
  it('returns the first success without waiting', async () => {
    const op = flaky(0)
    expect(await settle(withRetry(op.fn, options()))).toEqual({ value: 'ok' })
    expect(op.fn).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('retries until the operation succeeds', async () => {
    const op = flaky(2)
    expect(await settle(withRetry(op.fn, options()))).toEqual({ value: 'ok' })
    expect(op.fn).toHaveBeenCalledTimes(3)
  })

  it('gives up after maxAttempts and rejects with the last error', async () => {
    const op = flaky(3)
    const log = logger()
    const { error } = await settle(withRetry(op.fn, options({}, 3), log))
    expect(error).toBe(op.errors[2])
    expect(op.fn).toHaveBeenCalledTimes(3)
    expect(op.delays()).toEqual([100, 100]) // no wait after the last attempt
    expect(log.warn).toHaveBeenCalledWith('All 3 attempts failed')
  })

  it('does not retry at all when retries are disabled', async () => {
    const op = flaky(1)
    const { error } = await settle(withRetry(op.fn, { ...options(), enabled: false }))
    expect(error).toBe(op.errors[0])
    expect(op.fn).toHaveBeenCalledTimes(1)
  })

  it('does not retry an error marked retryable: false', async () => {
    const clientError = new NetworkError('HTTP 404', { retryable: false })
    const fn = vi.fn(() => Promise.reject(clientError))
    const log = logger()
    const { error } = await settle(withRetry(fn, options(), log))
    expect(error).toBe(clientError)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(log.debug).toHaveBeenCalledWith(
      'Error is not retryable (4xx client error), failing immediately'
    )
  })

  it('needs no logger to stop at a non-retryable error', async () => {
    const clientError = new NetworkError('HTTP 404', { retryable: false })
    const { error } = await settle(withRetry(() => Promise.reject(clientError), options()))
    expect(error).toBe(clientError)
  })

  it('retries an error marked retryable: true like any other', async () => {
    const serverError = new NetworkError('HTTP 503', { retryable: true })
    const fn = vi.fn(() => Promise.reject(serverError))
    await settle(withRetry(fn, options({}, 2)))
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('called directly with maxAttempts 0 runs the operation once', async () => {
    // The public options reject 0; this is the internal function's own answer.
    const fn = vi.fn(() => Promise.reject(new Error('down')))
    const { error } = await settle(withRetry(fn, options({}, 0)))
    expect(error).toEqual(new Error('down'))
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('retries when what was thrown is not an object, and ends with it wrapped as text', async () => {
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the case under test
    const fn = vi.fn(() => Promise.reject(null))
    const { error } = await settle(withRetry(fn, options({}, 2)))
    expect(error).toEqual(new Error('null'))
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('logs each attempt and each wait', async () => {
    const op = flaky(1)
    const log = logger()
    await settle(withRetry(op.fn, options({}, 3), log))
    expect(log.debug.mock.calls.map((c) => c[0] as string)).toEqual([
      'Attempt 1/3',
      'Retry attempt 1 failed, waiting 100ms before next attempt',
      'Attempt 2/3',
    ])
  })
})

describe('withRetry — backoff', () => {
  it.each<[string, Partial<Backoff>, number[]]>([
    ['constant', { strategy: 'constant' }, [100, 100, 100, 100]],
    ['linear', { strategy: 'linear' }, [100, 200, 300, 400]],
    ['exponential', { strategy: 'exponential' }, [100, 200, 400, 800]],
    ['exponential capped', { strategy: 'exponential', maxDelayMs: 250 }, [100, 200, 250, 250]],
    ['linear capped', { strategy: 'linear', maxDelayMs: 300 }, [100, 200, 300, 300]],
    // 0 means "no cap" today (noted for R2).
    ['maxDelayMs 0', { strategy: 'exponential', maxDelayMs: 0 }, [100, 200, 400, 800]],
  ])('%s waits %j → %j', async (_name, backoff, expected) => {
    const op = flaky(4)
    await settle(withRetry(op.fn, options(backoff)))
    expect(op.delays()).toEqual(expected)
  })

  it.each<[Backoff['jitter'], number, number]>([
    ['none', 0.25, 100],
    ['full', 0.25, 25], // random × delay
    ['full', 0.75, 75],
    ['equal', 0.25, 62], // delay/2 + random × delay/2, floored
    ['equal', 0.75, 87],
  ])('jitter %s with random %d waits %d ms', async (jitter, random, expected) => {
    vi.spyOn(Math, 'random').mockReturnValue(random)
    const op = flaky(1)
    await settle(withRetry(op.fn, options({ jitter })))
    expect(op.delays()).toEqual([expected])
  })

  it('applies jitter after the cap', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const op = flaky(3)
    await settle(
      withRetry(op.fn, options({ strategy: 'exponential', maxDelayMs: 200, jitter: 'full' }))
    )
    expect(op.delays()).toEqual([50, 100, 100])
  })
})

describe('withRetry — cancellation', () => {
  it('an abort during the wait rejects with the abort, not the failure before it, and never retries', async () => {
    const op = flaky(1)
    const controller = new AbortController()
    const outcome = withRetry(op.fn, options(), undefined, controller.signal).then(
      () => 'resolved',
      (error: unknown) => error
    )
    await vi.advanceTimersByTimeAsync(50) // halfway through the 100 ms wait
    expect(op.fn).toHaveBeenCalledTimes(1)

    const reason = new Error('caller gave up')
    controller.abort(reason)
    expect(await outcome).toMatchObject({ code: 'OTS_CLIENT_ABORTED', cause: reason })
    expect(vi.getTimerCount()).toBe(0) // the pending wait was cancelled, not left running

    await vi.advanceTimersByTimeAsync(1000)
    expect(op.fn).toHaveBeenCalledTimes(1)
  })

  it('a signal already aborted when the attempt fails rejects without waiting', async () => {
    const controller = new AbortController()
    const failure = new Error('failed while aborting')
    const fn = vi.fn(() => {
      controller.abort()
      return Promise.reject(failure)
    })
    const outcome = withRetry(fn, options(), undefined, controller.signal).catch(
      (error: unknown) => error
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(await outcome).toMatchObject({ name: 'AbortError', code: 'OTS_CLIENT_ABORTED' })
    expect(fn).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('leaves no abort listener on the signal once the wait is over', async () => {
    const op = flaky(2)
    const controller = new AbortController()
    const added = vi.spyOn(controller.signal, 'addEventListener')
    const removed = vi.spyOn(controller.signal, 'removeEventListener')
    await settle(withRetry(op.fn, options(), undefined, controller.signal))
    expect(added).toHaveBeenCalledTimes(2)
    expect(removed.mock.calls.map((c) => [c[0], c[1]])).toEqual(
      added.mock.calls.map((c) => [c[0], c[1]])
    )
  })
})
