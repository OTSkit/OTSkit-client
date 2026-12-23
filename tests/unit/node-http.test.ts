/**
 * The Node transport against a real server on loopback, with the resolver replaced by a
 * double: what matters is which address the socket is given. Nothing leaves the machine.
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  afterEach,
  vi,
  type MockInstance,
} from 'vitest'
import http from 'node:http'
import https from 'node:https'
import net, { type AddressInfo, type Socket } from 'node:net'
import { nodeTransport, type Lookup } from '../../src/adapters/node-http.js'
import { AbortError, NetworkError, SizeLimitExceededError } from '../../src/errors.js'
import { listen, server as msw } from '../mocks/server.js'

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body: Buffer) => void
let handler: Handler = (_req, res) => res.end('ok')
const received: Array<{
  method: string
  url: string
  host: string
  headers: http.IncomingHttpHeaders
  body: Buffer
}> = []
const local = http.createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', (c: Buffer) => chunks.push(c))
  req.on('end', () => {
    const body = Buffer.concat(chunks)
    received.push({
      method: req.method!,
      url: req.url!,
      host: req.headers.host!,
      headers: req.headers,
      body,
    })
    handler(req, res, body)
  })
})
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
  received.length = 0
  handler = (_req, res) => res.end('ok')
})

/** A resolver that answers every name with these addresses and records what it was asked. */
function resolver(...addresses: string[]): Lookup & { asked: string[] } {
  const asked: string[] = []
  const lookup: Lookup = (hostname, _options, callback) => {
    asked.push(hostname)
    callback(
      null,
      addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))
    )
  }
  return Object.assign(lookup, { asked })
}
const onlyLoopback = (address: string) => address === '127.0.0.1'
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString()

describe('nodeTransport — the address the socket gets', () => {
  it('connects to the address the resolver gave and keeps the name for the server', async () => {
    const lookup = resolver('127.0.0.1')
    const send = nodeTransport(onlyLoopback, lookup)
    const response = await send({ url: `http://calendar.test:${port}/digest`, method: 'GET' }, 100)
    expect(text(response.data)).toBe('ok')
    expect(received.map((r) => r.host)).toEqual([`calendar.test:${port}`])
    expect(lookup.asked).toEqual(['calendar.test'])
  })

  it.each([
    ['one address that is not allowed', ['10.0.0.1']],
    ['an allowed address followed by one that is not', ['127.0.0.1', '10.0.0.1']],
    ['one that is not allowed followed by an allowed one', ['10.0.0.1', '127.0.0.1']],
  ])('opens no connection when the name resolves to %s', async (_case, addresses) => {
    const send = nodeTransport(onlyLoopback, resolver(...addresses))
    await expect(
      send({ url: `http://calendar.test:${port}/digest`, method: 'GET' }, 100)
    ).rejects.toMatchObject({
      name: 'NetworkError',
      code: 'OTS_CLIENT_ADDRESS_REFUSED',
      retryable: false,
      message: 'calendar.test resolves to 10.0.0.1, which is not a public address',
    })
    expect(received).toEqual([])
  })

  it('refuses a literal address that is not allowed without asking the resolver', async () => {
    const lookup = resolver('127.0.0.1')
    const send = nodeTransport(() => false, lookup)
    await expect(
      send({ url: `http://127.0.0.1:${port}/digest`, method: 'GET' }, 100)
    ).rejects.toMatchObject({
      code: 'OTS_CLIENT_ADDRESS_REFUSED',
      message: '127.0.0.1 is not a public address',
    })
    expect(lookup.asked).toEqual([])
    expect(received).toEqual([])
  })

  it('gives the rule the bare IPv6 literal, without the brackets of the URL', async () => {
    const seen: string[] = []
    const send = nodeTransport((address) => (seen.push(address), false), resolver())
    await expect(send({ url: 'http://[::ffff:7f00:1]:9/', method: 'GET' }, 100)).rejects.toThrow(
      '::ffff:7f00:1 is not a public address'
    )
    expect(seen).toEqual(['::ffff:7f00:1'])
  })

  it('checks every new connection again: a name that moves is refused on the next one', async () => {
    let answer = '127.0.0.1'
    const lookup: Lookup = (_h, _o, cb) => cb(null, [{ address: answer, family: 4 }])
    handler = (_req, res) => res.writeHead(200, { Connection: 'close' }).end('ok')
    const send = nodeTransport(onlyLoopback, lookup)
    await send({ url: `http://calendar.test:${port}/a`, method: 'GET' }, 100)
    answer = '10.0.0.1'
    await expect(
      send({ url: `http://calendar.test:${port}/b`, method: 'GET' }, 100)
    ).rejects.toMatchObject({ code: 'OTS_CLIENT_ADDRESS_REFUSED' })
    expect(received.map((r) => r.url)).toEqual(['/a'])
  })

  it('connects when Node is told not to try the addresses one by one', async () => {
    // With `--no-network-family-autoselection` Node asks for one address, not for the list.
    const before = net.getDefaultAutoSelectFamily()
    net.setDefaultAutoSelectFamily(false)
    try {
      const send = nodeTransport(onlyLoopback, resolver('127.0.0.1'))
      const url = `http://calendar.test:${port}/digest`
      expect(text((await send({ url, method: 'GET' }, 100)).data)).toBe('ok')
    } finally {
      net.setDefaultAutoSelectFamily(before)
    }
  })

  it('a name with no address is a network failure that may pass', async () => {
    const send = nodeTransport(onlyLoopback, resolver())
    await expect(
      send({ url: `http://calendar.test:${port}/`, method: 'GET' }, 100)
    ).rejects.toMatchObject({
      code: 'OTS_CLIENT_NETWORK_ERROR',
      retryable: true,
      message: 'Network request failed: calendar.test has no address',
    })
  })

  it('a resolver failure is a network failure that may pass, with the cause kept', async () => {
    const cause = Object.assign(new Error('getaddrinfo ENOTFOUND calendar.test'), {
      code: 'ENOTFOUND',
    })
    const send = nodeTransport(onlyLoopback, (_h, _o, cb) => cb(cause, []))
    const error: unknown = await send(
      { url: `http://calendar.test:${port}/`, method: 'GET' },
      100
    ).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(NetworkError)
    expect(error).toMatchObject({
      code: 'OTS_CLIENT_NETWORK_ERROR',
      retryable: true,
      message: 'Network request failed: getaddrinfo ENOTFOUND calendar.test',
      cause,
    })
  })

  it('without a rule every address is taken', async () => {
    const send = nodeTransport(undefined, resolver('127.0.0.1'))
    const response = await send({ url: `http://intranet.test:${port}/`, method: 'GET' }, 100)
    expect(response.status).toBe(200)
  })
})

