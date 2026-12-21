/**
 * Main OpenTimestamps Client SDK
 */

import {
  ClientOptions,
  OperationOptions,
  UpgradeResult,
  VerificationResult,
  DEFAULT_CALENDARS,
} from './types.js'
import { ResilientNetworkLayer, USER_AGENT } from './network/resilience.js'
import { orchestrateStamp, orchestrateUpgrade, orchestrateVerify } from './core/orchestration.js'
import { nodeTransport } from './adapters/node-http.js'
import { isPublicAddress } from './security/addresses.js'
import {
  DEFAULT_CALENDAR_PATTERNS,
  DEFAULT_CALENDAR_WHITELIST,
  UrlWhitelist,
} from './network/calendar.js'
import {
  baseUrl,
  boolean,
  checkLogger,
  checkSignal,
  optionsBag,
  resolveCalendars,
  resolveMinimumSubmissions,
  resolveUpgradeCalendars,
} from './core/options.js'

/**
 * OpenTimestamps Client SDK
 *
 * Provides a high-level interface for interacting with OpenTimestamps calendars
 * with built-in resilience patterns (time limits, retry, circuit breaker)
 *
 * @example
 * ```typescript
 * const client = new OpenTimestampsClient({
 *   calendars: ['https://alice.btc.calendar.opentimestamps.org']
 * })
 *
 * // Create timestamp
 * const fileHash = Buffer.from('a'.repeat(64), 'hex')
 * const otsProof = await client.stamp(fileHash)
 *
 * // Later, upgrade to get Bitcoin confirmation
 * const upgradedProof = await client.upgrade(otsProof)
 *
 * // Verify the timestamp
 * const result = await client.verify(upgradedProof, fileHash)
 * console.log(`Confirmed in block ${result.blockHeight}`)
 * ```
 */
export class OpenTimestampsClient {
  readonly #calendars: readonly string[]
  /** What a proof may send `upgrade` to: the public calendars and the ones this client lists. */
  readonly #upgradeAllowed: UrlWhitelist
  /** Sends to calendars; opens connections to private addresses only with `allowPrivateCalendars`. */
  readonly #networkLayer: ResilientNetworkLayer
  /** The same layer for block explorers: its connections go by `allowPrivateEsplora`. */
  readonly #explorers: ResilientNetworkLayer
  readonly #logger: ClientOptions['logger']
  readonly #globalSignal: AbortSignal | undefined
  readonly #minimumSuccessfulSubmissions: number
  readonly #esploraUrl: string | undefined

