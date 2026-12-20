/**
 * The error contract: `code` identifies the failure, `name` is a literal, `cause` is whatever
 * was caught. Messages are diagnostics and are not part of it.
 */
import { describe, it, expect } from 'vitest'
import {
  OpenTimestampsClientError,
  ValidationError,
  StampError,
  UpgradeError,
  NetworkError,
  CircuitBreakerError,
  CommitmentNotFoundError,
  CalendarResponseTooLargeError,
  EsploraResponseError,
  SizeLimitExceededError,
} from '../../src/errors.js'
import { assertSafeCalendarUrl } from '../../src/security/ssrf.js'
import { assertSafeCalendarUrlStructural } from '../../src/security/ssrf-web.js'
import { hexToBytes } from '../../src/utils/hex.js'
import { UrlWhitelist } from '../../src/network/calendar.js'

const built = [
  ['ValidationError', 'OTS_CLIENT_INVALID_ARGUMENT', new ValidationError('m')],
  ['StampError', 'OTS_CLIENT_STAMP_FAILED', new StampError('m', [], [])],
  ['UpgradeError', 'OTS_CLIENT_UPGRADE_FAILED', new UpgradeError('m')],
  ['NetworkError', 'OTS_CLIENT_NETWORK_ERROR', new NetworkError('m')],
  ['CircuitBreakerError', 'OTS_CLIENT_CIRCUIT_OPEN', new CircuitBreakerError('https://c')],
  ['CommitmentNotFoundError', 'OTS_CLIENT_COMMITMENT_NOT_FOUND', new CommitmentNotFoundError('m')],
  [
    'CalendarResponseTooLargeError',
    'OTS_CLIENT_RESPONSE_TOO_LARGE',
    new CalendarResponseTooLargeError('m'),
  ],
  ['EsploraResponseError', 'OTS_CLIENT_INVALID_ESPLORA_RESPONSE', new EsploraResponseError('m')],
  ['SizeLimitExceededError', 'OTS_CLIENT_RESPONSE_TOO_LARGE', new SizeLimitExceededError(10, 11)],
] as const

describe('error contract', () => {
  it.each(built)('%s carries the code %s and its own name', (name, code, error) => {
    expect(error).toBeInstanceOf(OpenTimestampsClientError)
    expect(error.code).toBe(code)
    expect(error.name).toBe(name)
  })

  it.each(built)('%s keeps its name when a minifier renames the class', (name, _code, error) => {
    type Ctor = new (...args: unknown[]) => Error
    const args =
      error instanceof StampError
        ? ['m', [], []]
        : error instanceof SizeLimitExceededError
          ? [10]
          : ['m']
    const c = class extends (error.constructor as Ctor) {}
    expect(c.name).toBe('c')
    expect(new c(...args).name).toBe(name)
  })

  it('a class takes a narrower code when the failure has one', () => {
    expect(new ValidationError('m', { code: 'OTS_CLIENT_INVALID_PROOF' }).code).toBe(
      'OTS_CLIENT_INVALID_PROOF'
    )
    expect(new NetworkError('m', { code: 'OTS_CLIENT_HTTP_ERROR', status: 503 })).toMatchObject({
      code: 'OTS_CLIENT_HTTP_ERROR',
      status: 503,
    })
  })

  it.each([
    ['an Error', new Error('inner')],
    ['null', null],
    ['a number', 20],
    ['an object', { reason: 'x' }],
  ])('keeps %s as the cause, untouched', (_label, cause) => {
    expect(new NetworkError('m', { cause }).cause).toBe(cause)
    expect(new ValidationError('m', { cause }).cause).toBe(cause)
  })

  it('has no cause property when none was given', () => {
    expect(Object.hasOwn(new NetworkError('m'), 'cause')).toBe(false)
    expect(Object.hasOwn(new NetworkError('m', { status: 500 }), 'cause')).toBe(false)
    expect(Object.hasOwn(new SizeLimitExceededError(1), 'cause')).toBe(false)
  })

  it('a network error says whether repeating the request can help only when it knows', () => {
    expect(new NetworkError('m', { retryable: false }).retryable).toBe(false)
    expect(Object.hasOwn(new NetworkError('m'), 'retryable')).toBe(false)
  })
})

const caught = async (fn: () => unknown): Promise<unknown> => {
  try {
    await fn()
  } catch (error) {
    return error
  }
  return undefined
}

describe('codes by failure', () => {
  it.each([
    ['not a URL', 'not a url'],
    ['another scheme', 'ftp://calendar.example'],
    ['credentials', 'https://user:pass@calendar.example'],
    ['a private IPv4', 'https://10.0.0.1'],
    ['a private IPv6', 'https://[::1]'],
  ])('a calendar URL with %s is rejected as a URL, not as a generic argument', async (_w, url) => {
    const error = await caught(() => assertSafeCalendarUrl(url, { allowPrivate: false }))
    expect(error).toBeInstanceOf(ValidationError)
    expect(error).toHaveProperty('code', 'OTS_CLIENT_CALENDAR_URL_REJECTED')
  })

  it.each([
    ['not a URL', 'not a url'],
    ['plain http', 'http://calendar.example'],
    ['credentials', 'https://user:pass@calendar.example'],
  ])('in the browser, a calendar URL with %s is rejected the same way', async (_w, url) => {
    const error = await caught(() => assertSafeCalendarUrlStructural(url))
    expect(error).toBeInstanceOf(ValidationError)
    expect(error).toHaveProperty('code', 'OTS_CLIENT_CALENDAR_URL_REJECTED')
  })

  it.each([
    ['hex of odd length', () => hexToBytes('abc')],
    ['hex with other characters', () => hexToBytes('zz')],
    ['a whitelist entry that is not text', () => new UrlWhitelist([5 as unknown as string])],
    ['a whitelist pattern that is not a URL', () => new UrlWhitelist(['https://not-*-valid.x'])],
  ])('%s is an invalid argument', async (_w, call) => {
    const error = await caught(call)
    expect(error).toBeInstanceOf(ValidationError)
    expect(error).toHaveProperty('code', 'OTS_CLIENT_INVALID_ARGUMENT')
  })
})
