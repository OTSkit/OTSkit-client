/**
 * Cancellation through the public client. Every scenario keeps the request in flight and has the
 * calendar ready to answer with a valid response, so the only way to the expected outcome is the
 * signal actually reaching the transport. Exact timing of deadlines lives in
 * tests/unit/fetch-adapter.test.ts and tests/unit/resilience.test.ts (controlled clock).
 */
import { describe, it, expect, onTestFinished, vi } from 'vitest'
import { http, HttpResponse } from 'msw'
import { DetachedTimestampFile } from '@otskit/core'
import { OpenTimestampsClient } from '../../src/client.js'
import { StampError } from '../../src/errors.js'
import type { ClientOptions } from '../../src/types.js'
import { server } from '../mocks/server.js'
import {
  FAKE_INCOMPLETE_OTS,
  FAKE_COMPLETE_OTS,
  INCOMPLETE_COMMITMENT,
  BITCOIN_HEIGHT,
  bitcoinResponseFor,
  pendingResponseFor,
} from '../mocks/handlers.js'

const ALICE = 'https://alice.btc.calendar.opentimestamps.org'
const BOB = 'https://bob.btc.calendar.opentimestamps.org'
const HASH = 'ab'.repeat(32)

// *.example.com does not resolve; allowPrivateCalendars skips the DNS check so the scenario is
// decided by the handlers alone.
const localClient = (options: Omit<ClientOptions, 'allowPrivateCalendars'>) =>
  new OpenTimestampsClient({ ...options, allowPrivateCalendars: true })

const body = (bytes: Uint8Array) =>
  HttpResponse.arrayBuffer(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  )

/** A calendar that holds every request until `release()`, then answers with a valid response. */
function heldCalendar(url: string) {
  let release!: () => void
  const released = new Promise<void>((r) => (release = r))
  let arrived!: () => void
  const entered = new Promise<void>((r) => (arrived = r))
  let requests = 0
  server.use(
    http.post(`${url}/digest`, async ({ request }) => {
      requests++
      const digest = new Uint8Array(await request.arrayBuffer())
      arrived()
      await released
      return body(pendingResponseFor(digest, url))
    })
  )
  return { entered, release, requests: () => requests }
}

const ABORTED = { name: 'AbortError', code: 'OTS_CLIENT_ABORTED' }

const pendingUris = (proof: Uint8Array) =>
  DetachedTimestampFile.deserialize(proof)
    .timestamp.allAttestations()
    .map(({ attestation }) => (attestation.kind === 'pending' ? attestation.uri : attestation.kind))

