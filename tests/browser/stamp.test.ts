/** Integration test for the browser client's stamp() — Uint8Array in/out against fixed calendars. */
import { describe, it, expect } from 'vitest'
import { http, HttpResponse } from 'msw'
import { server } from '../mocks/server.js'
import { pendingResponseFor } from '../mocks/handlers.js'
import { OpenTimestampsBrowserClient, BROWSER_CALENDARS } from '../../src/browser.js'
import { StampError } from '../../src/errors.js'
import { describeProof } from '../mocks/inspect.js'

const TEST_HASH = '1f02d20a78657fab24c5028383f23a45e11a8a25c102a86c6e768855b5059e3a'

// Written out on purpose: the test must notice if a browser calendar is swapped for another.
const POOLS = [
  'https://a.pool.opentimestamps.org',
  'https://b.pool.opentimestamps.org',
  'https://a.pool.eternitywall.com',
]

const up = (url: string) =>
  http.post(`${url}/digest`, async ({ request }) => {
    const b = pendingResponseFor(new Uint8Array(await request.arrayBuffer()), url)
    return HttpResponse.arrayBuffer(
      b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
    )
  })
const down = (url: string) =>
  http.post(`${url}/digest`, () => new HttpResponse(null, { status: 404 }))

describe('OpenTimestampsBrowserClient.stamp()', () => {
  it('publishes exactly the three browser calendars', () => {
    expect([...BROWSER_CALENDARS]).toEqual(POOLS)
  })

  it('stamps against the three pools and returns a plain Uint8Array proof of the hash', async () => {
    server.use(...POOLS.map(up))
    const proof = await new OpenTimestampsBrowserClient().stamp(TEST_HASH)
    expect(Object.getPrototypeOf(proof)).toBe(Uint8Array.prototype)
    expect(describeProof(proof)).toEqual({
      fileDigest: TEST_HASH,
      attestations: POOLS.map((url) => `pending ${url}`).sort(),
    })
  })

  it('accepts the hash as bytes', async () => {
    server.use(...POOLS.map(up))
    const proof = await new OpenTimestampsBrowserClient().stamp(
      new Uint8Array(Buffer.from(TEST_HASH, 'hex'))
    )
    expect(describeProof(proof).fileDigest).toBe(TEST_HASH)
  })

  it('needs two successes by default', async () => {
    server.use(up(POOLS[0]!), up(POOLS[1]!), down(POOLS[2]!))
    const proof = await new OpenTimestampsBrowserClient().stamp(TEST_HASH)
    expect(describeProof(proof).attestations).toHaveLength(2)

    server.use(down(POOLS[1]!))
    await expect(new OpenTimestampsBrowserClient().stamp(TEST_HASH)).rejects.toThrow(
      'Insufficient successful submissions (1/2 required)'
    )
  })

  it('minimumSuccessfulSubmissions changes how many successes are needed', async () => {
    server.use(up(POOLS[0]!), up(POOLS[1]!), down(POOLS[2]!))
    const error = await new OpenTimestampsBrowserClient({ minimumSuccessfulSubmissions: 3 })
      .stamp(TEST_HASH)
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(StampError)
    expect((error as Error).message).toBe('Insufficient successful submissions (2/3 required)')

    server.use(down(POOLS[1]!))
    const proof = await new OpenTimestampsBrowserClient({ minimumSuccessfulSubmissions: 1 }).stamp(
      TEST_HASH
    )
    expect(describeProof(proof).attestations).toEqual([`pending ${POOLS[0]!}`])
  })
})
