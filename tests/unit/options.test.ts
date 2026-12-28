import { describe, it, expect } from 'vitest'
import { baseUrl, resolveResilience } from '../../src/core/options.js'
import { ResilientNetworkLayer } from '../../src/network/resilience.js'
import { ValidationError } from '../../src/errors.js'
import { DEFAULT_RESILIENCE } from '../../src/types.js'
import { OpenTimestampsClient } from '../../src/client.js'
import { OpenTimestampsBrowserClient } from '../../src/browser.js'
import { EsploraClient } from '../../src/network/esplora.js'
import { runInNewContext } from 'node:vm'

/** Builds `{ a: { b: value } }` from the path `a.b`. */
function at(path: string, value: unknown): Record<string, unknown> {
  return path.split('.').reduceRight<unknown>((inner, key) => ({ [key]: inner }), value) as Record<
    string,
    unknown
  >
}

const notIntegers: unknown[] = [NaN, Infinity, -Infinity, 1.5, '3', null, true, 2 ** 53]
const TIMER_MAX = 2_147_483_647

describe('resilience options', () => {
  it('no options resolve to the defaults', () => {
    expect(resolveResilience(undefined)).toEqual(DEFAULT_RESILIENCE)
  })

  it('a single nested value overrides only that value', () => {
    const resolved = resolveResilience({ retries: { backoff: { jitter: 'none' } } })
    expect(resolved).toEqual({
      ...DEFAULT_RESILIENCE,
      retries: {
        ...DEFAULT_RESILIENCE.retries,
        backoff: { ...DEFAULT_RESILIENCE.retries.backoff, jitter: 'none' },
      },
    })
  })

  it('an undefined value keeps the default', () => {
    const resolved = resolveResilience({
      requestTimeoutMs: undefined,
      retries: { maxAttempts: undefined, backoff: undefined },
      circuitBreaker: undefined,
    })
    expect(resolved).toEqual(DEFAULT_RESILIENCE)
  })

  it('unknown keys are ignored', () => {
    expect(resolveResilience({ totalTimeout: 5, retries: { attempts: 9 } })).toEqual(
      DEFAULT_RESILIENCE
    )
  })

  it.each([
    ['resilience', 5],
    ['resilience', null],
    ['resilience', []],
    ['resilience.retries', null],
    ['resilience.retries', 'x'],
    ['resilience.retries.backoff', null],
    ['resilience.circuitBreaker', 3],
  ])('%s must be an object, not %j', (path, value) => {
    const input = path === 'resilience' ? value : at(path.slice('resilience.'.length), value)
    expect(() => resolveResilience(input)).toThrow(new ValidationError(`${path} must be an object`))
  })

  it.each([
    ['totalTimeoutMs', 'requestTimeoutMs'],
    ['connectTimeoutMs', 'attemptTimeoutMs'],
  ])('rejects the 0.x name %s, saying what it is called now', (old, now) => {
    // An unknown key is ignored: without this the old name would quietly mean "the default".
    expect(() => resolveResilience({ [old]: 1000 })).toThrow(
      new ValidationError(`resilience.${old} must be given as resilience.${now}`)
    )
  })

  it.each([1, 2, 0, null])(
    'halfOpenMaxAttempts (%j) is gone: it says so instead of ignoring it',
    (v) => {
      expect(() => resolveResilience({ circuitBreaker: { halfOpenMaxAttempts: v } })).toThrow(
        new ValidationError(
          'resilience.circuitBreaker.halfOpenMaxAttempts must be left out: one probe is always sent'
        )
      )
    }
  )

  it('the circuit breaker is off unless asked for', () => {
    expect(resolveResilience(undefined).circuitBreaker.enabled).toBe(false)
    expect(resolveResilience({ circuitBreaker: { enabled: true } }).circuitBreaker).toEqual({
      enabled: true,
      failureThreshold: 5,
      recoveryTimeoutMs: 15000,
    })
  })

  describe.each([
    ['retries.maxAttempts', 1, Number.MAX_SAFE_INTEGER],
    ['circuitBreaker.failureThreshold', 1, Number.MAX_SAFE_INTEGER],
    ['maxResponseBytes', 1, Number.MAX_SAFE_INTEGER],
    ['requestTimeoutMs', 1, TIMER_MAX],
    ['attemptTimeoutMs', 1, TIMER_MAX],
    ['retries.backoff.initialDelayMs', 0, TIMER_MAX],
    ['retries.backoff.maxDelayMs', 0, TIMER_MAX],
    ['circuitBreaker.recoveryTimeoutMs', 0, TIMER_MAX],
  ])('%s is an integer from %d to %d', (path, min, max) => {
    it.each([min, max])('takes the bound %d as given', (value) => {
      expect(resolveResilience(at(path, value))).toMatchObject(at(path, value))
    })

    it.each([min - 1, max + 1, ...notIntegers])('rejects %s', (value) => {
      expect(() => resolveResilience(at(path, value))).toThrow(
        new ValidationError(`resilience.${path} must be an integer from ${min} to ${max}`)
      )
    })
  })

  it.each(['retries.enabled', 'circuitBreaker.enabled'])('%s is a real boolean', (path) => {
    for (const value of [true, false]) {
      expect(resolveResilience(at(path, value))).toMatchObject(at(path, value))
    }
    for (const value of ['false', 0, 1, null]) {
      expect(() => resolveResilience(at(path, value))).toThrow(
        new ValidationError(`resilience.${path} must be a boolean`)
      )
    }
  })

  it.each([
    ['retries.backoff.strategy', ['exponential', 'linear', 'constant']],
    ['retries.backoff.jitter', ['none', 'full', 'equal']],
  ])('%s is one of its published values', (path, allowed) => {
    for (const value of allowed) {
      expect(resolveResilience(at(path, value))).toMatchObject(at(path, value))
    }
    for (const value of ['bogus', 'Full', 5, null]) {
      expect(() => resolveResilience(at(path, value))).toThrow(
        new ValidationError(`resilience.${path} must be one of: ${allowed.join(', ')}`)
      )
    }
  })

  it('a disabled section still validates the values it was given', () => {
    expect(() => resolveResilience({ retries: { enabled: false, maxAttempts: 0 } })).toThrow(
      ValidationError
    )
  })

  it('a rejected value is never interpolated into the message', () => {
    // A Symbol would throw a TypeError if interpolated, and a secret would leak into logs.
    expect(() => resolveResilience({ requestTimeoutMs: Symbol('x') })).toThrow(
      new ValidationError(`resilience.requestTimeoutMs must be an integer from 1 to ${TIMER_MAX}`)
    )
    expect(() => resolveResilience({ requestTimeoutMs: 'hunter2' })).toThrow(
      new ValidationError(`resilience.requestTimeoutMs must be an integer from 1 to ${TIMER_MAX}`)
    )
  })

  it('building the network layer directly applies the same rules', () => {
    expect(
      () => new ResilientNetworkLayer({ ...DEFAULT_RESILIENCE, requestTimeoutMs: NaN })
    ).toThrow(
      new ValidationError(`resilience.requestTimeoutMs must be an integer from 1 to ${TIMER_MAX}`)
    )
  })
})

