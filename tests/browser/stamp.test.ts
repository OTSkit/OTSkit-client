/** Integration test for the browser client's stamp() — Uint8Array in/out against fixed calendars. */
import { describe, it, expect, onTestFinished, vi } from 'vitest'
import { http, HttpResponse } from 'msw'
import { server } from '../mocks/server.js'
import { CALENDAR_BEHIND, pendingResponseFor } from '../mocks/handlers.js'
import { OpenTimestampsBrowserClient, BROWSER_CALENDARS } from '../../src/browser.js'
import { StampError } from '../../src/errors.js'
import { describeProof, recordRequests } from '../mocks/inspect.js'

const TEST_HASH = '1f02d20a78657fab24c5028383f23a45e11a8a25c102a86c6e768855b5059e3a'

// Written out on purpose: the test must notice if a browser calendar is swapped for another.
const POOLS = [
  'https://a.pool.opentimestamps.org',
  'https://b.pool.opentimestamps.org',
  'https://a.pool.eternitywall.com',
]

// What each pool names in its answer, as the real ones do: the calendar behind it.
const CALENDARS = POOLS.map((pool) => CALENDAR_BEHIND[pool]!)

const up = (url: string) =>
  http.post(`${url}/digest`, async ({ request }) => {
    const b = pendingResponseFor(new Uint8Array(await request.arrayBuffer()), CALENDAR_BEHIND[url]!)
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

  it('sends only headers a browser may send to another origin without a preflight', async () => {
    // fetch itself is replaced, to see what the client sets before the runtime adds its own.
    const fetch = vi.fn((url: string, init: RequestInit) => {
      const pool = new URL(url).origin
      const answer = pendingResponseFor(init.body as Uint8Array, CALENDAR_BEHIND[pool]!)
      return Promise.resolve(new Response(answer as Uint8Array<ArrayBuffer>))
    })
    vi.stubGlobal('fetch', fetch)
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
    await new OpenTimestampsBrowserClient().stamp(TEST_HASH)
    expect(fetch.mock.calls.map(([, init]) => init.headers)).toEqual(
      POOLS.map(() => ({
        Accept: 'application/vnd.opentimestamps.v1',
        'Content-Type': 'application/x-www-form-urlencoded',
      }))
    )
  })

  it('stamps against the three pools and returns a plain Uint8Array proof of the hash', async () => {
    server.use(...POOLS.map(up))
    const proof = await new OpenTimestampsBrowserClient().stamp(TEST_HASH)
    expect(Object.getPrototypeOf(proof)).toBe(Uint8Array.prototype)
    expect(describeProof(proof)).toEqual({
      fileDigest: TEST_HASH,
      attestations: CALENDARS.map((url) => `pending ${url}`).sort(),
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
    expect(describeProof(proof).attestations).toEqual([`pending ${CALENDARS[0]!}`])
  })

  it('a pool that names a calendar outside the public list does not count', async () => {
    const elsewhere = 'https://ots.elsewhere.example'
    server.use(
      up(POOLS[0]!),
      down(POOLS[1]!),
      http.post(`${POOLS[2]!}/digest`, async ({ request }) =>
        HttpResponse.arrayBuffer(
          pendingResponseFor(new Uint8Array(await request.arrayBuffer()), elsewhere).slice().buffer
        )
      )
    )
    const error = (await new OpenTimestampsBrowserClient()
      .stamp(TEST_HASH)
      .catch((e: unknown) => e)) as StampError
    expect(error).toBeInstanceOf(StampError)
    expect(error.message).toBe(
      `Insufficient calendars that upgrade may ask (1/2 required): the answers name "${elsewhere}", outside the list of this client`
    )
    expect(describeProof(error.partialProof!).attestations.sort()).toEqual(
      [`pending ${CALENDARS[0]!}`, `pending ${elsewhere}`].sort()
    )
  })

  it('what it stamps, upgrade can ask about: each pool names a calendar of the allowlist', async () => {
    server.use(
      ...POOLS.map(up),
      ...CALENDARS.map((url) =>
        http.get(`${url}/timestamp/:hex`, () => new HttpResponse(null, { status: 404 }))
      )
    )
    const client = new OpenTimestampsBrowserClient()
    const proof = await client.stamp(TEST_HASH)
    const requests = recordRequests()

    const result = await client.upgrade(proof)

    expect(result).toMatchObject({ complete: false, changed: false, failures: [] })
    expect(requests.map((r) => new URL(r.split(' ')[1]!).origin).sort()).toEqual(
      [...CALENDARS].sort()
    )
  })
})

describe('OpenTimestampsBrowserClient — cancellation', () => {
  const ABORTED = { name: 'AbortError', code: 'OTS_CLIENT_ABORTED' }

  it('stamp() rejects with the abort when its signal fires while the pools are answering', async () => {
    let asked!: () => void
    const entered = new Promise<void>((r) => (asked = r))
    server.use(
      ...POOLS.map((url) =>
        http.post(`${url}/digest`, async () => {
          asked()
          await new Promise(() => {})
        })
      )
    )
    const controller = new AbortController()
    const stamping = new OpenTimestampsBrowserClient()
      .stamp(TEST_HASH, { signal: controller.signal })
      .catch((e: unknown) => e)
    await entered
    controller.abort()
    expect(await stamping).toMatchObject(ABORTED)
  })

  it('a signal aborted beforehand reaches no pool, in stamp() and in upgrade()', async () => {
    const requests = recordRequests()
    const client = new OpenTimestampsBrowserClient()
    const signal = AbortSignal.abort()
    await expect(client.stamp(TEST_HASH, { signal })).rejects.toMatchObject(ABORTED)
    await expect(client.upgrade(new Uint8Array([1, 2, 3]), { signal })).rejects.toMatchObject(
      ABORTED
    )
    expect(requests).toEqual([])
  })

  it('rejects a signal that is not one', async () => {
    await expect(
      new OpenTimestampsBrowserClient().stamp(TEST_HASH, { signal: {} as AbortSignal })
    ).rejects.toHaveProperty('code', 'OTS_CLIENT_INVALID_ARGUMENT')
  })
})
