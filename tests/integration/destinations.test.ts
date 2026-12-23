/**
 * Where the public client may connect. A real server listens on loopback and counts its
 * connections: a destination that is refused must not open one, whether the URL carries the
 * address or a name that resolves to it (`localhost`, resolved by the system like any other).
 * Nothing leaves the machine.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import http from 'node:http'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import { OpenTimestampsClient } from '../../src/client.js'
import { EsploraClient } from '../../src/network/esplora.js'
import { StampError } from '../../src/errors.js'
import { bytesToHex } from '../../src/utils/hex.js'
import { listen, server as msw } from '../mocks/server.js'
import {
  BITCOIN_HEIGHT,
  BLOCK_TIME,
  COMPLETE_BLOCK_HASH,
  COMPLETE_RAW_HEADER,
  FAKE_COMPLETE_OTS,
  pendingResponseFor,
} from '../mocks/handlers.js'

const HASH = 'ab'.repeat(32)
const quiet = { resilience: { retries: { enabled: false } } }
const REFUSED = { name: 'NetworkError', code: 'OTS_CLIENT_ADDRESS_REFUSED', retryable: false }

let connections = 0
const requests: string[] = []
/** Answers as a calendar and as an explorer under /api, to whatever name it is called by. */
const local = http.createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', (chunk: Buffer) => chunks.push(chunk))
  req.on('end', () => {
    requests.push(`${req.method} ${req.url}`)
    if (req.method === 'POST' && req.url === '/base/digest') {
      const own = `http://${req.headers.host}/base`
      return res.end(pendingResponseFor(new Uint8Array(Buffer.concat(chunks)), own))
    }
    if (req.url === `/api/block-height/${BITCOIN_HEIGHT}`) return res.end(COMPLETE_BLOCK_HASH)
    if (req.url === `/api/block/${COMPLETE_BLOCK_HASH}/header`) {
      return res.end(bytesToHex(COMPLETE_RAW_HEADER))
    }
    res.writeHead(404).end()
  })
})
local.on('connection', () => connections++)
let port = 0

beforeAll(async () => {
  // msw answers in place of the socket; here the socket is the thing under test.
  msw.close()
  await new Promise<void>((done) => local.listen(0, '127.0.0.1', done))
  port = (local.address() as AddressInfo).port
})
afterAll(async () => {
  local.closeAllConnections()
  await new Promise((done) => local.close(done))
  listen()
})
afterEach(() => {
  vi.restoreAllMocks()
  connections = 0
  requests.length = 0
})

/** Destinations that are not public: by name, by literal and in the forms that hide one. */
const notPublic = (): Array<[string, string, string]> => [
  ['a name that resolves to loopback', `localhost:${port}`, 'localhost resolves to '],
  ['a loopback address', `127.0.0.1:${port}`, '127.0.0.1 is not a public address'],
  ['the same address as one number', `2130706433:${port}`, '127.0.0.1 is not a public address'],
  ['IPv6 loopback', `[::1]:${port}`, '::1 is not a public address'],
  ['an IPv4-mapped address', `[::ffff:127.0.0.1]:${port}`, '::ffff:7f00:1 is not a public address'],
  ['the cloud metadata address', '169.254.169.254', '169.254.169.254 is not a public address'],
  ['a private network', '10.0.0.1', '10.0.0.1 is not a public address'],
  ['carrier-grade NAT space', '100.64.0.1', '100.64.0.1 is not a public address'],
  ['a unique local IPv6', '[fd00::1]', 'fd00::1 is not a public address'],
  ['6to4, which wraps an IPv4', '[2002:7f00:1::]', '2002:7f00:1:: is not a public address'],
]