const A = 'https://a.example.com'
const B = 'https://b.example.com'

describe('client options', () => {
  const build = (options: unknown) => () => new OpenTimestampsClient(options as never)

  it.each([
    ['null', null],
    ['a string', 'x'],
    ['an array', []],
  ])('the options cannot be %s', (_label, value) => {
    expect(build(value)).toThrow(new ValidationError('options must be an object'))
  })

  it('leaving calendars out selects the defaults', () => {
    expect(build({})).not.toThrow()
    expect(build({ calendars: undefined })).not.toThrow()
  })

  it('an empty calendar list is rejected instead of meaning the defaults', () => {
    expect(build({ calendars: [] })).toThrow(
      new ValidationError('calendars must be a non-empty array of URLs')
    )
  })

  it('takes 16 calendars and rejects 17: upgrade asks 16 questions in a call, and a calendar past them would never be asked', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `https://c${i}.example.com`)
    expect(build({ calendars: many(16) })).not.toThrow()
    expect(build({ calendars: many(17) })).toThrow(
      new ValidationError('calendars must be an array of at most 16 URLs')
    )
  })

  it.each([
    ['a string', A],
    ['null', null],
    ['an object with a length', { length: 2 }],
  ])('calendars cannot be %s', (_label, value) => {
    expect(build({ calendars: value })).toThrow(
      new ValidationError('calendars must be a non-empty array of URLs')
    )
  })

  it.each([
    ['a number', 5],
    ['null', null],
    ['text that is not a URL', 'not a url'],
    ['a URL that is not http(s)', 'ftp://a.example.com'],
    ['a URL object', new URL(A)],
    ['a URL with credentials', 'https://user:pw@a.example.com'],
    ['a URL with a user name alone', 'https://user@a.example.com'],
    ['a URL with a password alone', 'https://:pw@a.example.com'],
    ['a URL with a query', 'https://a.example.com/base?x=1'],
    ['a URL with an empty query', 'https://a.example.com/?'],
    ['a URL with a fragment', 'https://a.example.com/#x'],
    ['a URL with an empty fragment', 'https://a.example.com/#'],
  ])('a calendar cannot be %s', (_label, value) => {
    expect(build({ calendars: [A, value] })).toThrow(
      new ValidationError(
        'calendars[1] must be an http(s) URL without credentials, query or fragment'
      )
    )
  })

  it.each([
    ['a space after the host', 'https://a.example.com ', 'https://a.example.com/'],
    ['a control character after the host', 'https://a.example.com\u0001', 'https://a.example.com/'],
    ['a space before the scheme', ' https://a.example.com/api', 'https://a.example.com/api'],
    ['a line break at the end', 'https://a.example.com/api\n', 'https://a.example.com/api'],
    ['a space after the path', 'https://a.example.com/api ', 'https://a.example.com/api'],
    ['capitals in scheme and host', 'HTTPS://A.Example.COM/Api', 'https://a.example.com/Api'],
    ['the default port', 'https://a.example.com:443/api/', 'https://a.example.com/api/'],
    ['a single slash after the scheme', 'https:/a.example.com', 'https://a.example.com/'],
  ])('a base URL with %s is kept as the parser reads it', (_label, written, kept) => {
    expect(baseUrl(written, 'calendars[0]', false)).toBe(kept)
  })

  it('a rejected URL is not quoted: it may carry a password', () => {
    let message = ''
    try {
      build({ calendars: ['https://user:hunter2@a.example.com', B] })()
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toMatch(/^calendars\[0\] must be /)
    expect(message).not.toContain('hunter2')
  })

  it.each(['calendars', 'upgradeCalendars'])(
    'plain http in %s is only taken when private calendars are allowed',
    (option) => {
      const list = ['http://a.example.com', B]
      expect(build({ [option]: list })).toThrow(
        new ValidationError(
          `${option}[0] must be an https URL: plain http is only taken for a destination allowed to be private`
        )
      )
      expect(build({ [option]: list, allowPrivateCalendars: true })).not.toThrow()
      // The permission of the explorer is another one.
      expect(build({ [option]: list, allowPrivateEsplora: true })).toThrow(ValidationError)
    }
  )

  it('a hole in the calendar list is rejected', () => {
    const sparse = new Array<string>(3)
    sparse[0] = A
    sparse[2] = A
    expect(build({ calendars: sparse })).toThrow(/calendars\[1\]/)
  })

  it('a calendar may have a port and a base path', () => {
    expect(build({ calendars: ['https://localhost:8080/ots', B] })).not.toThrow()
  })

  it('upgradeCalendars may be left out or empty: no calendar besides the public ones', () => {
    expect(build({ upgradeCalendars: undefined })).not.toThrow()
    expect(build({ upgradeCalendars: [] })).not.toThrow()
  })

  it.each([
    ['a string', A],
    ['null', null],
    ['an object with a length', { length: 1 }],
  ])('upgradeCalendars cannot be %s', (_label, value) => {
    expect(build({ upgradeCalendars: value })).toThrow(
      new ValidationError('upgradeCalendars must be an array of URLs')
    )
  })

  it.each([
    ['a number', 5],
    ['text that is not a URL', 'not a url'],
    ['a URL that is not http(s)', 'ftp://a.example.com'],
    ['a URL with credentials', 'https://user:pw@a.example.com'],
    ['a URL with a query', 'https://a.example.com/?x=1'],
    ['a URL with a fragment', 'https://a.example.com/#x'],
  ])('a calendar for upgrade cannot be %s', (_label, value) => {
    expect(build({ upgradeCalendars: [A, value] })).toThrow(
      new ValidationError(
        'upgradeCalendars[1] must be an http(s) URL without credentials, query or fragment'
      )
    )
  })

  it('a calendar for upgrade cannot be a wildcard pattern', () => {
    expect(build({ upgradeCalendars: ['https://*.example.com'] })).toThrow(
      new ValidationError('upgradeCalendars[0] must be an exact URL, without a wildcard')
    )
  })

  it.each([
    ['in capitals', 'https://%2A.example.com/ots'],
    ['in small letters', 'https://%2a.example.com'],
    ['inside a label', 'https://a%2Ab.example.com'],
  ])('nor a wildcard written percent-encoded %s in the host', (_what, url) => {
    expect(build({ upgradeCalendars: [url] })).toThrow(
      new ValidationError('upgradeCalendars[0] must be an exact URL, without a wildcard')
    )
  })

  it('a calendar for upgrade may have a port and a base path', () => {
    expect(build({ upgradeCalendars: ['https://localhost:8080/ots'] })).not.toThrow()
  })

  it.each([
    ['"no"', 'no'],
    ['1', 1],
    ['null', null],
  ])('allowPrivateCalendars and allowPrivateEsplora cannot be %s', (_label, value) => {
    expect(build({ allowPrivateCalendars: value })).toThrow(
      new ValidationError('allowPrivateCalendars must be a boolean')
    )
    expect(build({ allowPrivateEsplora: value })).toThrow(
      new ValidationError('allowPrivateEsplora must be a boolean')
    )
  })

  it.each([
    ['a number', 5],
    ['null', null],
    ['text that is not a URL', 'not a url'],
    ['a URL that is not http(s)', 'ftp://a.example.com'],
    ['a URL with credentials', 'https://user:pw@a.example.com/api'],
    ['a URL with a query', 'https://a.example.com/api?x=1'],
    ['a URL with a fragment', 'https://a.example.com/api#x'],
  ])('esploraUrl cannot be %s', (_label, value) => {
    expect(build({ esploraUrl: value })).toThrow(
      new ValidationError(
        'esploraUrl must be an http(s) URL without credentials, query or fragment'
      )
    )
  })

  it('esploraUrl may have a port and a base path', () => {
    expect(build({ esploraUrl: 'https://explorer.example.com:8443/api' })).not.toThrow()
  })

  it('plain http in esploraUrl is only taken when a private explorer is allowed', () => {
    const esploraUrl = 'http://localhost:3002'
    expect(build({ esploraUrl })).toThrow(
      new ValidationError(
        'esploraUrl must be an https URL: plain http is only taken for a destination allowed to be private'
      )
    )
    expect(build({ esploraUrl, allowPrivateEsplora: true })).not.toThrow()
    expect(build({ esploraUrl, allowPrivateCalendars: true })).toThrow(ValidationError)
  })

  it.each([
    ['an empty object', {}],
    ['a number', 5],
    ['null', null],
    ['missing error()', { debug() {}, info() {}, warn() {} }],
  ])('a logger cannot be %s', (_label, value) => {
    expect(build({ logger: value })).toThrow(/^logger must be an object with/)
  })

  it('nothing is logged when the options are invalid', () => {
    const lines: string[] = []
    const log = (m: string) => void lines.push(m)
    const logger = { debug: log, info: log, warn: log, error: log }
    expect(build({ logger, resilience: { requestTimeoutMs: 0 } })).toThrow(ValidationError)
    expect(lines).toEqual([])
  })

  it.each([
    ['an empty object', {}],
    ['a string', 'x'],
    ['null', null],
  ])('the client signal cannot be %s', (_label, value) => {
    expect(build({ signal: value })).toThrow(new ValidationError('signal must be an AbortSignal'))
  })

  it('a signal created in another realm is accepted', () => {
    // Its prototype belongs to the other realm: instanceof fails here, the shape does not.
    const foreign = Object.create(runInNewContext('Object.prototype') as object, {
      aborted: { value: false },
      addEventListener: { value: () => {} },
      removeEventListener: { value: () => {} },
    }) as unknown
    expect(foreign instanceof AbortSignal).toBe(false)
    expect(new OpenTimestampsClient({ signal: foreign as AbortSignal })).toBeInstanceOf(
      OpenTimestampsClient
    )
  })

  it('an invalid resilience value fails when the client is built', () => {
    expect(build({ resilience: { retries: { maxAttempts: 0 } } })).toThrow(
      /^resilience\.retries\.maxAttempts must be/
    )
  })
})

