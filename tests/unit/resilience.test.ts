/**
 * ResilientNetworkLayer: deadlines, retries and the circuit breaker working together, on a
 * controlled clock and with fetch replaced by a double.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ResilientNetworkLayer } from '../../src/network/resilience.js'
import { CircuitState } from '../../src/network/circuit-breaker.js'
import { CircuitBreakerError, NetworkError, SizeLimitExceededError } from '../../src/errors.js'
import type { ResilienceInput } from '../../src/types.js'

const CAL = 'https://calendar.example.com'
const REQUEST = { url: `${CAL}/digest`, method: 'POST' as const }

const noRetries: ResilienceInput = { retries: { enabled: false } }
const constantRetries = (maxAttempts: number): ResilienceInput => ({
  retries: {
    maxAttempts,
    backoff: { strategy: 'constant', initialDelayMs: 100, jitter: 'none' },
  },
})

const logger = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() })

type Init = RequestInit & { signal: AbortSignal }

function stubFetch(impl: (url: string, init: Init) => Promise<Response>) {
  const double = vi.fn(impl)
  vi.stubGlobal('fetch', double)
  return double
}

const status = (code: number, statusText = '') =>
  Promise.resolve(new Response(new Uint8Array([1]), { status: code, statusText }))

/** A server that never answers: the request only ends when its signal aborts. */
const hang = (_url: string, init: Init) =>
  new Promise<Response>((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason as Error))
  })

/** Runs the fake clock to the end and returns how the request settled. */
async function settle(promise: Promise<unknown>): Promise<{ value?: unknown; error?: unknown }> {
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
  vi.unstubAllGlobals()
})

