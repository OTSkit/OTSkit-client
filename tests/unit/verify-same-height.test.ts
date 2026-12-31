/**
 * Two calendars can anchor in the same Bitcoin block by different merkle paths, so a proof can
 * hold several attestations that share a height but commit to different digests. Verification
 * must check each commitment: keying deduplication on the height alone dropped valid branches
 * unchecked, turning a verifiable proof into an `invalid` verdict.
 */
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { http, HttpResponse } from 'msw'
import { server } from '../mocks/server.js'
import { recordRequests } from '../mocks/inspect.js'
import { DetachedTimestampFile, OpSHA256, OpAppend, makeBitcoin } from '@otskit/core'
import { bytesToHex } from '../../src/utils/hex.js'
import { orchestrateVerify } from '../../src/core/orchestration.js'
import { ResilientNetworkLayer } from '../../src/network/resilience.js'
import { DEFAULT_RESILIENCE } from '../../src/types.js'
import { EsploraClient, verifyTimestampAttestation } from '../../src/network/esplora.js'

const HEIGHT = 700000
const BLOCK_TIME = 1630000000
const FILE_DIGEST = new Uint8Array(32).fill(0xaa)

const sha256d = (data: Uint8Array): Uint8Array => {
  const first = createHash('sha256').update(data).digest()
  return new Uint8Array(createHash('sha256').update(first).digest())
}

/** 80-byte header carrying `merkleRoot` at bytes 36..68 and `BLOCK_TIME` at 68..72. */
function headerFor(merkleRoot: Uint8Array): Uint8Array {
  const h = new Uint8Array(80)
  h.set(merkleRoot, 36)
  h[68] = BLOCK_TIME & 0xff
  h[69] = (BLOCK_TIME >> 8) & 0xff
  h[70] = (BLOCK_TIME >> 16) & 0xff
  h[71] = (BLOCK_TIME >> 24) & 0xff
  return h
}

describe('orchestrateVerify — two commitments at the same block height', () => {
  it('verifies the second branch when the first does not match the block', async () => {
    // Two branches off the same file digest: different operations, so different commitments,
    // both claiming the same block. Only the second one is actually in that block.
    const detached = DetachedTimestampFile.fromHash(new OpSHA256(), FILE_DIGEST)
    const unmatched = detached.timestamp.add(new OpSHA256())
    unmatched.addAttestation(makeBitcoin(HEIGHT))
    const matched = detached.timestamp.add(new OpAppend(new Uint8Array([0x01]))).add(new OpSHA256())
    matched.addAttestation(makeBitcoin(HEIGHT))

    const attestations = detached.timestamp
      .allAttestations()
      .filter(({ attestation }) => attestation.kind === 'bitcoin')
    expect(attestations).toHaveLength(2)
    expect(bytesToHex(attestations[0]!.msg)).not.toBe(bytesToHex(attestations[1]!.msg))

    const header = headerFor(Uint8Array.from(matched.getDigest()))
    const blockHash = Buffer.from(sha256d(header)).reverse().toString('hex')
    server.use(
      // Both public explorers report the same block at that height.
      ...['https://blockstream.info/api', 'https://mempool.space/api'].map((explorer) =>
        http.get(`${explorer}/block-height/:height`, ({ params }) =>
          String(params.height) === String(HEIGHT)
            ? HttpResponse.text(blockHash)
            : new HttpResponse(null, { status: 404 })
        )
      ),
      http.get('https://blockstream.info/api/block/:hash/header', ({ params }) =>
        String(params.hash) === blockHash
          ? HttpResponse.text(bytesToHex(header))
          : new HttpResponse(null, { status: 404 })
      )
    )

    const layer = new ResilientNetworkLayer({
      ...DEFAULT_RESILIENCE,
      retries: { ...DEFAULT_RESILIENCE.retries, enabled: false },
    })
    const result = await orchestrateVerify(Buffer.from(detached.serializeToBytes()), layer)

    expect(result).toMatchObject({ status: 'verified', blockHeight: HEIGHT, blockTime: BLOCK_TIME })
  })

  it('checks once an attestation that two paths of the proof reach', async () => {
    // Appending 41 then 42, and appending 4142 at once, hash to the same message: the same
    // attestation, at the same height, twice in the proof.
    const detached = DetachedTimestampFile.fromHash(new OpSHA256(), FILE_DIGEST)
    const inTwoSteps = detached.timestamp
      .add(new OpAppend(new Uint8Array([0x41])))
      .add(new OpAppend(new Uint8Array([0x42])))
      .add(new OpSHA256())
    inTwoSteps.addAttestation(makeBitcoin(HEIGHT))
    detached.timestamp
      .add(new OpAppend(new Uint8Array([0x41, 0x42])))
      .add(new OpSHA256())
      .addAttestation(makeBitcoin(HEIGHT))

    // A block that commits to something else: nothing stops at a first match.
    const header = headerFor(new Uint8Array(32).fill(0x55))
    const blockHash = Buffer.from(sha256d(header)).reverse().toString('hex')
    server.use(
      ...['https://blockstream.info/api', 'https://mempool.space/api'].map((explorer) =>
        http.get(`${explorer}/block-height/:height`, () => HttpResponse.text(blockHash))
      ),
      http.get('https://blockstream.info/api/block/:hash/header', () =>
        HttpResponse.text(bytesToHex(header))
      )
    )
    const requests = recordRequests()

    const layer = new ResilientNetworkLayer({
      ...DEFAULT_RESILIENCE,
      retries: { ...DEFAULT_RESILIENCE.retries, enabled: false },
    })
    const result = await orchestrateVerify(Buffer.from(detached.serializeToBytes()), layer)

    expect(result).toMatchObject({ status: 'invalid', code: 'OTS_CLIENT_ATTESTATION_MISMATCH' })
    expect(requests).toEqual([
      `GET https://blockstream.info/api/block-height/${HEIGHT}`,
      `GET https://mempool.space/api/block-height/${HEIGHT}`,
      `GET https://blockstream.info/api/block/${blockHash}/header`,
    ])
  })
})