describe('options of a single call', () => {
  const client = new OpenTimestampsClient({ calendars: [A, B] })
  const hash = 'a'.repeat(64)

  it.each([
    ['an empty object', {}],
    ['a string', 'x'],
    ['null', null],
  ])(
    'stamp and upgrade reject a signal that is %s before doing anything',
    async (_label, value) => {
      const rejected = new ValidationError('options.signal must be an AbortSignal')
      await expect(client.stamp(hash, { signal: value as never })).rejects.toThrow(rejected)
      await expect(client.upgrade(Buffer.alloc(1), { signal: value as never })).rejects.toThrow(
        rejected
      )
    }
  )

  it('the options of a call cannot be null', async () => {
    await expect(client.stamp(hash, null as never)).rejects.toThrow(
      new ValidationError('options must be an object')
    )
  })
})

describe('browser client options', () => {
  const build = (options: unknown) => () => new OpenTimestampsBrowserClient(options as never)

  it.each([0, 4, 1.5, '2'])('a threshold of %s fails when the client is built', (value) => {
    expect(build({ minimumSuccessfulSubmissions: value })).toThrow(/^minimumSuccessfulSubmissions/)
  })

  it('a threshold from 1 to the number of browser calendars is accepted', () => {
    expect(build({ minimumSuccessfulSubmissions: 1 })).not.toThrow()
    expect(build({ minimumSuccessfulSubmissions: 3 })).not.toThrow()
  })

  it('the options cannot be null', () => {
    expect(build(null)).toThrow(new ValidationError('options must be an object'))
  })

  it('a logger without its four methods is rejected', () => {
    expect(build({ logger: {} })).toThrow(/^logger must be an object with/)
  })
})

