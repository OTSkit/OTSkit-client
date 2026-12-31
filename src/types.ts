/**
 * Type definitions for the OpenTimestamps Client SDK
 */

import type { ClientErrorCode, LaterCode } from './errors.js'

/** Logger interface for observability. */
export interface Logger {
  debug(message: string, ...args: unknown[]): void
  info(message: string, ...args: unknown[]): void
  warn(message: string, ...args: unknown[]): void
  error(message: string, ...args: unknown[]): void
}

/** Backoff strategy for retries */
export type BackoffStrategy = 'exponential' | 'linear' | 'constant'

/** Jitter type for randomizing backoff delays */
export type JitterType = 'none' | 'full' | 'equal'

/**
 * Retry configuration. Only a failure that may pass is retried: no connection, no answer within
 * `attemptTimeoutMs`, HTTP 408, 429, 500, 502, 503 or 504. A `Retry-After` longer than the
 * backoff is waited for when it fits in `requestTimeoutMs`; otherwise the request ends there.
 */
export interface RetryOptions {
  enabled: boolean
  /** Attempts in all, the first one included. */
  maxAttempts: number
  backoff: {
    strategy: BackoffStrategy
    initialDelayMs: number
    /** Cap of the computed delay; 0 means no wait at all. */
    maxDelayMs?: number
    jitter: JitterType
  }
}

/**
 * Circuit breaker configuration, per server. Off by default: it is for a process that keeps
 * asking the same servers, where it saves requests to one that is down.
 */
export interface CircuitBreakerOptions {
  /** @default false */
  enabled: boolean
  /**
   * Consecutive failed requests (each with its retries) that open the circuit. A final 4xx
   * answer and a call the caller aborts are not failures.
   */
  failureThreshold: number
  /** How long the circuit stays open before one request is let through as a probe. */
  recoveryTimeoutMs: number
}

/** Network resilience configuration */
export interface ResilienceOptions {
  /**
   * Time limit of one request to one server, its retries and the waits between them included.
   * A call makes several requests (one per calendar, up to three per Bitcoin attestation), so
   * this is not a limit for the call: for that, pass `AbortSignal.timeout(ms)` as `signal`.
   */
  requestTimeoutMs: number
  /** Time limit of each attempt, from sending the request to the last byte of the answer. */
  attemptTimeoutMs: number
  retries: RetryOptions
  circuitBreaker: CircuitBreakerOptions
  /**
   * Maximum bytes allowed in the response body. Defaults to 100 KB. A calendar response is
   * never read past 10 000 bytes, whatever this says.
   */
  maxResponseBytes?: number
}

/**
 * Resilience values a caller may set. Every field is optional at every level; what is left out
 * takes its default from DEFAULT_RESILIENCE.
 */
export interface ResilienceInput {
  /** Time limit of one request to one server, retries included. Not a limit for the call. */
  requestTimeoutMs?: number
  /** Time limit of each attempt, from sending the request to the last byte of the answer. */
  attemptTimeoutMs?: number
  retries?: Partial<Omit<RetryOptions, 'backoff'>> & { backoff?: Partial<RetryOptions['backoff']> }
  circuitBreaker?: Partial<CircuitBreakerOptions>
  /**
   * Maximum bytes allowed in the response body. Defaults to 100 KB. A calendar response is
   * never read past 10 000 bytes, whatever this says.
   */
  maxResponseBytes?: number
}

/** Client configuration options */
export interface ClientOptions {
  /**
   * Where `stamp` submits digests: https base URLs with no credentials, query or fragment,
   * 16 at most (what one `upgrade` call asks). Defaults to the public aggregators
   * (DEFAULT_CALENDARS).
   */
  calendars?: readonly string[]

  /**
   * Calendars `upgrade` may ask besides the public ones, as exact base URLs (no wildcard). A
   * proof names the calendar that can complete it; one outside the public list is only asked if
   * it is listed here. `calendars` does not imply it: a calendar of your own goes in both.
   * `stamp` counts only the calendars `upgrade` may ask, so one left out here adds nothing to
   * `minimumSuccessfulSubmissions`.
   * A listed calendar is under the same address rule as the rest (see `allowPrivateCalendars`).
   *
   * @default [] (only the public calendars)
   */
  upgradeCalendars?: readonly string[]

  /** Network resilience configuration */
  resilience?: ResilienceInput

  /** Optional logger for observability */
  logger?: Logger

  /**
   * Cancels every call of this client, in flight or made later: each rejects with `AbortError`
   * (`OTS_CLIENT_ABORTED`). A call that brings its own signal is cancelled by either.
   */
  signal?: AbortSignal

  /**
   * How many different calendars the proof must name before `stamp` returns it (default: 2),
   * among those `upgrade` of this client may ask: the public ones and `upgradeCalendars`.
   * An answer counts once and so does a calendar: the same URL twice, or an aggregator next to
   * the calendar behind it, are one. It is redundancy between calendars, not between operators.
   */
  minimumSuccessfulSubmissions?: number

