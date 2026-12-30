/**
 * Esplora/Blockstream explorer client for on-chain verification.
 */
// Named, not the global: Deno gives the global only to code installed as a package.
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { verifyAgainstRawHeader, VerificationError } from '@otskit/core'
import type { Attestation } from '@otskit/core'
import { nodeTransport } from '../adapters/node-http.js'
import { isPublicAddress } from '../security/addresses.js'
import { baseUrl, boolean, checkLogger, checkSignal, optionsBag } from '../core/options.js'
import { ResilientNetworkLayer, USER_AGENT } from './resilience.js'
import type { FetchResponse } from '../adapters/fetch-adapter.js'
import { byteCount, hexToBytes, isBytes } from '../utils/hex.js'
import type { Logger, ResilienceInput } from '../types.js'
import {
  EsploraResponseError,
  NetworkError,
  OpenTimestampsClientError,
  ValidationError,
} from '../errors.js'

/** Default public Esplora explorer (Bitcoin mainnet). */
export const PUBLIC_ESPLORA_URL = 'https://blockstream.info/api'

/**
 * A second public explorer, run by another operator. With the default explorer, `verify` only
 * accepts a block that this one reports too. Not exported: a caller who sets `esploraUrl` has
 * chosen the source and is asked nothing else.
 */
export const WITNESS_ESPLORA_URL = 'https://mempool.space/api'

/** Maximum size of an Esplora response (DoS defense). A block hash or a header is under 200 bytes. */
export const MAX_ESPLORA_RESPONSE_SIZE = 100_000

/** Raw Bitcoin block header is always exactly 80 bytes. */
const RAW_HEADER_SIZE = 80

/** The commitment an attestation is checked with: the merkle root of a block. */
const MERKLE_ROOT_SIZE = 32

/** The kinds of attestation there are. Only the first two name a block. */
const KINDS: readonly string[] = ['bitcoin', 'litecoin', 'pending', 'unknown']

/** Block hash / merkle root: 64-character hex string. */
const HEX64_RE = /^[0-9a-f]{64}$/i

export interface EsploraClientOptions {
  /**
   * Base URL of the explorer (defaults to Blockstream): https, with no credentials, query or
   * fragment. Useful for pointing to a Litecoin Esplora.
   */
  url?: string
  /**
   * Lets the explorer be at a private address (a node on localhost or on the local network),
   * and over plain http. Without it a connection is only opened to a public address.
   *
   * @default false
   */
  allowPrivate?: boolean
  /** Timeouts, retries and circuit breaker of this explorer's requests. Defaults as in the client. */
  resilience?: ResilienceInput
  /** Receives what this explorer is asked and what fails. */
  logger?: Logger
}

// Lets this package hand an explorer the network layer of its client. The key never leaves the
// package, so a caller cannot plant a layer through the options.
const LAYER = Symbol('networkLayer')
type WithLayer = EsploraClientOptions & { [LAYER]?: ResilientNetworkLayer }

/** An explorer that sends its requests through an existing network layer. Not exported. */
export function esploraOver(
  networkLayer: ResilientNetworkLayer,
  options: EsploraClientOptions = {}
): EsploraClient {
  return new EsploraClient({ ...options, [LAYER]: networkLayer } as EsploraClientOptions)
}

/**
 * sha256d in Bitcoin display format: sha256(sha256(data)) reversed as lowercase hex.
 * Used to self-authenticate a raw block header against its block hash.
 */
function sha256dDisplayHex(data: Uint8Array): string {
  const first = createHash('sha256').update(data).digest()
  const second = createHash('sha256').update(first).digest()
  return Buffer.from(second).reverse().toString('hex')
}

/**
 * Asks one Esplora block explorer, with its own time limits and retries. For checking an
 * attestation against a source of your choice with `verifyTimestampAttestation`; `verify()` of
 * the client needs none of this.
 */
export class EsploraClient {
  readonly #url: string
  readonly #networkLayer: ResilientNetworkLayer
  readonly #logger: Logger | undefined

  /**
   * @throws {ValidationError} For a wrong option, and for the `(networkLayer, options)` form of
   *   0.7, which would otherwise ask the default explorer whatever URL was meant.
   */
  constructor(options: EsploraClientOptions = {}) {
    // 0.7 took (networkLayer, options). Read as options, that form would query the default
    // explorer whatever URL was meant, so it is refused.
    if (
      arguments.length > 1 ||
      typeof (options as { request?: unknown } | null)?.request === 'function'
    ) {
      throw new ValidationError(
        'EsploraClient takes one options object: new EsploraClient({ url, resilience, logger })'
      )
    }
    // Checked before anything is read: a string given as the options has no `url`, and would
    // ask the default explorer whatever URL was meant.
    const bag = optionsBag(options, 'options')
    const logger = checkLogger(bag.logger)
    const allowPrivate = boolean(bag.allowPrivate, 'allowPrivate', false)
    const given = (options as WithLayer)[LAYER]
    // The client that hands over its layer has already checked the URL under its own options.
    // Only a URL left out selects the default: any other value is checked as a URL.
    const raw = baseUrl(
      bag.url === undefined ? PUBLIC_ESPLORA_URL : bag.url,
      'url',
      allowPrivate || given !== undefined
    )
    this.#networkLayer =
      given ??
      new ResilientNetworkLayer(
        options.resilience,
        logger,
        USER_AGENT,
        nodeTransport(allowPrivate ? undefined : isPublicAddress)
      )
    this.#url = raw.replace(/\/+$/, '')
    this.#logger = logger
  }

