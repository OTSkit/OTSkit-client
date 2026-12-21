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
   * Execute a request with full resilience pipeline
   */
  async request(
    calendarUrl: string,
    request: Omit<FetchRequest, 'signal'>,
    parentSignal?: AbortSignal
  ): Promise<FetchResponse> {
    const startTime = Date.now()
    const maxBytes = Math.min(
      this.options.maxResponseBytes ?? 100_000,
      request.maxResponseBytes ?? Infinity
    )
    const headers = {
      ...request.headers,
      ...(this.userAgent === undefined ? {} : { 'User-Agent': this.userAgent }),
    }

    // One time limit for the request to this server, its retries and waits included
    const totalController = createTimeoutController(
      this.options.requestTimeoutMs,
      'requestTimeoutMs',
      parentSignal
    )

    try {
      // Execute through circuit breaker
      return await this.circuitBreaker.execute(calendarUrl, async () => {
        // Execute with retry logic
        return await withRetry(
          async () => {
            // Create timeout for this specific attempt
            const attemptController = createTimeoutController(
              this.options.attemptTimeoutMs,
              'attemptTimeoutMs',
              totalController.signal
            )

            try {
              const response = await executeRequest(
                { ...request, headers, signal: attemptController.signal },
                maxBytes
              )

              // Log success
              const elapsed = Date.now() - startTime
              this.logger?.debug(`Request to ${calendarUrl} succeeded in ${elapsed}ms`)

              // Check HTTP status
              if (!response.ok) {
                // 4xx = client error, don't retry
                if (response.status >= 400 && response.status < 500) {
                  throw new NetworkError(`HTTP ${response.status}: ${response.statusText}`, {
                    code: 'OTS_CLIENT_HTTP_ERROR',
                    status: response.status,
                    retryable: false,
                  })
                }

                // 5xx or other = server error, retryable
                throw new NetworkError(`HTTP ${response.status}: ${response.statusText}`, {
                  code: 'OTS_CLIENT_HTTP_ERROR',
                  status: response.status,
                })
              }

              return response
            } finally {
              attemptController.abort(new Error('Attempt complete'))
            }
          },
          this.options.retries,
          this.logger,
          totalController.signal
        )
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