describe('nodeTransport — what is sent and what comes back', () => {
  const send = nodeTransport(undefined, resolver('127.0.0.1'))
  const at = (path: string) => `http://calendar.test:${port}${path}`

  it('sends method, path with its query, the caller headers and the body with its length', async () => {
    await send(
      {
        url: at('/base/digest?x=1'),
        method: 'POST',
        headers: { Accept: 'a/b', 'User-Agent': 'otskit-client' },
        body: new Uint8Array([1, 2, 3]),
      },
      100
    )
    const [sent] = received
    expect(sent).toMatchObject({ method: 'POST', url: '/base/digest?x=1' })
    expect([...sent!.body]).toEqual([1, 2, 3])
    expect(sent!.headers).toMatchObject({
      accept: 'a/b',
      'user-agent': 'otskit-client',
      'content-length': '3',
    })
    expect(sent!.headers['accept-encoding']).toBeUndefined()
    expect(sent!.headers['content-type']).toBeUndefined()
  })

  it('a request without content sends none and declares none', async () => {
    await send({ url: at('/timestamp/00'), method: 'GET' }, 100)
    expect(received[0]!.body).toHaveLength(0)
    expect(received[0]!.headers['content-length']).toBeUndefined()
  })

  it('returns status, statusText and the body bytes of a success', async () => {
    handler = (_req, res) => res.writeHead(200, 'Fine').end(Buffer.from([9, 8, 7]))
    const response = await send({ url: at('/'), method: 'GET' }, 100)
    expect(response).toEqual({
      ok: true,
      status: 200,
      statusText: 'Fine',
      data: new Uint8Array([9, 8, 7]),
    })
    expect(response.data.constructor).toBe(Uint8Array)
  })

  it.each([404, 500, 304, 599])('a %i is returned without its body', async (status) => {
    handler = (_req, res) =>
      res.writeHead(status, 'Nope').end(status === 304 ? undefined : 'x'.repeat(5000))
    const response = await send({ url: at('/'), method: 'GET' }, 100)
    expect(response).toEqual({ ok: false, status, statusText: 'Nope', data: new Uint8Array(0) })
  })

  it.each([301, 302, 303, 307, 308])(
    'a %i is refused, never followed, and names the two servers and nothing else the answer says',
    async (status) => {
      handler = (_req, res) =>
        res.writeHead(status, { Location: 'https://user:secret@other.example/elsewhere?t=1' }).end()
      await expect(
        send({ url: at('/digest'), method: 'POST', body: new Uint8Array(1) }, 100)
      ).rejects.toMatchObject({
        name: 'NetworkError',
        code: 'OTS_CLIENT_REDIRECT_REFUSED',
        status,
        retryable: false,
        message: `http://calendar.test:${port} redirects to https://other.example; redirects are not followed`,
      })
      expect(received).toHaveLength(1)
    }
  )

  it('a redirect without a Location is refused all the same', async () => {
    handler = (_req, res) => res.writeHead(302).end()
    await expect(send({ url: at('/'), method: 'GET' }, 100)).rejects.toThrow(
      `http://calendar.test:${port} redirects elsewhere; redirects are not followed`
    )
  })

  it.each([
    ['7', 7000],
    ['soon', undefined],
  ])('Retry-After "%s" of an error status is read as %s ms', async (header, retryAfterMs) => {
    handler = (_req, res) => res.writeHead(503, { 'Retry-After': header }).end()
    const response = await send({ url: at('/'), method: 'GET' }, 100)
    expect(response.retryAfterMs).toBe(retryAfterMs)
  })

  it('accepts a body of exactly the limit, across chunks', async () => {
    handler = (_req, res) => {
      res.write(Buffer.alloc(60, 7))
      res.end(Buffer.alloc(40, 7))
    }
    const response = await send({ url: at('/'), method: 'GET' }, 100)
    expect(response.data).toHaveLength(100)
  })

  it('rejects a stream one byte over the limit', async () => {
    handler = (_req, res) => {
      res.write(Buffer.alloc(60, 7))
      res.end(Buffer.alloc(41, 7))
    }
    const error: unknown = await send({ url: at('/'), method: 'GET' }, 100).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SizeLimitExceededError)
    expect(error).toMatchObject({ code: 'OTS_CLIENT_RESPONSE_TOO_LARGE', status: 200 })
  })

  it('rejects on a declared Content-Length over the limit without waiting for the body', async () => {
    handler = (_req, res) => {
      res.writeHead(200, { 'Content-Length': 5000 })
      res.write(Buffer.alloc(10))
    }
    const error: unknown = await send({ url: at('/'), method: 'GET' }, 100).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SizeLimitExceededError)
    expect(error).toMatchObject({ maxBytes: 100, actualBytes: 5000, status: 200 })
  })

  it('accepts a declared Content-Length of exactly the limit', async () => {
    handler = (_req, res) => res.writeHead(200, { 'Content-Length': 100 }).end(Buffer.alloc(100))
    expect((await send({ url: at('/'), method: 'GET' }, 100)).data).toHaveLength(100)
  })

  it('a 299 is a success like any other 2xx', async () => {
    handler = (_req, res) => res.writeHead(299, 'Odd').end('x')
    expect(await send({ url: at('/'), method: 'GET' }, 100)).toMatchObject({
      ok: true,
      status: 299,
    })
  })

  it('an error status without Retry-After carries no retryAfterMs at all', async () => {
    handler = (_req, res) => res.writeHead(503).end()
    expect(await send({ url: at('/'), method: 'GET' }, 100)).not.toHaveProperty('retryAfterMs')
  })

  it.each([
    ['an error status', 500, {}],
    ['a redirect', 302, { Location: '/elsewhere' }],
    ['a success declared over the limit', 200, { 'Content-Length': 5000 }],
    ['a success that streams over the limit', 200, {}],
  ])(
    'hangs up on %s instead of reading what the server keeps sending',
    async (_what, status, headers) => {
      let hungUp = false
      handler = (_req, res) => {
        res.writeHead(status, headers)
        res.write(Buffer.alloc(200))
        res.on('close', () => (hungUp = true))
        // Never ends: only the client can finish this.
      }
      await send({ url: at('/'), method: 'GET' }, 100).catch(() => {})
      await expect.poll(() => hungUp).toBe(true)
    }
  )

  it('two requests in a row to the same server travel over one connection', async () => {
    let opened = 0
    const count = (): number => opened++
    local.on('connection', count)
    const own = nodeTransport(undefined, resolver('127.0.0.1'))
    await own({ url: at('/one'), method: 'GET' }, 100)
    await own({ url: at('/two'), method: 'GET' }, 100)
    local.off('connection', count)
    expect(opened).toBe(1)
  })
})

