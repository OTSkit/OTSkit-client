/** Integration tests for verify() — canonical Esplora, fail-closed. */
import { createHash } from 'node:crypto'
import { describe, it, expect } from 'vitest'
import { http, HttpResponse } from 'msw'
import { server } from '../mocks/server.js'
import { OpenTimestampsClient } from '../../src/client.js'
import { ValidationError } from '../../src/errors.js'
import type { ClientOptions } from '../../src/types.js'
import { DetachedTimestampFile, OpSHA256, OpAppend, makeBitcoin, makeLitecoin } from '@otskit/core'
import {
  FAKE_COMPLETE_OTS,
  FAKE_INCOMPLETE_OTS,
  COMPLETE_BLOCK_HASH,
  BITCOIN_HEIGHT,
  BLOCK_TIME,
} from '../mocks/handlers.js'
import { MAX_BITCOIN_ATTESTATIONS } from '../../src/core/orchestration.js'
import { recordRequests, recordingLogger } from '../mocks/inspect.js'

const ESPLORA = 'https://blockstream.info/api'
const WITNESS = 'https://mempool.space/api'
const complete = () => Buffer.from(FAKE_COMPLETE_OTS)

// Retries off: a failing explorer costs one request and no real backoff wait.
const client = (options: ClientOptions = {}) =>
  new OpenTimestampsClient({ resilience: { retries: { enabled: false } }, ...options })

const sha256d = (data: Uint8Array): Uint8Array => {
  const first = createHash('sha256').update(data).digest()
  return new Uint8Array(createHash('sha256').update(first).digest())
}

/** A valid raw header whose merkle root (bytes 36..68) is `merkleRoot`, and its block hash. */
function rawHeaderFor(merkleRoot: Uint8Array, time: number): { hex: string; hash: string } {
  const header = new Uint8Array(80)
  header.set(merkleRoot, 36)
  new DataView(header.buffer).setUint32(68, time, true)
  return {
    hex: Buffer.from(header).toString('hex'),
    hash: Buffer.from(sha256d(header)).reverse().toString('hex'),
  }
}

/**
 * Serves a block at `height` whose header commits to `merkleRoot`. On the public explorer the
 * second one reports the same block; an explorer of the caller's stands alone.
 */
function serveBlock(height: number, merkleRoot: Uint8Array, time: number, base = ESPLORA) {
  const { hex, hash } = rawHeaderFor(merkleRoot, time)
  server.use(
    http.get(`${base}/block-height/${height}`, () => HttpResponse.text(hash)),
    http.get(`${base}/block/${hash}/header`, () => HttpResponse.text(hex))
  )
  if (base === ESPLORA) {
    server.use(http.get(`${WITNESS}/block-height/${height}`, () => HttpResponse.text(hash)))
  }
  return hash
}
const noBlockAt = (height: number) =>
  http.get(`${ESPLORA}/block-height/${height}`, () => new HttpResponse(null, { status: 404 }))

/** A proof with two Bitcoin attestations on separate leaves, in file order [first, second]. */
function twoAttestations(first: number, second: number) {
  const dtf = DetachedTimestampFile.fromHash(new OpSHA256(), new Uint8Array(32).fill(0xcc))
  const leafA = dtf.timestamp.add(new OpSHA256())
  leafA.addAttestation(makeBitcoin(first))
  const leafB = dtf.timestamp.add(new OpAppend(new Uint8Array([0x01]))).add(new OpSHA256())
  leafB.addAttestation(makeBitcoin(second))
  return {
    proof: Buffer.from(dtf.serializeToBytes()),
    rootA: Uint8Array.from(leafA.getDigest()),
    rootB: Uint8Array.from(leafB.getDigest()),
  }
}