describe('stamp() cancellation', () => {
  it('fails the stamp with an aborted submission when the signal fires mid-request', async () => {
    const url = 'https://one.example.com'
    const calendar = heldCalendar(url)
    const controller = new AbortController()
    const stamping = localClient({ calendars: [url], minimumSuccessfulSubmissions: 1 })
      .stamp(HASH, { signal: controller.signal })
      .catch((e: unknown) => e)

    await calendar.entered
    controller.abort()
    calendar.release() // the valid answer is on its way: only the abort can fail this stamp

    // The caller stopped the stamp: that is what the rejection says, not "too few calendars".
    const error = await stamping
    expect(error).toMatchObject(ABORTED)
    expect((error as Error).cause).toMatchObject({ name: 'AbortError' }) // the signal's own reason
    expect(calendar.requests()).toBe(1) // an aborted request is not retried
  })

  it('aborts every calendar of the same stamp', async () => {
    const urls = ['https://c1.example.com', 'https://c2.example.com', 'https://c3.example.com']
    const calendars = urls.map(heldCalendar)
    const controller = new AbortController()
    const stamping = localClient({ calendars: urls, minimumSuccessfulSubmissions: 2 })
      .stamp(HASH, { signal: controller.signal })
      .catch((e: unknown) => e)

    await Promise.all(calendars.map((c) => c.entered))
    controller.abort()
    calendars.forEach((c) => c.release())

    expect(await stamping).toMatchObject(ABORTED)
    expect(calendars.map((c) => c.requests())).toEqual([1, 1, 1])
  })

  it('completes when the signal never fires', async () => {
    const url = 'https://one.example.com'
    const calendar = heldCalendar(url)
    calendar.release()
    const proof = await localClient({ calendars: [url], minimumSuccessfulSubmissions: 1 }).stamp(
      HASH,
      { signal: new AbortController().signal }
    )
    expect(pendingUris(proof)).toEqual([url])
  })

  it('aborting one stamp leaves a concurrent stamp of the same client untouched', async () => {
    const url = 'https://one.example.com'
    const calendar = heldCalendar(url)
    const client = localClient({ calendars: [url], minimumSuccessfulSubmissions: 1 })
    const aborted = new AbortController()
    const first = client.stamp(HASH, { signal: aborted.signal }).catch((e: unknown) => e)
    const second = client.stamp('cd'.repeat(32), { signal: new AbortController().signal })

    await calendar.entered
    aborted.abort()
    calendar.release()

    expect(await first).toMatchObject(ABORTED)
    const proof = await second
    expect(Buffer.from(DetachedTimestampFile.deserialize(proof).fileDigest()).toString('hex')).toBe(
      'cd'.repeat(32)
    )
    expect(pendingUris(proof)).toEqual([url])
  })

  it('a signal given to the constructor cancels the stamp too', async () => {
    const url = 'https://one.example.com'
    const calendar = heldCalendar(url)
    const controller = new AbortController()
    const stamping = localClient({
      calendars: [url],
      minimumSuccessfulSubmissions: 1,
      signal: controller.signal,
    })
      .stamp(HASH)
      .catch((e: unknown) => e)

    await calendar.entered
    controller.abort()
    calendar.release()

    expect(await stamping).toMatchObject(ABORTED)
  })

  it('a calendar that outlasts attemptTimeoutMs is a failed submission with the timeout code', async () => {
    const url = 'https://slow.example.com'
    const calendar = heldCalendar(url)
    const error = await localClient({
      calendars: [url],
      minimumSuccessfulSubmissions: 1,
      resilience: { attemptTimeoutMs: 20, retries: { enabled: false } },
    })
      .stamp(HASH)
      .catch((e: unknown) => e)
    calendar.release()

    expect(error).toBeInstanceOf(StampError)
    expect((error as StampError).failedSubmissions).toMatchObject([
      {
        calendar: url,
        error: {
          name: 'TimeoutError',
          code: 'OTS_CLIENT_TIMEOUT',
          message: 'No answer within 20 ms (attemptTimeoutMs)',
        },
      },
    ])
    expect(calendar.requests()).toBe(1)
  })
})

describe('upgrade() cancellation', () => {
  const client = () => new OpenTimestampsClient({ calendars: [ALICE, BOB] })

  /** Both calendars would confirm with Bitcoin; counts the requests that reach them. */
  function confirmingCalendars(hold?: Promise<void>) {
    const seen: string[] = []
    let arrived!: () => void
    const entered = new Promise<void>((r) => (arrived = r))
    server.use(
      ...[ALICE, BOB].map((url) =>
        http.get(`${url}/timestamp/:hex`, async ({ params }) => {
          seen.push(`${url}/${String(params.hex)}`)
          arrived()
          await hold
          return body(bitcoinResponseFor(INCOMPLETE_COMMITMENT, BITCOIN_HEIGHT))
        })
      )
    )
    return { seen, entered }
  }

  it('a confirmation that arrives after the abort is not merged', async () => {
    let release!: () => void
    const calendars = confirmingCalendars(new Promise<void>((r) => (release = r)))
    const controller = new AbortController()
    const upgrading = client()
      .upgrade(Buffer.from(FAKE_INCOMPLETE_OTS), { signal: controller.signal })
      .catch((e: unknown) => e)

    await calendars.entered
    controller.abort()
    release()

    // The caller stopped the round: that is what the rejection says, not a calendar failure.
    expect(await upgrading).toMatchObject(ABORTED)
    // Alice was in flight; Bob is not asked.
    const hex = Buffer.from(INCOMPLETE_COMMITMENT).toString('hex')
    expect(calendars.seen).toEqual([`${ALICE}/${hex}`])
  })

  it('a signal aborted beforehand reaches no calendar', async () => {
    const calendars = confirmingCalendars()
    const controller = new AbortController()
    controller.abort()
    const error = await client()
      .upgrade(Buffer.from(FAKE_INCOMPLETE_OTS), { signal: controller.signal })
      .catch((e: unknown) => e)
    expect(error).toMatchObject(ABORTED)
    expect(calendars.seen).toEqual([])
  })

  it('an abort during the second calendar rejects even though the first one had confirmed', async () => {
    let bobAsked!: () => void
    const bobEntered = new Promise<void>((r) => (bobAsked = r))
    server.use(
      http.get(`${ALICE}/timestamp/:hex`, () =>
        body(bitcoinResponseFor(INCOMPLETE_COMMITMENT, BITCOIN_HEIGHT))
      ),
      http.get(`${BOB}/timestamp/:hex`, async () => {
        bobAsked()
        await new Promise(() => {})
      })
    )
    const controller = new AbortController()
    const upgrading = client()
      .upgrade(Buffer.from(FAKE_INCOMPLETE_OTS), { signal: controller.signal })
      .catch((e: unknown) => e)
    await bobEntered
    controller.abort()
    expect(await upgrading).toMatchObject(ABORTED)
  })

  it('the same proof upgrades when the signal never fires', async () => {
    confirmingCalendars()
    const { proof } = await client().upgrade(Buffer.from(FAKE_INCOMPLETE_OTS), {
      signal: new AbortController().signal,
    })
    expect(pendingUris(proof)).toContain('bitcoin')
  })
})