describe('EsploraClient options', () => {
  const build = (options: unknown) => () => new EsploraClient(options as never)

  it.each([
    ['null', null],
    ['a URL string', 'https://explorer.example/api'],
    ['an array', []],
    ['a number', 5],
    ['a function', () => {}],
  ])('the options cannot be %s', (_label, value) => {
    expect(build(value)).toThrow(new ValidationError('options must be an object'))
  })

  it('leaving the options out selects the defaults', () => {
    expect(build(undefined)).not.toThrow()
    expect(build({})).not.toThrow()
    expect(build({ url: undefined })).not.toThrow()
  })

  it.each([
    ['an empty object', {}],
    ['a number', 5],
    ['null', null],
    ['missing error()', { debug() {}, info() {}, warn() {} }],
  ])('a logger cannot be %s', (_label, value) => {
    expect(build({ logger: value })).toThrow(/^logger must be an object with/)
  })

  it('a url of null is rejected, not replaced by the default explorer', () => {
    expect(build({ url: null })).toThrow(/^url must be an http\(s\) URL/)
  })

  it('nothing is logged when the options are invalid', () => {
    const lines: string[] = []
    const log = (m: string) => void lines.push(m)
    const logger = { debug: log, info: log, warn: log, error: log }
    expect(build({ logger, url: 'not a url' })).toThrow(ValidationError)
    expect(lines).toEqual([])
  })
})

