/**
 * The fetch transport: what a browser uses. Node sends through ./node-http.ts, which decides
 * the address of every connection.
 */

import { NetworkError, SizeLimitExceededError, TimeoutError, interruption } from '../errors.js'

export interface FetchRequest {
  url: string
  method: 'GET' | 'POST'
  body?: Uint8Array
  headers?: Record<string, string>
  signal?: AbortSignal
  /** Lowers the layer's response limit for this request; it never raises it. */
  maxResponseBytes?: number
}

/** Sends one request and reads the answer, up to `maxBytes` of a success. */
export type Transport = (request: FetchRequest, maxBytes: number) => Promise<FetchResponse>

export interface FetchResponse {
  ok: boolean
  status: number
  statusText: string
  data: Uint8Array
  /** What the `Retry-After` header of a response that is not a success asks, from now. */
  retryAfterMs?: number
}

// The one HTTP date without a zone in it (RFC 9110 §5.6.7): "Sun Nov  6 08:49:37 1994", in GMT.
const ASCTIME = /^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4}$/

/**
 * Reads `Retry-After` (RFC 9110 §10.2.3): a number of seconds or an HTTP date in any of its
 * three formats. Anything else is no indication at all.
 */
export function parseRetryAfter(value: string | null | undefined): number | undefined {
  if (value == null) return undefined
  if (/^\d+$/.test(value)) {
    const ms = Number(value) * 1000
    return Number.isFinite(ms) ? ms : undefined
  }
  // The other two formats end in GMT; Date.parse alone would also take "-5" or "2026".
  const date = /GMT$/.test(value)
    ? Date.parse(value)
    : ASCTIME.test(value)
      ? Date.parse(`${value} GMT`)
      : NaN
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now())
}

/** Reads the Content-Length header if it exists and is a valid integer. */
function getDeclaredContentLength(response: Response): number | undefined {
  const value = response.headers.get('content-length')
  if (value === null || !/^\d+$/.test(value)) return undefined
  const n = Number(value)
  return Number.isSafeInteger(n) ? n : undefined
}

/**
 * Lets go of a body nobody will read, without waiting for it. What is already known of the
 * response stands: a body that cannot be cancelled does not change it, and one that never
 * finishes cancelling does not hold it back.
 */
async function discard(body: Pick<ReadableStream<Uint8Array>, 'cancel'> | null): Promise<void> {
  try {
    await body?.cancel()
  } catch {
    // The connection had already failed: there is nothing left to release.
  }
}

/**
 * Reads `body` as a stream and accumulates up to `maxBytes`.
 * Cancels the stream and throws `SizeLimitExceededError` if the limit is exceeded.
 */
async function readStreamLimited(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  status: number
): Promise<Uint8Array> {
  const reader = body.getReader()
  const buffer = new Uint8Array(maxBytes)
  let received = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return buffer.subarray(0, received)

      const next = received + value.byteLength
      if (next > maxBytes) {
        void discard(reader)
        throw new SizeLimitExceededError(maxBytes, next, { status })
      }
      buffer.set(value, received)
      received = next
    }
  } finally {
    reader.releaseLock()
  }
}

/**
 * Reads the body of a Response while enforcing the size limit.
 * Checks Content-Length first (fast defense) then reads the stream.
 */
async function readResponseBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  const contentLength = getDeclaredContentLength(response)
  if (contentLength !== undefined && contentLength > maxBytes) {
    throw new SizeLimitExceededError(maxBytes, contentLength, { status: response.status })
  }

  if (response.body === null) {
    // Bodyless responses (204, 304, HEAD) — safe fallback
    const ab = await response.arrayBuffer()
    if (ab.byteLength > maxBytes) {
      throw new SizeLimitExceededError(maxBytes, ab.byteLength, { status: response.status })
    }
    return new Uint8Array(ab)
  }

  return readStreamLimited(response.body, maxBytes, response.status)
}

// The statuses the Fetch standard calls redirects; 304 is not one of them.
export const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308])

/** The scheme, host and port of a URL: what names a server, and nothing a path or query may carry. */
function serverOf(url: string, base?: string): string | undefined {
  try {
    const { origin } = new URL(url, base)
    return origin === 'null' ? undefined : origin
  } catch {
    return undefined
  }
}

/**
 * A redirect is refused, never followed: the destination was checked before the request and the
 * new one was not. It gets its own error so that it does not look like a server that is down.
 * The message names the two servers only: the request path holds the commitment, and the
 * Location is whatever the server chose to send.
 */
