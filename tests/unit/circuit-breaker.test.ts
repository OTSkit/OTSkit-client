/**
 * CircuitBreaker state machine on a controlled clock.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { CircuitBreaker, CircuitState } from '../../src/network/circuit-breaker.js'
import { CircuitBreakerError, NetworkError } from '../../src/errors.js'
import type { CircuitBreakerOptions } from '../../src/types.js'

const KEY = 'https://calendar.example.com'
const RECOVERY = 1000

const breaker = (overrides: Partial<CircuitBreakerOptions> = {}, logger = silent()) =>
  new CircuitBreaker(
    {
      enabled: true,
      failureThreshold: 3,
      recoveryTimeoutMs: RECOVERY,
      halfOpenMaxAttempts: 1,
      ...overrides,
    },
    logger
  )

function silent() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}

const boom = new Error('boom')
const fail = () => Promise.reject(boom)
const succeed = () => Promise.resolve('ok')

/** Fails `times` requests in a row; each must surface the operation's own error. */
async function failTimes(cb: CircuitBreaker, times: number, key = KEY) {
  for (let i = 0; i < times; i++) await expect(cb.execute(key, fail)).rejects.toBe(boom)
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('CircuitBreaker — closed', () => {
  it('passes the result through and reports CLOSED', async () => {
    const cb = breaker()
    await expect(cb.execute(KEY, succeed)).resolves.toBe('ok')
    expect(cb.getState(KEY)).toBe(CircuitState.CLOSED)
  })

  it('knows nothing about a key it has never seen', () => {
    expect(breaker().getState(KEY)).toBeUndefined()
  })

  it('stays CLOSED below the failure threshold and rethrows the original error', async () => {
    const cb = breaker()
    await failTimes(cb, 2)
    expect(cb.getState(KEY)).toBe(CircuitState.CLOSED)
  })

  it('a success in between resets the count of consecutive failures', async () => {
    const cb = breaker()
    await failTimes(cb, 2)
    await cb.execute(KEY, succeed)
    await failTimes(cb, 2)
    expect(cb.getState(KEY)).toBe(CircuitState.CLOSED)
    await failTimes(cb, 1)
    expect(cb.getState(KEY)).toBe(CircuitState.OPEN)
  })

  it('errors marked retryable: false (4xx) never open the circuit', async () => {
    const cb = breaker()
    const notFound = new NetworkError('HTTP 404', { retryable: false })
    for (let i = 0; i < 10; i++) {
      await expect(cb.execute(KEY, () => Promise.reject(notFound))).rejects.toBe(notFound)
    }
    expect(cb.getState(KEY)).toBe(CircuitState.CLOSED)
  })

  it('errors marked retryable: true count as failures', async () => {
    const cb = breaker({ failureThreshold: 1 })
    const unavailable = new NetworkError('HTTP 503', { retryable: true })
    await expect(cb.execute(KEY, () => Promise.reject(unavailable))).rejects.toBe(unavailable)
    expect(cb.getState(KEY)).toBe(CircuitState.OPEN)
  })
})

describe('CircuitBreaker — open', () => {
  it('opens at the threshold and logs it', async () => {
    const logger = silent()
    const cb = breaker({}, logger)
    await failTimes(cb, 3)
    expect(cb.getState(KEY)).toBe(CircuitState.OPEN)
    expect(logger.warn).toHaveBeenCalledWith(
      `Circuit breaker for ${KEY} opening after 3 consecutive failures`
    )
  })

  it('rejects with CircuitBreakerError without running the operation', async () => {
    const cb = breaker()
    await failTimes(cb, 3)
    const op = vi.fn(succeed)
    const error = await cb.execute(KEY, op).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CircuitBreakerError)
    expect((error as Error).message).toBe(`Circuit breaker open for calendar: ${KEY}`)
    expect(error).toHaveProperty('code', 'OTS_CLIENT_CIRCUIT_OPEN')
    expect(op).not.toHaveBeenCalled()
  })

  it('stays open until the recovery timeout has fully elapsed', async () => {
    const cb = breaker()
    await failTimes(cb, 3)
    vi.advanceTimersByTime(RECOVERY - 1)
    const op = vi.fn(succeed)
    await expect(cb.execute(KEY, op)).rejects.toBeInstanceOf(CircuitBreakerError)
    expect(op).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1) // exactly at the recovery timeout
    await expect(cb.execute(KEY, op)).resolves.toBe('ok')
    expect(op).toHaveBeenCalledTimes(1)
  })
})

