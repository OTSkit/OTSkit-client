/**
 * Error classes of the OpenTimestamps Client SDK.
 */

/**
 * Stable identifier of a failure. It is the contract: a code keeps its meaning within a major
 * version, while `message` is a diagnostic for people and may change in any release.
 *
 * A minor version may add codes, and the type says so: besides the codes of this version it
 * admits any other `OTS_CLIENT_…` string, so a `switch` over `code` needs a `default` branch.
 * A table typed with every code will ask for the new one.
 *
 * The code says what failed for the caller of this SDK. When the failure started somewhere else
 * (the proof parser of `@otskit/core`, `fetch`, DNS), that error is in `cause`, with its own
 * code if it has one. `error.code` also works where `instanceof` does not: between two
 * installed copies of the package and after a bundler renames the classes.
 */
export type ClientErrorCode = KnownClientCode | LaterCode

/** A code a later version may add. The `& {}` keeps the listed codes in an editor's suggestions. */
export type LaterCode = `OTS_CLIENT_${string}` & {}

/** The codes of the errors this version raises. */
export type KnownClientCode =
  /** An argument or option of the call is wrong. */
  | 'OTS_CLIENT_INVALID_ARGUMENT'
  /** The bytes given as a proof are not a readable .ots file. `cause` is the parser's error. */
  | 'OTS_CLIENT_INVALID_PROOF'
  /**
   * The proof is larger than this client reads (1 MiB). Nothing was read: `upgrade` throws it,
   * `verify` gives it as the code of an `indeterminate` result.
   */
  | 'OTS_CLIENT_PROOF_TOO_LARGE'
  /**
   * Reading the proof would take more work than a read may (`OTS_READ_BUDGET_EXCEEDED` of
   * `@otskit/core`, in `cause`). The reading stopped, so nothing is known about the proof:
   * `upgrade` throws it, `verify` gives it as the code of an `indeterminate` result.
   */
  | 'OTS_CLIENT_PROOF_TOO_COSTLY'
  /** The request got no response: the name did not resolve or the connection failed. */
  | 'OTS_CLIENT_NETWORK_ERROR'
  /**
   * The server is at an address that is not public (private, loopback, link-local, reserved) and
   * the client was not told to allow that. Nothing was sent.
   */
  | 'OTS_CLIENT_ADDRESS_REFUSED'
  /**
   * The runtime gives the client no way to check the address of a server before connecting
   * (Deno before 2.7.13, Supabase Edge Functions, Cloudflare Workers), and the client was not
   * told to allow private addresses. Nothing was sent, and asking again changes nothing.
   */
  | 'OTS_CLIENT_ADDRESS_CHECK_UNAVAILABLE'
  /**
   * Browser only: a GET gave no answer the page may read. The server is down, or it answered
   * without CORS permission, as a public calendar does while a timestamp is not confirmed yet;
   * a browser does not let a page tell the two apart.
   */
  | 'OTS_CLIENT_ANSWER_UNREADABLE'
  /** The caller's signal aborted the call. `cause` is the reason the signal gave. */
  | 'OTS_CLIENT_ABORTED'
  /** A server did not answer within a time limit of this SDK (`resilience.*TimeoutMs`). */
  | 'OTS_CLIENT_TIMEOUT'
  /** The server answered with an error status, available in `status`. */
  | 'OTS_CLIENT_HTTP_ERROR'
  /** The server answered with a redirect, which is never followed. `status` has it, except in a browser. */
  | 'OTS_CLIENT_REDIRECT_REFUSED'
  /** The circuit breaker of that server is open; nothing was sent. */
  | 'OTS_CLIENT_CIRCUIT_OPEN'
  /** The calendar does not know the commitment yet (HTTP 404). */
  | 'OTS_CLIENT_COMMITMENT_NOT_FOUND'
  /** The response is larger than allowed. */
  | 'OTS_CLIENT_RESPONSE_TOO_LARGE'
  /**
   * The calendar answered with bytes that are not a timestamp (`cause` is the parser's error),
   * or with a timestamp `stamp` cannot use: no pending or Bitcoin attestation, or too deep to
   * fit in a proof.
   */
  | 'OTS_CLIENT_INVALID_CALENDAR_RESPONSE'
  /** The block explorer answered with something that is not what was asked for. */
  | 'OTS_CLIENT_INVALID_ESPLORA_RESPONSE'
  /**
   * The block explorer has no block at that height (HTTP 404). It says nothing about why: the
   * explorer may be behind, or the height may not exist.
   */
  | 'OTS_CLIENT_BLOCK_NOT_FOUND'
  /** The two explorers report different blocks for the same height. */
  | 'OTS_CLIENT_EXPLORERS_DISAGREE'
  /** The answers name too few calendars, or no calendar could be used. */
  | 'OTS_CLIENT_STAMP_FAILED'
  /**
   * The proof names no calendar this client may ask: it has no pending attestation, or none
   * names a calendar in the client's list. Asking again with the same proof cannot help.
   */
  | 'OTS_CLIENT_NO_CALENDAR_TO_ASK'
  /**
   * In `failures` of `upgrade`: the proof names a calendar outside the client's list, so it was
   * not asked. It does not make the call fail.
   */
  | 'OTS_CLIENT_CALENDAR_NOT_ALLOWED'
  /**
   * In `failures` of `upgrade`: the proof holds more questions than one call asks (16; a
   * question is one calendar and one commitment), and this calendar has one left out, the same
   * in every call. It does not make the call fail.
   */
  | 'OTS_CLIENT_TOO_MANY_CALENDARS'
  /** Nothing new came for the proof and at least one calendar failed. See `failures`. */
  | 'OTS_CLIENT_UPGRADE_FAILED'

