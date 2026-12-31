/**
 * CircuitBreaker state machine on a controlled clock.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { CircuitBreaker, CircuitState } from '../../src/network/circuit-breaker.js'
import { AbortError, CircuitBreakerError, NetworkError } from '../../src/errors.js'
import type { CircuitBreakerOptions } from '../../src/types.js'

const KEY = 'https://calendar.example.com'
const RECOVERY = 1000

const breaker = (overrides: Partial<CircuitBreakerOptions> = {}, logger = silent()) =>
  new CircuitBreaker(
    {
      enabled: true,
      failureThreshold: 3,
      recoveryTimeoutMs: RECOVERY,
      ...overrides,
    },
    logger
  )

function silent() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}

const boom = new NetworkError('boom')
const notFound = new NetworkError('HTTP 404', { status: 404, retryable: false })
const answer404 = () => Promise.reject(notFound)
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

  it('a 4xx answer never opens the circuit: the server is there', async () => {
    const cb = breaker()
    for (let i = 0; i < 10; i++) await expect(cb.execute(KEY, answer404)).rejects.toBe(notFound)
    expect(cb.getState(KEY)).toBe(CircuitState.CLOSED)
  })

  it('a 4xx answer in between resets the count of consecutive failures, like a success', async () => {
    const cb = breaker()
    await failTimes(cb, 2)
    await expect(cb.execute(KEY, answer404)).rejects.toBe(notFound)
    await failTimes(cb, 2)
    expect(cb.getState(KEY)).toBe(CircuitState.CLOSED)
  })

  it.each<[string, unknown]>([
    ["the caller's abort", new AbortError('gave up')],
    ['an error that is not of this SDK', new TypeError('logger broke')],
    [
      'a runtime that cannot check the address',
      new NetworkError('nothing was sent', {
        code: 'OTS_CLIENT_ADDRESS_CHECK_UNAVAILABLE',
        retryable: false,
      }),
    ],
  ])(
    '%s says nothing about the server: it neither opens the circuit nor resets the count',
    async (_n, error) => {
      const cb = breaker()
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- an error in every case here
      const neutral = () => Promise.reject(error)
      for (let i = 0; i < 10; i++) await expect(cb.execute(KEY, neutral)).rejects.toBe(error)
      expect(cb.getState(KEY)).toBe(CircuitState.CLOSED)

      await failTimes(cb, 2)
      await expect(cb.execute(KEY, neutral)).rejects.toBe(error)
      await failTimes(cb, 1)
      expect(cb.getState(KEY)).toBe(CircuitState.OPEN)
    }
  )

  it.each<[string, NetworkError]>([
    ['a 5xx answer', new NetworkError('HTTP 501', { status: 501, retryable: false })],
    [
      'a 429 that outlasted the retries',
      new NetworkError('HTTP 429', { status: 429, retryable: true }),
    ],
    [
      'an answer that is not what was asked for',
      new NetworkError('not a timestamp', { retryable: false }),
    ],
  ])('%s counts as a failure', async (_n, error) => {
    const cb = breaker({ failureThreshold: 1 })
    await expect(cb.execute(KEY, () => Promise.reject(error))).rejects.toBe(error)
    expect(cb.getState(KEY)).toBe(CircuitState.OPEN)
  })

  // The edges of "the server answered": 400 to 499, and nothing next to them.
  it.each<[number, CircuitState]>([
    [399, CircuitState.OPEN],
    [400, CircuitState.CLOSED],
    [499, CircuitState.CLOSED],
    [500, CircuitState.OPEN],
  ])('a final %i leaves the circuit %s', async (status, state) => {
    const cb = breaker({ failureThreshold: 1 })
    const error = new NetworkError(`HTTP ${status}`, { status, retryable: false })
    await expect(cb.execute(KEY, () => Promise.reject(error))).rejects.toBe(error)
    expect(cb.getState(KEY)).toBe(state)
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

describe('CircuitBreaker — the wall clock is set while the circuit is open', () => {
  it('set back two seconds: the recovery wait is still the one configured', async () => {
    const cb = breaker({ recoveryTimeoutMs: 200 })
    await failTimes(cb, 3)
    vi.setSystemTime(Date.now() - 2000)
    await vi.advanceTimersByTimeAsync(200)
    await expect(cb.execute(KEY, succeed)).resolves.toBe('ok')
    expect(cb.getState(KEY)).toBe(CircuitState.CLOSED)
  })

  it('set forward two seconds: the recovery wait is not skipped', async () => {
    const cb = breaker({ recoveryTimeoutMs: 200 })
    await failTimes(cb, 3)
    vi.setSystemTime(Date.now() + 2000)
    await expect(cb.execute(KEY, succeed)).rejects.toBeInstanceOf(CircuitBreakerError)
    await vi.advanceTimersByTimeAsync(199)
    await expect(cb.execute(KEY, succeed)).rejects.toBeInstanceOf(CircuitBreakerError)
    await vi.advanceTimersByTimeAsync(1)
    await expect(cb.execute(KEY, succeed)).resolves.toBe('ok')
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

  it('a second request during the probe is rejected and changes nothing: the probe still closes the circuit', async () => {
    const cb = await opened()
    let finish!: (value: string) => void
    const probe = cb.execute(KEY, () => new Promise<string>((r) => (finish = r)))
    const second = vi.fn(succeed)
    await expect(cb.execute(KEY, second)).rejects.toBeInstanceOf(CircuitBreakerError)
    expect(second).not.toHaveBeenCalled()
    expect(cb.getState(KEY)).toBe(CircuitState.HALF_OPEN)

    finish('ok')
    await probe
    expect(cb.getState(KEY)).toBe(CircuitState.CLOSED)
  })

  it('a probe answered with a 4xx closes the circuit', async () => {
    const cb = await opened()
    await expect(cb.execute(KEY, answer404)).rejects.toBe(notFound)
    expect(cb.getState(KEY)).toBe(CircuitState.CLOSED)
  })

  it('a probe the caller aborts decides nothing: the next request is the probe', async () => {
    const cb = await opened()
    const aborted = new AbortError('gave up')
    await expect(cb.execute(KEY, () => Promise.reject(aborted))).rejects.toBe(aborted)
    expect(cb.getState(KEY)).toBe(CircuitState.HALF_OPEN)
    await expect(cb.execute(KEY, succeed)).resolves.toBe('ok')
    expect(cb.getState(KEY)).toBe(CircuitState.CLOSED)
  })
})

describe('CircuitBreaker — a request admitted before the circuit opened', () => {
  /** One request in flight, then three failures open the circuit. */
  async function openedWithOneInFlight() {
    const cb = breaker()
    let settle!: { resolve: (v: string) => void; reject: (e: unknown) => void }
    const old = cb.execute(
      KEY,
      () => new Promise<string>((resolve, reject) => (settle = { resolve, reject }))
    )
    await failTimes(cb, 3)
    return { cb, old, settle }
  }

  it('failing while the circuit is open does not start the recovery wait over', async () => {
    const { cb, old, settle } = await openedWithOneInFlight()
    vi.advanceTimersByTime(RECOVERY - 1)
    settle.reject(boom)
    await expect(old).rejects.toBe(boom)
    vi.advanceTimersByTime(1)
    await expect(cb.execute(KEY, succeed)).resolves.toBe('ok')
  })

  it.each(['succeeds', 'fails'])('%s during a later probe without deciding it', async (how) => {
    const { cb, old, settle } = await openedWithOneInFlight()
    vi.advanceTimersByTime(RECOVERY)
    let finish!: (value: string) => void
    const probe = cb.execute(KEY, () => new Promise<string>((r) => (finish = r)))

    if (how === 'succeeds') settle.resolve('late')
    else settle.reject(boom)
    await old.catch(() => {})
    expect(cb.getState(KEY)).toBe(CircuitState.HALF_OPEN)
    await expect(cb.execute(KEY, succeed)).rejects.toBeInstanceOf(CircuitBreakerError)

    finish('ok')
    await probe
    expect(cb.getState(KEY)).toBe(CircuitState.CLOSED)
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

describe('CircuitBreaker — which server a key names, and how many are remembered', () => {
  it.each([`${KEY}/`, `${KEY}//`, 'HTTPS://Calendar.Example.COM', `${KEY}:443`])(
    '%s is the circuit of the same server',
    async (alias) => {
      const cb = breaker()
      await failTimes(cb, 2)
      await failTimes(cb, 1, alias)
      expect(cb.getState(KEY)).toBe(CircuitState.OPEN)
      expect(cb.getState(alias)).toBe(CircuitState.OPEN)
      cb.reset(alias)
      expect(cb.getState(KEY)).toBeUndefined()
    }
  )

  it.each([`${KEY}/ots?x=1`, `${KEY}/ots#f`, 'https://user:secret@calendar.example.com/ots'])(
    'a key with a query, a fragment or credentials is not the circuit of the base without them: %s',
    async (key) => {
      const cb = breaker()
      await failTimes(cb, 3, `${KEY}/ots`)
      expect(cb.getState(key)).toBeUndefined()
      cb.reset(key)
      expect(cb.getState(`${KEY}/ots`)).toBe(CircuitState.OPEN)
    }
  )

  it('a base written with dot segments is the circuit of the base the client asks under', async () => {
    const cb = breaker()
    await failTimes(cb, 3, `${KEY}/ots`)
    expect(cb.getState(`${KEY}/ots//.`)).toBe(CircuitState.OPEN)
    expect(cb.getState(`${KEY}/ots/x/..`)).toBe(CircuitState.OPEN)
  })

  it(
    'a path of 200 000 slashes before its last segment is read at once',
    { timeout: 1000 },
    async () => {
      const cb = breaker()
      const long = `${KEY}/${'/'.repeat(200_000)}x`
      await failTimes(cb, 3, long)
      expect(cb.getState(`${long}/`)).toBe(CircuitState.OPEN)
    }
  )

  it('another path on the same host is another server', async () => {
    const cb = breaker()
    await failTimes(cb, 3, `${KEY}/a`)
    expect(cb.getState(`${KEY}/b`)).toBeUndefined()
  })

  it('a key that is not a URL names itself', async () => {
    const cb = breaker()
    await failTimes(cb, 3, 'not a url')
    expect(cb.getState('not a url')).toBe(CircuitState.OPEN)
  })

  it('remembers 256 servers: the next one takes the place of the first of them when none was used again', async () => {
    const cb = breaker()
    const server = (i: number) => `https://s${i}.example.com`
    for (let i = 0; i < 256; i++) await failTimes(cb, 3, server(i))
    expect(cb.getState(server(0))).toBe(CircuitState.OPEN)
    await failTimes(cb, 1, server(256))
    expect(cb.getState(server(0))).toBeUndefined()
    expect(cb.getState(server(1))).toBe(CircuitState.OPEN)
    expect(cb.getState(server(256))).toBe(CircuitState.CLOSED)
  })

  it('the server used longest ago makes room, not the one seen first', async () => {
    const cb = breaker()
    const server = (i: number) => `https://s${i}.example.com`
    for (let i = 0; i < 256; i++) await failTimes(cb, 3, server(i))
    // A request the open circuit refuses is still a use of that server.
    await expect(cb.execute(server(0), succeed)).rejects.toBeInstanceOf(CircuitBreakerError)
    await failTimes(cb, 1, server(256))
    expect(cb.getState(server(0))).toBe(CircuitState.OPEN)
    expect(cb.getState(server(1))).toBeUndefined()
    expect(cb.getState(server(2))).toBe(CircuitState.OPEN)
  })
})
