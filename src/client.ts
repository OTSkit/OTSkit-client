/**
 * Main OpenTimestamps Client SDK
 */

// Named, not the global, which Deno gives only to code installed as a package. The types
// stay the global Buffer, the one a caller's code names.
import { Buffer as NodeBuffer } from 'node:buffer'
import {
  ClientOptions,
  OperationOptions,
  UpgradeOptions,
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
 * The OpenTimestamps client for Node.js: stamps a digest with the public calendars, asks them
 * later for the Bitcoin attestation, and checks a proof against the block the explorers report.
 * Every request has time limits and retries (see `ResilienceOptions`).
 *
 * @example
 * ```ts
 * import { OpenTimestampsClient, hashFile } from '@otskit/client'
 *
 * const client = new OpenTimestampsClient()
 *
 * // Stamp the digest of a file: a pending proof comes back
 * const digest = await hashFile('contract.pdf')
 * const pending = await client.stamp(digest)
 *
 * // Later (Bitcoin typically takes an hour or more), ask the calendars once
 * const { proof, complete } = await client.upgrade(pending)
 *
 * // Once complete, check it against the chain and against the file
 * if (complete) {
 *   const result = await client.verify(proof, digest)
 *   if (result.status === 'verified') console.log(`In block ${result.blockHeight}`)
 * }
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
   * Create a new OpenTimestamps client. Nothing is sent until a method is called.
   *
   * @param options Client configuration options
   *
   * @throws {ValidationError} `OTS_CLIENT_INVALID_ARGUMENT` for a wrong option, naming it: a URL
   *   that is not an https base URL, an empty `calendars`, a `minimumSuccessfulSubmissions`
   *   above the number of calendars, a time limit out of range…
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
   * @returns The .ots proof, normally with one pending attestation per calendar that answered
   *
   * @throws {ValidationError} If the hash is invalid
   * @throws {StampError} If the answers name fewer calendars that `upgrade` may ask than
   *   `minimumSuccessfulSubmissions` (one outside `upgradeCalendars` and the public list is not counted),
   *   or none could be used (see `failedSubmissions`); `partialProof` keeps what did arrive
   * @throws {AbortError} `OTS_CLIENT_ABORTED` if the signal aborts the call, even when enough
   *   calendars had already answered
   *
   * @example
   * ```ts
   * import { writeFile } from 'node:fs/promises'
   * import { OpenTimestampsClient, hashBuffer } from '@otskit/client'
   *
   * const client = new OpenTimestampsClient()
   * const digest = hashBuffer(new TextEncoder().encode('my data'))
   * await writeFile('my-data.ots', await client.stamp(digest))
   * ```
   */
  async stamp(hash: Uint8Array | string, options?: OperationOptions): Promise<Buffer> {
    const signal = this.#signalFor(options)

    const bytes = await orchestrateStamp(
      hash,
      this.#calendars,
      this.#upgradeAllowed,
      this.#networkLayer,
      this.#logger,
      signal,
      this.#minimumSuccessfulSubmissions
    )
    return NodeBuffer.from(bytes)
  }

  /**
   * Ask, once and at the same time, the calendars a proof without Bitcoin names for what they
   * have, and merge it. One call asks 16 questions at most (a question is one calendar and one
   * commitment, asked once, however the proof spells the calendar's URL), the first 16 of the
   * proof in every call; a proof of more than 1 MiB is not read.
   *
   * "Not yet" is not an error: when every calendar answers and none has anything new, the
   * result is the same proof with `complete: false` and `changed: false`. Ask again later
   * (Bitcoin typically takes an hour or more after stamping).
   *
   * @param incompleteProof The .ots proof returned by stamp() or by an earlier upgrade()
   * @param options `signal`, and `askPending` to ask the calendars of a proof that already
   *   holds a Bitcoin attestation (one `verify` found `invalid` with
   *   `OTS_CLIENT_ATTESTATION_MISMATCH`); without it such a proof is returned with no request
   * @returns The proof to keep, whether it now holds a Bitcoin attestation (`complete`), whether
   *   this round added anything (`changed`) and the calendars that failed (`failures`).
   *   `complete` is not a verification: only verify() checks the attestation against the chain.
   *
   * @throws {ValidationError} If the proof format is invalid, `OTS_CLIENT_PROOF_TOO_COSTLY`, or `OTS_CLIENT_PROOF_TOO_LARGE`
   * @throws {UpgradeError} `OTS_CLIENT_UPGRADE_FAILED` when nothing new came and at least one
   *   calendar that was asked failed (see `failures`); `OTS_CLIENT_NO_CALENDAR_TO_ASK` when the
   *   proof names no calendar this client may ask
   * @throws {AbortError} `OTS_CLIENT_ABORTED` if the signal aborts the round
   *
   * @example
   * ```ts
   * import { readFile, writeFile } from 'node:fs/promises'
   * import { OpenTimestampsClient } from '@otskit/client'
   *
   * const client = new OpenTimestampsClient()
   * const path = 'my-data.ots'
   * const { proof, complete, changed } = await client.upgrade(await readFile(path))
   * if (changed) await writeFile(path, proof)
   * if (!complete) console.log('Not yet: ask again later')
   * ```
   */
  async upgrade(
    incompleteProof: Uint8Array,
    options?: UpgradeOptions
  ): Promise<UpgradeResult<Buffer>> {
    const signal = this.#signalFor(options)

    return orchestrateUpgrade(
      incompleteProof,
      this.#upgradeAllowed,
      this.#networkLayer,
      this.#logger,
      signal,
      boolean(options?.askPending, 'options.askPending', false)
    )
  }

  /**
   * Verify a complete timestamp proof against the Bitcoin block the block explorers report:
   * which block sits at a height is their word. See `VerificationSuccess` for what `verified`
   * does and does not guarantee.
   *
   * @param proof The complete .ots proof with Bitcoin attestation
   * @param originalDataHash Optional: the original data hash to verify against. Without it the
   *   proof is checked against the chain, but not against any document.
   * @param options Operation-specific options
   * @returns What could be said about the proof. Bytes that are not an .ots file are `invalid`;
   *   a proof with no Bitcoin attestation that names a calendar still to confirm is `pending`:
   *   calendars are not asked, so call upgrade() first and verify the proof it returns. A proof
   *   this client cannot check either way is `indeterminate` (see `VerificationIndeterminate`).
   *
   * @throws {ValidationError} `OTS_CLIENT_INVALID_ARGUMENT` for a wrong argument or option
   * @throws {AbortError} `OTS_CLIENT_ABORTED` if the signal aborts the check
   *
   * @example
   * ```ts
   * import { readFile } from 'node:fs/promises'
   * import { OpenTimestampsClient, hashFile } from '@otskit/client'
   *
   * const client = new OpenTimestampsClient()
   * const completeProof = await readFile('contract.pdf.ots')
   * const result = await client.verify(completeProof, await hashFile('contract.pdf'))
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
   * Get the current state of the circuit breaker for a calendar or an explorer
   * Useful for monitoring and debugging
   *
   * @param calendarUrl The base URL of the server to check
   * @returns Circuit state: 'CLOSED', 'OPEN', or 'HALF_OPEN'; undefined if nothing was asked of
   * that server yet, after a reset, or when the circuit breaker is not enabled (it is off by
   * default)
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