describe('orchestrateVerify: the block of a height is fetched once in a call', () => {
  const BLOCKSTREAM = 'https://blockstream.info/api'
  const MEMPOOL = 'https://mempool.space/api'
  const noRetries = () =>
    new ResilientNetworkLayer({
      ...DEFAULT_RESILIENCE,
      retries: { ...DEFAULT_RESILIENCE.retries, enabled: false },
    })

  /** A proof with one Bitcoin attestation per height given, each on its own commitment. */
  function proofAt(heights: number[]) {
    const detached = DetachedTimestampFile.fromHash(new OpSHA256(), FILE_DIGEST)
    const roots = heights.map((height, i) => {
      const leaf = detached.timestamp.add(new OpAppend(new Uint8Array([i]))).add(new OpSHA256())
      leaf.addAttestation(makeBitcoin(height))
      return Uint8Array.from(leaf.getDigest())
    })
    return { proof: Buffer.from(detached.serializeToBytes()), roots }
  }

  /** Serves a block with that merkle root at that height, from the explorers given. */
  function serveBlock(height: number, merkleRoot: Uint8Array, explorers = [BLOCKSTREAM, MEMPOOL]) {
    const header = headerFor(merkleRoot)
    const blockHash = Buffer.from(sha256d(header)).reverse().toString('hex')
    server.use(
      ...explorers.map((explorer) =>
        http.get(`${explorer}/block-height/${height}`, () => HttpResponse.text(blockHash))
      ),
      http.get(`${explorers[0]}/block/${blockHash}/header`, () =>
        HttpResponse.text(bytesToHex(header))
      )
    )
    return blockHash
  }

  const fetched = (height: number, blockHash: string) => [
    `GET ${BLOCKSTREAM}/block-height/${height}`,
    `GET ${MEMPOOL}/block-height/${height}`,
    `GET ${BLOCKSTREAM}/block/${blockHash}/header`,
  ]

  it('fetches the block once when the second commitment at the same height verifies', async () => {
    const { proof, roots } = proofAt([HEIGHT, HEIGHT])
    const blockHash = serveBlock(HEIGHT, roots[1]!)
    const requests = recordRequests()

    const result = await orchestrateVerify(proof, noRetries())

    expect(result).toMatchObject({ status: 'verified', blockHeight: HEIGHT, blockHash })
    expect(requests).toEqual(fetched(HEIGHT, blockHash))
  })

  it('fetches the block once when no commitment at the same height matches', async () => {
    const { proof } = proofAt(Array.from({ length: 10 }, () => HEIGHT))
    const blockHash = serveBlock(HEIGHT, new Uint8Array(32).fill(0x55))
    const requests = recordRequests()

    const result = await orchestrateVerify(proof, noRetries())

    expect(result).toMatchObject({ status: 'invalid', code: 'OTS_CLIENT_ATTESTATION_MISMATCH' })
    expect(requests).toEqual(fetched(HEIGHT, blockHash))
  })

  it('fetches a different block for each distinct height', async () => {
    const { proof, roots } = proofAt([HEIGHT, HEIGHT, HEIGHT + 1, HEIGHT + 1])
    const lower = serveBlock(HEIGHT, new Uint8Array(32).fill(0x55))
    const higher = serveBlock(HEIGHT + 1, roots[3]!)
    const requests = recordRequests()

    const result = await orchestrateVerify(proof, noRetries())

    expect(result).toMatchObject({ status: 'verified', blockHeight: HEIGHT + 1 })
    expect(requests).toEqual([...fetched(HEIGHT, lower), ...fetched(HEIGHT + 1, higher)])
  })

  it('reuses the block without a witness when esploraUrl is supplied', async () => {
    const own = 'https://explorer.example/api'
    const { proof, roots } = proofAt([HEIGHT, HEIGHT])
    const blockHash = serveBlock(HEIGHT, roots[1]!, [own])
    const requests = recordRequests()

    const result = await orchestrateVerify(proof, noRetries(), undefined, undefined, undefined, own)

    expect(result).toMatchObject({ status: 'verified', blockHeight: HEIGHT })
    expect(requests).toEqual([
      `GET ${own}/block-height/${HEIGHT}`,
      `GET ${own}/block/${blockHash}/header`,
    ])
  })

  it('asks the explorers again after a failure at the same height', async () => {
    const { proof } = proofAt([HEIGHT, HEIGHT, HEIGHT])
    const blockHash = serveBlock(HEIGHT, new Uint8Array(32).fill(0x55))
    server.use(
      http.get(
        `${BLOCKSTREAM}/block-height/${HEIGHT}`,
        () => new HttpResponse(null, { status: 500 }),
        { once: true }
      )
    )
    const requests = recordRequests()

    const result = await orchestrateVerify(proof, noRetries())

    // The failure is not remembered; the block fetched after it is.
    expect(result).toMatchObject({ status: 'indeterminate', code: 'OTS_CLIENT_HTTP_ERROR' })
    expect(requests).toEqual([
      `GET ${BLOCKSTREAM}/block-height/${HEIGHT}`,
      ...fetched(HEIGHT, blockHash),
    ])
  })

  it('does not remember a disagreement between explorers', async () => {
    const { proof, roots } = proofAt([HEIGHT, HEIGHT])
    const blockHash = serveBlock(HEIGHT, roots[1]!)
    server.use(
      http.get(`${MEMPOOL}/block-height/${HEIGHT}`, () => HttpResponse.text('f'.repeat(64)), {
        once: true,
      })
    )
    const requests = recordRequests()

    const result = await orchestrateVerify(proof, noRetries())

    expect(result).toMatchObject({ status: 'verified', blockHeight: HEIGHT })
    expect(requests).toEqual([
      `GET ${BLOCKSTREAM}/block-height/${HEIGHT}`,
      `GET ${MEMPOOL}/block-height/${HEIGHT}`,
      ...fetched(HEIGHT, blockHash),
    ])
  })

  it('fetches the same height again on a new verify call', async () => {
    const { proof } = proofAt([HEIGHT, HEIGHT])
    const blockHash = serveBlock(HEIGHT, new Uint8Array(32).fill(0x55))
    const layer = noRetries()
    const requests = recordRequests()

    await orchestrateVerify(proof, layer)
    const second = await orchestrateVerify(proof, layer)

    expect(second).toMatchObject({ status: 'invalid' })
    expect(requests).toEqual([...fetched(HEIGHT, blockHash), ...fetched(HEIGHT, blockHash)])
  })

  it('rejects an abort before checking a remembered block', async () => {
    const { proof, roots } = proofAt([HEIGHT, HEIGHT])
    // The second commitment would verify against the block already fetched, with no request.
    serveBlock(HEIGHT, roots[1]!)
    const controller = new AbortController()
    const silent = () => undefined
    const logger = { debug: silent, info: silent, error: silent, warn: () => controller.abort() }

    await expect(
      orchestrateVerify(proof, noRetries(), undefined, logger, controller.signal)
    ).rejects.toMatchObject({ code: 'OTS_CLIENT_ABORTED' })
  })

  it('does not remember blocks between verifyTimestampAttestation calls', async () => {
    const root = new Uint8Array(32).fill(0x55)
    const blockHash = serveBlock(HEIGHT, root)
    const explorer = new EsploraClient()
    const requests = recordRequests()

    await verifyTimestampAttestation(root, makeBitcoin(HEIGHT), explorer)
    await verifyTimestampAttestation(root, makeBitcoin(HEIGHT), explorer)

    const once = [
      `GET ${BLOCKSTREAM}/block-height/${HEIGHT}`,
      `GET ${BLOCKSTREAM}/block/${blockHash}/header`,
    ]
    expect(requests).toEqual([...once, ...once])
  })
})
