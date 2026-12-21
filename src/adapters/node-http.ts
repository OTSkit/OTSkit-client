/**
 * The Node transport. Every new connection is given an address that was checked on the way to
 * the socket: the name is resolved once, by the connection itself, and all its addresses must
 * pass the rule. Checking a name first and letting the HTTP client resolve it again would leave
 * room for the name to change in between (DNS rebinding). Node's built-in fetch offers no hook
 * for this, so the request goes through node:http(s). Redirects are not followed.
 */
import http from 'node:http'
import https from 'node:https'
import { lookup as systemLookup } from 'node:dns'
import { isIP, type LookupFunction } from 'node:net'
import { NetworkError, SizeLimitExceededError, interruption } from '../errors.js'
import {
  REDIRECT_STATUSES,
  parseRetryAfter,
  redirectRefused,
  type FetchRequest,
  type FetchResponse,
  type Transport,
} from './fetch-adapter.js'

/** Whether a connection to this address may be opened. */
export type AddressRule = (address: string, family: 4 | 6) => boolean

interface Resolved {
  address: string
  family: number
}
/** `dns.lookup` asked for every address of a name. */
export type Lookup = (
  hostname: string,
  options: { all: true },
  callback: (error: Error | null, addresses: Resolved[]) => void
) => void

function addressRefused(message: string): NetworkError {
  return new NetworkError(message, { code: 'OTS_CLIENT_ADDRESS_REFUSED', retryable: false })
}

/**
 * @param allowed The rule every address must pass; without one, any address is taken.
 * @param resolve The resolver, `dns.lookup` unless a test replaces it.
 */
export function nodeTransport(allowed?: AddressRule, resolve: Lookup = systemLookup): Transport {
  const permits = (address: string, family: number): boolean =>
    allowed === undefined || ((family === 4 || family === 6) && allowed(address, family))

  // What net.connect calls to turn the name into the address of the socket it is opening.
  const lookup: LookupFunction = (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, [])
      const [first] = addresses
      if (first === undefined) return callback(new Error(`${hostname} has no address`), [])
      // One address that is not allowed refuses the name: the socket picks among all of them.
      const bad = addresses.find(({ address, family }) => !permits(address, family))
      if (bad) {
        return callback(
          addressRefused(`${hostname} resolves to ${bad.address}, which is not a public address`),
          []
        )
      }
      if (options.all) callback(null, addresses)
      else callback(null, first.address, first.family)
    })
  }

  // Own pools: a socket is reused only by this transport, so only under this rule.
  const agents = {
    'http:': new http.Agent({ keepAlive: true }),
    'https:': new https.Agent({ keepAlive: true }),
  }

  return (request: FetchRequest, maxBytes: number): Promise<FetchResponse> =>
    new Promise<FetchResponse>((done, fail) => {
      const failed = (error: unknown): void => {
        if (error instanceof NetworkError) return fail(error)
        // Whoever aborted the signal says why the request ended.
        if (request.signal?.aborted) return fail(interruption(request.signal))
        const detail = error instanceof Error ? error.message : String(error)
        // No answer came, so nothing says the same request would fail again.
        fail(
          new NetworkError(`Network request failed: ${detail}`, { cause: error, retryable: true })
        )
      }

      const url = new URL(request.url)
      const secure = url.protocol === 'https:'
      const host = url.hostname.replace(/^\[|\]$/g, '')
      // A literal address never reaches the resolver, so it is judged here.
      const literal = isIP(host)
      if (literal !== 0 && !permits(host, literal)) {
        return fail(addressRefused(`${host} is not a public address`))
      }

      const outgoing = (secure ? https : http).request(
        {
          protocol: url.protocol,
          hostname: host,
          port: url.port,
          path: url.pathname + url.search,
          method: request.method,
          headers: { ...request.headers },
          agent: agents[secure ? 'https:' : 'http:'],
          lookup,
          ...(request.signal === undefined ? {} : { signal: request.signal }),
        },
        (response) => {
          const status = response.statusCode ?? 0
          const statusText = response.statusMessage ?? ''
          response.on('error', failed)

          if (REDIRECT_STATUSES.has(status)) {
            response.destroy()
            return fail(redirectRefused(request.url, status, response.headers.location))
          }
          if (status < 200 || status > 299) {
            // The body of anything but a success is never read.
            response.destroy()
            const retryAfterMs = parseRetryAfter(response.headers['retry-after'])
            return done({
              ok: false,
              status,
              statusText,
              data: new Uint8Array(0),
              ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
            })
          }

          // Node only hands over an answer whose Content-Length is a number.
          const declared = Number(response.headers['content-length'])
          if (declared > maxBytes) {
            response.destroy()
            return fail(new SizeLimitExceededError(maxBytes, declared, { status }))
          }
          const chunks: Uint8Array[] = []
          let received = 0
          response.on('data', (chunk: Uint8Array) => {
            received += chunk.byteLength
            if (received > maxBytes) {
              response.destroy()
              return fail(new SizeLimitExceededError(maxBytes, received, { status }))
            }
            chunks.push(chunk)
          })
          response.on('end', () => {
            done({ ok: true, status, statusText, data: new Uint8Array(Buffer.concat(chunks)) })
          })
        }
      )
      outgoing.on('error', failed)
      outgoing.end(request.body)
    })
}