  /**
   * Base URL for the Esplora block explorer used by verify().
   * By default verify() asks Blockstream (https://blockstream.info/api) and requires
   * mempool.space to report the same block. Set this to use a self-hosted or alternative
   * explorer: then only that one is asked, and what it reports is taken as the chain. That
   * holds for any value, the default URL included: leave it unset to keep the second explorer.
   * An https base URL with no credentials, query or fragment; see `allowPrivateEsplora` for an
   * explorer on localhost or on the local network.
   */
  esploraUrl?: string

  /**
   * Lets calendars be at private addresses, and over plain http: the ones in `calendars` and
   * `upgradeCalendars`, and also any public calendar whose name resolves to one.
   *
   * Without it, a connection to a calendar is only opened to a public address: not to a
   * private, loopback, link-local or otherwise reserved one, whether the URL carries the address
   * or a name that resolves to it. The check is made on the address each connection is opened
   * to, so a name that changes after being checked gains nothing. A refusal is a `NetworkError`
   * `OTS_CLIENT_ADDRESS_REFUSED`. It does not know your network: addresses that are public and
   * routed inside your organisation pass, so keep taking calendar URLs from users out of reach
   * or filter egress as well.
   *
   * @default false
   */
  allowPrivateCalendars?: boolean

  /**
   * The same for the block explorer: lets `esploraUrl` be on localhost or on the local
   * network, and over plain http. It does not relax the rule for calendars.
   *
   * @default false
   */
  allowPrivateEsplora?: boolean
}

/** Operation-specific options */
export interface OperationOptions {
  /**
   * Cancels this call: it rejects with `AbortError` (`OTS_CLIENT_ABORTED`), the signal's reason
   * in `cause`, also when the signal was aborted beforehand. `AbortSignal.timeout(ms)` gives the
   * whole call a time limit. The client's own signal, if any, still cancels the call too.
   */
  signal?: AbortSignal
}

/** What `upgrade` takes besides the signal. */
export interface UpgradeOptions extends OperationOptions {
  /**
   * Ask the calendars the proof names even when it already holds a Bitcoin attestation.
   * `upgrade` takes a Bitcoin attestation at its word and stops there; this is the way out when
   * `verify` answered `invalid` with `OTS_CLIENT_ATTESTATION_MISMATCH` for a proof that still
   * names a calendar, which may hold the attestation that does verify. The round is the usual
   * one, errors included; `complete` still means only that the proof holds a Bitcoin attestation.
   *
   * @default false
   */
  askPending?: boolean
}

/**
 * The proof commits to the merkle root of the block that the explorer reports at `blockHeight`.
 *
 * Which block sits at that height is the explorer's word. With the default explorer
 * (blockstream.info) a second one (mempool.space) must report the same block hash; with
 * `esploraUrl`, only that explorer is asked. Proof of work, confirmations and membership in
 * the best chain are not checked: for that, compare `blockHash` with a Bitcoin node you run,
 * or point `esploraUrl` at an explorer backed by one.
 *
 * When the proof has several Bitcoin attestations, this is the lowest block that verifies. A
 * block that could not be checked is never passed over for a higher one: that result is
 * `indeterminate`, so the same proof does not give two different blocks.
 */
export interface VerificationSuccess {
  readonly status: 'verified'
  readonly blockHeight: number
  /** The time the miner wrote in the block header (epoch seconds), not a measured time. */
  readonly blockTime: number
  /** Hash of that block, in the usual display order (64 lowercase hex characters). */
  readonly blockHash: string
}

/**
 * No Bitcoin attestation yet, and the proof names a calendar that has still to confirm it:
 * `upgrade()` later. This is the normal state of a fresh timestamp.
 *
 * In the three results that are not `verified`, `code` is the contract and `reason` a diagnostic
 * for people that may change in any release. New codes may come in a minor version, and the
 * types say so: each `code` admits any other `OTS_CLIENT_…` string besides the ones listed.
 */
export interface VerificationPending {
  readonly status: 'pending'
  readonly code: 'OTS_CLIENT_NOT_CONFIRMED_YET' | LaterCode
  readonly reason: string
}

/**
 * The check was completed and contradicts the proof; asking again will not change it.
 * Every Bitcoin attestation was compared with its block and none matches
 * (`ATTESTATION_MISMATCH`), the file is not the one that was stamped (`FILE_HASH_MISMATCH`),
 * or the bytes are not an .ots proof this client can read (`INVALID_PROOF`).
 */
export interface VerificationInvalid {
  readonly status: 'invalid'
  readonly code:
    | 'OTS_CLIENT_INVALID_PROOF'
    | 'OTS_CLIENT_FILE_HASH_MISMATCH'
    | 'OTS_CLIENT_ATTESTATION_MISMATCH'
    | LaterCode
  readonly reason: string
}

