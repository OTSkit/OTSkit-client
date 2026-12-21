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
} from '../adapters/fetch-adapter.js'
import { NetworkError, interruption } from '../errors.js'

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
   * the calendars do not answer.
   */
  constructor(
    options?: ResilienceInput,
    private readonly logger?: Logger,
    private readonly userAgent?: string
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
    const startTime = Date.now()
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
        const response = await executeRequest(
          { ...sent, signal: attemptController.signal },
          maxBytes
        )
        if (!response.ok) {
          const { status, retryAfterMs } = response
          const retryable = RETRYABLE_STATUSES.has(status)
          throw new NetworkError(`HTTP ${status}: ${response.statusText}`, {
            code: 'OTS_CLIENT_HTTP_ERROR',
            status,
            retryable,
            ...(retryable && retryAfterMs !== undefined ? { retryAfterMs } : {}),
          })
        }
        this.logger?.debug(`Request to ${calendarUrl} succeeded in ${Date.now() - startTime}ms`)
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
      const elapsed = Date.now() - startTime
      this.logger?.error(`Request to ${calendarUrl} failed after ${elapsed}ms`, error)
      throw error
    } finally {
      totalController.abort(new Error('Request complete'))
    }
  }

  /**
   * Runs a check that precedes a request (the DNS lookup of a calendar) under the time limit of
   * one attempt and the caller's signal. The check cannot be stopped; it is no longer waited for.
   */
  async guard(check: () => Promise<void>, parentSignal?: AbortSignal): Promise<void> {
    const controller = createTimeoutController(
      this.options.attemptTimeoutMs,
      'attemptTimeoutMs',
      parentSignal
    )
    const { signal } = controller
    try {
      await new Promise<void>((resolve, reject) => {
        const stop = (): void => reject(interruption(signal))
        if (signal.aborted) return stop()
        signal.addEventListener('abort', stop, { once: true })
        void check().then(resolve, reject)
      })
    } finally {
      controller.abort(new Error('Check complete'))
    }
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