describe('nodeTransport — a connection nobody is using', () => {
  const IDLE = 100
  const at = (path: string): string => `http://127.0.0.1:${port}${path}`
  const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))
  let serverLimit = 0
  let open = 0
  let opened = 0
  const track = (socket: Socket): void => {
    opened++
    open++
    socket.on('close', () => open--)
  }

  beforeEach(() => {
    // The server would keep the connection for a minute: whatever closes it is the client.
    serverLimit = local.keepAliveTimeout
    local.keepAliveTimeout = 60_000
    open = opened = 0
    local.on('connection', track)
  })
  afterEach(() => {
    local.keepAliveTimeout = serverLimit
    local.off('connection', track)
    local.closeAllConnections()
  })

  it('is closed by the client once it has been idle for the limit', async () => {
    const send = nodeTransport(undefined, resolver('127.0.0.1'), IDLE)
    await send({ url: at('/'), method: 'GET' }, 100)
    expect(open).toBe(1)
    await expect.poll(() => open, { timeout: 2000 }).toBe(0)
  })

  it('is used again by a request that comes before the limit', async () => {
    const send = nodeTransport(undefined, resolver('127.0.0.1'), IDLE)
    await send({ url: at('/one'), method: 'GET' }, 100)
    await pause(IDLE / 2)
    await send({ url: at('/two'), method: 'GET' }, 100)
    expect(opened).toBe(1)
  })

  it.each([
    [
      'takes longer than the limit to start',
      (res: http.ServerResponse) => pause(IDLE * 4).then(() => res.end('ok')),
    ],
    [
      'stops for longer than the limit halfway',
      (res: http.ServerResponse) => (res.write('o'), pause(IDLE * 4).then(() => res.end('k'))),
    ],
  ])('an answer that %s is not cut', async (_what, answer) => {
    handler = (_req, res) => void answer(res)
    const send = nodeTransport(undefined, resolver('127.0.0.1'), IDLE)
    const response = await send({ url: at('/'), method: 'GET' }, 100)
    expect(text(response.data)).toBe('ok')
  })
})

