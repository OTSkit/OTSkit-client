/**
 * The fetch adapter: deadlines on a controlled clock, bounded bodies and error translation.
 * fetch is replaced by a double, so nothing here touches the network.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import {
  executeRequest,
  createTimeoutController,
  parseRetryAfter,
} from '../../src/adapters/fetch-adapter.js'
import { NetworkError, SizeLimitExceededError, TimeoutError } from '../../src/errors.js'

const URL = 'https://calendar.example.com/digest'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Replaces fetch and returns the double, typed for reading back what it was called with. */
function stubFetch(impl: (url: string, init: RequestInit) => Promise<Response>) {
  const double = vi.fn(impl)
  vi.stubGlobal('fetch', double)
  return double
}

const chunked = (...chunks: number[]) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const size of chunks) controller.enqueue(new Uint8Array(size).fill(7))
        controller.close()
      },
    })
  )

describe('createTimeoutController', () => {
  it.each([
    ['attemptTimeoutMs', true],
    ['requestTimeoutMs', undefined],
  ] as const)('the TimeoutError of %s has retryable %s', (option, retryable) => {
    vi.useFakeTimers()
    const { signal } = createTimeoutController(10, option)
    vi.advanceTimersByTime(10)
    expect((signal.reason as TimeoutError).retryable).toBe(retryable)
  })

  it('aborts exactly when the limit is reached, with a TimeoutError that names the option', () => {
    vi.useFakeTimers()
    const controller = createTimeoutController(100, 'attemptTimeoutMs')
    vi.advanceTimersByTime(99)
    expect(controller.signal.aborted).toBe(false)
    vi.advanceTimersByTime(1)
    expect(controller.signal.aborted).toBe(true)
    const reason: unknown = controller.signal.reason
    expect(reason).toBeInstanceOf(TimeoutError)
    expect(reason).toMatchObject({
      name: 'TimeoutError',
      code: 'OTS_CLIENT_TIMEOUT',
      message: 'No answer within 100 ms (attemptTimeoutMs)',
    })
  })

  it('aborts with the parent reason as soon as the parent aborts', () => {
    vi.useFakeTimers()
    const parent = new AbortController()
    const controller = createTimeoutController(100, 'attemptTimeoutMs', parent.signal)
    const reason = new Error('caller gave up')
    parent.abort(reason)
    expect(controller.signal.aborted).toBe(true)
    expect(controller.signal.reason).toBe(reason)
    expect(vi.getTimerCount()).toBe(0) // the deadline timer does not outlive the abort
  })

  it('is born aborted, with no timer, when the parent is already aborted', () => {
    vi.useFakeTimers()
    const parent = new AbortController()
    const reason = new Error('too late')
    parent.abort(reason)
    const listening = vi.spyOn(parent.signal, 'addEventListener')
    const controller = createTimeoutController(100, 'attemptTimeoutMs', parent.signal)
    expect(controller.signal.reason).toBe(reason)
    expect(vi.getTimerCount()).toBe(0)
    expect(listening).not.toHaveBeenCalled()
  })

  it('releases its timer and its parent listener when the owner aborts it', () => {
    vi.useFakeTimers()
    const parent = new AbortController()
    const added = vi.spyOn(parent.signal, 'addEventListener')
    const removed = vi.spyOn(parent.signal, 'removeEventListener')
    const controller = createTimeoutController(100, 'attemptTimeoutMs', parent.signal)
    expect(vi.getTimerCount()).toBe(1)

    const done = new Error('Request complete')
    controller.abort(done)
    expect(vi.getTimerCount()).toBe(0)
    expect(removed).toHaveBeenCalledWith('abort', added.mock.calls[0]![1])

    parent.abort(new Error('later'))
    expect(controller.signal.reason).toBe(done) // a late parent abort changes nothing
  })

  it('releases its parent listener when the deadline fires', () => {
    vi.useFakeTimers()
    const parent = new AbortController()
    const added = vi.spyOn(parent.signal, 'addEventListener')
    const removed = vi.spyOn(parent.signal, 'removeEventListener')
    createTimeoutController(100, 'attemptTimeoutMs', parent.signal)
    vi.advanceTimersByTime(100)
    expect(removed).toHaveBeenCalledWith('abort', added.mock.calls[0]![1])
  })

  it('works without a parent', () => {
    vi.useFakeTimers()
    const controller = createTimeoutController(100, 'attemptTimeoutMs')
    controller.abort(new Error('done'))
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('executeRequest — what is sent', () => {
  it('sends method, body, signal and the caller headers, and does not follow redirects', async () => {
    const fetch = stubFetch(() => Promise.resolve(chunked(3)))
    const signal = new AbortController().signal
    const body = new Uint8Array([1, 2, 3])
    await executeRequest({ url: URL, method: 'POST', body, signal, headers: { Accept: 'x/y' } }, 10)
    expect(fetch).toHaveBeenCalledExactlyOnceWith(URL, {
      method: 'POST',
      headers: { Accept: 'x/y' },
      body,
      signal,
      redirect: 'manual',
    })
  })

  it('adds no Content-Type of its own: a request without content does not describe one', async () => {
    const fetch = stubFetch(() => Promise.resolve(chunked(1)))
    await executeRequest({ url: URL, method: 'GET' }, 10)
    expect(fetch.mock.calls[0]![1]).toStrictEqual({
      method: 'GET',
      headers: {},
      redirect: 'manual',
    })
  })

  it('returns status, statusText and the body bytes of a success', async () => {
    stubFetch(() =>
      Promise.resolve(new Response(new Uint8Array([9, 8]), { status: 200, statusText: 'OK' }))
    )
    const response = await executeRequest({ url: URL, method: 'GET' }, 10)
    expect(response).toEqual({
      ok: true,
      status: 200,
      statusText: 'OK',
      data: new Uint8Array([9, 8]),
    })
  })
})

describe('executeRequest — the status decides before the body', () => {
  it.each([404, 500])(
    'a %i is returned with no bytes and its body, however large, is discarded unread',
    async (status) => {
      const answer = new Response(new Uint8Array(50), {
        status,
        statusText: 'Nope',
        headers: { 'content-length': '50' },
      })
      const read = vi.spyOn(answer.body!, 'getReader')
      const cancel = vi.spyOn(answer.body!, 'cancel')
      stubFetch(() => Promise.resolve(answer))
      const response = await executeRequest({ url: URL, method: 'GET' }, 10)
      expect(response).toEqual({ ok: false, status, statusText: 'Nope', data: new Uint8Array(0) })
      expect(read).not.toHaveBeenCalled()
      expect(cancel).toHaveBeenCalledTimes(1)
    }
  )

  it.each([301, 302, 303, 307, 308])(
    'a %i is refused with its own code, names the two servers and nothing else the answer says, and is not retryable',
    async (status) => {
      stubFetch(() =>
        Promise.resolve(
          new Response(null, {
            status,
            headers: { location: 'https://user:secret@other.example.com/moved?token=abc#x' },
          })
        )
      )
      const error = await executeRequest({ url: URL, method: 'POST' }, 10).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(NetworkError)
      expect(error).toMatchObject({
        code: 'OTS_CLIENT_REDIRECT_REFUSED',
        status,
        retryable: false,
        message: `${new globalThis.URL(URL).origin} redirects to https://other.example.com; redirects are not followed`,
      })
    }
  )

  it('a redirect without a usable Location is refused all the same', async () => {
    stubFetch(() => Promise.resolve(new Response(null, { status: 302 })))
    const error = await executeRequest({ url: URL, method: 'GET' }, 10).catch((e: unknown) => e)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_REDIRECT_REFUSED',
      status: 302,
      message: `${new globalThis.URL(URL).origin} redirects elsewhere; redirects are not followed`,
    })
  })

  it('the opaque redirect a browser hands over is refused too, without a status', async () => {
    const opaque = Object.defineProperties(new Response(null), {
      type: { value: 'opaqueredirect' },
      status: { value: 0 },
    })
    stubFetch(() => Promise.resolve(opaque))
    const error = await executeRequest({ url: URL, method: 'GET' }, 10).catch((e: unknown) => e)
    expect(error).toMatchObject({ code: 'OTS_CLIENT_REDIRECT_REFUSED', retryable: false })
    expect(error).not.toHaveProperty('status')
  })

  it('a 304 is not a redirect: it is returned as any other status', async () => {
    stubFetch(() => Promise.resolve(new Response(null, { status: 304 })))
    const response = await executeRequest({ url: URL, method: 'GET' }, 10)
    expect(response).toMatchObject({ ok: false, status: 304 })
  })
})

describe('executeRequest — Retry-After', () => {
  const NOW = Date.UTC(2026, 11, 21, 12, 0, 0)
  const answered = async (status: number, retryAfter?: string) => {
    vi.useFakeTimers({ now: NOW })
    stubFetch(() =>
      Promise.resolve(
        new Response(null, {
          status,
          ...(retryAfter === undefined ? {} : { headers: { 'Retry-After': retryAfter } }),
        })
      )
    )
    return executeRequest({ url: URL, method: 'GET' }, 10)
  }

  it.each<[string, string, number]>([
    ['seconds', '120', 120_000],
    ['zero seconds', '0', 0],
    ['a date 30 s ahead', new Date(NOW + 30_000).toUTCString(), 30_000],
    ['a date in the past', new Date(NOW - 30_000).toUTCString(), 0],
  ])('reads %s as milliseconds from now', async (_name, header, expected) => {
    expect(await answered(503, header)).toMatchObject({ status: 503, retryAfterMs: expected })
  })

  it.each(['abc', '-5', '1.5', '', '2026-12-21', '12 potatoes'])(
    'takes %j as no indication at all',
    async (header) => {
      expect(await answered(503, header)).not.toHaveProperty('retryAfterMs')
    }
  )

  it('a response without the header carries no wait', async () => {
    expect(await answered(503)).not.toHaveProperty('retryAfterMs')
  })
})

describe('executeRequest — bounded body', () => {
  it('accepts a body of exactly the limit, across chunks', async () => {
    stubFetch(() => Promise.resolve(chunked(4, 6)))
    const response = await executeRequest({ url: URL, method: 'GET' }, 10)
    expect(response.data).toEqual(new Uint8Array(10).fill(7))
  })

  it('rejects a stream one byte over the limit and cancels it', async () => {
    const response = chunked(4, 7)
    const cancel = vi.spyOn(ReadableStreamDefaultReader.prototype, 'cancel')
    stubFetch(() => Promise.resolve(response))
    const error = await executeRequest({ url: URL, method: 'GET' }, 10).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SizeLimitExceededError)
    expect(error).toMatchObject({ maxBytes: 10, actualBytes: 11, status: 200 })
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('rejects on a declared Content-Length over the limit without reading the body', async () => {
    const response = new Response(new Uint8Array(1), { headers: { 'content-length': '11' } })
    const read = vi.spyOn(response.body!, 'getReader')
    stubFetch(() => Promise.resolve(response))
    const error = await executeRequest({ url: URL, method: 'GET' }, 10).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SizeLimitExceededError)
    expect(error).toMatchObject({ maxBytes: 10, actualBytes: 11, status: 200 })
    expect(read).not.toHaveBeenCalled()
  })

  it.each(['10', 'abc', '-1', '1e9', ''])(
    'a Content-Length of %j does not reject by itself',
    async (declared) => {
      stubFetch(() =>
        Promise.resolve(
          new Response(new Uint8Array(2), { headers: { 'content-length': declared } })
        )
      )
      const response = await executeRequest({ url: URL, method: 'GET' }, 10)
      expect(response.data).toHaveLength(2)
    }
  )

  it('a response without a body yields no bytes', async () => {
    stubFetch(() => Promise.resolve(new Response(null, { status: 204 })))
    const response = await executeRequest({ url: URL, method: 'GET' }, 10)
    expect(response).toMatchObject({ status: 204, data: new Uint8Array(0) })
  })

  it('bytes that come without a stream are held to the limit too', async () => {
    // A fetch of its own may leave `body` null and still hand bytes over.
    const answer = (size: number) =>
      Object.defineProperty(new Response(new Uint8Array(size)), 'body', { value: null })
    stubFetch(() => Promise.resolve(answer(10)))
    expect((await executeRequest({ url: URL, method: 'GET' }, 10)).data).toHaveLength(10)
    stubFetch(() => Promise.resolve(answer(11)))
    await expect(executeRequest({ url: URL, method: 'GET' }, 10)).rejects.toBeInstanceOf(
      SizeLimitExceededError
    )
  })
})

describe('executeRequest — failures become NetworkError', () => {
  const failing = async (thrown: unknown) => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(thrown))
    // A POST: what a rejected GET means is in the next block.
    return executeRequest({ url: URL, method: 'POST', body: new Uint8Array([1]) }, 10).catch(
      (e: unknown) => e
    )
  }

  it('a failure whose text says "timeout" or whose name is AbortError is still a network failure', async () => {
    // Nobody aborted this request: what the error calls itself decides nothing.
    for (const thrown of [
      new Error('connection timeout'),
      new DOMException('This operation was aborted', 'AbortError'),
    ]) {
      const error = await failing(thrown)
      expect(error).toMatchObject({
        name: 'NetworkError',
        code: 'OTS_CLIENT_NETWORK_ERROR',
        cause: thrown,
      })
    }
  })

  it('once the signal has aborted, its reason decides, whatever fetch rejects with', async () => {
    // Not every runtime rejects with the reason itself: some give their own AbortError.
    const generic = new DOMException('The operation was aborted', 'AbortError')
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(generic))
    const send = (signal: AbortSignal) =>
      executeRequest({ url: URL, method: 'GET', signal }, 10).catch((e: unknown) => e)

    const limit = new TimeoutError('No answer within 5 ms (attemptTimeoutMs)')
    expect(await send(AbortSignal.abort(limit))).toBe(limit)

    const reason = new Error('caller gave up')
    expect(await send(AbortSignal.abort(reason))).toMatchObject({
      name: 'AbortError',
      code: 'OTS_CLIENT_ABORTED',
      cause: reason,
    })
  })

  it('any other Error keeps its message behind a prefix', async () => {
    const refused = new TypeError('fetch failed')
    const error = await failing(refused)
    expect(error).toBeInstanceOf(NetworkError)
    expect(error).toMatchObject({
      message: 'Network request failed: fetch failed',
      cause: refused,
      retryable: true, // no answer came: it may pass
    })
  })

  it('a thrown non-Error keeps its text and stays as the cause', async () => {
    const error = await failing('just a string')
    expect(error).toBeInstanceOf(NetworkError)
    expect(error).toMatchObject({
      message: 'Network request failed: just a string',
      cause: 'just a string',
    })
  })

  it('a NetworkError thrown by fetch itself is passed through untouched', async () => {
    const original = new NetworkError('already ours')
    expect(await failing(original)).toBe(original)
  })
})

