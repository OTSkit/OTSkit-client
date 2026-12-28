/** Integration tests for verify() — canonical Esplora, fail-closed. */
import { createHash } from 'node:crypto'
import { describe, it, expect } from 'vitest'
import { http, HttpResponse } from 'msw'
import { server } from '../mocks/server.js'
import { OpenTimestampsClient } from '../../src/client.js'
import type { ClientOptions } from '../../src/types.js'
import {
  DetachedTimestampFile,
  OpSHA256,
  OpAppend,
  makeBitcoin,
  makeLitecoin,
  makePending,
  makeUnknown,
  type Attestation,
} from '@otskit/core'
import {
  FAKE_COMPLETE_OTS,
  COSTLY_OTS,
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

  it('asks again an explorer that fails once', async () => {
    server.use(
      http.get(
        `${ESPLORA}/block-height/${BITCOIN_HEIGHT}`,
        () => new HttpResponse(null, { status: 503 }),
        { once: true }
      )
    )
    const requests = recordRequests()
    const result = await new OpenTimestampsClient({
      resilience: { retries: { backoff: { initialDelayMs: 0 } } },
    }).verify(complete())
    expect(result).toMatchObject({ status: 'verified', blockHeight: BITCOIN_HEIGHT })
    expect(requests).toEqual([
      `GET ${ESPLORA}/block-height/${BITCOIN_HEIGHT}`,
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
      code: 'OTS_CLIENT_FILE_HASH_MISMATCH',
      reason: 'File hash does not match proof — file may have been modified',
    })
    expect(requests).toEqual([])
  })

  it('is pending, without asking the explorer, while a calendar has still to confirm', async () => {
    const requests = recordRequests()
    const result = await client().verify(Buffer.from(FAKE_INCOMPLETE_OTS))
    expect(result).toEqual({
      status: 'pending',
      code: 'OTS_CLIENT_NOT_CONFIRMED_YET',
      reason: 'No Bitcoin attestation yet — a calendar has still to confirm this timestamp',
    })
    expect(requests).toEqual([])
  })

  /** A proof whose only attestations are `attestations`, each on its own leaf. */
  const proofWith = (...attestations: Attestation[]) => {
    const dtf = DetachedTimestampFile.fromHash(new OpSHA256(), new Uint8Array(32).fill(0xdd))
    attestations.forEach((attestation, i) =>
      dtf.timestamp
        .add(new OpAppend(new Uint8Array([i + 1])))
        .add(new OpSHA256())
        .addAttestation(attestation)
    )
    return Buffer.from(dtf.serializeToBytes())
  }
  const litecoin = () => makeLitecoin(800000)
  const unknown = () => makeUnknown(new Uint8Array(8).fill(7), new Uint8Array([1]))
  const calendar = () => makePending('https://alice.btc.calendar.opentimestamps.org')

  it.each([
    ['Litecoin', [litecoin()]],
    ['of an unknown kind', [unknown()]],
    ['Litecoin and one of an unknown kind', [litecoin(), unknown()]],
  ])(
    'is indeterminate, not pending, when the only attestation is %s: no calendar is left to confirm it',
    async (_name, attestations) => {
      const requests = recordRequests()
      const result = await client().verify(proofWith(...attestations))
      expect(result).toEqual({
        status: 'indeterminate',
        code: 'OTS_CLIENT_NO_BITCOIN_ATTESTATION',
        reason:
          'No Bitcoin attestation and no calendar left to ask: ' +
          'this client cannot verify the proof',
      })
      expect(requests).toEqual([])
    }
  )

  it('is pending when a calendar has still to confirm, whatever else the proof carries', async () => {
    const result = await client().verify(proofWith(unknown(), calendar(), litecoin()))
    expect(result).toMatchObject({ status: 'pending', code: 'OTS_CLIENT_NOT_CONFIRMED_YET' })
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
    'is indeterminate, not invalid, when the file was hashed with %s: its attestation is not checked',
    async (name, tag) => {
      const requests = recordRequests()
      const result = await client().verify(weakProof(tag))
      expect(result).toEqual({
        status: 'indeterminate',
        code: 'OTS_CLIENT_WEAK_HASH',
        reason:
          `The file was hashed with ${name}, which this client does not accept: ` +
          'the Bitcoin attestation was not checked',
      })
      expect(requests).toEqual([])
    }
  )

  it('is invalid when the block at that height does not commit to the proof', async () => {
    serveBlock(BITCOIN_HEIGHT, new Uint8Array(32).fill(0x99), BLOCK_TIME)
    const result = await client().verify(complete())
    expect(result).toMatchObject({ status: 'invalid', code: 'OTS_CLIENT_ATTESTATION_MISMATCH' })
    expect((result as { reason: string }).reason).toMatch(
      /^Cryptographic verification failed: .*does not match/
    )
  })
})