describe('verify() — outcome', () => {
  it('verifies a complete proof against the block both explorers report, and names that block', async () => {
    const requests = recordRequests()
    const result = await client().verify(complete())
    expect(result).toEqual({
      status: 'verified',
      blockHeight: BITCOIN_HEIGHT,
      blockHash: COMPLETE_BLOCK_HASH,
      blockTime: BLOCK_TIME,
    })
    expect(requests).toEqual([
      `GET ${ESPLORA}/block-height/${BITCOIN_HEIGHT}`,
      `GET ${WITNESS}/block-height/${BITCOIN_HEIGHT}`,
      `GET ${ESPLORA}/block/${COMPLETE_BLOCK_HASH}/header`,
    ])
  })

  it.each([
    ['hex', 'aa'.repeat(32)],
    ['a Buffer', Buffer.alloc(32, 0xaa)],
  ])('verifies when the original hash, given as %s, is the one in the proof', async (_f, hash) => {
    const result = await client().verify(complete(), hash)
    expect(result).toMatchObject({ status: 'verified', blockHeight: BITCOIN_HEIGHT })
  })

  it('is invalid, without asking the explorer, when the original hash is another one', async () => {
    const requests = recordRequests()
    const result = await client().verify(complete(), 'bb'.repeat(32))
    expect(result).toEqual({
      status: 'invalid',
      reason: 'File hash does not match proof — file may have been modified',
    })
    expect(requests).toEqual([])
  })

  it('is pending, without asking the explorer, when the proof has no Bitcoin attestation', async () => {
    const requests = recordRequests()
    const result = await client().verify(Buffer.from(FAKE_INCOMPLETE_OTS))
    expect(result).toEqual({
      status: 'pending',
      reason: 'No Bitcoin attestation found — timestamp not yet confirmed',
    })
    expect(requests).toEqual([])
  })

  it('is pending, with its own reason, when the only attestation is Litecoin', async () => {
    const dtf = DetachedTimestampFile.fromHash(new OpSHA256(), new Uint8Array(32).fill(0xdd))
    dtf.timestamp.add(new OpSHA256()).addAttestation(makeLitecoin(800000))
    const result = await client().verify(Buffer.from(dtf.serializeToBytes()))
    expect(result).toEqual({
      status: 'pending',
      reason: 'Litecoin-only attestation is not supported by this client',
    })
  })

  // Written out byte by byte: a proof whose file was hashed with a weak algorithm can be read
  // by any version of the format library, but not always built with it.
  const weakProof = (fileHashTag: string) =>
    Buffer.from(
      '004f70656e54696d657374616d7073000050726f6f6600bf89e2e884e89294' + // magic header
        '01' + // file format version
        fileHashTag + // file hash operation
        'aa'.repeat(20) + // file digest
        '08' + // sha256
        '00' + // an attestation follows
        '0588960d73d71901' + // Bitcoin attestation
        '03' + // payload length
        '80ea30', // block height 800000
      'hex'
    )

  it.each([
    ['sha1', '02'],
    ['ripemd160', '03'],
  ])(
    'is invalid, without asking the explorer, when the file was hashed with %s',
    async (name, tag) => {
      const requests = recordRequests()
      const result = await client().verify(weakProof(tag))
      expect(result).toEqual({
        status: 'invalid',
        reason:
          `This proof uses ${name} (a weak hash algorithm). ` +
          'Re-stamp the original file with SHA-256 to get a verifiable proof.',
      })
      expect(requests).toEqual([])
    }
  )

  it('is invalid when the block at that height does not commit to the proof', async () => {
    serveBlock(BITCOIN_HEIGHT, new Uint8Array(32).fill(0x99), BLOCK_TIME)
    const result = await client().verify(complete())
    expect(result.status).toBe('invalid')
    expect((result as { reason: string }).reason).toMatch(
      /^Cryptographic verification failed: .*does not match/
    )
  })
})

describe('verify() — explorer failures are not a verdict on the proof', () => {
  it('is network_error when the explorer cannot be reached', async () => {
    server.use(http.get(`${ESPLORA}/block-height/:height`, () => HttpResponse.error()))
    const result = await client().verify(complete())
    expect(result.status).toBe('network_error')
    expect((result as { reason: string }).reason).toMatch(
      /^Could not reach Bitcoin blockchain: Network request failed: /
    )
  })

  it('is network_error when the explorer has no block at that height (today: see V2)', async () => {
    server.use(noBlockAt(BITCOIN_HEIGHT))
    const logger = recordingLogger()
    const result = await client({ logger }).verify(complete())
    expect(result).toEqual({
      status: 'network_error',
      reason: 'Could not reach Bitcoin blockchain: HTTP 404: Not Found',
    })
    expect(logger.lines).toContain(
      `warn: Network error at block ${BITCOIN_HEIGHT}: HTTP 404: Not Found`
    )
  })

  it('is network_error when the explorer serves a header that is not the block it asked for', async () => {
    server.use(
      http.get(`${ESPLORA}/block/${COMPLETE_BLOCK_HASH}/header`, () =>
        HttpResponse.text('00'.repeat(80))
      )
    )
    const result = await client().verify(complete())
    expect(result.status).toBe('network_error')
    expect((result as { reason: string }).reason).toContain('raw block header hash mismatch')
  })

  it('asks only the explorer given in esploraUrl, with no second explorer', async () => {
    const own = 'https://esplora.example.com/api'
    const leaf = DetachedTimestampFile.deserialize(FAKE_COMPLETE_OTS)
      .timestamp.allAttestations()
      .map(({ msg }) => Uint8Array.from(msg))[0]!
    const hash = serveBlock(BITCOIN_HEIGHT, leaf, 1_650_000_000, own)
    const requests = recordRequests()
    const result = await client({ esploraUrl: own }).verify(complete())
    expect(result).toEqual({
      status: 'verified',
      blockHeight: BITCOIN_HEIGHT,
      blockHash: hash,
      blockTime: 1_650_000_000,
    })
    expect(requests).toEqual([
      `GET ${own}/block-height/${BITCOIN_HEIGHT}`,
      `GET ${own}/block/${hash}/header`,
    ])
  })
})