/**
 * The check could not be completed, so the proof is neither confirmed nor contradicted.
 *
 * - `OTS_CLIENT_NO_BITCOIN_ATTESTATION`: the proof has only attestations this client cannot
 *   check (Litecoin, unknown kinds) and no calendar left to ask. Waiting will not help.
 * - `OTS_CLIENT_WEAK_HASH`: the file was hashed with SHA-1 or RIPEMD-160. The attestation is
 *   not checked, and asking again will not change that.
 * - `OTS_CLIENT_TOO_MANY_ATTESTATIONS`: the lowest attestations do not match their blocks and
 *   the proof has more than this client checks in one call.
 * - `OTS_CLIENT_PROOF_TOO_LARGE`: the proof is over 1 MiB and was not read.
 * - `OTS_CLIENT_PROOF_TOO_COSTLY`: reading the proof would take more work than a read may, and
 *   the reading was given up. Asking again will not change that.
 * - Any other code is that of the error that kept the lowest unchecked attestation from being
 *   compared with its block: the explorer could not be reached, has no block at that height
 *   (`OTS_CLIENT_BLOCK_NOT_FOUND`), disagrees with the second one
 *   (`OTS_CLIENT_EXPLORERS_DISAGREE`)… Most of these are worth another try later.
 */
export interface VerificationIndeterminate {
  readonly status: 'indeterminate'
  readonly code:
    | 'OTS_CLIENT_NO_BITCOIN_ATTESTATION'
    | 'OTS_CLIENT_TOO_MANY_ATTESTATIONS'
    | 'OTS_CLIENT_WEAK_HASH'
    | ClientErrorCode
  readonly reason: string
}

/** Result of verify(). Switch on result.status for exhaustive narrowing. */
export type VerificationResult =
  VerificationSuccess | VerificationPending | VerificationInvalid | VerificationIndeterminate

/** Type guard: true when verification succeeded. */
export const isVerified = (r: VerificationResult): r is VerificationSuccess =>
  r.status === 'verified'

type DeepReadonly<T> = { readonly [K in keyof T]: T[K] extends object ? DeepReadonly<T[K]> : T[K] }

// The exported defaults are frozen: every importer in the process holds the same objects, so a
// write to one would reconfigure the clients of all of them. To change a value, pass options.

/**
 * Where a client stamps by default: the public aggregators, the names their operators publish
 * for submitting digests. Each one answers with a pending attestation that names the calendar
 * behind it, which is where `upgrade` asks later. Read-only: pass `calendars` to use others.
 */
export const DEFAULT_CALENDARS: readonly string[] = Object.freeze([
  'https://a.pool.opentimestamps.org', // Peter Todd (alice)
  'https://b.pool.opentimestamps.org', // Peter Todd (bob)
  'https://a.pool.eternitywall.com', // Eternity Wall (finney)
  'https://ots.btc.catallaxy.com', // Catallaxy
])

/** Default resilience configuration. Read-only at every level (Object.freeze is shallow). */
export const DEFAULT_RESILIENCE: DeepReadonly<ResilienceOptions> = Object.freeze({
  requestTimeoutMs: 30000,
  attemptTimeoutMs: 5000,
  retries: Object.freeze({
    enabled: true,
    maxAttempts: 3,
    backoff: Object.freeze({
      strategy: 'exponential',
      initialDelayMs: 200,
      maxDelayMs: 5000,
      jitter: 'full',
    }),
  }),
  circuitBreaker: Object.freeze({
    enabled: false,
    failureThreshold: 5,
    recoveryTimeoutMs: 15000,
  }),
})

/**
 * A calendar named by the proof that was not asked, could not be asked, or whose answer could not
 * be used. Three codes say a calendar was not heard, without the call failing for it:
 * `OTS_CLIENT_CALENDAR_NOT_ALLOWED` (outside the client's list), `OTS_CLIENT_TOO_MANY_CALENDARS`
 * (past the 16 one call asks) and, in a browser, `OTS_CLIENT_ANSWER_UNREADABLE`.
 */
export interface UpgradeFailure {
  /** The calendar URL as the proof names it. */
  calendar: string
  /**
   * Why. Normally an error of this SDK: narrow it with
   * `error instanceof OpenTimestampsClientError` to read its `code`.
   */
  error: Error
}

/**
 * What one round of `upgrade` left. `Bytes` is `Buffer` in the Node client and `Uint8Array` in
 * the browser one.
 */
export interface UpgradeResult<Bytes extends Uint8Array = Uint8Array> {
  /** The proof to keep: the merged one when `changed`, otherwise a copy of the one given. */
  proof: Bytes
  /**
   * The proof holds a Bitcoin attestation. Nothing was checked against the chain: only `verify`
   * says whether that attestation is true.
   */
  complete: boolean
  /** This round added something to the proof. It can be `true` without `complete`. */
  changed: boolean
  /**
   * Calendars the proof names that failed or were not asked, in a round that did not reject.
   * Not empty does not mean something went wrong: see the codes in `UpgradeFailure`.
   * Of the calendars that were not asked it holds the first 16: when the proof names more, the
   * message of the last of them says how many.
   */
  failures: readonly UpgradeFailure[]
}
