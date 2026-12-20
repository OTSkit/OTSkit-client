/**
 * CircuitBreaker with several keys and requests in flight at the same time.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { CircuitBreaker, CircuitState } from '../../src/network/circuit-breaker.js'
import { CircuitBreakerError } from '../../src/errors.js'

const options = {
  enabled: true,
  failureThreshold: 3,
  recoveryTimeoutMs: 500,
  halfOpenMaxAttempts: 1,
}
const boom = new Error('boom')

/** An operation the test settles by hand. */
function pending() {
  let resolve!: (value: string) => void
  let reject!: (error: Error) => void
  const promise = new Promise<string>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { run: () => promise, resolve, reject }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('CircuitBreaker — keys are independent', () => {
  it('an open circuit does not affect another key', async () => {
    const cb = new CircuitBreaker(options)
    for (let i = 0; i < 3; i++) {
      await expect(cb.execute('a', () => Promise.reject(boom))).rejects.toBe(boom)
    }
    await expect(cb.execute('b', () => Promise.resolve('ok'))).resolves.toBe('ok')
    expect([cb.getState('a'), cb.getState('b')]).toEqual([CircuitState.OPEN, CircuitState.CLOSED])
  })

  it('failures are counted per key, not in total', async () => {
    const cb = new CircuitBreaker(options)
    for (const key of ['a', 'b', 'c', 'a', 'b', 'c']) {
      await expect(cb.execute(key, () => Promise.reject(boom))).rejects.toBe(boom)
    }
    // Six failures overall, two per key: below the threshold of three everywhere.
    expect(['a', 'b', 'c'].map((k) => cb.getState(k))).toEqual([
      CircuitState.CLOSED,
      CircuitState.CLOSED,
      CircuitState.CLOSED,
    ])
  })

  it('each key recovers on its own clock', async () => {
    const cb = new CircuitBreaker({ ...options, failureThreshold: 1 })
    await expect(cb.execute('a', () => Promise.reject(boom))).rejects.toBe(boom)
    vi.advanceTimersByTime(300)
    await expect(cb.execute('b', () => Promise.reject(boom))).rejects.toBe(boom)
    vi.advanceTimersByTime(200) // a: 500 ms since its failure, b: 200 ms
    await expect(cb.execute('a', () => Promise.resolve('ok'))).resolves.toBe('ok')
    await expect(cb.execute('b', () => Promise.resolve('ok'))).rejects.toBeInstanceOf(
      CircuitBreakerError
    )
  })
})

describe('CircuitBreaker — requests in flight together', () => {
  it('concurrent successes all resolve with their own value', async () => {
    const cb = new CircuitBreaker(options)
    const results = await Promise.all(
      [1, 2, 3].map((n) => cb.execute('k', () => Promise.resolve(n)))
    )
    expect(results).toEqual([1, 2, 3])
    expect(cb.getState('k')).toBe(CircuitState.CLOSED)
  })

  it('requests already in flight when the circuit opens still settle with their own outcome', async () => {
    const cb = new CircuitBreaker(options)
    const ops = [pending(), pending(), pending(), pending()]
    const calls = ops.map((op) => cb.execute('k', op.run))

    ops[0]!.reject(boom)
    ops[1]!.reject(boom)
    ops[2]!.reject(boom)
    await expect(calls[2]).rejects.toBe(boom)
    expect(cb.getState('k')).toBe(CircuitState.OPEN)

    // A new request is refused, but the fourth one was admitted before the circuit opened.
    await expect(cb.execute('k', () => Promise.resolve('new'))).rejects.toBeInstanceOf(
      CircuitBreakerError
    )
    ops[3]!.resolve('late')
    await expect(calls[3]).resolves.toBe('late')
    await expect(calls[0]).rejects.toBe(boom)
    await expect(calls[1]).rejects.toBe(boom)
  })

  it('concurrent failures open the circuit exactly at the threshold', async () => {
    const cb = new CircuitBreaker(options)
    const ops = [pending(), pending(), pending()]
    const calls = ops.map((op) => cb.execute('k', op.run))
    ops[0]!.reject(boom)
    ops[1]!.reject(boom)
    await expect(calls[1]).rejects.toBe(boom)
    expect(cb.getState('k')).toBe(CircuitState.CLOSED)
    ops[2]!.reject(boom)
    await expect(calls[2]).rejects.toBe(boom)
    expect(cb.getState('k')).toBe(CircuitState.OPEN)
    await expect(calls[0]).rejects.toBe(boom)
  })
})

describe('CircuitBreaker — thresholds', () => {
  it('threshold 1 opens on the first failure', async () => {
    const cb = new CircuitBreaker({ ...options, failureThreshold: 1 })
    await expect(cb.execute('k', () => Promise.reject(boom))).rejects.toBe(boom)
    expect(cb.getState('k')).toBe(CircuitState.OPEN)
  })

  it('a high threshold opens on that failure and not one earlier', async () => {
    const cb = new CircuitBreaker({ ...options, failureThreshold: 50 })
    for (let i = 0; i < 49; i++) {
      await expect(cb.execute('k', () => Promise.reject(boom))).rejects.toBe(boom)
    }
    expect(cb.getState('k')).toBe(CircuitState.CLOSED)
    await expect(cb.execute('k', () => Promise.reject(boom))).rejects.toBe(boom)
    expect(cb.getState('k')).toBe(CircuitState.OPEN)
  })

  it('survives repeated open → probe → closed cycles', async () => {
    const cb = new CircuitBreaker({ ...options, failureThreshold: 1 })
    for (let cycle = 0; cycle < 3; cycle++) {
      await expect(cb.execute('k', () => Promise.reject(boom))).rejects.toBe(boom)
      expect(cb.getState('k')).toBe(CircuitState.OPEN)
      vi.advanceTimersByTime(500)
      await expect(cb.execute('k', () => Promise.resolve(cycle))).resolves.toBe(cycle)
      expect(cb.getState('k')).toBe(CircuitState.CLOSED)
    }
  })
})