  /**
   * Create a new OpenTimestamps client
   *
   * @param options Client configuration options
   */
  constructor(options: ClientOptions = {}) {
    // Everything is validated before the first log line and before anything is stored: an
    // invalid option fails here, naming the field, and not later inside stamp() or a timer.
    const given = optionsBag(options, 'options')
    const logger = checkLogger(given.logger)
    const privateCalendars = boolean(given.allowPrivateCalendars, 'allowPrivateCalendars', false)
    const privateEsplora = boolean(given.allowPrivateEsplora, 'allowPrivateEsplora', false)
    this.#calendars = resolveCalendars(given.calendars, DEFAULT_CALENDARS, privateCalendars)
    const own = resolveUpgradeCalendars(given.upgradeCalendars, privateCalendars)
    this.#upgradeAllowed =
      own.length === 0
        ? DEFAULT_CALENDAR_WHITELIST
        : new UrlWhitelist([...DEFAULT_CALENDAR_PATTERNS, ...own])
    this.#minimumSuccessfulSubmissions = resolveMinimumSubmissions(
      given.minimumSuccessfulSubmissions,
      this.#calendars.length
    )
    this.#esploraUrl =
      given.esploraUrl === undefined
        ? undefined
        : baseUrl(given.esploraUrl, 'esploraUrl', privateEsplora)
    const signal = checkSignal(given.signal)
    // Every connection of a layer is opened under its rule, whoever named the server: the
    // options, a proof or this package.
    const under = (allowPrivate: boolean) =>
      nodeTransport(allowPrivate ? undefined : isPublicAddress)
    this.#networkLayer = new ResilientNetworkLayer(
      options.resilience,
      logger,
      USER_AGENT,
      under(privateCalendars)
    )
    this.#explorers = this.#networkLayer.through(under(privateEsplora))
    this.#logger = logger
    this.#globalSignal = signal
    if (given.calendars === undefined) this.#logger?.info('No calendars provided, using defaults')
    this.#logger?.info(`OpenTimestamps client initialized with ${this.#calendars.length} calendars`)
  }

  /**
   * What cancels one call: its own signal, the client's, or either when both exist. Rejects a
   * call whose options are malformed.
   */
  #signalFor(options: OperationOptions | undefined): AbortSignal | undefined {
    const own = checkSignal(optionsBag(options, 'options').signal, 'options.signal')
    const shared = this.#globalSignal
    return own !== undefined && shared !== undefined
      ? AbortSignal.any([shared, own])
      : (own ?? shared)
  }

  /**
   * Create a timestamp by submitting a hash to calendar servers
   *
   * @param hash SHA-256 hash of the data to timestamp (32 bytes as a Uint8Array, a Buffer being one, or 64 hex characters)
   * @param options Operation-specific options
   * @returns Initial .ots proof with pending attestations
   *
   * @throws {ValidationError} If the hash is invalid
   * @throws {StampError} If the answers name fewer calendars than `minimumSuccessfulSubmissions`,
   *   or none could be used (see `failedSubmissions`); `partialProof` keeps what did arrive
   * @throws {AbortError} `OTS_CLIENT_ABORTED` if the signal aborts the call, even when enough
   *   calendars had already answered
   *
   * @example
   * ```typescript
   * const hash = crypto.createHash('sha256').update('my data').digest()
   * const otsProof = await client.stamp(hash)
   * // Save otsProof to database as Buffer
   * ```
   */
  async stamp(hash: Uint8Array | string, options?: OperationOptions): Promise<Buffer> {
    const signal = this.#signalFor(options)

    const bytes = await orchestrateStamp(
      hash,
      this.#calendars,
      this.#networkLayer,
      this.#logger,
      signal,
      this.#minimumSuccessfulSubmissions
    )
    return Buffer.from(bytes)
  }

  /**
   * Ask, once and at the same time, the calendars a proof without Bitcoin names for what they
   * have, and merge it. One call asks 16 calendars at most, each once per commitment; a proof of
   * more than 1 MiB is not read.
   *
   * "Not yet" is not an error: when every calendar answers and none has anything new, the
   * result is the same proof with `complete: false` and `changed: false`. Ask again later
   * (Bitcoin typically takes an hour or more after stamping).
   *
   * @param incompleteProof The .ots proof returned by stamp() or by an earlier upgrade()
   * @param options Operation-specific options
   * @returns The proof to keep, whether it now holds a Bitcoin attestation (`complete`), whether
   *   this round added anything (`changed`) and the calendars that failed (`failures`).
   *   `complete` is not a verification: only verify() checks the attestation against the chain.
   *
   * @throws {ValidationError} If the proof format is invalid, or `OTS_CLIENT_PROOF_TOO_LARGE`
   * @throws {UpgradeError} `OTS_CLIENT_UPGRADE_FAILED` when nothing new came and at least one
   *   calendar that was asked failed (see `failures`); `OTS_CLIENT_NO_CALENDAR_TO_ASK` when the
   *   proof names no calendar this client may ask
   * @throws {AbortError} `OTS_CLIENT_ABORTED` if the signal aborts the round
   *
   * @example
   * ```typescript
   * const { proof, complete, changed } = await client.upgrade(incompleteProof)
   * if (changed) await writeFile(path, proof)
   * if (!complete) retryLater()
   * ```
   */
  async upgrade(
    incompleteProof: Uint8Array,
    options?: OperationOptions
  ): Promise<UpgradeResult<Buffer>> {
    const signal = this.#signalFor(options)

    return orchestrateUpgrade(
      incompleteProof,
      this.#upgradeAllowed,
      this.#networkLayer,
      this.#logger,
      signal
    )
  }

  /**
   * Verify a complete timestamp proof against the Bitcoin block a block explorer reports.
   * See `VerificationSuccess` for what `verified` does and does not guarantee.
   *
   * @param proof The complete .ots proof with Bitcoin attestation
   * @param originalDataHash Optional: the original data hash to verify against. Without it the
   *   proof is checked against the chain, but not against any document.
   * @param options Operation-specific options
   * @returns What could be said about the proof. Bytes that are not an .ots file are `invalid`;
   *   a proof with no Bitcoin attestation yet is `pending`: calendars are not asked, so call
   *   upgrade() first and verify the proof it returns.
   *
   * @throws {ValidationError} `OTS_CLIENT_INVALID_ARGUMENT` for a wrong argument or option
   * @throws {AbortError} `OTS_CLIENT_ABORTED` if the signal aborts the check
   *
   * @example
   * ```typescript
   * const result = await client.verify(completeProof, originalHash)
   *
   * if (result.status === 'verified') {
   *   console.log(`Block ${result.blockHeight}, ${new Date(result.blockTime * 1000)}`)
   * } else {
   *   console.error(`${result.status} (${result.code}): ${result.reason}`)
   * }
   * ```
   */
  async verify(
    proof: Uint8Array,
    originalDataHash?: Uint8Array | string,
    options?: OperationOptions
  ): Promise<VerificationResult> {
    return orchestrateVerify(
      proof,
      this.#explorers,
      originalDataHash,
      this.#logger,
      this.#signalFor(options),
      this.#esploraUrl
    )
  }

  /**
   * Get the current state of the circuit breaker for a calendar
   * Useful for monitoring and debugging
   *
   * @param calendarUrl The calendar URL to check
   * @returns Circuit state: 'CLOSED', 'OPEN', or 'HALF_OPEN'; undefined if nothing was asked of
   * that server yet or the circuit breaker is not enabled (it is off by default)
   */
  getCircuitState(calendarUrl: string): 'CLOSED' | 'OPEN' | 'HALF_OPEN' | undefined {
    return this.#networkLayer.getCircuitState(calendarUrl)
  }

  /**
   * Reset the circuit breaker for a specific calendar
   * Use this to manually recover a calendar that has been marked as failing
   *
   * @param calendarUrl The calendar URL to reset
   */
  resetCircuit(calendarUrl: string): void {
    this.#logger?.info(`Manually resetting circuit breaker for ${calendarUrl}`)
    this.#networkLayer.resetCircuit(calendarUrl)
  }

  /**
   * Reset all circuit breakers
   * Use this to clear all failure states
   */
  resetAllCircuits(): void {
    this.#logger?.info('Manually resetting all circuit breakers')
    this.#networkLayer.resetAllCircuits()
  }
}
