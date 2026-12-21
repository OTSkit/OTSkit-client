import { describe, it, expect } from 'vitest'
import { DEFAULT_CALENDARS } from '../../src/index.js'
import { DEFAULT_CALENDAR_WHITELIST } from '../../src/network/calendar.js'

// The client owns its calendar lists (core 1.0 has none). The expected values are written here
// by hand, from the lists published with 0.7.2: changing a destination must fail a test.
describe('default calendar lists', () => {
  it('DEFAULT_CALENDARS is the four public aggregators, in the order the reference client uses', () => {
    expect(DEFAULT_CALENDARS).toEqual([
      'https://a.pool.opentimestamps.org',
      'https://b.pool.opentimestamps.org',
      'https://a.pool.eternitywall.com',
      'https://ots.btc.catallaxy.com',
    ])
  })

  // What each aggregator answered with on 2026-12-21: the calendar behind it, not itself.
  it('default whitelist admits the calendars the default aggregators name in their answers', () => {
    expect(
      [
        'https://alice.btc.calendar.opentimestamps.org',
        'https://bob.btc.calendar.opentimestamps.org',
        'https://finney.calendar.eternitywall.com',
        'https://btc.calendar.catallaxy.com',
      ].map((url) => DEFAULT_CALENDAR_WHITELIST.contains(url))
    ).toEqual([true, true, true, true])
  })

  it('default whitelist admits a calendar that is under a pattern but is none of the four', () => {
    const host = 'https://zed.calendar.opentimestamps.org'
    expect(DEFAULT_CALENDAR_WHITELIST.contains(host)).toBe(true)
  })

  it('default whitelist rejects an untrusted calendar host', () => {
    expect(DEFAULT_CALENDAR_WHITELIST.contains('https://evil.example.com')).toBe(false)
  })

  it('default whitelist rejects the aggregators: a pending attestation names a calendar, not a pool', () => {
    expect(DEFAULT_CALENDARS.map((url) => DEFAULT_CALENDAR_WHITELIST.contains(url))).toEqual([
      false,
      false,
      false,
      false,
    ])
  })
})
