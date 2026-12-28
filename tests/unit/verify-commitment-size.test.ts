/**
 * A proof can hold a Bitcoin attestation over a message that is not 32 bytes. No block has
 * such a merkle root, so that branch is ruled out with no explorer asked, and it does not
 * stand in the way of a higher one.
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

const LOW = 700000
const HIGH = 700001
const BLOCK_TIME = 1630000000
const FILE_DIGEST = new Uint8Array(32).fill(0xaa)
const EXPLORERS = ['https://blockstream.info/api', 'https://mempool.space/api']

const newLayer = () =>
  new ResilientNetworkLayer({
    ...DEFAULT_RESILIENCE,
    retries: { ...DEFAULT_RESILIENCE.retries, enabled: false },
  })

describe('orchestrateVerify — a commitment that is not 32 bytes', () => {
  it('gives invalid without asking an explorer', async () => {
    const detached = DetachedTimestampFile.fromHash(new OpSHA256(), FILE_DIGEST)
    detached.timestamp.add(new OpAppend(new Uint8Array([0x01]))).addAttestation(makeBitcoin(LOW))
    const requests = recordRequests()

    const result = await orchestrateVerify(detached.serializeToBytes(), newLayer())

    expect(result).toMatchObject({ status: 'invalid', code: 'OTS_CLIENT_ATTESTATION_MISMATCH' })
    expect(requests).toEqual([])
  })

  it('goes on to a higher attestation, whatever the explorers say of the lower block', async () => {
    const detached = DetachedTimestampFile.fromHash(new OpSHA256(), FILE_DIGEST)
    detached.timestamp.add(new OpAppend(new Uint8Array([0x01]))).addAttestation(makeBitcoin(LOW))
    const matched = detached.timestamp.add(new OpSHA256())
    matched.addAttestation(makeBitcoin(HIGH))

    const header = new Uint8Array(80)
    header.set(matched.getDigest(), 36)
    new DataView(header.buffer).setUint32(68, BLOCK_TIME, true)
    const once = createHash('sha256').update(header).digest()
    const blockHash = createHash('sha256').update(once).digest().reverse().toString('hex')
    server.use(
      // Neither explorer has the lower block.
      ...EXPLORERS.map((explorer) =>
        http.get(`${explorer}/block-height/:height`, ({ params }) =>
          String(params.height) === String(HIGH)
            ? HttpResponse.text(blockHash)
            : new HttpResponse(null, { status: 404 })
        )
      ),
      http.get(`${EXPLORERS[0]}/block/${blockHash}/header`, () =>
        HttpResponse.text(bytesToHex(header))
      )
    )

    const result = await orchestrateVerify(detached.serializeToBytes(), newLayer())

    expect(result).toMatchObject({ status: 'verified', blockHeight: HIGH, blockTime: BLOCK_TIME })
  })
})
