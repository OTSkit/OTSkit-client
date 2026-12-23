/**
 * Vitest global setup - runs before all tests
 */
import dns from 'node:dns'
import { syncBuiltinESMExports } from 'node:module'
import { isIP } from 'node:net'
import { beforeAll, afterEach, afterAll } from 'vitest'
import { listen, server, unhandled } from './tests/mocks/server.js'

// No test resolves a name that is not this machine: with msw closed, or after it closes, a
// socket would otherwise reach the public servers.
const systemLookup = dns.lookup
dns.lookup = ((hostname: string, ...rest: unknown[]) => {
  if (hostname === 'localhost' || isIP(hostname) !== 0) {
    return Reflect.apply(systemLookup, dns, [hostname, ...rest]) as unknown
  }
  unhandled.push(`DNS ${hostname}`)
  const callback = rest.at(-1) as (error: Error) => void
  const refusal = new Error(`getaddrinfo ENOTFOUND ${hostname}: tests do not leave the machine`)
  process.nextTick(callback, Object.assign(refusal, { code: 'ENOTFOUND', hostname }))
  return {}
}) as typeof dns.lookup
syncBuiltinESMExports()

// Establish API mocking before all tests
beforeAll(listen)

// Reset any request handlers that we may add during the tests,
// so they don't affect other tests
afterEach(() => {
  server.resetHandlers()
  const left = unhandled.splice(0)
  if (left.length > 0) {
    throw new Error(`The test tried to leave the machine: ${left.join(', ')}`)
  }
})

// Clean up after the tests are finished
// The lookup stays refused: closing msw is when a pooled fetch socket reconnects for real.
afterAll(() => {
  server.close()
})
