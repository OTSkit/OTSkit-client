/**
 * Nothing a caller holds can reconfigure a client behind its back: not the exported defaults,
 * not the array they passed in, not the objects one request hands to the network layer.
 */
import { describe, it, expect } from 'vitest'
import * as entry from '../../src/index.js'
import * as browserEntry from '../../src/browser.js'
import { OpenTimestampsClient } from '../../src/client.js'
import {
  CalendarClient,
  DEFAULT_CALENDAR_PATTERNS,
  DEFAULT_CALENDAR_WHITELIST,
  UrlWhitelist,
} from '../../src/network/calendar.js'
import { ResilientNetworkLayer } from '../../src/network/resilience.js'
import { resolveResilience } from '../../src/core/options.js'
import type { ClientOptions } from '../../src/types.js'
import { recordRequests } from '../mocks/inspect.js'
import { CALENDAR_BEHIND } from '../mocks/handlers.js'

const HASH = 'a'.repeat(64)
const ALICE = 'https://alice.btc.calendar.opentimestamps.org'
const BOB = 'https://bob.btc.calendar.opentimestamps.org'
const FINNEY = 'https://finney.calendar.eternitywall.com'

const quiet: ClientOptions = {
  allowPrivateCalendars: true,
  resilience: { retries: { enabled: false } },
}

/** Every object reachable through own properties, the root included. */
function reachable(root: object): object[] {
  const nested = Object.values(root).filter(
    (value): value is object => typeof value === 'object' && value !== null
  )
  return [root, ...nested.flatMap(reachable)]
}

describe('the calendars of a client', () => {
  it('are the ones accepted when it was built, whatever the caller does to their array later', async () => {
    const mine = [ALICE, BOB]
    const client = new OpenTimestampsClient({ ...quiet, calendars: mine })
    mine[0] = 'ftp://x'
    mine.push(FINNEY)
    const requests = recordRequests()

    await client.stamp(HASH)

    expect(requests.sort()).toEqual([`POST ${ALICE}/digest`, `POST ${BOB}/digest`])
  })

  it('accept a read-only list, such as the exported default', async () => {
    const client = new OpenTimestampsClient({ ...quiet, calendars: entry.DEFAULT_CALENDARS })
    const requests = recordRequests()

    await client.stamp(HASH)

    expect(requests).toHaveLength(4)
  })
})

describe('the exported defaults', () => {
  const defaults: Array<[string, object]> = [
    ['DEFAULT_CALENDARS', entry.DEFAULT_CALENDARS],
    ['DEFAULT_RESILIENCE', entry.DEFAULT_RESILIENCE],
    ['DEFAULT_CALENDAR_PATTERNS', DEFAULT_CALENDAR_PATTERNS],
    ['DEFAULT_CALENDAR_WHITELIST', DEFAULT_CALENDAR_WHITELIST],
    ['CircuitState', entry.CircuitState],
    ['BROWSER_CALENDARS', browserEntry.BROWSER_CALENDARS],
  ]

  it.each(defaults)('%s is frozen at every level', (_name, value) => {
    expect(reachable(value).map((object) => Object.isFrozen(object))).not.toContain(false)
  })

  it('a write to the default calendars throws and the next client stamps with the four public ones', async () => {
    const list = entry.DEFAULT_CALENDARS as string[]
    expect(() => list.push('https://evil.example')).toThrow(TypeError)
    expect(() => {
      list[0] = 'https://evil.example'
    }).toThrow(TypeError)
    const requests = recordRequests()

    await new OpenTimestampsClient(quiet).stamp(HASH)

    expect(requests.sort()).toEqual(
      Object.keys(CALENDAR_BEHIND)
        .map((url) => `POST ${url}/digest`)
        .sort()
    )
  })

  it('a write to a nested default resilience value throws and the next layer gets the published values', () => {
    const backoff = entry.DEFAULT_RESILIENCE.retries.backoff as { initialDelayMs: number }
    expect(() => {
      backoff.initialDelayMs = Number.NaN
    }).toThrow(TypeError)
    expect(resolveResilience(undefined)).toEqual(entry.DEFAULT_RESILIENCE)
    expect(resolveResilience(undefined).retries.backoff.initialDelayMs).toBe(200)
  })

  it('each layer owns its resilience values: resolving twice shares no object', () => {
    const first = reachable(resolveResilience(undefined))
    const second = reachable(resolveResilience(undefined))
    expect(first.filter((object) => second.includes(object))).toEqual([])
    expect(first.filter((object) => reachable(entry.DEFAULT_RESILIENCE).includes(object))).toEqual(
      []
    )
  })
})