describe('verify() cancellation', () => {
  const proof = () => Buffer.from(FAKE_COMPLETE_OTS)

  it('a signal given to the call, aborted beforehand, rejects instead of giving a result', async () => {
    const controller = new AbortController()
    controller.abort()
    const error: unknown = await new OpenTimestampsClient()
      .verify(proof(), 'aa'.repeat(32), { signal: controller.signal })
      .catch((e: unknown) => e)
    expect(error).toMatchObject(ABORTED)
  })

  it('a signal given to the constructor, aborted beforehand, rejects too', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      new OpenTimestampsClient({ signal: controller.signal }).verify(proof(), 'aa'.repeat(32))
    ).rejects.toMatchObject(ABORTED)
  })

  it('an abort while the explorer is answering rejects, and no other block is asked for', async () => {
    const seen: string[] = []
    let arrived!: () => void
    const entered = new Promise<void>((r) => (arrived = r))
    server.use(
      http.get('https://blockstream.info/api/block-height/:height', async ({ params }) => {
        seen.push(String(params.height))
        arrived()
        await new Promise(() => {})
        return HttpResponse.text('')
      })
    )
    const controller = new AbortController()
    const pending = new OpenTimestampsClient().verify(proof(), undefined, {
      signal: controller.signal,
    })
    await entered
    controller.abort()
    await expect(pending).rejects.toMatchObject(ABORTED)
    expect(seen).toEqual([String(BITCOIN_HEIGHT)])
  })

  it('the signal of the client still cancels a call that brings its own', async () => {
    const global = new AbortController()
    global.abort()
    await expect(
      new OpenTimestampsClient({ signal: global.signal }).verify(proof(), undefined, {
        signal: new AbortController().signal,
      })
    ).rejects.toMatchObject(ABORTED)
  })

  it('rejects a signal that is not one, before reading the proof', async () => {
    const error: unknown = await new OpenTimestampsClient()
      .verify(Buffer.from([1, 2, 3]), undefined, { signal: {} as AbortSignal })
      .catch((e: unknown) => e)
    expect(error).toHaveProperty('code', 'OTS_CLIENT_INVALID_ARGUMENT')
  })

  it('the same proof verifies when the signal never fires', async () => {
    const result = await new OpenTimestampsClient({
      signal: new AbortController().signal,
    }).verify(Buffer.from(FAKE_COMPLETE_OTS), 'aa'.repeat(32))
    expect(result).toMatchObject({ status: 'verified', blockHeight: BITCOIN_HEIGHT })
  })
})

