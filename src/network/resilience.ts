/**
 * Resilient network layer combining timeout, retry, and circuit breaker
 */

import { ResilienceOptions, ResilienceInput, Logger } from '../types.js'
import { resolveResilience } from '../core/options.js'
import { CircuitBreaker } from './circuit-breaker.js'
import { withRetry } from './retry.js'
import {
  executeRequest,
  createTimeoutController,
  FetchRequest,
  FetchResponse,
  Transport,
} from '../adapters/fetch-adapter.js'
import { NetworkError, OpenTimestampsClientError } from '../errors.js'

/**
 * How the SDK names itself to calendars and explorers from Node, as the reference clients do
 * ("python-opentimestamps", "javascript-opentimestamps"). No version: it would tell each server
 * which release every user runs.
 */
export const USER_AGENT = 'otskit-client'

/**
 * The statuses that may pass if the same request is sent again: the server did not get the
 * request in time (408), asks for fewer requests (429) or failed in a way it calls temporary.
 * The ones got, ky and undici repeat. Any other status is the answer.
 */
const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([408, 429, 500, 502, 503, 504])

export class ResilientNetworkLayer {
  private readonly circuitBreaker: CircuitBreaker
  private readonly options: ResilienceOptions

  /**
   * `options` are validated and completed with the defaults. `userAgent` is sent with every
   * request; a browser gives none, because there the header would need a CORS preflight that
   * the calendars do not answer. `transport` sends each attempt: fetch in a browser; in Node
   * the one that decides which addresses a connection may be opened to (`nodeTransport`).
   */
  constructor(
    options?: ResilienceInput,
    private readonly logger?: Logger,
    private readonly userAgent?: string,
    private readonly transport: Transport = executeRequest
  ) {
    this.options = resolveResilience(options)
    this.circuitBreaker = new CircuitBreaker(this.options.circuitBreaker, logger)
  }

  /**
   * Sends a request to one server under both time limits, repeating it after a failure that
   * may pass, and behind that server's circuit breaker when it is enabled.
   *
   * `read` turns the response into what the caller asked for, and throws when it is not that.
   * It runs once, after the retries and inside the circuit breaker, so that an answer that
   * cannot be used counts against the server instead of as a success.
   */
  async request(
    calendarUrl: string,
    request: Omit<FetchRequest, 'signal'>,
    parentSignal?: AbortSignal
  ): Promise<FetchResponse>
  async request<T>(
    calendarUrl: string,
    request: Omit<FetchRequest, 'signal'>,
    parentSignal: AbortSignal | undefined,
    read: (response: FetchResponse) => T
  ): Promise<T>
  async request<T>(
    calendarUrl: string,
    request: Omit<FetchRequest, 'signal'>,
    parentSignal?: AbortSignal,
    read?: (response: FetchResponse) => T
  ): Promise<T | FetchResponse> {
    // Not the wall clock: a clock that is set must not move the deadline of the retries.
    const startTime = performance.now()
    const maxBytes = Math.min(
      this.options.maxResponseBytes ?? 100_000,
      request.maxResponseBytes ?? Infinity
    )
    // Copied now: every attempt sends what the caller gave, whatever becomes of its objects.
    const sent = {
      ...request,
      headers: {
        ...request.headers,
        ...(this.userAgent === undefined ? {} : { 'User-Agent': this.userAgent }),
      },
      ...(request.body === undefined ? {} : { body: new Uint8Array(request.body) }),
    }

    // One time limit for the request to this server, its retries and waits included
    const totalController = createTimeoutController(
      this.options.requestTimeoutMs,
      'requestTimeoutMs',
      parentSignal
    )

    const attempt = async (): Promise<FetchResponse> => {
      const attemptController = createTimeoutController(
        this.options.attemptTimeoutMs,
        'attemptTimeoutMs',
        totalController.signal
      )
      try {
        const response = await this.transport(
          { ...sent, signal: attemptController.signal },
          maxBytes
        )
        if (!response.ok) {
          const { status, retryAfterMs } = response
          const retryable = RETRYABLE_STATUSES.has(status)
          // The status alone: the words next to it are the server's, and would go as they
          // came into messages and logs.
          throw new NetworkError(`HTTP ${status}`, {
            code: 'OTS_CLIENT_HTTP_ERROR',
            status,
            retryable,
            ...(retryable && retryAfterMs !== undefined ? { retryAfterMs } : {}),
          })
        }
        this.logger?.debug(
          `Request to ${calendarUrl} succeeded in ${Math.round(performance.now() - startTime)}ms`
        )
        return response
      } finally {
        attemptController.abort(new Error('Attempt complete'))
      }
    }

    try {
      return await this.circuitBreaker.execute(calendarUrl, async () => {
        const response = await withRetry(
          attempt,
          this.options.retries,
          this.logger,
          totalController.signal,
          startTime + this.options.requestTimeoutMs
        )
        return read ? read(response) : response
      })
    } catch (error) {
      // At debug and by code: whether it is a problem ("not yet" is a 404) is for the operation
      // that asked to say, and the error itself goes to the caller, not to the log.
      const code = error instanceof OpenTimestampsClientError ? error.code : 'unknown error'
      this.logger?.debug(
        `Request to ${calendarUrl} failed after ${Math.round(performance.now() - startTime)}ms (${code})`
      )
      throw error
    } finally {
      totalController.abort(new Error('Request complete'))
    }
  }

  /**
   * This layer sending through another transport: same limits, same logger and the same
   * circuits, so a reset or a state asked of one holds for both.
   */
  through(transport: Transport): ResilientNetworkLayer {
    return Object.assign(
      Object.create(ResilientNetworkLayer.prototype) as ResilientNetworkLayer,
      this,
      { transport }
    )
  }

  /** Get circuit breaker state for a calendar */
  getCircuitState(calendarUrl: string) {
    return this.circuitBreaker.getState(calendarUrl)
  }

  /** Reset circuit breaker for a calendar */
  resetCircuit(calendarUrl: string) {
    this.circuitBreaker.reset(calendarUrl)
  }

  /** Reset all circuit breakers */
  resetAllCircuits() {
    this.circuitBreaker.resetAll()
  }
}
