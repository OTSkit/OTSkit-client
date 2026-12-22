/**
 * Browser entry for @otskit/client. Exposes the stamp path (hash a file, submit to calendars, get
 * a pending .ots) and the upgrade path (query calendars to complete a pending .ots). verify stays
 * Node-only and is never imported here, so node:crypto / node:http / Esplora cannot reach the
 * browser bundle. A browser gives a page no say over the address a name resolves to: here the
 * protection is that the destinations are fixed https names and the public calendar list.
 */
import { ResilientNetworkLayer } from './network/resilience.js'
import { orchestrateStamp } from './core/stamp.js'
import { upgradeProofBytes } from './core/upgrade-core.js'
import { DEFAULT_CALENDAR_WHITELIST } from './network/calendar.js'
import { DEFAULT_RESILIENCE } from './types.js'
import {
  boolean,
  checkLogger,
  checkSignal,
  optionsBag,
  resolveMinimumSubmissions,
} from './core/options.js'
import type { Logger, OperationOptions, UpgradeOptions, UpgradeResult } from './types.js'

export { hashBytes, hashBlob } from './utils/hash-web.js'
export { bytesToHex } from './utils/hex.js'
export type {
  Logger,
  OperationOptions,
  UpgradeFailure,
  UpgradeOptions,
  UpgradeResult,
} from './types.js'

// Every error class this entry can hand a page, to tell them apart with instanceof or .code.
// The circuit breaker is off here, a block explorer is never asked and "not found" is the
// `complete: false` of upgrade, so their classes are not among them.
export type {
  ClientErrorCode,
  ClientErrorOptions,
  NetworkErrorOptions,
  StampErrorOptions,
} from './errors.js'
export {
  OpenTimestampsClientError,
  ValidationError,
  StampError,
  UpgradeError,
  AbortError,
  NetworkError,
  TimeoutError,
  SizeLimitExceededError,
} from './errors.js'

/** The signal of one call. Rejects a call whose options are malformed. */
function signalOf(options: OperationOptions | undefined): AbortSignal | undefined {
  return checkSignal(optionsBag(options, 'options').signal, 'options.signal')
}

/** Calendars confirmed to accept browser-origin CORS requests (verified 2026-07-28). */
export const BROWSER_CALENDARS: readonly string[] = Object.freeze([
  'https://a.pool.opentimestamps.org',
  'https://b.pool.opentimestamps.org',
  'https://a.pool.eternitywall.com',
])

export interface BrowserClientOptions {
  /**
   * How many different calendars the proof must name before `stamp` returns it: 1 to 3.
   *
   * @default 2
   */
  minimumSuccessfulSubmissions?: number
  /** An object with debug, info, warn and error. The digest that is stamped is never logged. */
  logger?: Logger
}

/**
 * The OpenTimestamps client for a web page: `stamp` a digest with the public aggregators and
 * `upgrade` the pending .ots later. Bytes are `Uint8Array`. There is no `verify` here.
 *
 * @example
 * ```ts
 * import { OpenTimestampsBrowserClient, hashBlob } from '@otskit/client/browser'
 *
 * const client = new OpenTimestampsBrowserClient()
 * export const stampFile = async (file: File): Promise<Uint8Array> =>
 *   client.stamp(await hashBlob(file))
 * ```
 */
export class OpenTimestampsBrowserClient {
  // Immutable allowlist: no arbitrary-URL option is exposed on purpose. An attacker-supplied URL
  // could make a visitor's browser fire requests into their own local network (CORS blocks
  // reading the response, not sending the request).
  readonly #calendars = BROWSER_CALENDARS
  readonly #minSubs: number
  readonly #layer: ResilientNetworkLayer
  readonly #logger: Logger | undefined

  /** @throws {ValidationError} `OTS_CLIENT_INVALID_ARGUMENT` for a wrong option. */
  constructor(options: BrowserClientOptions = {}) {
    const given = optionsBag(options, 'options')
    const logger = checkLogger(given.logger)
    this.#minSubs = resolveMinimumSubmissions(
      given.minimumSuccessfulSubmissions,
      this.#calendars.length
    )
    this.#logger = logger
    this.#layer = new ResilientNetworkLayer(DEFAULT_RESILIENCE, this.#logger)
  }

  /**
   * hash: 32-byte Uint8Array or 64-char hex. Returns the pending .ots as Uint8Array.
   * Throws ValidationError for a wrong digest and StampError when the answers name fewer
   * calendars of the public list than `minimumSuccessfulSubmissions`; its `partialProof` keeps what did arrive.
   * `options.signal` cancels the call: it rejects with `AbortError` (`OTS_CLIENT_ABORTED`).
   */
  async stamp(hash: Uint8Array | string, options?: OperationOptions): Promise<Uint8Array> {
    return orchestrateStamp(
      hash,
      this.#calendars,
      DEFAULT_CALENDAR_WHITELIST,
      this.#layer,
      this.#logger,
      signalOf(options),
      this.#minSubs
    )
  }

  /**
   * proof: a pending .ots as bytes. Asks, once, the calendars it references (allowlisted) and
   * resolves with the proof to keep, whether it now holds a Bitcoin attestation (`complete`),
   * whether the round added anything (`changed`) and the calendars that failed (`failures`).
   * "Not yet" is `complete: false, changed: false`, the normal state until Bitcoin mines the
   * commitment (typically an hour or more after stamping). The public calendars say "not yet"
   * without CORS permission, so a page cannot read it, nor tell it from a calendar that is down:
   * such a calendar is listed in `failures` with `OTS_CLIENT_ANSWER_UNREADABLE` and the round
   * still resolves. Throws UpgradeError when nothing new came and a calendar failed any other
   * way, or when the proof names no calendar that may be asked.
   * `options.signal` cancels the round: it rejects with `AbortError` (`OTS_CLIENT_ABORTED`).
   * A proof that already holds a Bitcoin attestation is returned with no request, unless
   * `options.askPending` is true: then its pending calendars are asked all the same.
   */
  async upgrade(proof: Uint8Array, options?: UpgradeOptions): Promise<UpgradeResult> {
    return upgradeProofBytes(
      proof,
      DEFAULT_CALENDAR_WHITELIST,
      this.#layer,
      this.#logger,
      signalOf(options),
      boolean(options?.askPending, 'options.askPending', false)
    )
  }
}