describe('CircuitBreaker — half-open', () => {
  async function opened(logger = silent(), overrides: Partial<CircuitBreakerOptions> = {}) {
    const cb = breaker(overrides, logger)
    await failTimes(cb, 3)
    vi.advanceTimersByTime(RECOVERY)
    return cb
  }

  it('is HALF_OPEN while the probe is in flight and CLOSED once it succeeds', async () => {
    const logger = silent()
    const cb = await opened(logger)
    let finish!: (value: string) => void
    const probe = cb.execute(KEY, () => new Promise<string>((r) => (finish = r)))
    expect(cb.getState(KEY)).toBe(CircuitState.HALF_OPEN)
    expect(logger.info).toHaveBeenCalledWith(`Circuit breaker for ${KEY} entering HALF_OPEN state`)

    finish('ok')
    await expect(probe).resolves.toBe('ok')
    expect(cb.getState(KEY)).toBe(CircuitState.CLOSED)
    expect(logger.info).toHaveBeenCalledWith(
      `Circuit breaker for ${KEY} closing after successful HALF_OPEN attempt`
    )
  })

  it('a closed circuit needs the full threshold again before reopening', async () => {
    const cb = await opened()
    await cb.execute(KEY, succeed)
    await failTimes(cb, 2)
    expect(cb.getState(KEY)).toBe(CircuitState.CLOSED)
  })

  it('reopens when the probe fails, and the recovery timeout starts over', async () => {
    const logger = silent()
    const cb = await opened(logger)
    await failTimes(cb, 1)
    expect(cb.getState(KEY)).toBe(CircuitState.OPEN)
    expect(logger.warn).toHaveBeenCalledWith(
      `Circuit breaker for ${KEY} reopening after failed HALF_OPEN attempt`
    )

    vi.advanceTimersByTime(RECOVERY - 1)
    await expect(cb.execute(KEY, succeed)).rejects.toBeInstanceOf(CircuitBreakerError)
    vi.advanceTimersByTime(1)
    await expect(cb.execute(KEY, succeed)).resolves.toBe('ok')
  })

  it('rejects a second request while the single allowed probe is in flight', async () => {
    const logger = silent()
    const cb = await opened(logger)
    const probe = cb.execute(KEY, () => new Promise<string>(() => {}))
    const second = vi.fn(succeed)
    await expect(cb.execute(KEY, second)).rejects.toBeInstanceOf(CircuitBreakerError)
    expect(second).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      `Circuit breaker for ${KEY} reopening after failed HALF_OPEN attempts`
    )
    void probe
  })

  it('halfOpenMaxAttempts lets that many probes run at once and rejects the next', async () => {
    const cb = await opened(silent(), { halfOpenMaxAttempts: 3 })
    const op = vi.fn(() => new Promise<string>(() => {}))
    for (let i = 0; i < 3; i++) void cb.execute(KEY, op)
    expect(op).toHaveBeenCalledTimes(3)
    await expect(cb.execute(KEY, op)).rejects.toBeInstanceOf(CircuitBreakerError)
    expect(op).toHaveBeenCalledTimes(3)
  })

  it('built directly with halfOpenMaxAttempts 0 it still allows one probe', async () => {
    // The public options reject 0; this is the class's own fallback.
    const cb = await opened(silent(), { halfOpenMaxAttempts: 0 })
    const op = vi.fn(() => new Promise<string>(() => {}))
    void cb.execute(KEY, op)
    await expect(cb.execute(KEY, op)).rejects.toBeInstanceOf(CircuitBreakerError)
    expect(op).toHaveBeenCalledTimes(1)
  })
})

describe('CircuitBreaker — reset and disabled', () => {
  it('reset() forgets one circuit at once and leaves the others', async () => {
    const cb = breaker()
    await failTimes(cb, 3, 'a')
    await failTimes(cb, 3, 'b')
    cb.reset('a')
    expect(cb.getState('a')).toBeUndefined()
    expect(cb.getState('b')).toBe(CircuitState.OPEN)
    await expect(cb.execute('a', succeed)).resolves.toBe('ok') // no recovery wait needed
  })

  it('reset() during a probe closes the circuit for the next request', async () => {
    const cb = breaker()
    await failTimes(cb, 3)
    vi.advanceTimersByTime(RECOVERY)
    void cb.execute(KEY, () => new Promise<string>(() => {}))
    expect(cb.getState(KEY)).toBe(CircuitState.HALF_OPEN)
    cb.reset(KEY)
    expect(cb.getState(KEY)).toBeUndefined()
    await expect(cb.execute(KEY, succeed)).resolves.toBe('ok')
  })

  it('resetAll() forgets every circuit', async () => {
    const cb = breaker()
    await failTimes(cb, 3, 'a')
    await failTimes(cb, 3, 'b')
    cb.resetAll()
    expect([cb.getState('a'), cb.getState('b')]).toEqual([undefined, undefined])
  })

  it('reset() of an unknown key is a no-op', () => {
    const cb = breaker()
    cb.reset('never-seen')
    expect(cb.getState('never-seen')).toBeUndefined()
  })

  it('disabled: never opens and tracks no state', async () => {
    const cb = breaker({ enabled: false, failureThreshold: 1 })
    await failTimes(cb, 5)
    await expect(cb.execute(KEY, succeed)).resolves.toBe('ok')
    expect(cb.getState(KEY)).toBeUndefined()
  })
})