describe('reading the defaults', () => {
  it('a consumer can map and copy the default calendars, and the type refuses a write', () => {
    // The two reads OTSkit-MCP does. The copy is the caller's own, so it is writable.
    const hosts: string[] = entry.DEFAULT_CALENDARS.map((url) => new URL(url).hostname)
    const copy: string[] = [...entry.DEFAULT_CALENDARS]
    copy.push('https://mine.example')
    // @ts-expect-error the exported list is read-only
    const push: unknown = entry.DEFAULT_CALENDARS.push
    // @ts-expect-error so is every nested resilience value
    const write = () => (entry.DEFAULT_RESILIENCE.retries.backoff.jitter = 'none')

    expect(hosts).toHaveLength(4)
    expect(copy).toHaveLength(5)
    expect(entry.DEFAULT_CALENDARS).toHaveLength(4)
    expect(typeof push).toBe('function')
    expect(write).toThrow(TypeError)
  })
})

describe('the trusted-calendar list', () => {
  it('cannot be extended once built: there is no way to add a pattern', () => {
    const list = DEFAULT_CALENDAR_WHITELIST as unknown as Record<string, unknown>
    expect(list.add).toBeUndefined()
    expect(Object.getOwnPropertyNames(UrlWhitelist.prototype).sort()).toEqual([
      'constructor',
      'contains',
      'toString',
    ])
    expect(Object.isFrozen(UrlWhitelist.prototype)).toBe(true)
    expect(DEFAULT_CALENDAR_WHITELIST.contains('https://evil.example')).toBe(false)
  })

  it('a list of the caller takes its patterns when it is built, bare hosts in both schemes', () => {
    const patterns = ['https://*.example.org', 'calendar.test']
    const list = new UrlWhitelist(patterns)
    patterns.push('https://evil.example')
    expect(
      [
        'https://a.example.org',
        'http://calendar.test',
        'https://calendar.test',
        'https://evil.example',
      ].map((url) => list.contains(url))
    ).toEqual([true, true, true, false])
  })
})

describe('what one request hands to the network layer', () => {
  it('headers changed by a layer do not reach the next request', async () => {
    const seen: Array<Record<string, string>> = []
    const layer = {
      request: (_calendar: string, request: { headers: Record<string, string> }) => {
        seen.push({ ...request.headers })
        try {
          request.headers.Accept = 'text/evil'
        } catch {
          // A frozen record refuses the write; a private copy takes it. Both are fine.
        }
        return Promise.reject(new Error('stop here'))
      },
    } as unknown as ResilientNetworkLayer

    // Both orders: a POST after a GET and a GET after a POST.
    const calendar = new CalendarClient(ALICE, layer)
    await calendar.submit(new Uint8Array(32)).catch(() => undefined)
    await calendar.getTimestamp(new Uint8Array(32)).catch(() => undefined)
    await calendar.submit(new Uint8Array(32)).catch(() => undefined)

    expect(seen.map((headers) => headers.Accept)).toEqual([
      'application/vnd.opentimestamps.v1',
      'application/vnd.opentimestamps.v1',
      'application/vnd.opentimestamps.v1',
    ])
  })
})