  /**
   * Returns the block hash (64-char hex, lowercase) at the given height.
   *
   * @throws {ValidationError} If the height is not a non-negative safe integer
   * @throws {NetworkError} `OTS_CLIENT_BLOCK_NOT_FOUND` when the explorer has no block there,
   *   or the code of whatever kept it from answering
   */
  async blockHash(height: number, signal?: AbortSignal): Promise<string> {
    checkSignal(signal)
    if (!Number.isSafeInteger(height) || height < 0) {
      // The height is not quoted: writing a symbol as text throws.
      throw new ValidationError('block height must be a non-negative safe integer')
    }
    this.#logger?.debug(`Esplora block-height ${height}`)
    return this.#networkLayer
      .request(
        this.#url,
        {
          url: `${this.#url}/block-height/${height}`,
          method: 'GET',
          headers: { Accept: 'text/plain' },
          maxResponseBytes: MAX_ESPLORA_RESPONSE_SIZE,
        },
        signal,
        (response) => {
          const text = this.#decode(response).trim()
          if (!HEX64_RE.test(text)) {
            throw new EsploraResponseError(
              `esplora returned an invalid block hash for height ${height}`
            )
          }
          return text.toLowerCase()
        }
      )
      .catch((cause: unknown) => {
        if (!(cause instanceof NetworkError) || cause.status !== 404) throw cause
        // The explorer answered: it has no such block. Not the same as failing to reach it.
        throw new NetworkError(
          `the explorer has no block at height ${height}`,
          { cause, status: 404, retryable: false },
          'OTS_CLIENT_BLOCK_NOT_FOUND'
        )
      })
  }

  /**
   * Fetches the raw 80-byte block header for `hash` and checks that it is that header:
   * sha256d(rawHeader) reversed must equal `hash`. This binds the header to the hash that was
   * asked for; that the hash is a block of the Bitcoin chain is still the explorer's word.
   */
  async rawBlockHeader(hash: string, signal?: AbortSignal): Promise<Uint8Array> {
    checkSignal(signal)
    if (typeof hash !== 'string' || !HEX64_RE.test(hash)) {
      throw new ValidationError('block hash must be a 64-char hex string')
    }
    this.#logger?.debug(`Esplora raw header ${hash}`)
    return this.#networkLayer.request(
      this.#url,
      {
        url: `${this.#url}/block/${hash}/header`,
        method: 'GET',
        headers: { Accept: 'text/plain' },
        maxResponseBytes: MAX_ESPLORA_RESPONSE_SIZE,
      },
      signal,
      (response) => this.#readHeader(response, hash)
    )
  }

  /** Runs inside the request: a header that is not the one asked for counts against the explorer. */
  #readHeader(response: FetchResponse, hash: string): Uint8Array {
    // Esplora serves the raw header as a hex string (160 chars), not binary bytes,
    // ignoring the requested Accept type. Decode it before checking the 80-byte size
    // and before self-authentication, both of which operate on the decoded header.
    const hex = this.#decode(response).trim()
    let data: Uint8Array
    try {
      data = hexToBytes(hex)
    } catch (cause) {
      throw new EsploraResponseError('esplora returned a non-hex raw block header', {
        cause,
      })
    }
    if (data.length !== RAW_HEADER_SIZE) {
      throw new EsploraResponseError(
        `raw block header must be ${RAW_HEADER_SIZE} bytes; got ${data.length}`
      )
    }
    // Self-authenticate: sha256d(rawHeader) reversed == display block hash.
    const actualHash = sha256dDisplayHex(data)
    if (actualHash !== hash.toLowerCase()) {
      throw new EsploraResponseError(
        `raw block header hash mismatch: expected ${hash.toLowerCase()}, got ${actualHash}`
      )
    }
    return data
  }

  /** Decodes the body of a 200 as text. Its size was limited while it was read. */
  #decode({ status, data }: FetchResponse): string {
    // Any other success means something else (partial content, changed by a proxy).
    if (status !== 200) {
      throw new NetworkError(`esplora answered HTTP ${status}; only 200 carries the answer`, {
        code: 'OTS_CLIENT_HTTP_ERROR',
        status,
        retryable: false,
      })
    }
    // fatal: true — the Esplora API is pure ASCII; non-UTF-8 bytes indicate a corrupted
    // or compromised response. Explicit fail-closed behavior.
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(data)
    } catch (cause) {
      throw new EsploraResponseError('esplora response contains invalid UTF-8 bytes', {
        cause,
      })
    }
  }
}

