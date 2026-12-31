import { describe, it, expect } from 'vitest'
import { http, HttpResponse } from 'msw'
import { server } from '../mocks/server.js'
import { recordRequests, recordingLogger } from '../mocks/inspect.js'
import {
  EsploraClient,
  checkAttestation,
  esploraOver,
  PUBLIC_ESPLORA_URL,
  MAX_ESPLORA_RESPONSE_SIZE,
} from '../../src/network/esplora.js'
import {
  EsploraResponseError,
  NetworkError,
  SizeLimitExceededError,
  ValidationError,
} from '../../src/errors.js'
import { ResilientNetworkLayer } from '../../src/network/resilience.js'
import { DEFAULT_RESILIENCE } from '../../src/types.js'

const DIGEST = new Uint8Array(32).fill(0xaa)
const BLOCKHASH = 'bb'.repeat(32)
const HEIGHT = 700000
const TIME = 1700000000

// Network layer with retries disabled: each test exercises exactly one attempt with an isolated circuit breaker.
const newLayer = () =>
  new ResilientNetworkLayer({
    ...DEFAULT_RESILIENCE,
    retries: { ...DEFAULT_RESILIENCE.retries, enabled: false },
  })
const newClient = () => esploraOver(newLayer())

describe('EsploraClient.blockHash', () => {
  it('GET /block-height/{height} → lowercase hash', async () => {
    server.use(
      http.get(`${PUBLIC_ESPLORA_URL}/block-height/${HEIGHT}`, () =>
        HttpResponse.text(`  ${BLOCKHASH.toUpperCase()}\n`)
      )
    )
    expect(await newClient().blockHash(HEIGHT)).toBe(BLOCKHASH)
  })

  it.each([-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid height (%p) with ValidationError without touching the network',
    async (h) => {
      const requests = recordRequests()
      await expect(newClient().blockHash(h)).rejects.toBeInstanceOf(ValidationError)
      expect(requests).toEqual([])
    }
  )

  it.each([
    ['a symbol', Symbol('height')],
    ['an object with no prototype', Object.create(null) as unknown],
    ['an object whose conversion throws', { toString: () => { throw new Error('mine') } }], // prettier-ignore
    ['a numeric string', '5'],
    ['a bigint', 5n],
    ['null', null],
  ])('rejects a height that is %s without writing it as text', async (_label, h) => {
    const requests = recordRequests()
    await expect(newClient().blockHash(h as never)).rejects.toMatchObject({
      name: 'ValidationError',
      code: 'OTS_CLIENT_INVALID_ARGUMENT',
      message: 'block height must be a non-negative safe integer',
    })
    expect(requests).toEqual([])
  })

  it('response that is not a 64-char hash → EsploraResponseError', async () => {
    server.use(
      http.get(`${PUBLIC_ESPLORA_URL}/block-height/${HEIGHT}`, () => HttpResponse.text('nope'))
    )
    await expect(newClient().blockHash(HEIGHT)).rejects.toThrow(
      'esplora returned an invalid block hash for height 700000'
    )
  })

  it('response larger than the limit → SizeLimitExceededError (detected in transport)', async () => {
    server.use(
      http.get(`${PUBLIC_ESPLORA_URL}/block-height/${HEIGHT}`, () =>
        HttpResponse.text('x'.repeat(MAX_ESPLORA_RESPONSE_SIZE + 1))
      )
    )
    await expect(newClient().blockHash(HEIGHT)).rejects.toBeInstanceOf(SizeLimitExceededError)
  })

  it.each([
    [
      'blockHash',
      (c: ReturnType<typeof newClient>) => c.blockHash(HEIGHT),
      `block-height/${HEIGHT}`,
    ],
    [
      'rawBlockHeader',
      (c: ReturnType<typeof newClient>) => c.rawBlockHeader(BLOCKHASH),
      `block/${BLOCKHASH}/header`,
    ],
  ])(
    '%s is never read past the limit of the explorer, however high resilience.maxResponseBytes is',
    async (_name, ask, path) => {
      server.use(
        http.get(`${PUBLIC_ESPLORA_URL}/${path}`, () =>
          HttpResponse.text('x'.repeat(MAX_ESPLORA_RESPONSE_SIZE + 1))
        )
      )
      const raised = esploraOver(new ResilientNetworkLayer({ maxResponseBytes: 10_000_000 }))
      await expect(ask(raised)).rejects.toMatchObject({
        name: 'SizeLimitExceededError',
        maxBytes: MAX_ESPLORA_RESPONSE_SIZE,
      })
    }
  )

  it('404 from the explorer → NetworkError (not a silent EsploraResponseError)', async () => {
    server.use(
      http.get(
        `${PUBLIC_ESPLORA_URL}/block-height/${HEIGHT}`,
        () => new HttpResponse(null, { status: 404 })
      )
    )
    const error = await newClient()
      .blockHash(HEIGHT)
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(NetworkError)
    expect(error).not.toBeInstanceOf(EsploraResponseError)
    expect(error).toMatchObject({
      status: 404,
      code: 'OTS_CLIENT_BLOCK_NOT_FOUND',
      retryable: false,
      message: `the explorer has no block at height ${HEIGHT}`,
    })
  })

  it('any other error status keeps the code of an HTTP error', async () => {
    server.use(
      http.get(
        `${PUBLIC_ESPLORA_URL}/block-height/${HEIGHT}`,
        () => new HttpResponse(null, { status: 500 })
      )
    )
    await expect(newClient().blockHash(HEIGHT)).rejects.toMatchObject({
      status: 500,
      code: 'OTS_CLIENT_HTTP_ERROR',
    })
  })
})

import { createHash } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { verifyTimestampAttestation } from '../../src/network/esplora.js'
import { makeBitcoin, makeLitecoin, makePending, makeUnknown } from '@otskit/core'

/**
 * Builds a syntactically valid 80-byte block header whose merkle root (bytes 36..68)
 * is set to `merkleRoot`, and whose sha256d reversed equals the returned `hash`.
 * Used to produce self-consistent test data for rawBlockHeader.
 */
function makeRawHeader(merkleRoot: Uint8Array, time: number): { header: Uint8Array; hash: string } {
  const header = new Uint8Array(80)
  header.set(merkleRoot, 36)
  header[68] = time & 0xff
  header[69] = (time >> 8) & 0xff
  header[70] = (time >> 16) & 0xff
  header[71] = (time >> 24) & 0xff
  const first = createHash('sha256').update(header).digest()
  const second = new Uint8Array(createHash('sha256').update(first).digest())
  const hash = Buffer.from(second).reverse().toString('hex')
  return { header, hash }
}

describe('EsploraClient.rawBlockHeader', () => {
  // Esplora serves this endpoint as a hex string, so every fixture is wired as hex text.
  it('GET /block/{hash}/header → 80-byte header (self-authenticated)', async () => {
    const { header, hash } = makeRawHeader(DIGEST, TIME)
    server.use(
      http.get(`${PUBLIC_ESPLORA_URL}/block/${hash}/header`, () =>
        HttpResponse.text(Buffer.from(header).toString('hex'))
      )
    )
    const result = await newClient().rawBlockHeader(hash)
    expect(result).toEqual(header)
  })

  it('tampered header (hash mismatch) → EsploraResponseError', async () => {
    const { header, hash } = makeRawHeader(DIGEST, TIME)
    const tampered = new Uint8Array(header)
    tampered[0] = header[0]! ^ 0xff // flip one byte
    server.use(
      http.get(`${PUBLIC_ESPLORA_URL}/block/${hash}/header`, () =>
        HttpResponse.text(Buffer.from(tampered).toString('hex'))
      )
    )
    await expect(newClient().rawBlockHeader(hash)).rejects.toThrow(
      /^raw block header hash mismatch: expected [0-9a-f]{64}, got [0-9a-f]{64}$/
    )
  })

  it('wrong size response → EsploraResponseError', async () => {
    const { hash } = makeRawHeader(DIGEST, TIME)
    server.use(
      http.get(`${PUBLIC_ESPLORA_URL}/block/${hash}/header`, () =>
        HttpResponse.text(Buffer.from(new Uint8Array(79)).toString('hex'))
      )
    )
    await expect(newClient().rawBlockHeader(hash)).rejects.toThrow(
      'raw block header must be 80 bytes; got 79'
    )
  })

  it('non-hex body → EsploraResponseError', async () => {
    const { hash } = makeRawHeader(DIGEST, TIME)
    server.use(
      http.get(`${PUBLIC_ESPLORA_URL}/block/${hash}/header`, () =>
        HttpResponse.text('not hex at all')
      )
    )
    await expect(newClient().rawBlockHeader(hash)).rejects.toThrow(
      'esplora returned a non-hex raw block header'
    )
  })

  it.each(['zz', 'a'.repeat(63), ''])('invalid hash (%p) → ValidationError', async (h) => {
    await expect(newClient().rawBlockHeader(h)).rejects.toBeInstanceOf(ValidationError)
  })
})

describe('verifyTimestampAttestation', () => {
  const wireRaw = (baseUrl: string, hash: string, header: Uint8Array, height = HEIGHT) => {
    server.use(
      http.get(`${baseUrl}/block-height/${height}`, () => HttpResponse.text(hash)),
      http.get(`${baseUrl}/block/${hash}/header`, () =>
        HttpResponse.text(Buffer.from(header).toString('hex'))
      )
    )
  }

  it('valid Bitcoin attestation → returns block time', async () => {
    const { header, hash } = makeRawHeader(DIGEST, TIME)
    wireRaw(PUBLIC_ESPLORA_URL, hash, header)
    const time = await verifyTimestampAttestation(DIGEST, makeBitcoin(HEIGHT), newClient())
    expect(time).toBe(TIME)
  })

  it('Litecoin attestation against a Litecoin explorer → returns block time', async () => {
    const LTC_URL = 'https://litecoinspace.org/api'
    const { header, hash } = makeRawHeader(DIGEST, TIME)
    wireRaw(LTC_URL, hash, header)
    const ltc = esploraOver(newLayer(), { url: LTC_URL })
    const time = await verifyTimestampAttestation(DIGEST, makeLitecoin(HEIGHT), ltc)
    expect(time).toBe(TIME)
  })

  it('digest does not match the merkle root → fails (no false positive)', async () => {
    const wrongDigest = new Uint8Array(32).fill(0xcc)
    const { header, hash } = makeRawHeader(wrongDigest, TIME) // merkleroot != DIGEST
    wireRaw(PUBLIC_ESPLORA_URL, hash, header)
    await expect(
      verifyTimestampAttestation(DIGEST, makeBitcoin(HEIGHT), newClient())
    ).rejects.toMatchObject({ code: 'OTS_VERIFICATION_FAILED' })
  })

  // Bitcoin block 358391, as blockstream.info serves it. Its merkle root is not a palindrome,
  // so this is the test that tells the two byte orders apart.
  describe('byte order, against a real block', () => {
    const REAL_HEIGHT = 358391
    const REAL_HASH = '000000000000000003e892881a8cdcdc117c06d444057c98b6f04a9ee75a2319'
    const REAL_HEADER = Uint8Array.from(
      Buffer.from(
        '02000000b96394585a281b7e5f438fd1c9ed492645a1fd61cb380204000000000000000000' +
          '7ee445d23ad061af4a36b809501fab1ac4f2d7e7a739817dd0cbb7ec661b8a1e' +
          '376755f58616186272def6',
        'hex'
      )
    )
    // What the tree of hello-world.txt.ots commits to: the root as the header stores it.
    const COMMITMENT = Uint8Array.from(
      Buffer.from('007ee445d23ad061af4a36b809501fab1ac4f2d7e7a739817dd0cbb7ec661b8a', 'hex')
    )

    it('accepts the commitment exactly as the proof holds it', async () => {
      wireRaw(PUBLIC_ESPLORA_URL, REAL_HASH, REAL_HEADER, REAL_HEIGHT)
      const time = await verifyTimestampAttestation(
        COMMITMENT,
        makeBitcoin(REAL_HEIGHT),
        newClient()
      )
      expect(time).toBe(1432827678)
    })

    it('rejects the same commitment in the order explorers display it', async () => {
      wireRaw(PUBLIC_ESPLORA_URL, REAL_HASH, REAL_HEADER, REAL_HEIGHT)
      const displayed = Uint8Array.from(COMMITMENT).reverse()
      await expect(
        verifyTimestampAttestation(displayed, makeBitcoin(REAL_HEIGHT), newClient())
      ).rejects.toMatchObject({ code: 'OTS_VERIFICATION_FAILED' })
    })
  })

  it('pending attestation is not on-chain verifiable → throws', async () => {
    await expect(
      verifyTimestampAttestation(
        DIGEST,
        makePending('https://a.pool.opentimestamps.org'),
        newClient()
      )
    ).rejects.toThrow(/cannot verify/)
  })
})

describe('checkAttestation — the second explorer', () => {
  it('lets through, unchanged, a failure that is not an explorer failure', async () => {
    server.use(
      http.get(`${PUBLIC_ESPLORA_URL}/block-height/${HEIGHT}`, () => HttpResponse.text(BLOCKHASH))
    )
    const bug = new TypeError('not about the explorer')
    const witness = { blockHash: () => Promise.reject(bug) } as unknown as EsploraClient
    await expect(checkAttestation(DIGEST, makeBitcoin(HEIGHT), newClient(), witness)).rejects.toBe(
      bug
    )
  })
})

describe('EsploraClient — UTF-8 decoding', () => {
  it('invalid UTF-8 bytes in blockHash → EsploraResponseError with "invalid UTF-8"', async () => {
    // 0xFF is invalid in UTF-8; with fatal:false it would be silently replaced,
    // but with fatal:true it must throw an explicit EsploraResponseError.
    server.use(
      http.get(
        `${PUBLIC_ESPLORA_URL}/block-height/${HEIGHT}`,
        () =>
          new HttpResponse(new Uint8Array([0x61, 0xff, 0x62]), {
            status: 200,
            headers: { 'Content-Type': 'text/plain' },
          })
      )
    )
    await expect(newClient().blockHash(HEIGHT)).rejects.toThrow(
      'esplora response contains invalid UTF-8 bytes'
    )
  })
})

describe('EsploraClient — base URL validation', () => {
  it('rejects a non-http(s) base URL', () => {
    expect(() => new EsploraClient({ url: 'ftp://example.com' })).toThrow(
      'url must be an http(s) URL without credentials, query or fragment'
    )
  })
  it('rejects a malformed base URL', () => {
    expect(() => new EsploraClient({ url: 'not a url' })).toThrow(
      'url must be an http(s) URL without credentials, query or fragment'
    )
  })
  it.each([
    'https://u:p@example.com/api',
    'https://example.com/api?x=1',
    'https://example.com/api#x',
  ])('rejects %s: credentials, query and fragment have no place in a base URL', (url) => {
    expect(() => new EsploraClient({ url })).toThrow(ValidationError)
  })
  it.each([
    ['a space after the host', 'https://explorer.example ', 'https://explorer.example'],
    ['a space after the path', 'https://explorer.example/api ', 'https://explorer.example/api'],
  ])('asks under the URL the parser reads when it is written with %s', async (_l, url, base) => {
    server.use(http.get(`${base}/block-height/${HEIGHT}`, () => HttpResponse.text(BLOCKHASH)))
    const requests = recordRequests()
    await expect(esploraOver(newLayer(), { url }).blockHash(HEIGHT)).resolves.toBe(BLOCKHASH)
    expect(requests).toEqual([`GET ${base}/block-height/${HEIGHT}`])
  })
  it('takes plain http only for an explorer allowed to be private', () => {
    expect(() => new EsploraClient({ url: 'http://localhost:3002' })).toThrow(
      'url must be an https URL: plain http is only taken for a destination allowed to be private'
    )
    expect(
      () => new EsploraClient({ url: 'http://localhost:3002', allowPrivate: true })
    ).not.toThrow()
  })
  it('allowPrivate must be a boolean', () => {
    expect(() => new EsploraClient({ allowPrivate: 'yes' as unknown as boolean })).toThrow(
      'allowPrivate must be a boolean'
    )
  })
})

describe('EsploraClient — logging', () => {
  it('logs each query at debug', async () => {
    const logger = recordingLogger()
    const client = esploraOver(newLayer(), { logger })
    server.use(
      http.get(`${PUBLIC_ESPLORA_URL}/block-height/${HEIGHT}`, () => HttpResponse.text(BLOCKHASH))
    )
    await client.blockHash(HEIGHT)
    expect(logger.lines).toEqual([`debug: Esplora block-height ${HEIGHT}`])
  })
})

describe('EsploraClient — built by a caller', () => {
  const OWN = 'https://explorer.example/api'

  it('queries the explorer it is given, with its own network settings', async () => {
    let calls = 0
    server.use(
      http.get(`${OWN}/block-height/${HEIGHT}`, () => {
        calls++
        return new HttpResponse(null, { status: 503 })
      })
    )
    const client = new EsploraClient({
      url: OWN,
      resilience: { retries: { maxAttempts: 2, backoff: { initialDelayMs: 0 } } },
    })
    await expect(client.blockHash(HEIGHT)).rejects.toBeInstanceOf(NetworkError)
    expect(calls).toBe(2)
  })

  it('a client built on its own names itself to the explorer as otskit-client', async () => {
    let agent: string | null = null
    server.use(
      http.get(`${OWN}/block-height/${HEIGHT}`, ({ request }) => {
        agent = request.headers.get('user-agent')
        return HttpResponse.text(BLOCKHASH)
      })
    )
    await new EsploraClient({ url: OWN }).blockHash(HEIGHT)
    expect(agent).toBe('otskit-client')
  })

  it('queries the public explorer when no options are given', async () => {
    const requests = recordRequests()
    server.use(
      http.get(`${PUBLIC_ESPLORA_URL}/block-height/${HEIGHT}`, () => HttpResponse.text(BLOCKHASH))
    )
    expect(await new EsploraClient().blockHash(HEIGHT)).toBe(BLOCKHASH)
    expect(requests).toEqual([`GET ${PUBLIC_ESPLORA_URL}/block-height/${HEIGHT}`])
  })

  it('rejects the 0.7 form (network layer, options) instead of silently using the default explorer', () => {
    const old = EsploraClient as unknown as new (...args: unknown[]) => EsploraClient
    expect(() => new old(newLayer(), { url: OWN })).toThrow(
      expect.objectContaining({ name: 'ValidationError', code: 'OTS_CLIENT_INVALID_ARGUMENT' })
    )
    expect(() => new old(newLayer())).toThrow(/one options object/)
  })

  it('rejects resilience values the client would reject', () => {
    expect(() => new EsploraClient({ resilience: { requestTimeoutMs: -1 } })).toThrow(
      /^resilience\.requestTimeoutMs must be/
    )
  })

  it('has no JSON block lookup: verification reads the raw header only', () => {
    expect(Object.getOwnPropertyNames(EsploraClient.prototype).sort()).toEqual([
      'blockHash',
      'constructor',
      'rawBlockHeader',
    ])
  })
})

describe('EsploraClient — what the circuit breaker of the explorer learns', () => {
  const watched = () => {
    const layer = new ResilientNetworkLayer({
      retries: { enabled: false },
      circuitBreaker: { enabled: true, failureThreshold: 1 },
    })
    return { layer, client: esploraOver(layer) }
  }

  it('an answer that is not a block hash counts against the explorer', async () => {
    server.use(
      http.get(`${PUBLIC_ESPLORA_URL}/block-height/${HEIGHT}`, () => HttpResponse.text('nope'))
    )
    const { layer, client } = watched()
    await expect(client.blockHash(HEIGHT)).rejects.toBeInstanceOf(EsploraResponseError)
    expect(layer.getCircuitState(PUBLIC_ESPLORA_URL)).toBe('OPEN')
  })

  it('a header that is not the one asked for counts against the explorer', async () => {
    const { header, hash } = makeRawHeader(DIGEST, TIME)
    header[0] = header[0]! ^ 0xff
    server.use(
      http.get(`${PUBLIC_ESPLORA_URL}/block/${hash}/header`, () =>
        HttpResponse.text(Buffer.from(header).toString('hex'))
      )
    )
    const { layer, client } = watched()
    await expect(client.rawBlockHeader(hash)).rejects.toBeInstanceOf(EsploraResponseError)
    expect(layer.getCircuitState(PUBLIC_ESPLORA_URL)).toBe('OPEN')
  })

  it('"no block at that height" (404) does not: the explorer answered', async () => {
    server.use(
      http.get(
        `${PUBLIC_ESPLORA_URL}/block-height/${HEIGHT}`,
        () => new HttpResponse(null, { status: 404 })
      )
    )
    const { layer, client } = watched()
    await expect(client.blockHash(HEIGHT)).rejects.toMatchObject({
      code: 'OTS_CLIENT_BLOCK_NOT_FOUND',
    })
    expect(layer.getCircuitState(PUBLIC_ESPLORA_URL)).toBe('CLOSED')
  })

  it.each(['blockHash', 'rawBlockHeader'] as const)(
    '%s takes only a 200: a 206 with the right content in it is not the answer',
    async (call) => {
      const { header, hash } = makeRawHeader(DIGEST, TIME)
      server.use(
        http.get(`${PUBLIC_ESPLORA_URL}/block-height/${HEIGHT}`, () =>
          HttpResponse.text(BLOCKHASH, { status: 206 })
        ),
        http.get(`${PUBLIC_ESPLORA_URL}/block/${hash}/header`, () =>
          HttpResponse.text(Buffer.from(header).toString('hex'), { status: 206 })
        )
      )
      const client = newClient()
      const error = await (
        call === 'blockHash' ? client.blockHash(HEIGHT) : client.rawBlockHeader(hash)
      ).catch((e: unknown) => e)
      expect(error).toMatchObject({ code: 'OTS_CLIENT_HTTP_ERROR', status: 206, retryable: false })
    }
  )
})

describe('EsploraClient — the signal of a call', () => {
  const rejected = new ValidationError('signal must be an AbortSignal')
  const notSignals: [string, unknown][] = [
    ['an empty object', {}],
    ['a string', 'x'],
    ['null', null],
    ['false', false],
    ['zero', 0],
    ['missing addEventListener', { aborted: false, removeEventListener() {} }],
    ['missing removeEventListener', { aborted: false, addEventListener() {} }],
    [
      'aborted that is not a boolean',
      { aborted: 'no', addEventListener() {}, removeEventListener() {} },
    ],
  ]

  it.each(notSignals)(
    'blockHash and rawBlockHeader reject a signal that is %s before logging or asking',
    async (_label, value) => {
      const logger = recordingLogger()
      const requests = recordRequests()
      const client = esploraOver(newLayer(), { logger })
      await expect(client.blockHash(HEIGHT, value as never)).rejects.toThrow(rejected)
      await expect(client.rawBlockHeader(BLOCKHASH, value as never)).rejects.toThrow(rejected)
      expect(logger.lines).toEqual([])
      expect(requests).toEqual([])
    }
  )

  it.each(notSignals)(
    'verifyTimestampAttestation rejects a signal that is %s before asking the explorer',
    async (_label, value) => {
      // Not an EsploraClient: the function must refuse the signal itself.
      const asked: string[] = []
      const explorer = {
        blockHash: () => Promise.resolve(void asked.push('blockHash')),
        rawBlockHeader: () => Promise.resolve(void asked.push('rawBlockHeader')),
      } as unknown as EsploraClient
      await expect(
        verifyTimestampAttestation(DIGEST, makeBitcoin(HEIGHT), explorer, value as never)
      ).rejects.toThrow(rejected)
      expect(asked).toEqual([])
    }
  )

  it('an invalid signal is reported before a pending attestation', async () => {
    await expect(
      verifyTimestampAttestation(
        DIGEST,
        makePending('https://a.pool.opentimestamps.org'),
        newClient(),
        {} as never
      )
    ).rejects.toThrow(rejected)
  })

  it('a signal created in another realm is accepted', async () => {
    // Its prototype belongs to the other realm: instanceof fails here, the shape does not.
    const foreign = Object.create(runInNewContext('Object.prototype') as object, {
      aborted: { value: false },
      addEventListener: { value: () => {} },
      removeEventListener: { value: () => {} },
    }) as AbortSignal
    server.use(
      http.get(`${PUBLIC_ESPLORA_URL}/block-height/${HEIGHT}`, () => HttpResponse.text(BLOCKHASH))
    )
    expect(await newClient().blockHash(HEIGHT, foreign)).toBe(BLOCKHASH)
  })

  it('a signal already aborted is an abort, not an invalid argument', async () => {
    const requests = recordRequests()
    await expect(newClient().blockHash(HEIGHT, AbortSignal.abort())).rejects.toMatchObject({
      code: 'OTS_CLIENT_ABORTED',
    })
    expect(requests).toEqual([])
  })
})

describe('verifyTimestampAttestation — its arguments', () => {
  const invalid = { name: 'ValidationError', code: 'OTS_CLIENT_INVALID_ARGUMENT' }
  /** An explorer that records what it is asked and answers with the block of `root`. */
  const spy = (root: Uint8Array = DIGEST) => {
    const asked: string[] = []
    const { header, hash } = makeRawHeader(root, TIME)
    const explorer = {
      blockHash: () => (asked.push('blockHash'), Promise.resolve(hash)),
      rawBlockHeader: () => (asked.push('rawBlockHeader'), Promise.resolve(header)),
    } as unknown as EsploraClient
    return { asked, explorer }
  }

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a hex string of 32 bytes', 'aa'.repeat(32)],
    ['an array of 32 numbers', Array.from(DIGEST)],
    ['a Uint16Array', new Uint16Array(32)],
    ['an object that borrows the prototype', Object.setPrototypeOf({ length: 32 }, Uint8Array.prototype) as unknown], // prettier-ignore
  ])('rejects a digest that is %s before asking the explorer', async (_label, digest) => {
    const { asked, explorer } = spy()
    await expect(
      verifyTimestampAttestation(digest as never, makeBitcoin(HEIGHT), explorer)
    ).rejects.toMatchObject({ ...invalid, message: 'digest must be a Uint8Array of 32 bytes' })
    expect(asked).toEqual([])
  })

  it.each([0, 20, 31, 33, 64])(
    'rejects a digest of %d bytes before asking the explorer',
    async (size) => {
      const { asked, explorer } = spy()
      await expect(
        verifyTimestampAttestation(new Uint8Array(size), makeBitcoin(HEIGHT), explorer)
      ).rejects.toMatchObject(invalid)
      expect(asked).toEqual([])
    }
  )

  it('counts the bytes the digest holds, not its length property', async () => {
    const { asked, explorer } = spy()
    const digest = new Uint8Array(33).fill(0xaa)
    Object.defineProperty(digest, 'length', { value: 32 })
    await expect(
      verifyTimestampAttestation(digest, makeBitcoin(HEIGHT), explorer)
    ).rejects.toMatchObject(invalid)
    expect(asked).toEqual([])
  })

  it('verifies the digest given when the call started', async () => {
    const digest = Uint8Array.from(DIGEST)
    const { header, hash } = makeRawHeader(DIGEST, TIME)
    const explorer = {
      blockHash: () => Promise.resolve(hash),
      // The caller's bytes change while the explorer is being asked.
      rawBlockHeader: () => (digest.fill(0), Promise.resolve(header)),
    } as unknown as EsploraClient
    expect(await verifyTimestampAttestation(digest, makeBitcoin(HEIGHT), explorer)).toBe(TIME)
  })

  it('accepts a Buffer as the digest', async () => {
    const { explorer } = spy()
    expect(
      await verifyTimestampAttestation(Buffer.from(DIGEST), makeBitcoin(HEIGHT), explorer)
    ).toBe(TIME)
  })

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a string', 'bitcoin'],
    ['an empty object', {}],
    ['of a kind that does not exist', { kind: 'ethereum', height: HEIGHT }],
    ['of a kind that is a symbol', { kind: Symbol('bitcoin'), height: HEIGHT }],
  ])('rejects an attestation that is %s before asking the explorer', async (_label, value) => {
    const { asked, explorer } = spy()
    await expect(
      verifyTimestampAttestation(DIGEST, value as never, explorer)
    ).rejects.toMatchObject({ ...invalid, message: 'attestation must be an attestation' })
    expect(asked).toEqual([])
  })

  it.each([
    ['pending', makePending('https://a.pool.opentimestamps.org')],
    ['unknown', makeUnknown(new Uint8Array(8).fill(1), new Uint8Array(0))],
  ])('a %s attestation is a VerificationError and asks nothing', async (kind, attestation) => {
    const { asked, explorer } = spy()
    await expect(verifyTimestampAttestation(DIGEST, attestation, explorer)).rejects.toMatchObject({
      name: 'VerificationError',
      code: 'OTS_VERIFICATION_FAILED',
      message: `cannot verify a '${kind}' attestation against the chain`,
    })
    expect(asked).toEqual([])
  })

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an empty object', {}],
    ['a URL', PUBLIC_ESPLORA_URL],
    ['without blockHash', { rawBlockHeader() {} }],
  ])('rejects an explorer that is %s', async (_label, explorer) => {
    await expect(
      verifyTimestampAttestation(DIGEST, makeBitcoin(HEIGHT), explorer as never)
    ).rejects.toMatchObject({ ...invalid, message: 'explorer must be an EsploraClient' })
  })

  it('rejects an explorer without rawBlockHeader before calling blockHash', async () => {
    const asked: string[] = []
    const explorer = { blockHash: () => Promise.resolve(void asked.push('blockHash')) }
    await expect(
      verifyTimestampAttestation(DIGEST, makeBitcoin(HEIGHT), explorer as never)
    ).rejects.toMatchObject(invalid)
    expect(asked).toEqual([])
  })

  it('reports an invalid signal before any other argument', async () => {
    await expect(
      verifyTimestampAttestation(null as never, null as never, null as never, {} as never)
    ).rejects.toThrow('signal must be an AbortSignal')
  })
})

describe('checkAttestation — a commitment that cannot be a merkle root', () => {
  it.each([20, 33])(
    'a commitment of %d bytes is a VerificationError and asks no explorer',
    async (size) => {
      const requests = recordRequests()
      await expect(
        checkAttestation(new Uint8Array(size), makeBitcoin(HEIGHT), newClient(), newClient())
      ).rejects.toMatchObject({
        name: 'VerificationError',
        code: 'OTS_VERIFICATION_FAILED',
        message: `expected digest of 32 bytes; got ${size}`,
      })
      expect(requests).toEqual([])
    }
  )
})