describe('what a cancelled call rejects with', () => {
  const url = 'https://one.example.com'
  const one = (options: Omit<ClientOptions, 'allowPrivateCalendars'> = {}) =>
    localClient({ calendars: [url], minimumSuccessfulSubmissions: 1, ...options })

  it.each([
    ['an Error', new Error('user gave up')],
    ['a string', 'bye'],
    ['null', null],
  ])('keeps the reason given to abort() as the cause: %s', async (_kind, reason) => {
    const calendar = heldCalendar(url)
    const controller = new AbortController()
    const stamping = one()
      .stamp(HASH, { signal: controller.signal })
      .catch((e: unknown) => e)
    await calendar.entered
    controller.abort(reason)

    const error = (await stamping) as Error
    expect(error).toMatchObject(ABORTED)
    expect(error.cause).toBe(reason)
  })

  it('a time limit the caller sets with AbortSignal.timeout() is the caller aborting', async () => {
    heldCalendar(url)
    const error = (await one()
      .stamp(HASH, { signal: AbortSignal.timeout(20) })
      .catch((e: unknown) => e)) as Error
    expect(error).toMatchObject(ABORTED)
    expect(error.cause).toMatchObject({ name: 'TimeoutError' }) // the DOMException of the platform
  })

  it('a stamp that already had enough calendars rejects too', async () => {
    const urls = ['https://c1.example.com', 'https://c2.example.com']
    const [fast, slow] = urls.map(heldCalendar) as [
      ReturnType<typeof heldCalendar>,
      ReturnType<typeof heldCalendar>,
    ]
    fast.release()
    const controller = new AbortController()
    const stamping = localClient({ calendars: urls, minimumSuccessfulSubmissions: 1 })
      .stamp(HASH, { signal: controller.signal })
      .catch((e: unknown) => e)
    await slow.entered
    await new Promise((r) => setTimeout(r, 20)) // the first calendar has answered by now
    controller.abort()
    expect(await stamping).toMatchObject(ABORTED)
  })

  it('an abort while waiting to retry is the abort, not the failure before it', async () => {
    let asked!: () => void
    const entered = new Promise<void>((r) => (asked = r))
    let requests = 0
    server.use(
      http.get(`${ALICE}/timestamp/:hex`, () => {
        requests++
        asked()
        return new HttpResponse(null, { status: 503 })
      })
    )
    const controller = new AbortController()
    const upgrading = new OpenTimestampsClient({
      resilience: { retries: { backoff: { initialDelayMs: 60_000, jitter: 'none' } } },
    })
      .upgrade(Buffer.from(FAKE_INCOMPLETE_OTS), { signal: controller.signal })
      .catch((e: unknown) => e)
    await entered
    await new Promise((r) => setTimeout(r, 20)) // now inside the wait before the second attempt
    controller.abort()
    expect(await upgrading).toMatchObject(ABORTED)
    expect(requests).toBe(1)
  })
})

describe('a signal aborted before the call', () => {
  const aborted = () => AbortSignal.abort()

  it('rejects upgrade() of a proof that is already complete', async () => {
    await expect(
      new OpenTimestampsClient().upgrade(Buffer.from(FAKE_COMPLETE_OTS), { signal: aborted() })
    ).rejects.toMatchObject(ABORTED)
  })

  it('rejects verify() of a proof that would need no request', async () => {
    await expect(
      new OpenTimestampsClient().verify(Buffer.from(FAKE_INCOMPLETE_OTS), undefined, {
        signal: aborted(),
      })
    ).rejects.toMatchObject(ABORTED)
    await expect(
      new OpenTimestampsClient().verify(Buffer.from([1, 2, 3]), undefined, { signal: aborted() })
    ).rejects.toMatchObject(ABORTED)
  })

  it('still rejects a wrong argument as a wrong argument', async () => {
    await expect(
      new OpenTimestampsClient().stamp('not a hash', { signal: aborted() })
    ).rejects.toHaveProperty('code', 'OTS_CLIENT_INVALID_ARGUMENT')
  })
})

describe('a failure that arrives together with the abort', () => {
  // Retries are off, so nothing below the client turns the 500 into the abort.
  const resilience = { retries: { enabled: false } }
  const failingAs = (controller: AbortController) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        controller.abort()
        return Promise.resolve(new Response(null, { status: 500 }))
      })
    )
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
  }

  it('upgrade() rejects with the abort, not with the calendar failure', async () => {
    const controller = new AbortController()
    failingAs(controller)
    await expect(
      new OpenTimestampsClient({ resilience }).upgrade(Buffer.from(FAKE_INCOMPLETE_OTS), {
        signal: controller.signal,
      })
    ).rejects.toMatchObject(ABORTED)
  })

  it('verify() rejects with the abort, not with an indeterminate result', async () => {
    const controller = new AbortController()
    failingAs(controller)
    await expect(
      new OpenTimestampsClient({ resilience }).verify(Buffer.from(FAKE_COMPLETE_OTS), undefined, {
        signal: controller.signal,
      })
    ).rejects.toMatchObject(ABORTED)
  })
})
