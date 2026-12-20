/**
 * Remote OpenTimestamps calendar client (real OTS protocol).
 */
import type { Timestamp } from '@otskit/core'
import { readCalendarTree } from '../core/timestamp-tree.js'
import { bytesToHex } from '../utils/hex.js'
import { ResilientNetworkLayer } from './resilience.js'
import { Logger } from '../types.js'
import {
  CommitmentNotFoundError,
  CalendarResponseTooLargeError,
  NetworkError,
  ValidationError,
} from '../errors.js'

/** Maximum response size from a calendar server (DoS defense). */
export const MAX_CALENDAR_RESPONSE_SIZE = 10000

/** Validates a commitment at the boundary (fail-closed): Uint8Array of reasonable length. */
function assertCommitment(bytes: Uint8Array): void {
  if (!(bytes instanceof Uint8Array)) {
    throw new ValidationError('commitment must be a Uint8Array')
  }
  if (bytes.length === 0 || bytes.length > 64) {
    throw new ValidationError(`commitment length ${bytes.length} is out of range (1..64)`)
  }
}

// Each request gets its own copy: a network layer may add or change headers of its request.
const OTS_HEADERS: Readonly<Record<string, string>> = {
  Accept: 'application/vnd.opentimestamps.v1',
  'Content-Type': 'application/x-www-form-urlencoded',
}

/** Joins the calendar base URL with an absolute path, avoiding double slashes. */
function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, '') + path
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
    assertCommitment(digest)
    this.logger?.debug(`Submitting digest to ${this.url}/digest`)
    const response = await this.networkLayer.request(
      this.url,
      {
        url: joinUrl(this.url, '/digest'),
        method: 'POST',
        headers: { ...OTS_HEADERS },
        body: digest,
      },
      signal
    )
    return this.#parseTimestamp(response.data, digest)
  }

  /** Asks the calendar for a more complete Timestamp for `commitment` (upgrade). */
  async getTimestamp(commitment: Uint8Array, signal?: AbortSignal): Promise<Timestamp> {
    assertCommitment(commitment)
    const path = `/timestamp/${bytesToHex(commitment)}`
    this.logger?.debug(`Querying ${this.url}${path}`)
    let response
    try {
      response = await this.networkLayer.request(
        this.url,
        { url: joinUrl(this.url, path), method: 'GET', headers: { ...OTS_HEADERS } },
        signal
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
    return this.#parseTimestamp(response.data, commitment)
  }

  /** Deserializes the calendar response as a Timestamp committed to `commitment`. */
  #parseTimestamp(data: Uint8Array, commitment: Uint8Array): Timestamp {
    if (data.length > MAX_CALENDAR_RESPONSE_SIZE) {
      throw new CalendarResponseTooLargeError(
        `calendar response of ${data.length} bytes exceeds limit ${MAX_CALENDAR_RESPONSE_SIZE}`
      )
    }
    try {
      return readCalendarTree(data, commitment)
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
  readonly pathname: string
  readonly wildcardSuffix?: string
}

function parseWhitelistPattern(raw: string): WhitelistPattern | undefined {
  let parsed: URL
  try {
    parsed = new URL(raw)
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
    pathname: parsed.pathname,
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
    try {
      parsed = new URL(url)
    } catch {
      return false
    }

    // SSRF defense starts with protocol allowlisting; non-HTTP schemes can target local resources.
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false

    // Calendar attestations name base calendar URLs; query/fragment text must not influence hostname checks.
    if (parsed.search !== '' || parsed.hash !== '') return false

    const hostname = parsed.hostname.toLowerCase()
    for (const pattern of this.#patterns.values()) {
      // Scheme and port are part of the authority boundary, so they must be explicitly allowed.
      if (parsed.protocol !== pattern.protocol || parsed.port !== pattern.port) continue
      if (parsed.pathname !== pattern.pathname) continue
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

/** Default trusted calendars for verification/upgrade. `*` covers one DNS label. */
export const DEFAULT_CALENDAR_WHITELIST = new UrlWhitelist([
  'https://*.calendar.opentimestamps.org', // Peter Todd
  'https://*.btc.calendar.opentimestamps.org', // Peter Todd (alice, bob)
  'https://*.calendar.eternitywall.com', // Eternity Wall
  'https://*.calendar.catallaxy.com', // Catallaxy
])

/** Default aggregators to submit digests to when stamping. */
export const DEFAULT_AGGREGATORS: readonly string[] = Object.freeze([
  'https://a.pool.opentimestamps.org', // Peter Todd
  'https://b.pool.opentimestamps.org', // Peter Todd
  'https://a.pool.eternitywall.com', // Eternity Wall
  'https://ots.btc.catallaxy.com', // Catallaxy
])