/**
 * Verifies a Bitcoin/Litecoin attestation against the corresponding block header.
 *
 * `digest` is the final tree commitment at the attestation point (32 bytes, must equal the
 * block's merkle root). `explorer` must point to the correct chain (Blockstream for Bitcoin;
 * a Litecoin Esplora for Litecoin). Returns the block time (epoch seconds) on success;
 * throws `VerificationError` if the digest does not match or the attestation is not
 * on-chain verifiable (`pending`/`unknown`). Fail-closed.
 *
 * Which block sits at that height is the explorer's word: neither proof of work nor
 * membership in the best chain is checked. Point `explorer` at a source you trust.
 */
export async function verifyTimestampAttestation(
  digest: Uint8Array,
  attestation: Attestation,
  explorer: EsploraClient,
  signal?: AbortSignal
): Promise<number> {
  // Checked here too: an explorer that is not an EsploraClient would be handed it as it came.
  checkSignal(signal)
  // A wrong argument is the caller's, and is told apart from a commitment that does not match.
  if (!isBytes(digest) || byteCount(digest) !== MERKLE_ROOT_SIZE) {
    throw new ValidationError(`digest must be a Uint8Array of ${MERKLE_ROOT_SIZE} bytes`)
  }
  if (!KINDS.includes((attestation as { kind?: unknown } | null | undefined)?.kind as string)) {
    throw new ValidationError('attestation must be an attestation')
  }
  // By its methods, not its class: one from another copy of this package is an explorer too.
  const asked = explorer as Partial<EsploraClient> | null | undefined
  if (typeof asked?.blockHash !== 'function' || typeof asked.rawBlockHeader !== 'function') {
    throw new ValidationError('explorer must be an EsploraClient')
  }
  // A copy: the caller's bytes may change while the explorer is asked.
  const commitment = new Uint8Array(digest)
  return (await checkAttestation(commitment, attestation, explorer, undefined, signal)).blockTime
}

/** A block as the explorers reported it: the hash they agree on and its checked header. */
interface FetchedBlock {
  height: number
  blockHash: string
  rawHeader: Uint8Array
}

/**
 * The block one `verify` call fetched last. Its attestations come lowest height first, so the
 * other commitments at that height are compared with it and nothing is asked twice. Only a
 * block is kept, never a failure, and it does not outlive the call: which block sits at a
 * height can change.
 */
export interface BlockMemory {
  last?: FetchedBlock
}

/**
 * The block an attestation is verified against. With a `witness`, it must report the same
 * block hash for the height, so one explorer alone cannot make up a block. Not exported.
 */
export async function checkAttestation(
  digest: Uint8Array,
  attestation: Attestation,
  explorer: EsploraClient,
  witness: EsploraClient | undefined,
  signal?: AbortSignal,
  memory?: BlockMemory
): Promise<{ blockHash: string; blockTime: number }> {
  if (attestation.kind !== 'bitcoin' && attestation.kind !== 'litecoin') {
    throw new VerificationError(
      `cannot verify a '${attestation.kind}' attestation against the chain`
    )
  }
  // No block has a merkle root of another size: there is nothing to ask an explorer.
  if (byteCount(digest) !== MERKLE_ROOT_SIZE) {
    throw new VerificationError(
      `expected digest of ${MERKLE_ROOT_SIZE} bytes; got ${byteCount(digest)}`
    )
  }
  const { height } = attestation
  let block = memory?.last
  if (block?.height !== height) {
    block = await fetchBlock(height, explorer, witness, signal)
    // Kept before the commitment is compared: one that does not match says nothing of the block.
    if (memory !== undefined) memory.last = block
  }
  return {
    blockHash: block.blockHash,
    blockTime: verifyAgainstRawHeader(digest, block.rawHeader),
  }
}

/** Asks which block sits at a height, has the witness confirm it, and fetches its header. */
async function fetchBlock(
  height: number,
  explorer: EsploraClient,
  witness: EsploraClient | undefined,
  signal: AbortSignal | undefined
): Promise<FetchedBlock> {
  const blockHash = await explorer.blockHash(height, signal)
  if (witness !== undefined) {
    const confirmed = await witness.blockHash(height, signal).catch((cause: unknown) => {
      // Only an explorer failure is reported as one: anything else is a failure of this code.
      if (!(cause instanceof OpenTimestampsClientError)) throw cause
      // Says whose failure it was: the first explorer did answer.
      const { hostname } = new URL(WITNESS_ESPLORA_URL)
      throw new NetworkError(
        `the second explorer (${hostname}) did not confirm block ${height}: ${cause.message}`,
        { cause },
        cause.code
      )
    })
    if (confirmed !== blockHash) {
      throw new EsploraResponseError(`the explorers disagree about the block at height ${height}`, {
        code: 'OTS_CLIENT_EXPLORERS_DISAGREE',
      })
    }
  }
  // The header is bound to the hash: sha256d(header) == block hash.
  return { height, blockHash, rawHeader: await explorer.rawBlockHeader(blockHash, signal) }
}