describe('verify() — a second explorer must name the same block', () => {
  it('does not verify a block that only the first explorer reports (status today: see V2)', async () => {
    server.use(
      http.get(`${WITNESS}/block-height/${BITCOIN_HEIGHT}`, () =>
        HttpResponse.text('00'.repeat(32))
      )
    )
    const result = await client().verify(complete())
    expect(result).toEqual({
      status: 'network_error',
      reason:
        'Could not reach Bitcoin blockchain: ' +
        `the explorers disagree about the block at height ${BITCOIN_HEIGHT}`,
    })
  })

  it('does not verify when the second explorer cannot be reached, and says which one failed', async () => {
    server.use(http.get(`${WITNESS}/block-height/:height`, () => HttpResponse.error()))
    const requests = recordRequests()
    const result = await client().verify(complete())
    expect(result.status).toBe('network_error')
    expect((result as { reason: string }).reason).toMatch(
      /^Could not reach Bitcoin blockchain: the second explorer \(mempool\.space\) did not confirm block 123456: Network request failed: /
    )
    expect(requests).toEqual([
      `GET ${ESPLORA}/block-height/${BITCOIN_HEIGHT}`,
      `GET ${WITNESS}/block-height/${BITCOIN_HEIGHT}`,
    ])
  })
})

describe('verify() — several Bitcoin attestations', () => {
  it('goes on to the second attestation when the first cannot be checked', async () => {
    const { proof, rootB } = twoAttestations(111111, 222222)
    server.use(noBlockAt(111111))
    const blockHash = serveBlock(222222, rootB, 1_700_000_000)
    const requests = recordRequests()
    const result = await client().verify(proof)
    expect(result).toEqual({
      status: 'verified',
      blockHeight: 222222,
      blockHash,
      blockTime: 1_700_000_000,
    })
    expect(requests.slice(0, 2)).toEqual([
      `GET ${ESPLORA}/block-height/111111`,
      `GET ${ESPLORA}/block-height/222222`,
    ])
  })

  it('stops at the first attestation that verifies, in file order', async () => {
    const { proof, rootA, rootB } = twoAttestations(111111, 222222)
    const blockHash = serveBlock(111111, rootA, 1_600_000_000)
    serveBlock(222222, rootB, 1_700_000_000)
    const requests = recordRequests()
    const result = await client().verify(proof)
    expect(result).toEqual({
      status: 'verified',
      blockHeight: 111111,
      blockHash,
      blockTime: 1_600_000_000,
    })
    expect(requests.filter((r) => r.includes('222222'))).toEqual([])
  })

  it('is invalid when one attestation does not match and the other cannot be checked (today: see V2)', async () => {
    const { proof } = twoAttestations(111111, 222222)
    serveBlock(111111, new Uint8Array(32).fill(0x99), 1_600_000_000)
    server.use(noBlockAt(222222))
    const result = await client().verify(proof)
    expect(result.status).toBe('invalid')
  })

  it(`checks at most ${MAX_BITCOIN_ATTESTATIONS} attestations of a proof and warns about the rest`, async () => {
    expect(MAX_BITCOIN_ATTESTATIONS).toBe(10)
    const dtf = DetachedTimestampFile.fromHash(new OpSHA256(), new Uint8Array(32).fill(0xee))
    for (let i = 0; i < 12; i++) {
      dtf.timestamp
        .add(new OpAppend(new Uint8Array([i + 1])))
        .add(new OpSHA256())
        .addAttestation(makeBitcoin(500000 + i))
    }
    server.use(
      http.get(`${ESPLORA}/block-height/:height`, () => new HttpResponse(null, { status: 404 }))
    )
    const requests = recordRequests()
    const logger = recordingLogger()
    const result = await client({ logger }).verify(Buffer.from(dtf.serializeToBytes()))
    expect(result.status).toBe('network_error')
    expect(requests).toHaveLength(10)
    expect(logger.lines).toContain(
      'warn: Proof has 12 unique Bitcoin attestations; verifying only the first 10'
    )
  })
})

describe('verify() — arguments and logging', () => {
  it('throws ValidationError, with the parser error as cause, for bytes that are not a proof', async () => {
    const error = await client()
      .verify(Buffer.from([0xff, 0xff, 0xff]))
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ValidationError)
    expect(error).toHaveProperty('code', 'OTS_CLIENT_INVALID_PROOF')
    expect((error as ValidationError).cause).toBeInstanceOf(Error)
  })

  it('throws ValidationError for an original hash that is not a hash', async () => {
    await expect(client().verify(complete(), 'not-a-hex-string')).rejects.toThrow(
      'Hash must be a 64-character hex string (SHA-256)'
    )
  })

  it('logs the block it verified against', async () => {
    const logger = recordingLogger()
    await client({ logger }).verify(complete())
    expect(logger.lines).toContain(`info: Verified against Bitcoin block ${BITCOIN_HEIGHT}`)
  })
})