/** What every error of this SDK accepts besides its message. */
export interface ClientErrorOptions {
  /** Whatever was caught. Any value, not only an `Error`. */
  cause?: unknown
  /** A narrower code than the default of the class. */
  code?: ClientErrorCode
}

/**
 * Base class for all SDK-specific errors. `name` and `code` are written out as literals, so
 * they survive a minifier that renames the classes.
 */
export abstract class OpenTimestampsClientError extends Error {
  abstract override readonly name: string
  readonly code: ClientErrorCode

  constructor(message: string, code: ClientErrorCode, options?: ClientErrorOptions) {
    // Only forward a cause that was given: `{ cause: undefined }` would create the property.
    super(message, options && 'cause' in options ? { cause: options.cause } : undefined)
    this.code = options?.code ?? code
  }
}

/**
 * The caller's signal aborted the call. Whatever the signal gave as its reason is in `cause`,
 * unchanged: the platform's `AbortError` for a plain `abort()`, its `TimeoutError` for
 * `AbortSignal.timeout()`, or the value passed to `abort(reason)`.
 */
export class AbortError extends OpenTimestampsClientError {
  override readonly name = 'AbortError'

  constructor(reason: unknown) {
    super('The operation was aborted', 'OTS_CLIENT_ABORTED', { cause: reason })
  }
}

/** A wrong argument, option, URL or proof file. */
export class ValidationError extends OpenTimestampsClientError {
  override readonly name = 'ValidationError'

  constructor(message: string, options?: ClientErrorOptions) {
    super(message, 'OTS_CLIENT_INVALID_ARGUMENT', options)
  }
}

/** What `StampError` accepts besides what every error does. */
export interface StampErrorOptions extends ClientErrorOptions {
  /** The proof built from the answers that did arrive. */
  partialProof?: Uint8Array
}

/** Too few calendars took the digest. Says who did, who did not, and keeps what arrived. */
export class StampError extends OpenTimestampsClientError {
  override readonly name = 'StampError'
  /** The destinations whose answer is in the proof. */
  public readonly successfulSubmissions: ReadonlyArray<{ readonly calendar: string }>
  /** The destinations that were not used or gave nothing usable, each with its error. */
  public readonly failedSubmissions: ReadonlyArray<{
    readonly calendar: string
    readonly error: Error
  }>
  /**
   * A complete `.ots` file with the answers that did arrive, when there was at least one. It
   * is a proof of the moment of this call with fewer calendars than were asked for: keep it
   * and `upgrade()` it later, or stamp again and get a later date.
   */
  declare public readonly partialProof?: Uint8Array

  constructor(
    message: string,
    successful: ReadonlyArray<{ calendar: string }>,
    failed: ReadonlyArray<{ calendar: string; error: Error }>,
    options?: StampErrorOptions
  ) {
    super(message, 'OTS_CLIENT_STAMP_FAILED', options)
    // Own frozen copies: what the caller reads is what happened, whoever else holds the lists.
    this.successfulSubmissions = Object.freeze(
      successful.map(({ calendar }) => Object.freeze({ calendar }))
    )
    this.failedSubmissions = Object.freeze(
      failed.map(({ calendar, error }) => Object.freeze({ calendar, error }))
    )
    if (options?.partialProof !== undefined) this.partialProof = options.partialProof
  }
}

/**
 * The round could not say anything about the proof: nothing new came and at least one calendar
 * failed (see `failures`), or the proof names no calendar that can be asked.
 */