describe('executeRequest — a GET that fetch rejects', () => {
  const blocked = new TypeError('Failed to fetch')

  it('is an answer the page could not read, down or without CORS permission, and is asked once', async () => {
    const fetch = stubFetch(() => Promise.reject(blocked))
    const error: unknown = await executeRequest({ url: URL, method: 'GET' }, 10).catch(
      (e: unknown) => e
    )

    expect(error).toBeInstanceOf(NetworkError)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_ANSWER_UNREADABLE',
      message:
        'calendar.example.com gave no answer this page could read: it is down, or it answered without CORS permission',
      retryable: false,
      cause: blocked,
    })
    // No second request to find out which: a request without CORS would follow a redirect.
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0]![1]).toMatchObject({ redirect: 'manual' })
    expect(fetch.mock.calls[0]![1]).not.toHaveProperty('mode')
  })

  it('an abort ends the call as an abort, not as an unreadable answer', async () => {
    const reason = new Error('caller gave up')
    stubFetch(() => Promise.reject(blocked))
    const error: unknown = await executeRequest(
      { url: URL, method: 'GET', signal: AbortSignal.abort(reason) },
      10
    ).catch((e: unknown) => e)
    expect(error).toMatchObject({ code: 'OTS_CLIENT_ABORTED', cause: reason })
  })

  it('an answer that arrived and broke while it was read is a network failure that may pass again', async () => {
    const broken = new Error('connection reset')
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => controller.error(broken),
    })
    stubFetch(() => Promise.resolve(new Response(body)))
    const error: unknown = await executeRequest({ url: URL, method: 'GET' }, 10).catch(
      (e: unknown) => e
    )
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_NETWORK_ERROR',
      message: 'Network request failed: connection reset',
      retryable: true,
      cause: broken,
    })
  })
})

