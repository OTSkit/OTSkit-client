/**
 * Main OpenTimestamps Client SDK
 */

import { ClientOptions, OperationOptions, VerificationResult, DEFAULT_CALENDARS } from './types.js'
import { ValidationError } from './errors.js'
import { InternalClientOptions } from './internal.js'
import { ResilientNetworkLayer } from './network/resilience.js'
import { orchestrateStamp, orchestrateUpgrade, orchestrateVerify } from './core/orchestration.js'
import { assertSafeCalendarUrl } from './security/ssrf.js'
import {
  boolean,
  checkLogger,
  checkSignal,
  optionsBag,
  resolveCalendars,
  resolveMinimumSubmissions,
} from './core/options.js'

/**
 * OpenTimestamps Client SDK
 *
 * Provides a high-level interface for interacting with OpenTimestamps calendars
 * with built-in resilience patterns (timeout, retry, circuit breaker)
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
  private readonly calendars: readonly string[]
  private readonly networkLayer: ResilientNetworkLayer
  private readonly logger?: ClientOptions['logger']
  private readonly globalSignal?: AbortSignal
  private readonly minimumSuccessfulSubmissions: number
  private readonly allowPrivateCalendars: boolean
  private readonly esploraUrl: string | undefined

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
    this.calendars = resolveCalendars(given.calendars, DEFAULT_CALENDARS)
    this.minimumSuccessfulSubmissions = resolveMinimumSubmissions(
      given.minimumSuccessfulSubmissions,
      this.calendars.length
    )
    this.allowPrivateCalendars = boolean(
      given.allowPrivateCalendars,
      'allowPrivateCalendars',
      false
    )
    if (given.esploraUrl !== undefined && typeof given.esploraUrl !== 'string') {
      throw new ValidationError('esploraUrl must be a string')
    }
    this.esploraUrl = given.esploraUrl
    const signal = checkSignal(given.signal)
    this.networkLayer =
      (options as InternalClientOptions)._networkLayer ??
      new ResilientNetworkLayer(options.resilience, logger)

    if (logger !== undefined) this.logger = logger
    if (signal !== undefined) this.globalSignal = signal
    if (given.calendars === undefined) this.logger?.info('No calendars provided, using defaults')
    this.logger?.info(`OpenTimestamps client initialized with ${this.calendars.length} calendars`)
  }

  /** The signal of one call, or the client's. Rejects a call whose options are malformed. */
  private signalFor(options: OperationOptions | undefined): AbortSignal | undefined {
    return checkSignal(optionsBag(options, 'options').signal, 'options.signal') ?? this.globalSignal
  }

  /**
   * Create a timestamp by submitting a hash to calendar servers
   *
   * @param hash SHA-256 hash of the data to timestamp (as Buffer or hex string)
   * @param options Operation-specific options
   * @returns Initial .ots proof with pending attestations
   *
   * @throws {ValidationError} If the hash is invalid
   * @throws {StampError} If submission fails to all calendars
   * @throws {NetworkError} If network errors occur
   *
   * @example
   * ```typescript
   * const hash = crypto.createHash('sha256').update('my data').digest()
   * const otsProof = await client.stamp(hash)
   * // Save otsProof to database as Buffer
   * ```
   */
  async stamp(hash: Buffer | string, options?: OperationOptions): Promise<Buffer> {
    const signal = this.signalFor(options)
    const allowPrivate = this.allowPrivateCalendars

    const bytes = await orchestrateStamp(
      hash,
      this.calendars,
      this.networkLayer,
      (url) => assertSafeCalendarUrl(url, { allowPrivate }),
      this.logger,
      signal,
      this.minimumSuccessfulSubmissions
    )
    return Buffer.from(bytes)
  }

  /**
   * Upgrade an incomplete timestamp proof by querying calendars for Bitcoin confirmation
   *
   * @param incompleteProof The initial .ots proof returned by stamp()
   * @param options Operation-specific options
   * @returns Upgraded .ots proof with Bitcoin attestation (if available)
   *
   * @throws {ValidationError} If the proof format is invalid
   * @throws {UpgradeError} If no calendar has confirmed the timestamp yet
   * @throws {NetworkError} If network errors occur
   *
   * @example
   * ```typescript
   * // Proof already has pending attestations from stamp()
   * const upgradedProof = await client.upgrade(incompleteProof)
   *
   * // If upgrade throws UpgradeError, Bitcoin hasn't confirmed yet
   * // Retry later (typically ~60 minutes after stamp)
   * ```
   */
  async upgrade(incompleteProof: Buffer, options?: OperationOptions): Promise<Buffer> {
    const signal = this.signalFor(options)

    return orchestrateUpgrade(
      incompleteProof,
      this.calendars,
      this.networkLayer,
      this.logger,
      signal
    )
  }

  /**
   * Verify a complete timestamp proof against the Bitcoin blockchain
   *
   * @param proof The complete .ots proof with Bitcoin attestation
   * @param originalDataHash Optional: the original data hash to verify against
   * @returns Verification result with block details
   *
   * @example
   * ```typescript
   * const result = await client.verify(completeProof, originalHash)
   *
   * if (result.valid) {
   *   console.log(`Timestamp confirmed in Bitcoin block ${result.blockHeight}`)
   *   console.log(`Block timestamp: ${new Date(result.timestamp! * 1000)}`)
   * } else {
   *   console.error(`Verification failed: ${result.error}`)
   * }
   * ```
   */
  async verify(proof: Buffer, originalDataHash?: Buffer | string): Promise<VerificationResult> {
    return orchestrateVerify(
      proof,
      this.networkLayer,
      originalDataHash,
      this.logger,
      this.globalSignal,
      this.esploraUrl
    )
  }

  /**
   * Get the current state of the circuit breaker for a calendar
   * Useful for monitoring and debugging
   *
   * @param calendarUrl The calendar URL to check
   * @returns Circuit state: 'CLOSED', 'OPEN', or 'HALF_OPEN' (undefined if not yet initialized)
   */
  getCircuitState(calendarUrl: string): 'CLOSED' | 'OPEN' | 'HALF_OPEN' | undefined {
    return this.networkLayer.getCircuitState(calendarUrl)
  }

  /**
   * Reset the circuit breaker for a specific calendar
   * Use this to manually recover a calendar that has been marked as failing
   *
   * @param calendarUrl The calendar URL to reset
   */
  resetCircuit(calendarUrl: string): void {
    this.logger?.info(`Manually resetting circuit breaker for ${calendarUrl}`)
    this.networkLayer.resetCircuit(calendarUrl)
  }

  /**
   * Reset all circuit breakers
   * Use this to clear all failure states
   */
  resetAllCircuits(): void {
    this.logger?.info('Manually resetting all circuit breakers')
    this.networkLayer.resetAllCircuits()
  }
}