// Node gives each address of a name 250 ms to connect before it tries the next one. A
// calendar that takes longer than that from here, and has two addresses, was never reached.
describe('nodeTransport — a name with more than one address', () => {
  it.each([
    ['http:', http],
    ['https:', https],
  ])('each address of an %s name is given 2.5 seconds to connect', async (protocol, module) => {
    const spy = vi.spyOn(module, 'request')
    const send = nodeTransport(undefined, resolver('127.0.0.1'))
    // The local server speaks no TLS: how the request ends is not what is looked at.
    await send({ url: `${protocol}//calendar.test:${port}/`, method: 'GET' }, 100).catch(() => {})
    const [options] = spy.mock.calls[0]!
    // The types of Node leave out the options an agent keeps.
    const { agent } = options as unknown as { agent: { options: object } }
    expect(agent.options).toMatchObject({ autoSelectFamilyAttemptTimeout: 2500 })
  })
})

describe('nodeTransport — failures', () => {
  const send = nodeTransport(undefined, resolver('127.0.0.1'))

  it('a signal that is already aborted rejects with AbortError and sends nothing', async () => {
    const reason = new Error('enough')
    const error: unknown = await send(
      { url: `http://calendar.test:${port}/`, method: 'GET', signal: AbortSignal.abort(reason) },
      100
    ).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AbortError)
    expect(error).toMatchObject({ code: 'OTS_CLIENT_ABORTED', cause: reason })
    expect(received).toEqual([])
  })

  it('aborting while the server is silent rejects with AbortError', async () => {
    handler = () => {}
    const controller = new AbortController()
    const pending = send(
      { url: `http://calendar.test:${port}/`, method: 'GET', signal: controller.signal },
      100
    )
    await expect.poll(() => received.length).toBe(1)
    controller.abort()
    await expect(pending).rejects.toBeInstanceOf(AbortError)
  })

  it('a connection that cannot be opened is a network failure that may pass', async () => {
    const closed = http.createServer()
    await new Promise<void>((done) => closed.listen(0, '127.0.0.1', done))
    const free = (closed.address() as AddressInfo).port
    await new Promise((done) => closed.close(done))
    await expect(
      send({ url: `http://calendar.test:${free}/`, method: 'GET' }, 100)
    ).rejects.toMatchObject({
      name: 'NetworkError',
      code: 'OTS_CLIENT_NETWORK_ERROR',
      retryable: true,
      message: expect.stringMatching(/^Network request failed: .*ECONNREFUSED/) as string,
    })
  })

  it('a name with two addresses, none of which answers, says why in the message', async () => {
    const closed = http.createServer()
    await new Promise<void>((done) => closed.listen(0, '127.0.0.1', done))
    const free = (closed.address() as AddressInfo).port
    await new Promise((done) => closed.close(done))
    // Node tries one address after the other and reports them together, in an error
    // whose message is empty.
    const both = nodeTransport(undefined, resolver('127.0.0.1', '::1'))
    await expect(
      both({ url: `http://calendar.test:${free}/`, method: 'GET' }, 100)
    ).rejects.toMatchObject({
      name: 'NetworkError',
      code: 'OTS_CLIENT_NETWORK_ERROR',
      retryable: true,
      message: 'Network request failed: ECONNREFUSED',
      cause: { name: 'AggregateError', message: '' },
    })
  })

  it('a server that hangs up mid-body is a network failure', async () => {
    handler = (_req, res) => {
      res.writeHead(200, { 'Content-Length': 50 })
      res.write(Buffer.alloc(10))
      res.destroy()
    }
    await expect(
      send({ url: `http://calendar.test:${port}/`, method: 'GET' }, 100)
    ).rejects.toMatchObject({
      code: 'OTS_CLIENT_NETWORK_ERROR',
    })
  })
})

