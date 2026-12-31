/**
 * Validation of everything a caller configures: resilience values, calendars, logger, signal.
 * Runs when a client (or a network layer) is built, so a bad value fails there with the name of
 * the field instead of surfacing later as a 1 ms timer, zero attempts or a native TypeError.
 * No node: imports: the browser entry uses it too.
 */
import { ValidationError } from '../errors.js'
import { DEFAULT_RESILIENCE } from '../types.js'
import type { BackoffStrategy, JitterType, Logger, ResilienceOptions } from '../types.js'

/**
 * How many questions one `upgrade` call asks (a question is one calendar and one commitment),
 * and so how many calendars `stamp` may be given: one more and the proof it returns would name
 * a calendar no call ever asks. A proof from elsewhere that names more has the first 16 asked,
 * in its own order, every call: the limit is what keeps it from sending the client to the
 * public calendars thousands of times.
 */
export const MAX_QUESTIONS = 16

/** The longest delay a timer represents; beyond it setTimeout silently uses 1 ms. */
const MAX_TIMER_MS = 2_147_483_647

const STRATEGIES: readonly BackoffStrategy[] = ['exponential', 'linear', 'constant']
const JITTERS: readonly JitterType[] = ['none', 'full', 'equal']

type Bag = Record<string, unknown>

/** The 0.x names of the two time limits, and what each is called now. */
const RENAMED = [
  ['totalTimeoutMs', 'requestTimeoutMs'],
  ['connectTimeoutMs', 'attemptTimeoutMs'],
] as const

// The rejected value is never put in the message: it may be a Symbol, a secret or megabytes long.
function reject(path: string, rule: string): never {
  throw new ValidationError(`${path} must be ${rule}`)
}

/** An options object. `undefined` means "nothing given"; unknown keys are ignored. */
export function optionsBag(value: unknown, path: string): Bag {
  if (value === undefined) return {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    reject(path, 'an object')
  }
  return value as Bag
}

function integer(value: unknown, path: string, min: number, max: number, fallback: number): number {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) {
    reject(path, `an integer from ${min} to ${max}`)
  }
  return value as number
}

export function boolean(value: unknown, path: string, fallback: boolean): boolean {
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') reject(path, 'a boolean')
  return value
}

function oneOf<T extends string>(
  value: unknown,
  path: string,
  allowed: readonly T[],
  fallback: T
): T {
  if (value === undefined) return fallback
  if (!allowed.includes(value as T)) reject(path, `one of: ${allowed.join(', ')}`)
  return value as T
}

/** Fills in the defaults and validates every value given, also in a disabled section. */
export function resolveResilience(input: unknown): ResilienceOptions {
  const root = optionsBag(input, 'resilience')
  const retries = optionsBag(root.retries, 'resilience.retries')
  const backoff = optionsBag(retries.backoff, 'resilience.retries.backoff')
  const breaker = optionsBag(root.circuitBreaker, 'resilience.circuitBreaker')
  const d = DEFAULT_RESILIENCE
  const count = Number.MAX_SAFE_INTEGER
  // Unknown keys are ignored, so the 0.x names would silently fall back to the defaults.
  for (const [old, now] of RENAMED) {
    if (root[old] !== undefined) reject(`resilience.${old}`, `given as resilience.${now}`)
  }
  // Gone, not renamed: a value other than the old default would be silently ignored.
  if (breaker.halfOpenMaxAttempts !== undefined) {
    reject('resilience.circuitBreaker.halfOpenMaxAttempts', 'left out: one probe is always sent')
  }

  const maxResponseBytes = integer(
    root.maxResponseBytes,
    'resilience.maxResponseBytes',
    1,
    count,
    0
  )
  return {
    requestTimeoutMs: integer(
      root.requestTimeoutMs,
      'resilience.requestTimeoutMs',
      1,
      MAX_TIMER_MS,
      d.requestTimeoutMs
    ),
    attemptTimeoutMs: integer(
      root.attemptTimeoutMs,
      'resilience.attemptTimeoutMs',
      1,
      MAX_TIMER_MS,
      d.attemptTimeoutMs
    ),
    retries: {
      enabled: boolean(retries.enabled, 'resilience.retries.enabled', d.retries.enabled),
      maxAttempts: integer(
        retries.maxAttempts,
        'resilience.retries.maxAttempts',
        1,
        count,
        d.retries.maxAttempts
      ),
      backoff: {
        strategy: oneOf(
          backoff.strategy,
          'resilience.retries.backoff.strategy',
          STRATEGIES,
          d.retries.backoff.strategy
        ),
        initialDelayMs: integer(
          backoff.initialDelayMs,
          'resilience.retries.backoff.initialDelayMs',
          0,
          MAX_TIMER_MS,
          d.retries.backoff.initialDelayMs
        ),
        maxDelayMs: integer(
          backoff.maxDelayMs,
          'resilience.retries.backoff.maxDelayMs',
          0,
          MAX_TIMER_MS,
          d.retries.backoff.maxDelayMs ?? 0
        ),
        jitter: oneOf(
          backoff.jitter,
          'resilience.retries.backoff.jitter',
          JITTERS,
          d.retries.backoff.jitter
        ),
      },
    },
    circuitBreaker: {
      enabled: boolean(
        breaker.enabled,
        'resilience.circuitBreaker.enabled',
        d.circuitBreaker.enabled
      ),
      failureThreshold: integer(
        breaker.failureThreshold,
        'resilience.circuitBreaker.failureThreshold',
        1,
        count,
        d.circuitBreaker.failureThreshold
      ),
      recoveryTimeoutMs: integer(
        breaker.recoveryTimeoutMs,
        'resilience.circuitBreaker.recoveryTimeoutMs',
        0,
        MAX_TIMER_MS,
        d.circuitBreaker.recoveryTimeoutMs
      ),
    },
    ...(maxResponseBytes === 0 ? {} : { maxResponseBytes }),
  }
}