describe('a destination that is not public is refused before any connection', () => {
  it('stamp: every calendar of the list fails with the refusal and nothing is sent', async () => {
    const calendars = notPublic().map(([, host]) => `https://${host}/base`)
    const error = await new OpenTimestampsClient({ ...quiet, calendars })
      .stamp(HASH)
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(StampError)
    const { failedSubmissions } = error as StampError
    // Each is named as the URL parser writes it: 0x7f.1 is listed as 127.0.0.1.
    expect(failedSubmissions.map((f) => f.calendar)).toEqual(
      calendars.map((url) => new URL(url).href)
    )
    notPublic().forEach(([, , message], i) => {
      expect(failedSubmissions[i]!.error).toMatchObject(REFUSED)
      expect(failedSubmissions[i]!.error.message).toContain(message)
    })
    expect(error).not.toHaveProperty('partialProof')
    expect(connections).toBe(0)
  })

  it('stamp: a refusal is final, it is not tried again', async () => {
    const lines: string[] = []
    const logger = {
      debug: () => {},
      info: () => {},
      warn: (line: string) => lines.push(line),
      error: () => {},
    }
    const calendars = [`https://localhost:${port}`]
    await expect(
      new OpenTimestampsClient({ calendars, logger, minimumSuccessfulSubmissions: 1 }).stamp(HASH)
    ).rejects.toBeInstanceOf(StampError)
    expect(lines.filter((line) => /retry/i.test(line))).toEqual([])
    expect(connections).toBe(0)
  })

  it('verify: the explorer of esploraUrl is not asked and the result says why', async () => {
    for (const [, host, message] of notPublic()) {
      const client = new OpenTimestampsClient({ ...quiet, esploraUrl: `https://${host}/api` })
      const result = await client.verify(Buffer.from(FAKE_COMPLETE_OTS))
      expect(result).toMatchObject({ status: 'indeterminate', code: 'OTS_CLIENT_ADDRESS_REFUSED' })
      expect((result as { reason: string }).reason).toContain(message)
    }
    expect(connections).toBe(0)
  })

  it('EsploraClient: the explorer is not asked', async () => {
    for (const [, host, message] of notPublic()) {
      const explorer = new EsploraClient({ ...quiet, url: `https://${host}/api` })
      const error = await explorer.blockHash(BITCOIN_HEIGHT).catch((e: unknown) => e)
      expect(error).toMatchObject(REFUSED)
      expect((error as Error).message).toContain(message)
    }
    expect(connections).toBe(0)
  })
})

describe('each permission opens its own destinations and no others', () => {
  const calendar = () => `http://localhost:${port}/base`
  const explorer = () => `http://127.0.0.1:${port}/api`

  it('allowPrivateCalendars: stamp reaches a calendar on loopback, under its base path', async () => {
    const client = new OpenTimestampsClient({
      ...quiet,
      calendars: [calendar()],
      upgradeCalendars: [calendar()],
      minimumSuccessfulSubmissions: 1,
      allowPrivateCalendars: true,
    })
    await expect(client.stamp(HASH)).resolves.toBeInstanceOf(Buffer)
    expect(requests).toEqual(['POST /base/digest'])
  })

  it('allowPrivateEsplora: verify reaches an explorer on loopback, under its base path', async () => {
    const client = new OpenTimestampsClient({
      ...quiet,
      esploraUrl: explorer(),
      allowPrivateEsplora: true,
    })
    await expect(client.verify(Buffer.from(FAKE_COMPLETE_OTS))).resolves.toEqual({
      status: 'verified',
      blockHeight: BITCOIN_HEIGHT,
      blockTime: BLOCK_TIME,
      blockHash: COMPLETE_BLOCK_HASH,
    })
    expect(requests).toEqual([
      `GET /api/block-height/${BITCOIN_HEIGHT}`,
      `GET /api/block/${COMPLETE_BLOCK_HASH}/header`,
    ])
  })

  it('allowPrivateEsplora does not open private calendars', async () => {
    const client = new OpenTimestampsClient({
      ...quiet,
      calendars: [`https://localhost:${port}/base`],
      minimumSuccessfulSubmissions: 1,
      allowPrivateEsplora: true,
    })
    const error = await client.stamp(HASH).catch((e: unknown) => e)
    expect((error as StampError).failedSubmissions[0]!.error).toMatchObject(REFUSED)
    expect(connections).toBe(0)
  })

  it('allowPrivateCalendars does not open a private explorer', async () => {
    const client = new OpenTimestampsClient({
      ...quiet,
      esploraUrl: `https://localhost:${port}/api`,
      allowPrivateCalendars: true,
    })
    await expect(client.verify(Buffer.from(FAKE_COMPLETE_OTS))).resolves.toMatchObject({
      status: 'indeterminate',
      code: 'OTS_CLIENT_ADDRESS_REFUSED',
    })
    expect(connections).toBe(0)
  })

  it('EsploraClient with allowPrivate reaches an explorer on loopback', async () => {
    const own = new EsploraClient({ ...quiet, url: explorer(), allowPrivate: true })
    await expect(own.blockHash(BITCOIN_HEIGHT)).resolves.toBe(COMPLETE_BLOCK_HASH)
    expect(requests).toEqual([`GET /api/block-height/${BITCOIN_HEIGHT}`])
  })
})