// Some runtimes that offer node:http cannot let the caller choose the address of the socket:
// they refuse the `lookup` option (Deno before 2.7.13, Supabase Edge Functions, Cloudflare
// Workers). The option is only sent when a rule needs it, and its refusal has its own code.
describe('nodeTransport — a runtime that cannot check the address', () => {
  /** The options each request handed to node:http, which still sends it. */
  const sent = (spy: MockInstance<typeof http.request>): Array<Record<string, unknown>> =>
    spy.mock.calls.map(([options]) => options as unknown as Record<string, unknown>)

  it('without a rule the request asks for no address check', async () => {
    const spy = vi.spyOn(http, 'request')
    const send = nodeTransport()
    await send({ url: `http://localhost:${port}/`, method: 'GET' }, 100)
    expect(sent(spy)).toHaveLength(1)
    expect(sent(spy)[0]).not.toHaveProperty('lookup')
  })

  it('a literal address the rule allows asks for no address check', async () => {
    const spy = vi.spyOn(http, 'request')
    const send = nodeTransport(onlyLoopback, resolver('10.0.0.1'))
    const response = await send({ url: `http://127.0.0.1:${port}/`, method: 'GET' }, 100)
    expect(response.status).toBe(200)
    expect(sent(spy)[0]).not.toHaveProperty('lookup')
  })

  it('a name under a rule asks for the address check', async () => {
    const spy = vi.spyOn(http, 'request')
    const send = nodeTransport(onlyLoopback, resolver('127.0.0.1'))
    await send({ url: `http://calendar.test:${port}/`, method: 'GET' }, 100)
    expect(sent(spy)[0]).toHaveProperty('lookup', expect.any(Function))
  })

  it.each([
    ['Deno before 2.7.13', 'ERR_NOT_IMPLEMENTED', 'Not implemented: ClientRequest.options.lookup'],
    ['workerd', 'ERR_OPTION_NOT_IMPLEMENTED', 'The options.lookup option is not implemented'],
  ])(
    'a name under a rule on %s is refused with its own code, for good, and nothing is sent',
    async (_runtime, code, message) => {
      const refusal = Object.assign(new Error(message), { code })
      vi.spyOn(http, 'request').mockImplementation(() => {
        throw refusal
      })
      const send = nodeTransport(onlyLoopback, resolver('127.0.0.1'))
      const error: unknown = await send(
        { url: `http://calendar.test:${port}/`, method: 'GET' },
        100
      ).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(NetworkError)
      expect(error).toMatchObject({
        code: 'OTS_CLIENT_ADDRESS_CHECK_UNAVAILABLE',
        retryable: false,
        cause: refusal,
        message:
          'This runtime cannot check the address of calendar.test before connecting; nothing was sent',
      })
      expect(received).toEqual([])
    }
  )

  it('any other refusal of the request is passed on as it came', async () => {
    const other = new TypeError('Invalid character in header content')
    vi.spyOn(http, 'request').mockImplementation(() => {
      throw other
    })
    const send = nodeTransport(onlyLoopback, resolver('127.0.0.1'))
    await expect(send({ url: `http://calendar.test:${port}/`, method: 'GET' }, 100)).rejects.toBe(
      other
    )
  })
})