describe('verify() — explorer failures are not a verdict on the proof', () => {
  it('is indeterminate when the explorer cannot be reached', async () => {
    server.use(http.get(`${ESPLORA}/block-height/:height`, () => HttpResponse.error()))
    const result = await client().verify(complete())
    expect(result).toMatchObject({ status: 'indeterminate', code: 'OTS_CLIENT_NETWORK_ERROR' })
    expect((result as { reason: string }).reason).toMatch(
      /^Could not check Bitcoin block 123456: Network request failed: /
    )
  })

  it('is indeterminate, with its own code, when the explorer has no block at that height', async () => {
    server.use(noBlockAt(BITCOIN_HEIGHT))
    const logger = recordingLogger()
    const result = await client({ logger }).verify(complete())
    expect(result).toEqual({
      status: 'indeterminate',
      code: 'OTS_CLIENT_BLOCK_NOT_FOUND',
      reason: `Could not check Bitcoin block ${BITCOIN_HEIGHT}: the explorer has no block at height ${BITCOIN_HEIGHT}`,
    })
    expect(logger.lines).toContain(
      `warn: Could not check block ${BITCOIN_HEIGHT}: the explorer has no block at height ${BITCOIN_HEIGHT}`
    )
  })

  it('is indeterminate when the explorer serves a header that is not the block it asked for', async () => {
    server.use(
      http.get(`${ESPLORA}/block/${COMPLETE_BLOCK_HASH}/header`, () =>
        HttpResponse.text('00'.repeat(80))
      )
    )
    const result = await client().verify(complete())
    expect(result).toMatchObject({
      status: 'indeterminate',
      code: 'OTS_CLIENT_INVALID_ESPLORA_RESPONSE',
    })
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
  it('is indeterminate, with its own code, when only the first explorer reports the block', async () => {
    server.use(
      http.get(`${WITNESS}/block-height/${BITCOIN_HEIGHT}`, () =>
        HttpResponse.text('00'.repeat(32))
      )
    )
    const result = await client().verify(complete())
    expect(result).toEqual({
      status: 'indeterminate',
      code: 'OTS_CLIENT_EXPLORERS_DISAGREE',
      reason:
        `Could not check Bitcoin block ${BITCOIN_HEIGHT}: ` +
        `the explorers disagree about the block at height ${BITCOIN_HEIGHT}`,
    })
  })

  it('is indeterminate, with the code of a missing block, when the second explorer has no block there', async () => {
    server.use(
      http.get(
        `${WITNESS}/block-height/${BITCOIN_HEIGHT}`,
        () => new HttpResponse(null, { status: 404 })
      )
    )
    const result = await client().verify(complete())
    expect(result).toEqual({
      status: 'indeterminate',
      code: 'OTS_CLIENT_BLOCK_NOT_FOUND',
      reason:
        `Could not check Bitcoin block ${BITCOIN_HEIGHT}: the second explorer (mempool.space) ` +
        `did not confirm block ${BITCOIN_HEIGHT}: the explorer has no block at height ${BITCOIN_HEIGHT}`,
    })
  })

  it('does not verify when the second explorer cannot be reached, and says which one failed', async () => {
    server.use(http.get(`${WITNESS}/block-height/:height`, () => HttpResponse.error()))
    const requests = recordRequests()
    const result = await client().verify(complete())
    expect(result).toMatchObject({ status: 'indeterminate', code: 'OTS_CLIENT_NETWORK_ERROR' })
    expect((result as { reason: string }).reason).toMatch(
      /^Could not check Bitcoin block 123456: the second explorer \(mempool\.space\) did not confirm block 123456: Network request failed: /
    )
    expect(requests).toEqual([
      `GET ${ESPLORA}/block-height/${BITCOIN_HEIGHT}`,
      `GET ${WITNESS}/block-height/${BITCOIN_HEIGHT}`,
    ])
  })
})

describe('verify() — several Bitcoin attestations', () => {
  it.each([
    ['the explorer has no block there', 'OTS_CLIENT_BLOCK_NOT_FOUND', () => [noBlockAt(111111)]],
    [
      'the explorer cannot be reached',
      'OTS_CLIENT_NETWORK_ERROR',
      () => [http.get(`${ESPLORA}/block-height/111111`, () => HttpResponse.error())],
    ],
    [
      'the second explorer does not answer',
      'OTS_CLIENT_HTTP_ERROR',
      () => [
        http.get(`${WITNESS}/block-height/111111`, () => new HttpResponse(null, { status: 503 })),
      ],
    ],
    [
      'the explorers disagree about it',
      'OTS_CLIENT_EXPLORERS_DISAGREE',
      () => [http.get(`${WITNESS}/block-height/111111`, () => HttpResponse.text('ab'.repeat(32)))],
    ],
  ] as const)(
    'gives no date when the lowest block could not be checked because %s, even if a later one would verify',
    async (_why, code, failure) => {
      const { proof, rootA, rootB } = twoAttestations(222222, 111111)
      serveBlock(111111, rootB, 1_600_000_000)
      serveBlock(222222, rootA, 1_700_000_000)
      server.use(...failure())
      const requests = recordRequests()
      const result = await client().verify(proof)
      expect(result).toMatchObject({ status: 'indeterminate', code })
      expect(result).toHaveProperty(
        'reason',
        expect.stringMatching(/^Could not check Bitcoin block 111111: /)
      )
      // The later block is not asked for: whatever it says, the date would not be the earliest.
      expect(requests.filter((r) => r.includes('222222'))).toEqual([])
    }
  )

  it.each([
    ['first', 111111, 222222],
    ['last', 222222, 111111],
  ])(
    'verifies against the lowest block, without asking for the others, when it comes %s in the file',
    async (_position, first, second) => {
      const { proof, rootA, rootB } = twoAttestations(first, second)
      serveBlock(first, rootA, 1_600_000_000 + first)
      serveBlock(second, rootB, 1_600_000_000 + second)
      const requests = recordRequests()
      const result = await client().verify(proof)
      expect(result).toMatchObject({
        status: 'verified',
        blockHeight: 111111,
        blockTime: 1_600_111_111,
      })
      expect(requests.filter((r) => r.includes('222222'))).toEqual([])
    }
  )

  it('is indeterminate, not invalid, when the lowest attestation does not match and the next cannot be checked', async () => {
    const { proof } = twoAttestations(222222, 111111)
    serveBlock(111111, new Uint8Array(32).fill(0x99), 1_600_000_000)
    server.use(noBlockAt(222222))
    const result = await client().verify(proof)
    expect(result).toEqual({
      status: 'indeterminate',
      code: 'OTS_CLIENT_BLOCK_NOT_FOUND',
      reason:
        'Could not check Bitcoin block 222222: the explorer has no block at height 222222 ' +
        '(another attestation does not match its block)',
    })
  })

  it('is indeterminate, without asking for the blocks above, when the lowest cannot be checked', async () => {
    const { proof } = twoAttestations(111111, 222222)
    server.use(noBlockAt(111111))
    serveBlock(222222, new Uint8Array(32).fill(0x99), 1_600_000_000)
    const requests = recordRequests()
    const result = await client().verify(proof)
    expect(result).toEqual({
      status: 'indeterminate',
      code: 'OTS_CLIENT_BLOCK_NOT_FOUND',
      reason: 'Could not check Bitcoin block 111111: the explorer has no block at height 111111',
    })
    expect(requests).toEqual([`GET ${ESPLORA}/block-height/111111`])
  })

  it('goes on to a later block when the lowest was checked and does not match', async () => {
    const { proof, rootB } = twoAttestations(111111, 222222)
    serveBlock(111111, new Uint8Array(32).fill(0x99), 1_600_000_000)
    const blockHash = serveBlock(222222, rootB, 1_700_000_000)
    const result = await client().verify(proof)
    expect(result).toEqual({
      status: 'verified',
      blockHeight: 222222,
      blockHash,
      blockTime: 1_700_000_000,
    })
  })

  it('verifies a branch at the same height as one that could not be checked: no earlier date is left open', async () => {
    const { proof, rootB } = twoAttestations(111111, 111111)
    const blockHash = serveBlock(111111, rootB, 1_600_000_000)
    // The explorer fails the first time it is asked and answers the second.
    server.use(
      http.get(`${ESPLORA}/block-height/111111`, () => HttpResponse.error(), { once: true })
    )
    const result = await client().verify(proof)
    expect(result).toEqual({
      status: 'verified',
      blockHeight: 111111,
      blockHash,
      blockTime: 1_600_000_000,
    })
  })

  it('gives the lowest block, whatever the header times say, once the explorer answers for it', async () => {
    const { proof, rootA, rootB } = twoAttestations(111111, 222222)
    // The higher block carries the earlier time: the choice is by height.
    serveBlock(111111, rootA, 1_700_000_000)
    serveBlock(222222, rootB, 1_600_000_000)
    server.use(
      http.get(`${ESPLORA}/block-height/111111`, () => HttpResponse.error(), { once: true })
    )
    const first = await client().verify(proof)
    expect(first).toMatchObject({ status: 'indeterminate', code: 'OTS_CLIENT_NETWORK_ERROR' })
    const second = await client().verify(proof)
    expect(second).toMatchObject({
      status: 'verified',
      blockHeight: 111111,
      blockTime: 1_700_000_000,
    })
  })

  it('reports the lowest block it could not check when several could not', async () => {
    const { proof } = twoAttestations(222222, 111111)
    server.use(noBlockAt(111111))
    server.use(http.get(`${ESPLORA}/block-height/222222`, () => HttpResponse.error()))
    const result = await client().verify(proof)
    expect(result).toMatchObject({ status: 'indeterminate', code: 'OTS_CLIENT_BLOCK_NOT_FOUND' })
  })

  it('is invalid when every attestation was checked and none matches its block', async () => {
    const { proof } = twoAttestations(111111, 222222)
    serveBlock(111111, new Uint8Array(32).fill(0x99), 1_600_000_000)
    serveBlock(222222, new Uint8Array(32).fill(0x98), 1_600_000_000)
    const result = await client().verify(proof)
    expect(result).toMatchObject({ status: 'invalid', code: 'OTS_CLIENT_ATTESTATION_MISMATCH' })
  })

  /** A proof with `count` Bitcoin attestations at heights 500000…, written highest first. */
  function manyAttestations(count: number) {
    const dtf = DetachedTimestampFile.fromHash(new OpSHA256(), new Uint8Array(32).fill(0xee))
    const roots = new Map<number, Uint8Array>()
    for (let i = count - 1; i >= 0; i--) {
      const leaf = dtf.timestamp.add(new OpAppend(new Uint8Array([i + 1]))).add(new OpSHA256())
      leaf.addAttestation(makeBitcoin(500000 + i))
      roots.set(500000 + i, Uint8Array.from(leaf.getDigest()))
    }
    return { proof: Buffer.from(dtf.serializeToBytes()), roots }
  }

  it(`is indeterminate, not invalid, when the ${MAX_BITCOIN_ATTESTATIONS} lowest do not match and more were left unchecked`, async () => {
    const { proof, roots } = manyAttestations(11)
    for (let h = 500000; h < 500010; h++)
      serveBlock(h, new Uint8Array(32).fill(0x99), 1_600_000_000)
    serveBlock(500010, roots.get(500010)!, 1_600_000_000)
    const requests = recordRequests()
    const result = await client().verify(proof)
    expect(result).toEqual({
      status: 'indeterminate',
      code: 'OTS_CLIENT_TOO_MANY_ATTESTATIONS',
      reason:
        'None of the 10 lowest Bitcoin attestations matches its block ' +
        'and 1 more was not checked',
    })
    expect(requests.filter((r) => r.includes('500010'))).toEqual([])
  })

  it.each([
    ['while asking the explorer', 'Esplora block-height'],
    ['after verifying', 'Verified'],
  ])('does not turn a failure of its own, %s, into a verdict on the proof', async (_when, at) => {
    const boom = new Error('logger failure')
    const fail = (message: string) => {
      if (message.startsWith(at)) throw boom
    }
    const logger = { ...recordingLogger(), debug: fail, info: fail }
    await expect(client({ logger }).verify(complete())).rejects.toBe(boom)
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
    for (let h = 500000; h < 500012; h++)
      serveBlock(h, new Uint8Array(32).fill(0x99), 1_600_000_000)
    const requests = recordRequests()
    const logger = recordingLogger()
    const result = await client({ logger }).verify(Buffer.from(dtf.serializeToBytes()))
    expect(result).toMatchObject({
      status: 'indeterminate',
      code: 'OTS_CLIENT_TOO_MANY_ATTESTATIONS',
    })
    expect(requests.filter((r) => r.startsWith(`GET ${ESPLORA}/block-height/`))).toHaveLength(10)
    expect(logger.lines).toContain(
      'warn: Proof has 12 unique Bitcoin attestations; verifying only the 10 lowest'
    )
  })
})

describe('verify() — arguments and logging', () => {
  it.each([
    ['bytes that are not a proof', Buffer.from([0xff, 0xff, 0xff])],
    ['an empty file', Buffer.alloc(0)],
  ])('is invalid, without asking the explorer, for %s', async (_name, bytes) => {
    const requests = recordRequests()
    const result = await client().verify(bytes)
    expect(result).toMatchObject({ status: 'invalid', code: 'OTS_CLIENT_INVALID_PROOF' })
    expect((result as { reason: string }).reason).toMatch(/^Not a readable \.ots proof: \S/)
    expect(requests).toEqual([])
  })

  it('gives no verdict on a proof that costs more to read than core lets a read cost', async () => {
    const requests = recordRequests()
    const result = await client().verify(COSTLY_OTS)
    expect(result).toMatchObject({ status: 'indeterminate', code: 'OTS_CLIENT_PROOF_TOO_COSTLY' })
    expect((result as { reason: string }).reason).toMatch(/would take more than/)
    expect(requests).toEqual([])
  })

  it('gives no verdict on a proof of more than 1 MiB: indeterminate, nothing read; 1 MiB is read', async () => {
    const result = await client().verify(new Uint8Array(1024 * 1024 + 1))
    expect(result).toEqual({
      status: 'indeterminate',
      code: 'OTS_CLIENT_PROOF_TOO_LARGE',
      reason: 'Proof of 1048577 bytes is over the limit of 1048576',
    })
    // The size is the one the bytes have, not the one a property of their own says.
    const disguised = Object.defineProperty(new Uint8Array(1024 * 1024 + 1), 'length', { value: 1 })
    expect(await client().verify(disguised)).toMatchObject({ code: 'OTS_CLIENT_PROOF_TOO_LARGE' })
    expect(await client().verify(new Uint8Array(1024 * 1024))).toMatchObject({
      status: 'invalid',
      code: 'OTS_CLIENT_INVALID_PROOF',
    })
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
