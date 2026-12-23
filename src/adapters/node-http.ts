/**
 * The Node transport. Every new connection is given an address that was checked on the way to
 * the socket: the name is resolved once, by the connection itself, and all its addresses must
 * pass the rule. Checking a name first and letting the HTTP client resolve it again would leave
 * room for the name to change in between (DNS rebinding). Node's built-in fetch offers no hook
 * for this, so the request goes through node:http(s). Redirects are not followed.
 *
 * The hook is the `lookup` option of the request. Some runtimes that offer node:http refuse
 * it (Deno before 2.7.13, Supabase Edge Functions, Cloudflare Workers), so it is sent only
 * when an address has to be checked: for a name, under a rule. There its refusal is an error
 * of its own; a request that no rule applies to goes out the same on every runtime.
 */
// Named, not the global: Deno gives the global only to code installed as a package.
import { Buffer } from 'node:buffer'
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

/** How Deno and workerd say that their node:http takes no `lookup`. */
function refusesLookup(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const { code } = error as { code?: unknown }
  return (
    (code === 'ERR_NOT_IMPLEMENTED' || code === 'ERR_OPTION_NOT_IMPLEMENTED') &&
    error.message.includes('lookup')
  )
}

/** How long a connection that no request is using is kept open, in milliseconds. */
const IDLE_SOCKET_MS = 5_000

/**
 * @param allowed The rule every address must pass; without one, any address is taken.
 * @param resolve The resolver, `dns.lookup` unless a test replaces it.
 * @param idleMs How long an unused connection is kept, 5 seconds unless a test shortens it.
 */
export function nodeTransport(
  allowed?: AddressRule,
  resolve: Lookup = systemLookup,
  idleMs: number = IDLE_SOCKET_MS
): Transport {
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
  // The pools have no close(): a client that is thrown away would leave its connections open
  // until the server closes them, over a minute on the public calendars. `timeout` closes the
  // ones no request is using; nothing listens for it on a request, so an answer that is slow
  // to come is not cut by it (the time limits of the requests are set elsewhere).
  //
  // When a name has more than one address, Node gives each 250 ms to connect before it tries
  // the next, and one that takes longer is never reached however long the request may wait.
  // 2.5 seconds reach a far server and leave time for a second address within the 5 seconds
  // an attempt has by default (`attemptTimeoutMs`).
  const pool = { keepAlive: true, timeout: idleMs, autoSelectFamilyAttemptTimeout: 2_500 }
  const agents = {
    'http:': new http.Agent(pool),
    'https:': new https.Agent(pool),
  }

  return (request: FetchRequest, maxBytes: number): Promise<FetchResponse> =>
    new Promise<FetchResponse>((done, fail) => {
      const failed = (error: unknown): void => {
        if (error instanceof NetworkError) return fail(error)
        // Whoever aborted the signal says why the request ended.
        if (request.signal?.aborted) return fail(interruption(request.signal))
        // Several addresses that all fail come as one error with no message, only a code.
        const { code } = error as { code?: unknown }
        const named = error instanceof Error ? error.message : String(error)
        const detail = named === '' && typeof code === 'string' ? code : named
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

      // Only a name has an address still to be chosen, and only a rule has a say in it.
      const checked = allowed !== undefined && literal === 0
      // A resolver that is not the system's has to be asked, rule or not.
      const resolved = checked || (literal === 0 && resolve !== systemLookup)
      let outgoing: http.ClientRequest
      try {
        outgoing = (secure ? https : http).request(
          {
            protocol: url.protocol,
            hostname: host,
            port: url.port,
            path: url.pathname + url.search,
            method: request.method,
            headers: { ...request.headers },
            agent: agents[secure ? 'https:' : 'http:'],
            ...(resolved ? { lookup } : {}),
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
      } catch (error) {
        if (!checked || !refusesLookup(error)) throw error
        // The runtime would connect wherever the name leads, so the request is not made.
        return fail(
          new NetworkError(
            `This runtime cannot check the address of ${host} before connecting; nothing was sent`,
            { code: 'OTS_CLIENT_ADDRESS_CHECK_UNAVAILABLE', cause: error, retryable: false }
          )
        )
      }
      outgoing.on('error', failed)
      outgoing.end(request.body)
    })
}