describe('parseRetryAfter', () => {
  const NOW = Date.UTC(2094, 10, 6, 8, 49, 27)
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  // RFC 9110 §5.6.7: whoever reads an HTTP date "MUST accept all three HTTP-date formats".
  it.each([
    ['IMF-fixdate', 'Fri, 06 Nov 2094 08:49:37 GMT'],
    ['asctime', 'Sat Nov  6 08:49:37 2094'],
  ])('reads a date ten seconds ahead written as %s', (_name, header) => {
    expect(parseRetryAfter(header)).toBe(10_000)
  })

  it('reads the obsolete RFC 850 date, which is in the past, as no wait', () => {
    expect(parseRetryAfter('Sunday, 06-Nov-94 08:49:37 GMT')).toBe(0)
  })

  it('takes a number of seconds too large to wait for as no indication', () => {
    expect(parseRetryAfter('9'.repeat(400))).toBeUndefined()
  })

  it.each(['-5', ' 5', '1.5', 'soon', 'Sat Nov  6 08:49:37 2094 PST', ''])(
    'takes %j as no indication',
    (header) => {
      expect(parseRetryAfter(header)).toBeUndefined()
    }
  )
})

describe('executeRequest — a body that cannot be let go', () => {
  /** A body left open, so that cancelling it reaches `cancel`. */
  function openBody(cancel: () => Promise<void>, bytes?: number) {
    const spy = vi.fn(cancel)
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        if (bytes !== undefined) controller.enqueue(new Uint8Array(bytes))
      },
      cancel: spy,
    })
    return { body, cancel: spy }
  }
  const rejects = () => Promise.reject(new TypeError('terminated'))

  it.each([301, 302, 303, 307, 308])(
    'a %i whose body rejects the cancel is still a refused redirect',
    async (status) => {
      const { body, cancel } = openBody(rejects)
      stubFetch(() =>
        Promise.resolve(
          new Response(body, { status, headers: { location: 'https://other.example.com/x' } })
        )
      )
      const error = await executeRequest({ url: URL, method: 'POST' }, 10).catch((e: unknown) => e)
      expect(error).toMatchObject({
        code: 'OTS_CLIENT_REDIRECT_REFUSED',
        status,
        retryable: false,
      })
      expect(cancel).toHaveBeenCalledTimes(1)
    }
  )

  it.each([400, 404, 429, 500, 501, 503])(
    'a %i whose body rejects the cancel is returned with its status and Retry-After',
    async (status) => {
      const { body, cancel } = openBody(rejects)
      stubFetch(() =>
        Promise.resolve(
          new Response(body, { status, statusText: 'Nope', headers: { 'retry-after': '120' } })
        )
      )
      const response = await executeRequest({ url: URL, method: 'GET' }, 10)
      expect(response).toEqual({
        ok: false,
        status,
        statusText: 'Nope',
        data: new Uint8Array(0),
        retryAfterMs: 120_000,
      })
      expect(cancel).toHaveBeenCalledTimes(1)
    }
  )

  it('a body over the limit whose reader rejects the cancel is still too large', async () => {
    const { body, cancel } = openBody(rejects, 11)
    stubFetch(() => Promise.resolve(new Response(body)))
    const error = await executeRequest({ url: URL, method: 'GET' }, 10).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SizeLimitExceededError)
    expect(error).toMatchObject({ maxBytes: 10, actualBytes: 11, status: 200 })
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(body.locked).toBe(false)
  })

  it('a cancel that never settles does not hold the answer back', async () => {
    const { body, cancel } = openBody(() => new Promise<void>(() => {}))
    stubFetch(() => Promise.resolve(new Response(body, { status: 404 })))
    const response = await executeRequest({ url: URL, method: 'GET' }, 10)
    expect(response).toMatchObject({ ok: false, status: 404 })
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('a cancel that throws instead of rejecting changes nothing either', async () => {
    const answer = new Response(new Uint8Array(5), { status: 404 })
    vi.spyOn(answer.body!, 'cancel').mockImplementation(() => {
      throw new TypeError('not a stream')
    })
    stubFetch(() => Promise.resolve(answer))
    const response = await executeRequest({ url: URL, method: 'GET' }, 10)
    expect(response).toMatchObject({ ok: false, status: 404 })
  })
})
