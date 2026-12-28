/**
 * Properties: what must hold for any input, checked on generated ones against an answer worked
 * out some other way. A failure prints the seed and the smallest input found; that input then
 * goes into the file of the unit as an example with a name.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import { createHash } from 'node:crypto'
import { sha256Stream } from '../../src/utils/sha256.js'
import { bytesToHex, hexToBytes } from '../../src/utils/hex.js'
import { isPublicAddress } from '../../src/security/addresses.js'
import { parseRetryAfter } from '../../src/adapters/fetch-adapter.js'
import {
  CalendarClient,
  DEFAULT_CALENDAR_PATTERNS,
  UrlWhitelist,
} from '../../src/network/calendar.js'
import type { ResilientNetworkLayer } from '../../src/network/resilience.js'
import { baseUrl, resolveCalendars, resolveResilience } from '../../src/core/options.js'
import { copyBytes, validateHash } from '../../src/core/shared.js'
import { ValidationError } from '../../src/errors.js'

/** What `call` throws, or undefined when it returns. */
const thrownBy = (call: () => unknown): unknown => {
  try {
    call()
    return undefined
  } catch (error) {
    return error
  }
}

describe('SHA-256 of the browser entry', () => {
  it('gives the digest of node:crypto however the data is cut into chunks', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 700 }), fc.array(fc.nat(200)), (data, cuts) => {
        const hash = sha256Stream()
        let from = 0
        for (const cut of cuts) {
          hash.update(data.subarray(from, from + cut))
          from += cut
        }
        hash.update(data.subarray(from))
        expect(bytesToHex(hash.digest())).toBe(createHash('sha256').update(data).digest('hex'))
      })
    )
  })
})

describe('hex', () => {
  it('writes any bytes as Buffer does, and reads them back', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 100 }), (bytes) => {
        const hex = bytesToHex(bytes)
        expect(hex).toBe(Buffer.from(bytes).toString('hex'))
        expect(hexToBytes(hex)).toEqual(bytes)
      })
    )
  })
})

describe('isPublicAddress', () => {
  // The blocks of the policy as network and prefix length, judged here by integer arithmetic.
  const blocks: [string, number][] = [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.88.99.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 3],
  ]
  const number = (dotted: string) => dotted.split('.').reduce((n, part) => n * 256 + +part, 0)
  const dotted = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')
  const isPublic = (n: number) =>
    !blocks.some(([network, prefix]) => n >>> (32 - prefix) === number(network) >>> (32 - prefix))
  // Any address, and more often the ones at the edges of a block.
  const edges = blocks.flatMap(([network, prefix]) => {
    const first = number(network)
    const size = 2 ** (32 - prefix)
    return [first - 1, first, first + size - 1, first + size].filter((n) => n >= 0 && n < 2 ** 32)
  })
  const ipv4 = fc.oneof(fc.integer({ min: 0, max: 2 ** 32 - 1 }), fc.constantFrom(...edges))

  it('takes an IPv4 address exactly when it is outside every block of the policy', () => {
    fc.assert(
      fc.property(ipv4, (n) => {
        expect(isPublicAddress(dotted(n), 4)).toBe(isPublic(n))
      })
    )
  })

  it('judges an IPv4-mapped address, in either spelling, as the IPv4 address it carries', () => {
    fc.assert(
      fc.property(ipv4, (n) => {
        const inHex = `::ffff:${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`
        expect([isPublicAddress(`::ffff:${dotted(n)}`, 6), isPublicAddress(inHex, 6)]).toEqual([
          isPublic(n),
          isPublic(n),
        ])
      })
    )
  })

  it('takes no text that is not an address', () => {
    fc.assert(
      fc.property(fc.string(), fc.constantFrom(4 as const, 6 as const), (text, family) => {
        fc.pre(!/^[0-9a-f:.]+$/i.test(text))
        expect(isPublicAddress(text, family)).toBe(false)
      })
    )
  })
})

describe('parseRetryAfter', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('reads the same wait from a date as IMF-fixdate and as asctime: the time left, or none', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const instant = fc.integer({ min: 0, max: Date.UTC(9999, 11, 31) / 1000 }).map((s) => s * 1000)
    fc.assert(
      fc.property(instant, instant, (now, then) => {
        vi.setSystemTime(now)
        // "Fri, 06 Nov 2094 08:49:37 GMT" is "Fri Nov  6 08:49:37 2094" in asctime.
        const fixdate = new Date(then).toUTCString()
        const [weekday, day, month, year, time] = fixdate.replace(',', '').split(' ')
        const asctime = `${weekday} ${month} ${String(+day!).padStart(2)} ${time} ${year}`
        const left = Math.max(0, then - now)
        expect([parseRetryAfter(fixdate), parseRetryAfter(asctime)]).toEqual([left, left])
      })
    )
  })

  it('gives a wait that can be waited for, or none, whatever the header says', () => {
    const header = fc.oneof(
      fc.string(),
      fc.bigInt({ min: 0n, max: 10n ** 400n }).map(String),
      fc.date({ noInvalidDate: true }).map((date) => date.toUTCString())
    )
    fc.assert(
      fc.property(header, (value) => {
        const wait = parseRetryAfter(value) ?? 0
        expect(wait).toBeGreaterThanOrEqual(0)
        expect(wait).not.toBe(Infinity)
      })
    )
  })
})

