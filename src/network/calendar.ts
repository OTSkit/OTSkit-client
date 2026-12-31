/**
 * Remote OpenTimestamps calendar client (real OTS protocol).
 */
import { Timestamp } from '@otskit/core'
import { byteCount, bytesToHex, isBytes } from '../utils/hex.js'
import { ResilientNetworkLayer } from './resilience.js'
import { Logger } from '../types.js'
import type { FetchResponse } from '../adapters/fetch-adapter.js'
import { CommitmentNotFoundError, NetworkError, ValidationError } from '../errors.js'

/** No more than this is read from a calendar (DoS defense); the reference client reads the same. */
export const MAX_CALENDAR_RESPONSE_SIZE = 10000

/** The longest digest a calendar takes for timestamping (`MAX_DIGEST_LENGTH` of the server). */
const MAX_DIGEST_LENGTH = 64

/** The longest message a node of a proof can hold, and so the longest commitment to ask for. */
const MAX_COMMITMENT_LENGTH = 4096

/** Validates a commitment at the boundary (fail-closed): Uint8Array of 1..`max` bytes. */
function assertCommitment(bytes: Uint8Array, max: number): void {
  if (!isBytes(bytes)) {
    throw new ValidationError('commitment must be a Uint8Array')
  }
  const length = byteCount(bytes)
  if (length === 0 || length > max) {
    throw new ValidationError(`commitment length ${length} is out of range (1..${max})`)
  }
}

const ACCEPT = 'application/vnd.opentimestamps.v1'

// The digest travels as raw bytes, which this type does not describe. It is what every client
// sends, and one of the few a browser may send to another origin without a preflight, which the
// calendars do not answer.
const DIGEST_CONTENT_TYPE = 'application/x-www-form-urlencoded'

/** Joins the calendar base URL with an absolute path, avoiding double slashes. */
function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, '') + path
}

/** Where a digest is sent under `base`. Throws when that is not a URL. */
function digestUrl(base: string): URL {
  return new URL(joinUrl(base, '/digest'))
}

/**
 * The calendar a base URL names: where the client would send for it, as the URL parser writes
 * it. The spellings of one base (letter case of scheme and host, default port, slashes at the
 * end) give one name; another scheme, port, host or path is another calendar. A name that is
 * not a URL names itself.
 */
export function calendarNamed(base: string): string {
  try {
    return digestUrl(base).href
  } catch {
    return base
  }
}

/** Interface to a remote calendar server. */
export class CalendarClient {
  constructor(
    private readonly url: string,
    private readonly networkLayer: ResilientNetworkLayer,
    private readonly logger?: Logger
  ) {}

  /** Submits a digest to the calendar and returns the Timestamp that commits to it. */
  async submit(digest: Uint8Array, signal?: AbortSignal): Promise<Timestamp> {
    assertCommitment(digest, MAX_DIGEST_LENGTH)
    const url = joinUrl(this.url, '/digest')
    this.logger?.debug(`Submitting digest to ${url}`)
    return this.networkLayer.request(
      this.url,
      {
        url,
        method: 'POST',
        headers: { Accept: ACCEPT, 'Content-Type': DIGEST_CONTENT_TYPE },
        body: digest,
        maxResponseBytes: MAX_CALENDAR_RESPONSE_SIZE,
      },
      signal,
      (response) => this.#parseTimestamp(response, digest)
    )
  }

  /** Asks the calendar for a more complete Timestamp for `commitment` (upgrade). */
  async getTimestamp(commitment: Uint8Array, signal?: AbortSignal): Promise<Timestamp> {
    assertCommitment(commitment, MAX_COMMITMENT_LENGTH)
    const path = `/timestamp/${bytesToHex(commitment)}`
    // Without the path: the commitment says which timestamp is being asked about.
    this.logger?.debug(`Querying ${this.url}`)
    try {
      return await this.networkLayer.request(
        this.url,
        {
          url: joinUrl(this.url, path),
          method: 'GET',
          headers: { Accept: ACCEPT },
          maxResponseBytes: MAX_CALENDAR_RESPONSE_SIZE,
        },
        signal,
        (response) => this.#parseTimestamp(response, commitment)
      )
    } catch (err) {
      if (err instanceof NetworkError && err.status === 404) {
        throw new CommitmentNotFoundError(
          `calendar ${this.url} has no timestamp for the commitment yet`,
          { cause: err, status: 404, retryable: false }
        )
      }
      throw err
    }
  }

  /**
   * Deserializes the calendar response as a Timestamp committed to `commitment`. Runs inside
   * the request, so an answer that is not a timestamp counts against the calendar.
   */
  #parseTimestamp(response: FetchResponse, commitment: Uint8Array): Timestamp {
    // A calendar answers 200 with the whole timestamp; any other success means something else
    // (partial content, content changed by a proxy, accepted but not done).
    if (response.status !== 200) {
      throw new NetworkError(
        `calendar ${this.url} answered HTTP ${response.status}; only 200 carries a timestamp`,
        { code: 'OTS_CLIENT_HTTP_ERROR', status: response.status, retryable: false }
      )
    }
    try {
      // Fail-closed: core refuses a tree that does not take up the whole answer.
      return Timestamp.deserialize(response.data, commitment)
    } catch (cause) {
      // The parser's error says what is wrong with the bytes; this one says whose bytes they are.
      throw new NetworkError(`calendar ${this.url} answered with bytes that are not a timestamp`, {
        cause,
        code: 'OTS_CLIENT_INVALID_CALENDAR_RESPONSE',
      })
    }
  }
}