// Deno before 2.7.13, Supabase Edge Functions and Cloudflare Workers offer node:http and
// node:https without the option the address is checked with.
describe('a runtime that cannot check the address', () => {
  const UNAVAILABLE = {
    name: 'NetworkError',
    code: 'OTS_CLIENT_ADDRESS_CHECK_UNAVAILABLE',
    retryable: false,
  }
  /** node:http and node:https as such a runtime gives them: an asked `lookup` is refused. */
  function withoutLookup(): void {
    for (const module of [http, https]) {
      const request = module.request.bind(module)
      vi.spyOn(module, 'request').mockImplementation(((options: object, ...rest: unknown[]) => {
        if ('lookup' in options) {
          throw Object.assign(new Error('Not implemented: ClientRequest.options.lookup'), {
            code: 'ERR_NOT_IMPLEMENTED',
          })
        }
        return (request as (...all: unknown[]) => http.ClientRequest)(options, ...rest)
      }) as typeof module.request)
    }
  }

  it('stamp: every calendar fails with the code that says so, and none is asked', async () => {
    withoutLookup()
    const calendars = [`https://calendar.test:${port}/base`]
    const error: unknown = await new OpenTimestampsClient({
      ...quiet,
      calendars,
      minimumSuccessfulSubmissions: 1,
    })
      .stamp(HASH)
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(StampError)
    expect((error as StampError).failedSubmissions.map((failed) => failed.error)).toEqual([
      expect.objectContaining(UNAVAILABLE),
    ])
    expect(connections).toBe(0)
  })

  it('verify: the block could not be checked and the result says why', async () => {
    withoutLookup()
    const client = new OpenTimestampsClient({ ...quiet, esploraUrl: `https://explorer.test/api` })
    const result = await client.verify(Buffer.from(FAKE_COMPLETE_OTS))
    expect(result).toMatchObject({
      status: 'indeterminate',
      code: 'OTS_CLIENT_ADDRESS_CHECK_UNAVAILABLE',
    })
  })

  it('a client told to allow private addresses stamps and verifies there', async () => {
    withoutLookup()
    const client = new OpenTimestampsClient({
      ...quiet,
      calendars: [`http://localhost:${port}/base`],
      upgradeCalendars: [`http://localhost:${port}/base`],
      allowPrivateCalendars: true,
      minimumSuccessfulSubmissions: 1,
      esploraUrl: `http://localhost:${port}/api`,
      allowPrivateEsplora: true,
    })
    expect((await client.stamp(HASH)).length).toBeGreaterThan(0)
    expect(await client.verify(Buffer.from(FAKE_COMPLETE_OTS))).toMatchObject({
      status: 'verified',
      blockHeight: BITCOIN_HEIGHT,
      blockTime: BLOCK_TIME,
    })
  })
})