describe('ResilientNetworkLayer — HTTP status', () => {
  it('returns a 2xx response as it came', async () => {
    stubFetch(() => status(200, 'OK'))
    const { value } = await settle(new ResilientNetworkLayer().request(CAL, REQUEST))
    expect(value).toEqual({ ok: true, status: 200, statusText: 'OK', data: new Uint8Array([1]) })
  })

  it.each([399, 400, 404, 499, 501, 505])(
    '%d fails at once, is never retried and carries the status, not the words the server put next to it',
    async (code) => {
      const fetch = stubFetch(() => status(code, 'Nope user=admin logged in'))
      const { error } = await settle(
        new ResilientNetworkLayer(constantRetries(3)).request(CAL, REQUEST)
      )
      expect(error).toBeInstanceOf(NetworkError)
      expect(error).toMatchObject({
        code: 'OTS_CLIENT_HTTP_ERROR',
        message: `HTTP ${code}`,
        status: code,
        retryable: false,
      })
      expect(fetch).toHaveBeenCalledTimes(1)
    }
  )

  it.each([408, 429, 500, 502, 503, 504])(
    '%d may pass: it is retried up to maxAttempts and carries the status',
    async (code) => {
      const fetch = stubFetch(() => status(code, 'Later'))
      const { error } = await settle(
        new ResilientNetworkLayer(constantRetries(3)).request(CAL, REQUEST)
      )
      expect(error).toBeInstanceOf(NetworkError)
      expect(error).toMatchObject({
        code: 'OTS_CLIENT_HTTP_ERROR',
        message: `HTTP ${code}`,
        status: code,
        retryable: true,
      })
      expect(error).not.toHaveProperty('retryAfterMs')
      expect(fetch).toHaveBeenCalledTimes(3)
    }
  )

  it('a connection that fails is retried', async () => {
    const fetch = stubFetch(() => Promise.reject(new TypeError('fetch failed')))
    const { error } = await settle(
      new ResilientNetworkLayer(constantRetries(3)).request(CAL, REQUEST)
    )
    expect(error).toMatchObject({ code: 'OTS_CLIENT_NETWORK_ERROR' })
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('a response over the size limit is not asked for again', async () => {
    const fetch = stubFetch(() => Promise.resolve(new Response(new Uint8Array(11))))
    const { error } = await settle(
      new ResilientNetworkLayer(constantRetries(3)).request(CAL, {
        ...REQUEST,
        maxResponseBytes: 10,
      })
    )
    expect(error).toBeInstanceOf(SizeLimitExceededError)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('a logger that throws after the answer came does not send the request again', async () => {
    const fetch = stubFetch(() => status(200))
    const broken = new TypeError('logger broke')
    const log = {
      ...logger(),
      debug: (message: string) => {
        if (message.includes('succeeded')) throw broken
      },
    }
    const { error } = await settle(
      new ResilientNetworkLayer(constantRetries(3), log).request(CAL, REQUEST)
    )
    expect(error).toBe(broken)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('every attempt sends the request as it was when the call was made', async () => {
    const body = new Uint8Array([1, 2])
    const request = {
      url: `${CAL}/digest`,
      method: 'POST' as const,
      body,
      headers: { Accept: 'a' },
    }
    const sent: unknown[] = []
    stubFetch((url, init) => {
      sent.push([url, [...(init.body as Uint8Array)], init.headers])
      // What a caller might do while the call is in flight.
      request.url = 'https://elsewhere.example/'
      request.headers.Accept = 'b'
      body[0] = 9
      return status(503)
    })
    await settle(new ResilientNetworkLayer(constantRetries(2)).request(CAL, request))
    expect(sent).toEqual([
      [`${CAL}/digest`, [1, 2], { Accept: 'a' }],
      [`${CAL}/digest`, [1, 2], { Accept: 'a' }],
    ])
  })

  it('a retry that succeeds returns the response', async () => {
    const fetch = stubFetch(() => status(200))
    fetch.mockImplementationOnce(() => status(503))
    const { value } = await settle(
      new ResilientNetworkLayer(constantRetries(3)).request(CAL, REQUEST)
    )
    expect(value).toMatchObject({ status: 200 })
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})

describe('ResilientNetworkLayer — Retry-After', () => {
  /** Answers `code` with the header once, then 200; reports when each attempt started. */
  function askToWait(code: number, retryAfter: string) {
    const startedAt: number[] = []
    const start = Date.now()
    const fetch = stubFetch(() => {
      startedAt.push(Date.now() - start)
      return Promise.resolve(
        startedAt.length === 1
          ? new Response(null, { status: code, headers: { 'Retry-After': retryAfter } })
          : new Response(new Uint8Array([1]))
      )
    })
    return { fetch, startedAt }
  }

  it.each([429, 503])('waits what a %d asks before the next attempt', async (code) => {
    const { startedAt } = askToWait(code, '2')
    const { value } = await settle(
      new ResilientNetworkLayer(constantRetries(3)).request(CAL, REQUEST)
    )
    expect(value).toMatchObject({ status: 200 })
    expect(startedAt).toEqual([0, 2000])
  })

  it('a header that says nothing usable leaves the backoff', async () => {
    const { startedAt } = askToWait(503, 'soon')
    await settle(new ResilientNetworkLayer(constantRetries(3)).request(CAL, REQUEST))
    expect(startedAt).toEqual([0, 100])
  })

  it('an answer that is final carries no wait, whatever its header says', async () => {
    const fetch = stubFetch(() =>
      Promise.resolve(new Response(null, { status: 404, headers: { 'Retry-After': '5' } }))
    )
    const { error } = await settle(
      new ResilientNetworkLayer(constantRetries(3)).request(CAL, REQUEST)
    )
    expect(error).toMatchObject({ status: 404, retryable: false })
    expect(error).not.toHaveProperty('retryAfterMs')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('a wait that does not fit in requestTimeoutMs is not taken: the error comes back at once, with the wait asked', async () => {
    const { fetch } = askToWait(429, '60')
    const start = Date.now()
    const { error } = await settle(
      new ResilientNetworkLayer({ ...constantRetries(3), requestTimeoutMs: 30_000 }).request(
        CAL,
        REQUEST
      )
    )
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_HTTP_ERROR',
      status: 429,
      retryable: true,
      retryAfterMs: 60_000,
    })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(Date.now() - start).toBe(0)
  })
})

describe('ResilientNetworkLayer — reading the answer', () => {
  const breakerOn: ResilienceInput = {
    ...constantRetries(3),
    circuitBreaker: { enabled: true, failureThreshold: 1, recoveryTimeoutMs: 1000 },
  }
  const unusable = new NetworkError('not what was asked for')

  it('returns what the reader makes of the response', async () => {
    stubFetch(() => status(200))
    const { value } = await settle(
      new ResilientNetworkLayer().request(CAL, REQUEST, undefined, (r) => r.data.length)
    )
    expect(value).toBe(1)
  })

  it('an answer the reader rejects is a failure of that server, and is not asked for again', async () => {
    const fetch = stubFetch(() => status(200))
    const layer = new ResilientNetworkLayer(breakerOn)
    const { error } = await settle(
      layer.request(CAL, REQUEST, undefined, () => {
        throw unusable
      })
    )
    expect(error).toBe(unusable)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(layer.getCircuitState(CAL)).toBe(CircuitState.OPEN)
  })

  it('a probe answered with something the reader rejects does not close the circuit', async () => {
    const fetch = stubFetch(() => status(503))
    const layer = new ResilientNetworkLayer({ ...breakerOn, ...noRetries })
    await settle(layer.request(CAL, REQUEST))
    vi.advanceTimersByTime(1000)
    fetch.mockImplementation(() => status(200))
    await settle(
      layer.request(CAL, REQUEST, undefined, () => {
        throw unusable
      })
    )
    expect(layer.getCircuitState(CAL)).toBe(CircuitState.OPEN)
  })
})

describe('ResilientNetworkLayer — deadlines', () => {
  it('attemptTimeoutMs ends the attempt exactly at the deadline', async () => {
    const fetch = stubFetch(hang)
    const outcome = new ResilientNetworkLayer({ ...noRetries, attemptTimeoutMs: 100 })
      .request(CAL, REQUEST)
      .catch((e: unknown) => e)

    await vi.advanceTimersByTimeAsync(99)
    expect(fetch.mock.calls[0]![1].signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)

    const error = await outcome
    expect(error).toBeInstanceOf(NetworkError) // a server that does not answer is a network failure
    expect(error).toMatchObject({
      name: 'TimeoutError',
      code: 'OTS_CLIENT_TIMEOUT',
      message: 'No answer within 100 ms (attemptTimeoutMs)',
    })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('each attempt gets its own attemptTimeoutMs, and a timeout is retried', async () => {
    const startedAt: number[] = []
    const fetch = stubFetch((url, init) => {
      startedAt.push(Date.now())
      return hang(url, init)
    })
    const start = Date.now()
    await settle(
      new ResilientNetworkLayer({ ...constantRetries(3), attemptTimeoutMs: 100 }).request(
        CAL,
        REQUEST
      )
    )
    expect(fetch).toHaveBeenCalledTimes(3)
    // 100 ms of attempt + 100 ms of backoff between starts.
    expect(startedAt.map((t) => t - start)).toEqual([0, 200, 400])
  })

  it('requestTimeoutMs cuts the whole request short, retries included', async () => {
    const fetch = stubFetch(hang)
    const start = Date.now()
    const { error } = await settle(
      new ResilientNetworkLayer({
        ...constantRetries(10),
        attemptTimeoutMs: 100,
        requestTimeoutMs: 250,
      }).request(CAL, REQUEST)
    )
    // Attempts start at 0 and 200; the second is cut at 250 by the total deadline.
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(Date.now() - start).toBe(250)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_TIMEOUT',
      message: 'No answer within 250 ms (requestTimeoutMs)',
    })
  })

  it('requestTimeoutMs running out between two attempts is the timeout, not the failure before it', async () => {
    const fetch = stubFetch(() => status(503))
    const { error } = await settle(
      new ResilientNetworkLayer({ ...constantRetries(10), requestTimeoutMs: 150 }).request(
        CAL,
        REQUEST
      )
    )
    // Attempts at 0 and 100; the limit falls inside the second wait.
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_TIMEOUT',
      message: 'No answer within 150 ms (requestTimeoutMs)',
    })
  })

  it('an answer whose body stops arriving is cut by attemptTimeoutMs too', async () => {
    stubFetch((_url, init) => {
      const body = new ReadableStream<Uint8Array>({
        start(stream) {
          stream.enqueue(new Uint8Array([1]))
          init.signal.addEventListener('abort', () => stream.error(init.signal.reason))
        },
      })
      return Promise.resolve(new Response(body, { status: 200 }))
    })
    const { error } = await settle(
      new ResilientNetworkLayer({ ...noRetries, attemptTimeoutMs: 100 }).request(CAL, REQUEST)
    )
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_TIMEOUT',
      message: 'No answer within 100 ms (attemptTimeoutMs)',
    })
  })

  it('a response inside the deadline leaves no timer behind and releases the attempt signal', async () => {
    const fetch = stubFetch(() => status(200))
    await settle(new ResilientNetworkLayer({ attemptTimeoutMs: 100 }).request(CAL, REQUEST))
    expect(vi.getTimerCount()).toBe(0)
    expect(fetch.mock.calls[0]![1].signal.reason).toEqual(new Error('Attempt complete'))
  })
})

describe('ResilientNetworkLayer — transport', () => {
  it('sends every attempt through the transport it was given, and fetch is left alone', async () => {
    const fetch = stubFetch(() => Promise.resolve(new Response('unused')))
    const sent: string[] = []
    const transport = vi.fn((request: { url: string }) => {
      sent.push(request.url)
      return Promise.resolve(
        sent.length === 1
          ? { ok: false, status: 503, statusText: 'Busy', data: new Uint8Array(0) }
          : { ok: true, status: 200, statusText: 'OK', data: new Uint8Array([1]) }
      )
    })
    const outcome = new ResilientNetworkLayer(
      constantRetries(2),
      undefined,
      undefined,
      transport
    ).request(CAL, REQUEST)
    await vi.runAllTimersAsync()
    expect((await outcome).data).toEqual(new Uint8Array([1]))
    expect(sent).toEqual([REQUEST.url, REQUEST.url])
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('ResilientNetworkLayer — caller signal', () => {
  it('aborting the caller signal aborts the attempt in flight with the caller reason', async () => {
    const fetch = stubFetch(hang)
    const controller = new AbortController()
    const outcome = new ResilientNetworkLayer(constantRetries(3))
      .request(CAL, REQUEST, controller.signal)
      .catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(10)

    controller.abort()
    const error = await outcome
    expect(fetch.mock.calls[0]![1].signal.reason).toBe(controller.signal.reason)
    expect(error).not.toBeInstanceOf(NetworkError) // the caller's doing, not the server's
    expect(error).toMatchObject({
      name: 'AbortError',
      code: 'OTS_CLIENT_ABORTED',
      cause: controller.signal.reason as unknown,
    })
    expect(fetch).toHaveBeenCalledTimes(1) // an aborted request is not retried
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a caller signal aborted beforehand reaches fetch already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const fetch = stubFetch((_url, init) => Promise.reject(init.signal.reason as Error))
    const { error } = await settle(
      new ResilientNetworkLayer().request(CAL, REQUEST, controller.signal)
    )
    expect(fetch.mock.calls[0]![1].signal.aborted).toBe(true)
    expect(error).toMatchObject({ code: 'OTS_CLIENT_ABORTED' })
  })
})

describe('ResilientNetworkLayer — response size', () => {
  const sized = (bytes: number) => () => Promise.resolve(new Response(new Uint8Array(bytes)))

  it('reads up to 100 000 bytes by default', async () => {
    stubFetch(sized(100_000))
    const { value } = await settle(new ResilientNetworkLayer(noRetries).request(CAL, REQUEST))
    expect((value as { data: Uint8Array }).data).toHaveLength(100_000)

    stubFetch(sized(100_001))
    const { error } = await settle(new ResilientNetworkLayer(noRetries).request(CAL, REQUEST))
    expect(error).toBeInstanceOf(SizeLimitExceededError)
    expect(error).toMatchObject({ maxBytes: 100_000, actualBytes: 100_001 })
  })

  it('maxResponseBytes replaces the default limit', async () => {
    stubFetch(sized(51))
    const { error } = await settle(
      new ResilientNetworkLayer({ ...noRetries, maxResponseBytes: 50 }).request(CAL, REQUEST)
    )
    expect(error).toMatchObject({ maxBytes: 50, actualBytes: 51 })
  })
})

describe('ResilientNetworkLayer — a limit for one request', () => {
  const sized = (bytes: number) => () => Promise.resolve(new Response(new Uint8Array(bytes)))

  it('a request can lower the limit of the layer', async () => {
    stubFetch(sized(11))
    const { error } = await settle(
      new ResilientNetworkLayer(noRetries).request(CAL, { ...REQUEST, maxResponseBytes: 10 })
    )
    expect(error).toBeInstanceOf(SizeLimitExceededError)
    expect(error).toMatchObject({ maxBytes: 10, actualBytes: 11, status: 200 })
  })

  it('a request cannot raise the limit the layer was configured with', async () => {
    stubFetch(sized(51))
    const { error } = await settle(
      new ResilientNetworkLayer({ ...noRetries, maxResponseBytes: 50 }).request(CAL, {
        ...REQUEST,
        maxResponseBytes: 10_000,
      })
    )
    expect(error).toMatchObject({ maxBytes: 50, actualBytes: 51 })
  })
})

describe('ResilientNetworkLayer — User-Agent', () => {
  const sentHeaders = (fetch: ReturnType<typeof stubFetch>) =>
    fetch.mock.calls.map(([, init]) => init.headers)

  it('a layer given a product name sends it in every request, next to the request headers', async () => {
    const fetch = stubFetch(() => status(200))
    const layer = new ResilientNetworkLayer(noRetries, undefined, 'otskit-client')
    await settle(layer.request(CAL, { ...REQUEST, headers: { Accept: 'x/y' } }))
    await settle(layer.request(CAL, REQUEST))
    expect(sentHeaders(fetch)).toEqual([
      { Accept: 'x/y', 'User-Agent': 'otskit-client' },
      { 'User-Agent': 'otskit-client' },
    ])
  })

  it('a layer given none sends none: in a browser the header would need a preflight', async () => {
    const fetch = stubFetch(() => status(200))
    await settle(new ResilientNetworkLayer(noRetries).request(CAL, REQUEST))
    expect(sentHeaders(fetch)).toEqual([{}])
  })
})

describe('ResilientNetworkLayer — circuit breaker', () => {
  const opensAfterOne: ResilienceInput = {
    ...noRetries,
    circuitBreaker: { enabled: true, failureThreshold: 1 },
  }

  it('is off unless asked for: every request reaches fetch and no state is kept', async () => {
    const fetch = stubFetch(() => status(503))
    const layer = new ResilientNetworkLayer(noRetries)
    for (let i = 0; i < 10; i++) await settle(layer.request(CAL, REQUEST))
    expect(fetch).toHaveBeenCalledTimes(10)
    expect(layer.getCircuitState(CAL)).toBeUndefined()
  })

  it('requests the caller aborts never open the circuit', async () => {
    stubFetch(hang)
    const layer = new ResilientNetworkLayer(opensAfterOne)
    for (let i = 0; i < 5; i++) {
      const controller = new AbortController()
      const outcome = settle(layer.request(CAL, REQUEST, controller.signal))
      controller.abort()
      expect((await outcome).error).toMatchObject({ code: 'OTS_CLIENT_ABORTED' })
    }
    expect(layer.getCircuitState(CAL)).toBe(CircuitState.CLOSED)
  })

  it('a server that does not answer in time counts as a failure', async () => {
    stubFetch(hang)
    const layer = new ResilientNetworkLayer({ ...opensAfterOne, attemptTimeoutMs: 100 })
    await settle(layer.request(CAL, REQUEST))
    expect(layer.getCircuitState(CAL)).toBe(CircuitState.OPEN)
  })

  it('a request that exhausts its retries counts as one failure, not one per attempt', async () => {
    stubFetch(() => status(503))
    const layer = new ResilientNetworkLayer({
      ...constantRetries(3),
      circuitBreaker: { enabled: true, failureThreshold: 2 },
    })
    await settle(layer.request(CAL, REQUEST))
    expect(layer.getCircuitState(CAL)).toBe(CircuitState.CLOSED)
    await settle(layer.request(CAL, REQUEST))
    expect(layer.getCircuitState(CAL)).toBe(CircuitState.OPEN)
  })

  it('an open circuit rejects without calling fetch', async () => {
    const fetch = stubFetch(() => status(503))
    const layer = new ResilientNetworkLayer(opensAfterOne)
    await settle(layer.request(CAL, REQUEST))
    const { error } = await settle(layer.request(CAL, REQUEST))
    expect(error).toBeInstanceOf(CircuitBreakerError)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('4xx responses never open the circuit', async () => {
    stubFetch(() => status(404))
    const layer = new ResilientNetworkLayer(opensAfterOne)
    await settle(layer.request(CAL, REQUEST))
    await settle(layer.request(CAL, REQUEST))
    expect(layer.getCircuitState(CAL)).toBe(CircuitState.CLOSED)
  })

  it('circuits are kept per calendar key', async () => {
    stubFetch(() => status(503))
    const layer = new ResilientNetworkLayer(opensAfterOne)
    await settle(layer.request(CAL, REQUEST))
    expect(layer.getCircuitState(CAL)).toBe(CircuitState.OPEN)
    expect(layer.getCircuitState('https://other.example.com')).toBeUndefined()
  })

  it('resetCircuit closes one calendar; resetAllCircuits closes all', async () => {
    const fetch = stubFetch(() => status(503))
    const layer = new ResilientNetworkLayer(opensAfterOne)
    const other = 'https://other.example.com'
    await settle(layer.request(CAL, REQUEST))
    await settle(layer.request(other, REQUEST))

    layer.resetCircuit(CAL)
    expect([layer.getCircuitState(CAL), layer.getCircuitState(other)]).toEqual([
      undefined,
      CircuitState.OPEN,
    ])
    await settle(layer.request(CAL, REQUEST)) // reaches fetch again instead of being refused
    expect(fetch).toHaveBeenCalledTimes(3)

    layer.resetAllCircuits()
    expect([layer.getCircuitState(CAL), layer.getCircuitState(other)]).toEqual([
      undefined,
      undefined,
    ])
  })

  it('through() sends by another transport and keeps the same circuits', async () => {
    const fetch = stubFetch(() => status(503))
    const layer = new ResilientNetworkLayer(opensAfterOne)
    const down = vi.fn(() =>
      Promise.resolve({ ok: false, status: 503, statusText: 'Busy', data: new Uint8Array(0) })
    )
    const other = layer.through(down)

    await settle(other.request(CAL, REQUEST))
    expect(down).toHaveBeenCalledTimes(1)
    expect(fetch).not.toHaveBeenCalled()
    // One set of circuits: what one learns the other knows, and one reset clears it.
    expect(layer.getCircuitState(CAL)).toBe(CircuitState.OPEN)
    layer.resetAllCircuits()
    expect(other.getCircuitState(CAL)).toBeUndefined()

    await settle(layer.request(CAL, REQUEST))
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(down).toHaveBeenCalledTimes(1)
  })

  it('with the breaker disabled every request reaches fetch', async () => {
    const fetch = stubFetch(() => status(503))
    const layer = new ResilientNetworkLayer({ ...noRetries, circuitBreaker: { enabled: false } })
    for (let i = 0; i < 10; i++) await settle(layer.request(CAL, REQUEST))
    expect(fetch).toHaveBeenCalledTimes(10)
  })
})

describe('ResilientNetworkLayer — logging', () => {
  const answerAfter = (ms: number, code: number) => () =>
    new Promise<Response>((resolve) =>
      setTimeout(() => resolve(new Response(null, { status: code })), ms)
    )

  it('logs the elapsed time of a success at debug', async () => {
    stubFetch(answerAfter(40, 200))
    const log = logger()
    await settle(new ResilientNetworkLayer(noRetries, log).request(CAL, REQUEST))
    expect(log.debug).toHaveBeenCalledWith(`Request to ${CAL} succeeded in 40ms`)
    expect(log.error).not.toHaveBeenCalled()
  })

  it("logs the elapsed time and the code of a failure at debug: whether it matters is the caller's to say", async () => {
    stubFetch(answerAfter(40, 503))
    const log = logger()
    await settle(new ResilientNetworkLayer(noRetries, log).request(CAL, REQUEST))
    expect(log.debug).not.toHaveBeenCalledWith(expect.stringContaining('succeeded'))
    expect(log.debug).toHaveBeenCalledWith(
      `Request to ${CAL} failed after 40ms (OTS_CLIENT_HTTP_ERROR)`
    )
    expect(log.warn).not.toHaveBeenCalled()
    expect(log.error).not.toHaveBeenCalled()
  })
})
