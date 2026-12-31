import { describe, it, expect } from 'vitest'
import { UrlWhitelist, DEFAULT_CALENDAR_WHITELIST } from '../../src/network/calendar.js'
import { ValidationError } from '../../src/errors.js'

describe('UrlWhitelist', () => {
  it('a subdomain wildcard accepts exactly one host label', () => {
    const wl = new UrlWhitelist(['https://*.calendar.opentimestamps.org'])
    expect(wl.contains('https://bob.calendar.opentimestamps.org')).toBe(true)
    expect(wl.contains('https://alice.btc.calendar.opentimestamps.org')).toBe(false)
    expect(wl.contains('https://calendar.opentimestamps.org')).toBe(false)
  })

  it('accepts the real OTS calendars through the wildcard patterns', () => {
    // Guards against the whitelist rejecting every calendar. In browsers the URL parser encodes
    // the pattern's '*' as %2A; parseWhitelistPattern decodes it so these still match there too.
    for (const url of [
      'https://alice.btc.calendar.opentimestamps.org',
      'https://bob.btc.calendar.opentimestamps.org',
      'https://finney.calendar.eternitywall.com',
      'https://btc.calendar.catallaxy.com',
    ]) {
      expect(DEFAULT_CALENDAR_WHITELIST.contains(url)).toBe(true)
    }
  })

  it('a percent-encoded wildcard host (as browsers produce) still behaves as a wildcard', () => {
    const wl = new UrlWhitelist(['https://%2A.calendar.opentimestamps.org'])
    expect(wl.contains('https://bob.calendar.opentimestamps.org')).toBe(true)
  })

  it('rejects known bypasses: query suffix, dot-suffix, and sub-subdomain', () => {
    const wl = new UrlWhitelist(['https://*.calendar.opentimestamps.org'])
    expect(wl.contains('https://evil.com?foo=alice.btc.calendar.opentimestamps.org')).toBe(false)
    expect(wl.contains('https://alice.btc.calendar.opentimestamps.org.evil.com')).toBe(false)
    expect(wl.contains('https://x.y.calendar.opentimestamps.org')).toBe(false)
  })

  it('rejects userinfo bypass (RFC 3986 §3.2.1)', () => {
    const wl = new UrlWhitelist(['https://*.calendar.opentimestamps.org'])
    // new URL() isolates the real hostname (evil.com); userinfo is not the host
    expect(wl.contains('https://alice.btc.calendar.opentimestamps.org@evil.com/')).toBe(false)
  })

  it.each([
    ['credentials', 'https://user:pw@alice.btc.calendar.opentimestamps.org'],
    ['a user name alone', 'https://user@alice.btc.calendar.opentimestamps.org'],
    ['an empty query', 'https://alice.btc.calendar.opentimestamps.org?'],
    ['an empty fragment', 'https://alice.btc.calendar.opentimestamps.org#'],
    ['an empty query after the path', 'https://alice.btc.calendar.opentimestamps.org/?'],
  ])('a listed calendar written with %s is not that calendar', (_what, url) => {
    expect(DEFAULT_CALENDAR_WHITELIST.contains(url)).toBe(false)
    expect(new UrlWhitelist(['https://alice.btc.calendar.opentimestamps.org']).contains(url)).toBe(
      false
    )
  })

  it('rejects hosts outside the allowlist', () => {
    const wl = new UrlWhitelist(['https://*.calendar.opentimestamps.org'])
    expect(wl.contains('https://evil.example.com')).toBe(false)
    expect(wl.contains('https://calendar.opentimestamps.org.evil.com')).toBe(false)
  })

  it('rejects path, query, and fragments when the pattern is a base URL', () => {
    const wl = new UrlWhitelist(['https://*.opentimestamps.org'])
    expect(wl.contains('https://a.opentimestamps.org/evil/path')).toBe(false)
    expect(wl.contains('https://a.opentimestamps.org/../admin')).toBe(false)
    expect(wl.contains('https://a.opentimestamps.org?x=a.opentimestamps.org')).toBe(false)
    expect(wl.contains('https://a.opentimestamps.org#x')).toBe(false)
  })

  it('validates scheme and port as part of the allowed authority', () => {
    const httpsOnly = new UrlWhitelist(['https://a.opentimestamps.org'])
    expect(httpsOnly.contains('https://a.opentimestamps.org')).toBe(true)
    expect(httpsOnly.contains('HTTPS://a.opentimestamps.org')).toBe(true)
    expect(httpsOnly.contains('http://a.opentimestamps.org')).toBe(false)
    expect(httpsOnly.contains('ftp://a.opentimestamps.org')).toBe(false)
    expect(httpsOnly.contains('https://a.opentimestamps.org:444')).toBe(false)

    const withPort = new UrlWhitelist(['https://a.opentimestamps.org:444'])
    expect(withPort.contains('https://a.opentimestamps.org:444')).toBe(true)
    expect(withPort.contains('https://a.opentimestamps.org')).toBe(false)
  })

  it('adds both http:// and https:// variants when no scheme is provided', () => {
    const wl = new UrlWhitelist(['*.calendar.opentimestamps.org'])
    expect(wl.contains('http://a.calendar.opentimestamps.org')).toBe(true)
    expect(wl.contains('https://a.calendar.opentimestamps.org')).toBe(true)
  })

  it('rejects inputs that are not expected public URLs', () => {
    const wl = new UrlWhitelist(['https://*.calendar.opentimestamps.org'])
    expect(wl.contains('')).toBe(false)
    expect(wl.contains('https://127.0.0.1')).toBe(false)
    expect(wl.contains('https://[::1]')).toBe(false)
    expect(wl.contains('not a url')).toBe(false)
  })

  it('rejects an entry that is not a string', () => {
    // @ts-expect-error intentional invalid input
    expect(() => new UrlWhitelist([123])).toThrow(ValidationError)
  })

  it.each([
    ['a wildcard inside a label', 'https://not-*-valid.example.com'],
    ['a port that does not exist', 'https://calendar.example.com:99999'],
    ['no host', 'https://'],
  ])('rejects a structurally invalid pattern: %s', (_what, pattern) => {
    expect(() => new UrlWhitelist([pattern])).toThrow(ValidationError)
  })

  it('toString lists the entries', () => {
    const wl = new UrlWhitelist(['https://a.opentimestamps.org', 'https://*.example.org'])
    expect(wl.toString()).toBe(
      'UrlWhitelist([https://a.opentimestamps.org, https://*.example.org])'
    )
  })

  it('default allowlist accepts the required official calendars', () => {
    expect(
      DEFAULT_CALENDAR_WHITELIST.contains('https://alice.btc.calendar.opentimestamps.org')
    ).toBe(true)
    expect(DEFAULT_CALENDAR_WHITELIST.contains('https://finney.calendar.eternitywall.com')).toBe(
      true
    )
  })

  describe('the path of a calendar', () => {
    const H = 'https://cal.example'
    const takes = (pattern: string, url: string) =>
      new UrlWhitelist([H + pattern]).contains(H + url)
    const UNDER_A_PATH = ['/ots', '/ots/', '/ots//', '/ots///']
    const ROOT = ['', '/', '//', '///']

    it.each(UNDER_A_PATH.flatMap((pattern) => UNDER_A_PATH.map((url) => [pattern, url])))(
      'a calendar under a path is the same with any number of slashes at the end: %s takes %s',
      (pattern, url) => {
        expect(takes(pattern, url)).toBe(true)
      }
    )

    it.each(ROOT.flatMap((pattern) => ROOT.map((url) => [pattern, url])))(
      'the root is the same with any number of slashes at the end: "%s" takes "%s"',
      (pattern, url) => {
        expect(takes(pattern, url)).toBe(true)
      }
    )

    it('a public calendar written with slashes at the end is that calendar', () => {
      expect(
        DEFAULT_CALENDAR_WHITELIST.contains('https://alice.btc.calendar.opentimestamps.org//')
      ).toBe(true)
    })

    it.each([
      ['/ots', '/./ots', true],
      ['/ots', '/x/../ots', true],
      ['/ots', '/ots/.', true],
      ['/ots', '/ots/x/..', true],
      ['/ots', '/ots/..', false],
      ['', '/ots/..', true],
    ])(
      'dot segments match only when the request path is the same: %s, %s',
      (pattern, url, same) => {
        expect(takes(pattern, url)).toBe(same)
      }
    )

    it.each([
      ['/ots', '/ots//.'],
      ['/ots//', '/ots//.'],
      ['/ots//', '/ots//x/..'],
      ['//', '//.'],
      ['', '//.'],
    ])(
      'a dot segment that leaves a slash more inside the request path is another calendar: %s, %s',
      (pattern, url) => {
        expect(takes(pattern, url)).toBe(false)
      }
    )

    it.each([
      ['a longer path', '/ots', '/ots/child'],
      ['a longer path after a slash', '/ots/', '/ots/child'],
      ['a longer last segment', '/ots', '/ots2'],
      ['a shorter path', '/ots/child', '/ots'],
      ['other letter case', '/ots', '/OTS'],
      ['a slash more inside', '/a/b', '/a//b'],
      ['a slash more at the start', '/ots', '//ots'],
      ['the path of a request', '/ots', '/ots/digest'],
    ])('a listed base does not allow %s', (_what, pattern, url) => {
      expect(takes(pattern, url)).toBe(false)
    })
  })

  it('host matching is case-insensitive', () => {
    const wl = new UrlWhitelist(['https://*.calendar.opentimestamps.org'])
    expect(wl.contains('https://BOB.Calendar.OpenTimestamps.org')).toBe(true)
  })
})
