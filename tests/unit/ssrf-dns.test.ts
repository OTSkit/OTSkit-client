/**
 * The DNS half of assertSafeCalendarUrl, with the resolver replaced: no test here asks a real
 * DNS server. Literal IPs and URL shape are covered in ssrf.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { lookup } from 'node:dns/promises'
import { assertSafeCalendarUrl } from '../../src/security/ssrf.js'
import { OpenTimestampsClient } from '../../src/client.js'
import { ValidationError } from '../../src/errors.js'
import { describeProof, recordRequests } from '../mocks/inspect.js'
import { DetachedTimestampFile, OpSHA256, makePending } from '@otskit/core'

vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }))

const resolver = vi.mocked(lookup) as unknown as ReturnType<
  typeof vi.fn<
    (host: string, options: object) => Promise<Array<{ address: string; family: number }>>
  >
>
const resolvesTo = (...addresses: string[]) =>
  resolver.mockResolvedValue(
    addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))
  )

const URL = 'https://calendar.example.com'
const check = (url = URL) => assertSafeCalendarUrl(url, { allowPrivate: false })

beforeEach(() => {
  resolver.mockReset()
})

describe('assertSafeCalendarUrl — hostnames are resolved', () => {
  it('accepts a hostname whose addresses are all public, asking for every address', async () => {
    resolvesTo('93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946')
    await expect(check()).resolves.toBeUndefined()
    expect(resolver).toHaveBeenCalledExactlyOnceWith('calendar.example.com', { all: true })
  })

  it.each([
    ['a private IPv4', ['10.0.0.5']],
    ['the cloud metadata address', ['169.254.169.254']],
    ['IPv6 loopback', ['::1']],
    ['a private address after a public one', ['93.184.216.34', '192.168.1.10']],
    ['a private IPv6 after a public IPv4', ['93.184.216.34', 'fd00::1']],
  ])('rejects a hostname that resolves to %s', async (_what, addresses) => {
    resolvesTo(...addresses)
    const error = await check().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ValidationError)
    expect((error as Error).message).toContain(
      `Calendar URL "${URL}" resolves to a private/reserved`
    )
  })

  it('rejects a hostname that cannot be resolved, quoting the resolver error', async () => {
    const notFound = new Error('getaddrinfo ENOTFOUND calendar.example.com')
    resolver.mockRejectedValue(notFound)
    const error = await check().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ValidationError)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_DNS_LOOKUP_FAILED',
      message:
        'Calendar URL hostname "calendar.example.com" could not be resolved: getaddrinfo ENOTFOUND calendar.example.com',
    })
    expect((error as ValidationError).cause).toBe(notFound)
  })

  it('rejects a hostname that resolves to no address', async () => {
    resolvesTo()
    await expect(check()).rejects.toMatchObject({
      code: 'OTS_CLIENT_DNS_LOOKUP_FAILED',
      message: 'Calendar URL hostname "calendar.example.com" resolved to no addresses',
    })
  })

  it.each([
    ['a literal public IPv4', 'https://93.184.216.34'],
    ['a literal public IPv6', 'https://[2606:2800:220:1:248:1893:25c8:1946]'],
  ])('does not resolve %s', async (_what, url) => {
    await expect(check(url)).resolves.toBeUndefined()
    expect(resolver).not.toHaveBeenCalled()
  })

  it('does not resolve anything when allowPrivate is set', async () => {
    await expect(assertSafeCalendarUrl(URL, { allowPrivate: true })).resolves.toBeUndefined()
    expect(resolver).not.toHaveBeenCalled()
  })
})

describe('OpenTimestampsClient.stamp — uses the DNS guard by default', () => {
  const ALICE = 'https://alice.btc.calendar.opentimestamps.org'
  const BOB = 'https://bob.btc.calendar.opentimestamps.org'
  const HASH = 'a'.repeat(64)

  it('never contacts a calendar whose hostname resolves to a private address', async () => {
    resolver.mockImplementation((host: string) =>
      Promise.resolve([
        { address: host.startsWith('bob') ? '10.0.0.7' : '93.184.216.34', family: 4 },
      ])
    )
    const requests = recordRequests()
    const proof = await new OpenTimestampsClient({
      calendars: [ALICE, BOB],
      minimumSuccessfulSubmissions: 1,
    }).stamp(HASH)
    expect(requests).toEqual([`POST ${ALICE}/digest`])
    expect(describeProof(proof).attestations).toEqual([`pending ${ALICE}`])
  })

  it('fails the stamp without any request when every calendar resolves to a private address', async () => {
    resolvesTo('127.0.0.1')
    const requests = recordRequests()
    const error = await new OpenTimestampsClient({ calendars: [ALICE, BOB] })
      .stamp(HASH)
      .catch((e: unknown) => e)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_STAMP_FAILED',
      failedSubmissions: [
        { calendar: ALICE, error: { code: 'OTS_CLIENT_CALENDAR_URL_REJECTED' } },
        { calendar: BOB, error: { code: 'OTS_CLIENT_CALENDAR_URL_REJECTED' } },
      ],
    })
    expect(requests).toEqual([])
  })
})

describe('the DNS lookup before a request obeys the signal and the time limit', () => {
  const HASH = 'ab'.repeat(32)
  const calendars = ['https://one.example.com', 'https://two.example.com']
  /** A resolver that answers only when the test says so. */
  const heldResolver = () => {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    resolver.mockImplementation(async () => {
      await held
      return [{ address: '93.184.216.34', family: 4 }]
    })
    return release
  }

  it('a signal aborted beforehand costs no lookup and no request', async () => {
    resolvesTo('93.184.216.34')
    const requests = recordRequests()
    await expect(
      new OpenTimestampsClient({ calendars }).stamp(HASH, { signal: AbortSignal.abort() })
    ).rejects.toMatchObject({ code: 'OTS_CLIENT_ABORTED' })
    expect(resolver).not.toHaveBeenCalled()
    expect(requests).toEqual([])
  })

  it('an abort during the lookup rejects at once, and the late answer sends nothing', async () => {
    const release = heldResolver()
    const requests = recordRequests()
    const controller = new AbortController()
    const stamping = new OpenTimestampsClient({ calendars })
      .stamp(HASH, { signal: controller.signal })
      .catch((e: unknown) => e)
    await vi.waitFor(() => expect(resolver).toHaveBeenCalledTimes(2))

    controller.abort()
    expect(await stamping).toMatchObject({ name: 'AbortError', code: 'OTS_CLIENT_ABORTED' })

    release() // the resolver answers after the call is over
    await new Promise((r) => setTimeout(r, 10))
    expect(requests).toEqual([])
  })

  it('a lookup slower than attemptTimeoutMs makes that calendar a failed submission', async () => {
    heldResolver()
    // A literal address needs no lookup: only the second calendar waits for the resolver.
    const literal = 'https://93.184.216.34'
    const requests = recordRequests()
    const error: unknown = await new OpenTimestampsClient({
      calendars: [literal, calendars[1]!],
      resilience: { attemptTimeoutMs: 20 },
    })
      .stamp(HASH)
      .catch((e: unknown) => e)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_STAMP_FAILED',
      failedSubmissions: [
        {
          calendar: calendars[1],
          error: {
            code: 'OTS_CLIENT_TIMEOUT',
            message: 'No answer within 20 ms (attemptTimeoutMs)',
          },
        },
      ],
    })
    expect(requests).toEqual([]) // one usable calendar cannot meet the threshold of two
  })

  it('upgrade() gives the lookup of a calendar of your own the same time limit', async () => {
    heldResolver()
    const own = 'https://one.example.com'
    const proof = DetachedTimestampFile.fromHash(new OpSHA256(), new Uint8Array(32).fill(7))
    proof.timestamp.addAttestation(makePending(own))
    const requests = recordRequests()
    const error: unknown = await new OpenTimestampsClient({
      upgradeCalendars: [own],
      resilience: { attemptTimeoutMs: 20 },
    })
      .upgrade(proof.serializeToBytes())
      .catch((e: unknown) => e)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_UPGRADE_FAILED',
      failures: [{ calendar: own, error: { code: 'OTS_CLIENT_TIMEOUT' } }],
    })
    expect(requests).toEqual([])
  })
})