function isObject(value: unknown): value is Bag {
  return typeof value === 'object' && value !== null
}

/** A logger has the four methods the client calls. */
export function checkLogger(value: unknown): Logger | undefined {
  if (value === undefined) return undefined
  const bag = isObject(value) ? value : undefined
  const complete =
    bag !== undefined &&
    ['debug', 'info', 'warn', 'error'].every((method) => typeof bag[method] === 'function')
  if (!complete) reject('logger', 'an object with debug, info, warn and error methods')
  return value as Logger
}

/**
 * Checked by shape, not `instanceof`, so a signal from another realm is accepted. An object
 * without these members used to throw from inside a timer and take the process down.
 */
export function checkSignal(value: unknown, path = 'signal'): AbortSignal | undefined {
  if (value === undefined) return undefined
  const bag = isObject(value) ? value : undefined
  const usable =
    bag !== undefined &&
    typeof bag.aborted === 'boolean' &&
    typeof bag.addEventListener === 'function' &&
    typeof bag.removeEventListener === 'function'
  if (!usable) reject(path, 'an AbortSignal')
  return value as AbortSignal
}

/**
 * A base URL the client sends requests under: http(s), with no credentials, query or fragment
 * (a path such as /api is kept). Plain http is only taken when private addresses are allowed
 * for that destination. The rejected value is never quoted: it may carry a password.
 * Returns the URL as the parser writes it (lower-case scheme and host, no default port, a root
 * path of "/"), so what was checked here is what every request and every comparison uses.
 */
export function baseUrl(value: unknown, path: string, allowHttp: boolean): string {
  let parsed: URL | undefined
  if (typeof value === 'string' && !value.includes('?') && !value.includes('#')) {
    try {
      parsed = new URL(value)
    } catch {
      // Not a URL: reported below.
    }
  }
  if (
    parsed === undefined ||
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
    parsed.username !== '' ||
    parsed.password !== ''
  ) {
    reject(path, 'an http(s) URL without credentials, query or fragment')
  }
  if (parsed.protocol === 'http:' && !allowHttp) {
    reject(path, 'an https URL: plain http is only taken for a destination allowed to be private')
  }
  // The URL as the parser read it, never the text it was read from: the parser drops spaces and
  // control characters at the ends, and whoever joins a path to the text puts them back inside.
  return parsed.href
}

/**
 * `undefined` selects `defaults`. An empty list is rejected: it never means "the public ones".
 * The result is a copy, and the copy is what gets validated: a client keeps the URLs accepted
 * here even if the caller changes their array afterwards.
 */
export function resolveCalendars(
  value: unknown,
  defaults: readonly string[],
  allowHttp: boolean
): readonly string[] {
  if (value === undefined) return defaults
  if (!Array.isArray(value) || value.length === 0) {
    reject('calendars', 'a non-empty array of URLs')
  }
  if (value.length > MAX_QUESTIONS) reject('calendars', `an array of at most ${MAX_QUESTIONS} URLs`)
  // Array.from turns a hole of a sparse array into undefined, which is rejected below.
  return Array.from(value as unknown[]).map((url, i) => baseUrl(url, `calendars[${i}]`, allowHttp))
}

/**
 * The calendars `upgrade` may ask besides the public ones. `undefined` and an empty list both
 * mean none. Each entry is one exact base URL: a pattern would let a proof pick the host.
 * The result is a copy, like `resolveCalendars`.
 */
export function resolveUpgradeCalendars(value: unknown, allowHttp: boolean): readonly string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) reject('upgradeCalendars', 'an array of URLs')
  return Array.from(value as unknown[]).map((url, i) => {
    if (typeof url === 'string' && url.includes('*')) {
      reject(`upgradeCalendars[${i}]`, 'an exact URL, without a wildcard')
    }
    const base = baseUrl(url, `upgradeCalendars[${i}]`, allowHttp)
    // The parser reads "%2A" in a host as "*" or keeps it as written, depending on the runtime,
    // and the list takes either as a wildcard: the host is checked as the parser wrote it.
    if (/\*|%2a/i.test(new URL(base).hostname)) {
      reject(`upgradeCalendars[${i}]`, 'an exact URL, without a wildcard')
    }
    return base
  })
}

/**
 * The stamp threshold: an integer from 1 to the number of calendars. `undefined` selects 2;
 * `null` is a wrong value like any other, as it is for every other option.
 */
export function resolveMinimumSubmissions(value: unknown, calendarCount: number): number {
  const minimum = value === undefined ? 2 : value
  if (!Number.isInteger(minimum) || (minimum as number) < 1) {
    throw new ValidationError('minimumSuccessfulSubmissions must be an integer >= 1')
  }
  if ((minimum as number) > calendarCount) {
    throw new ValidationError(
      `minimumSuccessfulSubmissions (${minimum as number}) cannot exceed the number of calendars (${calendarCount})`
    )
  }
  return minimum as number
}