export function redirectRefused(
  url: string,
  status: number,
  location: string | null | undefined
): NetworkError {
  const to = location == null ? undefined : serverOf(location, url)
  const target = to === undefined ? 'elsewhere' : `to ${to}`
  const from = serverOf(url) ?? 'The server'
  return new NetworkError(`${from} redirects ${target}; redirects are not followed`, {
    code: 'OTS_CLIENT_REDIRECT_REFUSED',
    retryable: false,
    // A browser hides the status of a redirect it was told not to follow.
    ...(status === 0 ? {} : { status }),
  })
}

/** No answer came, so nothing says the same request would fail again. */
function networkFailure(error: unknown): NetworkError {
  const detail = error instanceof Error ? error.message : String(error)
  return new NetworkError(`Network request failed: ${detail}`, { cause: error, retryable: true })
}

/**
 * Executes an HTTP request and returns the response. Only the body of a success is read, up to
 * `maxBytes`; the body of any other status is discarded unread.
 *
 * A browser rejects a request the same way when the server is down and when the server answered
 * without CORS permission, which is how the public calendars say "not yet" to a page. Nothing
 * tells the two apart without following redirects (Fetch: a `no-cors` request whose redirect
 * mode is not "follow" is a network error), so a rejected GET is one outcome, not asked again.
 */
export async function executeRequest(
  request: FetchRequest,
  maxBytes: number
): Promise<FetchResponse> {
  let response: Response
  try {
    response = await globalThis.fetch(request.url, {
      method: request.method,
      headers: { ...request.headers },
      ...(request.body !== undefined ? { body: request.body as Uint8Array<ArrayBuffer> } : {}),
      ...(request.signal !== undefined ? { signal: request.signal } : {}),
      redirect: 'manual',
    })
  } catch (error) {
    if (error instanceof NetworkError) throw error
    // Whoever aborted the signal says why the request ended; what fetch threw is that reason.
    if (request.signal?.aborted) throw interruption(request.signal)
    if (request.method !== 'GET') throw networkFailure(error)
    throw new NetworkError(
      `${new URL(request.url).host} gave no answer this page could read: it is down, or it answered without CORS permission`,
      { code: 'OTS_CLIENT_ANSWER_UNREADABLE', cause: error, retryable: false }
    )
  }

  try {
    if (response.type === 'opaqueredirect' || REDIRECT_STATUSES.has(response.status)) {
      void discard(response.body)
      throw redirectRefused(request.url, response.status, response.headers.get('location'))
    }

    const { ok, status, statusText } = response
    if (ok) {
      return { ok, status, statusText, data: await readResponseBody(response, maxBytes) }
    }
    void discard(response.body)
    const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'))
    return {
      ok,
      status,
      statusText,
      data: new Uint8Array(0),
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    }
  } catch (error) {
    if (error instanceof NetworkError) throw error
    if (request.signal?.aborted) throw interruption(request.signal)
    throw networkFailure(error)
  }
}

/**
 * Creates an AbortController with a time limit. The child controller is aborted with a
 * `TimeoutError` that names `option` when `timeoutMs` elapses, or with the parent's reason when
 * `parentSignal` is aborted.
 */
export function createTimeoutController(
  timeoutMs: number,
  option: 'requestTimeoutMs' | 'attemptTimeoutMs',
  parentSignal?: AbortSignal
): AbortController {
  const controller = new AbortController()
  const timeout = setTimeout(
    () =>
      controller.abort(
        new TimeoutError(
          `No answer within ${timeoutMs} ms (${option})`,
          // Another attempt may be answered; when the whole request ran out there is none left.
          option === 'attemptTimeoutMs' ? { retryable: true } : undefined
        )
      ),
    timeoutMs
  )

  const onParentAbort = (): void => {
    clearTimeout(timeout)
    parentSignal?.removeEventListener('abort', onParentAbort)
    controller.abort(parentSignal?.reason)
  }

  controller.signal.addEventListener(
    'abort',
    () => {
      clearTimeout(timeout)
      parentSignal?.removeEventListener('abort', onParentAbort)
    },
    { once: true }
  )

  if (parentSignal) {
    if (parentSignal.aborted) {
      clearTimeout(timeout)
      controller.abort(parentSignal.reason)
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true })
    }
  }

  return controller
}
