/**
 * Retry logic with exponential backoff and jitter
 */

import { RetryOptions, Logger } from '../types.js'
import { interruption, isRetryable } from '../errors.js'

/**
 * Calculate delay for next retry attempt
 */
function calculateDelay(attempt: number, options: RetryOptions): number {
  const { strategy, initialDelayMs, maxDelayMs, jitter } = options.backoff

  let delay: number

  switch (strategy) {
    case 'exponential':
      // Zero stays zero: past attempt 1024 the power is Infinity, and 0 * Infinity is NaN.
      delay = initialDelayMs === 0 ? 0 : initialDelayMs * Math.pow(2, attempt - 1)
      break
    case 'linear':
      delay = initialDelayMs * attempt
      break
    case 'constant':
      delay = initialDelayMs
      break
  }

  // Apply max delay cap
  if (maxDelayMs !== undefined && delay > maxDelayMs) {
    delay = maxDelayMs
  }

  // Apply jitter
  switch (jitter) {
    case 'full':
      // Random value between 0 and delay
      delay = Math.random() * delay
      break
    case 'equal':
      // Random value between delay/2 and delay
      delay = delay / 2 + Math.random() * (delay / 2)
      break
    case 'none':
    default:
      // No jitter
      break
  }

  return Math.floor(delay)
}

/**
 * Sleep for specified milliseconds, respecting an optional AbortSignal.
 * The abort listener is always removed to avoid a permanent listener leak on long-lived signals.
 */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(interruption(signal))
      return
    }
    const onAbort = (): void => {
      clearTimeout(timeout)
      // signal is defined: only its listener calls this.
      reject(interruption(signal!))
    }

    const timeout = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)

    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Runs `fn`, and runs it again after a failure that may pass (`retryable: true`) while attempts
 * remain. Any other failure ends it at once, untouched. A wait the server asked for
 * (`retryAfterMs`) is taken when it is longer than the backoff, unless it would not be over
 * before `deadline` (a `performance.now()` value): then the failure is the answer.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions,
  logger?: Logger,
  signal?: AbortSignal,
  deadline?: number
): Promise<T> {
  if (!options.enabled) {
    return fn()
  }

  for (let attempt = 1; ; attempt++) {
    try {
      logger?.debug(`Attempt ${attempt}/${options.maxAttempts}`)
      return await fn()
    } catch (error) {
      // Whoever aborted says how the request ended, not the failure that came before.
      if (signal?.aborted) {
        throw interruption(signal)
      }

      if (!isRetryable(error)) {
        logger?.debug('Error is not retryable, failing immediately')
        throw error
      }

      if (attempt >= options.maxAttempts) {
        logger?.warn(`All ${options.maxAttempts} attempts failed`)
        throw error
      }

      const asked = error.retryAfterMs ?? 0
      const delay = Math.max(calculateDelay(attempt, options), asked)
      if (asked > 0 && deadline !== undefined && performance.now() + delay >= deadline) {
        logger?.debug(`The server asks to wait ${asked}ms, longer than the time left`)
        throw error
      }
      logger?.debug(`Retry attempt ${attempt} failed, waiting ${delay}ms before next attempt`)

      await sleep(delay, signal)
    }
  }
}