export class UpgradeError extends OpenTimestampsClientError {
  override readonly name = 'UpgradeError'
  /**
   * The calendars that failed or were not asked, each with its error. Of those not asked it holds
   * the first 16: when the proof names more, the message of the last of them says how many.
   */
  public readonly failures: ReadonlyArray<{ calendar: string; error: Error }>

  constructor(
    message: string,
    failures: ReadonlyArray<{ calendar: string; error: Error }> = [],
    options?: ClientErrorOptions
  ) {
    super(message, 'OTS_CLIENT_UPGRADE_FAILED', options)
    // Own frozen copies, as in `StampError`.
    this.failures = Object.freeze(
      failures.map(({ calendar, error }) => Object.freeze({ calendar, error }))
    )
  }
}

export interface NetworkErrorOptions extends ClientErrorOptions {
  status?: number
  retryable?: boolean
  retryAfterMs?: number
}

/** A server could not be reached, or what it answered could not be used. */
export class NetworkError extends OpenTimestampsClientError {
  override readonly name: string = 'NetworkError'
  /** HTTP status code when the failure originates from an HTTP response. */
  declare public readonly status?: number
  /**
   * `true` for a failure that may pass (no connection, no answer in time, HTTP 408, 429, 500,
   * 502, 503, 504): the SDK repeats such a request while attempts and time remain. `false` when
   * repeating the same request cannot help. Absent when the SDK does not know; it does not
   * repeat that request either.
   */
  declare public readonly retryable?: boolean
  /**
   * How long the server asked to wait before asking again (its `Retry-After` header), in
   * milliseconds. Present when the server sent it with a status that may pass.
   */
  declare public readonly retryAfterMs?: number

  constructor(
    message: string,
    options?: NetworkErrorOptions,
    code: ClientErrorCode = 'OTS_CLIENT_NETWORK_ERROR'
  ) {
    super(message, code, options)
    if (options?.status !== undefined) this.status = options.status
    if (options?.retryable !== undefined) this.retryable = options.retryable
    if (options?.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs
  }
}

/** True for a failure that may pass. Anything else is never repeated. */
export function isRetryable(error: unknown): error is NetworkError {
  return error instanceof NetworkError && error.retryable === true
}

/**
 * A server did not answer within a time limit of this SDK. The message names the option that
 * set the limit. A limit the caller sets with its own signal is an `AbortError` instead.
 */
export class TimeoutError extends NetworkError {
  override readonly name = 'TimeoutError'

  constructor(message: string, options?: NetworkErrorOptions) {
    super(message, options, 'OTS_CLIENT_TIMEOUT')
  }
}

/**
 * What a call ends with once `signal` has aborted: the time limit of this SDK that ran out,
 * or the caller's abort. Decided by who aborted, never by the text of an error.
 */
export function interruption(signal: AbortSignal): AbortError | TimeoutError {
  const reason: unknown = signal.reason
  return reason instanceof TimeoutError ? reason : new AbortError(reason)
}

/** The circuit of that server is open, or probing with another request: nothing was sent. */
export class CircuitBreakerError extends NetworkError {
  override readonly name = 'CircuitBreakerError'

  constructor(calendar: string) {
    super(`Circuit breaker open for calendar: ${calendar}`, undefined, 'OTS_CLIENT_CIRCUIT_OPEN')
  }
}

/** The calendar does not yet know the queried commitment (HTTP 404). */
export class CommitmentNotFoundError extends NetworkError {
  override readonly name = 'CommitmentNotFoundError'

  constructor(message: string, options?: NetworkErrorOptions) {
    super(message, options, 'OTS_CLIENT_COMMITMENT_NOT_FOUND')
  }
}

/** The explorer answered something that is not what was asked for, or the two explorers disagree. */
export class EsploraResponseError extends NetworkError {
  override readonly name = 'EsploraResponseError'

  constructor(message: string, options?: NetworkErrorOptions) {
    super(message, options, 'OTS_CLIENT_INVALID_ESPLORA_RESPONSE')
  }
}

/** Response exceeds the allowed byte limit (DoS defense). */
export class SizeLimitExceededError extends NetworkError {
  override readonly name = 'SizeLimitExceededError'
  public readonly maxBytes: number
  declare public readonly actualBytes?: number

  constructor(maxBytes: number, actualBytes?: number, options?: NetworkErrorOptions) {
    super(
      actualBytes === undefined
        ? `Response size exceeds limit of ${maxBytes} bytes`
        : `Response size ${actualBytes} bytes exceeds limit of ${maxBytes} bytes`,
      options,
      'OTS_CLIENT_RESPONSE_TOO_LARGE'
    )
    this.maxBytes = maxBytes
    if (actualBytes !== undefined) this.actualBytes = actualBytes
  }
}