describe('the default calendar whitelist', () => {
  const whitelist = new UrlWhitelist(DEFAULT_CALENDAR_PATTERNS)
  const suffixes = DEFAULT_CALENDAR_PATTERNS.map((pattern) =>
    new URL(pattern).hostname.replace(/^(\*|%2a)\./i, '')
  )
  // URLs put together from pieces that sit near what the list takes, besides any URL and any text.
  const near = fc
    .tuple(
      fc.constantFrom('https://', 'http://', 'HTTPS://', 'https://u:p@', 'ftp://'),
      fc.stringMatching(/^[a-z0-9.*-]{0,12}$/),
      fc.constantFrom(...suffixes, ...suffixes.map((s) => s.toUpperCase()), 'evil.com'),
      fc.constantFrom('', '/', '/x', '?', '#', ':443', ':8080', '.', '/..', '\\@evil.com')
    )
    .map(([scheme, label, suffix, tail]) => scheme + label + (label ? '.' : '') + suffix + tail)
  const url = fc.oneof(
    near,
    fc.webUrl({ withQueryParameters: true, withFragments: true }),
    fc.string()
  )

  it('takes only https, without credentials, and one label under a listed domain', () => {
    fc.assert(
      fc.property(url, (candidate) => {
        fc.pre(whitelist.contains(candidate))
        const { protocol, username, password, hostname } = new URL(candidate)
        expect([protocol, username, password]).toEqual(['https:', '', ''])
        const labels = suffixes
          .filter((suffix) => hostname.endsWith(`.${suffix}`))
          .map((suffix) => hostname.slice(0, -suffix.length - 1))
        expect(labels.some((label) => /^[^.]+$/.test(label))).toBe(true)
      }),
      // Few of the generated URLs are taken: let the ones that are not go by.
      { maxSkipsPerRun: 1000 }
    )
  })
})

describe('a calendar under a path', () => {
  const HOST = 'https://cal.example'
  // Paths in the letters a pending attestation may hold, with what the parser and the join
  // treat apart: empty segments, dot segments and letter case.
  const path = fc
    .array(fc.constantFrom('', '.', '..', 'ots', 'OTS', 'a'), { maxLength: 5 })
    .map((segments) => segments.map((segment) => `/${segment}`).join(''))

  /** Where the client asks a calendar named `base` about a commitment, as its transport gets it. */
  const asked = async (base: string): Promise<string> => {
    let url = ''
    const transport = {
      request: (_key: string, request: { url: string }) => {
        url = new URL(request.url).href
        return Promise.reject(new Error('not sent'))
      },
    } as unknown as ResilientNetworkLayer
    await new CalendarClient(base, transport).getTimestamp(new Uint8Array([0xaa])).catch(() => {})
    return url
  }

  it('is taken by the list exactly when the client would ask where it asks the listed one', async () => {
    await fc.assert(
      fc.asyncProperty(path, path, async (listed, named) => {
        const taken = new UrlWhitelist([HOST + listed]).contains(HOST + named)
        expect(taken).toBe((await asked(HOST + listed)) === (await asked(HOST + named)))
      }),
      { numRuns: 2000 }
    )
  })
})

describe('what the caller passes in', () => {
  it('is taken or refused with a ValidationError, whatever it is', () => {
    const anything = fc.anything({ withBigInt: true, withDate: true, withTypedArray: true })
    fc.assert(
      fc.property(anything, fc.boolean(), (value, allowHttp) => {
        const thrown = [
          thrownBy(() => resolveResilience(value)),
          thrownBy(() => baseUrl(value, 'esploraUrl', allowHttp)),
          thrownBy(() => resolveCalendars(value, ['https://a.example'], allowHttp)),
          thrownBy(() => validateHash(value as string)),
          thrownBy(() => copyBytes(value, 'Proof')),
        ]
        const unexpected = thrown.filter((e) => e !== undefined && !(e instanceof ValidationError))
        expect(unexpected).toEqual([])
      })
    )
  })

  it('resolves to the same resilience options when what it resolved to is passed again', () => {
    const setting = fc.oneof(fc.boolean(), fc.nat(100_000), fc.constantFrom('full', 'linear'))
    const partial = fc.record(
      {
        requestTimeoutMs: setting,
        attemptTimeoutMs: setting,
        retries: fc.record(
          {
            enabled: setting,
            maxAttempts: setting,
            backoff: fc.record(
              { strategy: setting, initialDelayMs: setting, maxDelayMs: setting, jitter: setting },
              { requiredKeys: [] }
            ),
          },
          { requiredKeys: [] }
        ),
        circuitBreaker: fc.record(
          { enabled: setting, failureThreshold: setting, recoveryTimeoutMs: setting },
          { requiredKeys: [] }
        ),
      },
      { requiredKeys: [] }
    )
    fc.assert(
      fc.property(partial, (options) => {
        let resolved: unknown
        try {
          resolved = resolveResilience(options)
        } catch {
          fc.pre(false)
        }
        expect(resolveResilience(resolved)).toEqual(resolved)
      }),
      { maxSkipsPerRun: 1000 }
    )
  })
})