type WhitelistPattern = {
  readonly protocol: 'http:' | 'https:'
  readonly hostname: string
  readonly port: string
  /** The path of a request under the pattern, not the path as written: see `contains`. */
  readonly digestPath: string
  readonly wildcardSuffix?: string
}

function parseWhitelistPattern(raw: string): WhitelistPattern | undefined {
  let parsed: URL
  let digestPath: string
  try {
    parsed = new URL(raw)
    digestPath = digestUrl(raw).pathname
  } catch {
    return undefined
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined

  // The WHATWG URL parser (browsers) percent-encodes '*' in the host as %2A, while Node keeps it
  // literal. Decode it back so wildcard patterns like "https://*.calendar.example" work in both.
  const hostname = parsed.hostname.toLowerCase().replaceAll('%2a', '*')
  const wildcardSuffix = hostname.startsWith('*.') ? hostname.slice(2) : undefined

  // A hostname wildcard is intentionally narrow: one DNS label only, never a URL glob.
  if (hostname.includes('*') && wildcardSuffix === undefined) return undefined
  if (wildcardSuffix !== undefined && (wildcardSuffix.length === 0 || wildcardSuffix.includes('*')))
    return undefined

  return {
    protocol: parsed.protocol,
    hostname,
    port: parsed.port,
    digestPath,
    ...(wildcardSuffix !== undefined ? { wildcardSuffix } : {}),
  }
}

function hostnameMatchesPattern(hostname: string, pattern: WhitelistPattern): boolean {
  if (pattern.wildcardSuffix === undefined) return hostname === pattern.hostname

  if (!hostname.endsWith('.' + pattern.wildcardSuffix)) return false
  const label = hostname.slice(0, -pattern.wildcardSuffix.length - 1)

  // Allowing dots here turns "*.example.com" into an open-ended suffix match.
  return label.length > 0 && !label.includes('.')
}

/**
 * Allowlist of trusted calendar URLs. Immutable: the patterns are fixed when it is built, so a
 * list that is shared (the default one is) cannot be widened by whoever holds a reference.
 */
export class UrlWhitelist {
  readonly #patterns = new Map<string, WhitelistPattern>()

  /**
   * A pattern without a scheme is taken in both its http:// and https:// variants.
   * Throws ValidationError if a pattern is not a string or is structurally invalid.
   */
  constructor(urls: readonly string[] = []) {
    for (const url of urls) {
      if (typeof url !== 'string') {
        throw new ValidationError('UrlWhitelist: URL must be a string')
      }
      const hasScheme = url.startsWith('http://') || url.startsWith('https://')
      for (const variant of hasScheme ? [url] : ['http://' + url, 'https://' + url]) {
        const pattern = parseWhitelistPattern(variant)
        if (pattern === undefined) {
          throw new ValidationError(`UrlWhitelist: invalid or unsupported pattern: "${variant}"`)
        }
        this.#patterns.set(variant, pattern)
      }
    }
    Object.freeze(this)
  }

  /** Returns true if `url` matches any pattern in the allowlist. */
  contains(url: string): boolean {
    let parsed: URL
    let digestPath: string
    try {
      parsed = new URL(url)
      // The path is compared as the client would ask it, so the list and the request cannot
      // differ: slashes at the end of a base are dropped before the request path is added, and
      // a dot segment is resolved after. "/ots" and "/ots/" are one calendar; "/ots//." is not.
      digestPath = digestUrl(url).pathname
    } catch {
      return false
    }

    // SSRF defense starts with protocol allowlisting; non-HTTP schemes can target local resources.
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false

    // A calendar is named by its base URL alone. An empty "?" or "#" does not show in
    // search/hash, so the text is checked.
    if (parsed.username !== '' || parsed.password !== '') return false
    if (url.includes('?') || url.includes('#')) return false

    const hostname = parsed.hostname.toLowerCase()
    for (const pattern of this.#patterns.values()) {
      // Scheme and port are part of the authority boundary, so they must be explicitly allowed.
      if (parsed.protocol !== pattern.protocol || parsed.port !== pattern.port) continue
      if (digestPath !== pattern.digestPath) continue
      if (hostnameMatchesPattern(hostname, pattern)) return true
    }
    return false
  }

  toString(): string {
    return `UrlWhitelist([${[...this.#patterns.keys()].join(', ')}])`
  }
}
// The patterns are private; this keeps `contains` itself from being swapped for every list.
Object.freeze(UrlWhitelist.prototype)

/** The public calendars a pending attestation may name. `*` covers one DNS label. */
export const DEFAULT_CALENDAR_PATTERNS: readonly string[] = Object.freeze([
  'https://*.calendar.opentimestamps.org', // Peter Todd
  'https://*.btc.calendar.opentimestamps.org', // Peter Todd (alice, bob)
  'https://*.calendar.eternitywall.com', // Eternity Wall
  'https://*.calendar.catallaxy.com', // Catallaxy
])

/** What `upgrade` asks when a client lists no calendar of its own. */
export const DEFAULT_CALENDAR_WHITELIST = new UrlWhitelist(DEFAULT_CALENDAR_PATTERNS)