describe('the stamp threshold when it is not a number', () => {
  const notAnInteger = new ValidationError('minimumSuccessfulSubmissions must be an integer >= 1')
  const clients = [
    ['OpenTimestampsClient', (o: object) => new OpenTimestampsClient({ calendars: [A, B], ...o })],
    ['OpenTimestampsBrowserClient', (o: object) => new OpenTimestampsBrowserClient(o)],
  ] as const

  it.each(clients)('%s rejects null instead of taking it as the default', (_name, build) => {
    expect(() => build({ minimumSuccessfulSubmissions: null })).toThrow(notAnInteger)
  })

  it.each(clients)('%s takes the default when it is left out or undefined', (_name, build) => {
    expect(() => build({})).not.toThrow()
    expect(() => build({ minimumSuccessfulSubmissions: undefined })).not.toThrow()
  })

  it('the default is 2: one calendar is too few for it, left out or undefined', () => {
    const tooFew = new ValidationError(
      'minimumSuccessfulSubmissions (2) cannot exceed the number of calendars (1)'
    )
    expect(() => new OpenTimestampsClient({ calendars: [A] })).toThrow(tooFew)
    expect(
      () =>
        new OpenTimestampsClient({
          calendars: [A],
          minimumSuccessfulSubmissions: undefined as never,
        })
    ).toThrow(tooFew)
  })

  it('null with one calendar is reported as null, not as a 2 nobody gave', () => {
    expect(
      () =>
        new OpenTimestampsClient({ calendars: [A], minimumSuccessfulSubmissions: null as never })
    ).toThrow(notAnInteger)
  })
})
