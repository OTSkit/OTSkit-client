/**
 * The in-memory fixtures every protocol test builds on. If one of them stops being what its name
 * says, the tests that use it would keep passing for the wrong reason.
 */
import { describe, it, expect } from 'vitest'
import { Timestamp, StreamDeserializationContext, OpSHA256 } from '@otskit/core'
import {
  FAKE_INCOMPLETE_OTS,
  FAKE_COMPLETE_OTS,
  INCOMPLETE_COMMITMENT,
  bitcoinResponseFor,
  pendingResponseFor,
} from '../mocks/handlers.js'
import { describeProof } from '../mocks/inspect.js'

const ALICE = 'https://alice.btc.calendar.opentimestamps.org'
const BOB = 'https://bob.btc.calendar.opentimestamps.org'

/** Parses a calendar response the way the client does: a tree on `commitment`, nothing after. */
function parseResponse(bytes: Uint8Array, commitment: Uint8Array): Timestamp {
  const ctx = new StreamDeserializationContext(bytes)
  const timestamp = Timestamp.deserialize(ctx, commitment)
  ctx.assertEof()
  return timestamp
}

describe('canonical fixtures', () => {
  it('FAKE_INCOMPLETE_OTS is a proof of aa…aa with pending attestations at alice and bob only', () => {
    expect(describeProof(FAKE_INCOMPLETE_OTS)).toEqual({
      fileDigest: 'aa'.repeat(32),
      attestations: [`pending ${ALICE}`, `pending ${BOB}`],
    })
  })

  it('INCOMPLETE_COMMITMENT is the SHA-256 of the file digest: the leaf that holds the pendings', () => {
    const leaf = new Timestamp(new Uint8Array(32).fill(0xaa)).add(new OpSHA256())
    expect(Array.from(INCOMPLETE_COMMITMENT)).toEqual(Array.from(leaf.getDigest()))
  })

  it('FAKE_COMPLETE_OTS is a proof of aa…aa with one Bitcoin attestation at height 123456', () => {
    expect(describeProof(FAKE_COMPLETE_OTS)).toEqual({
      fileDigest: 'aa'.repeat(32),
      attestations: ['bitcoin 123456'],
    })
  })

  it('bitcoinResponseFor is a complete calendar response: SHA-256 of the commitment, attested by Bitcoin', () => {
    const timestamp = parseResponse(
      bitcoinResponseFor(INCOMPLETE_COMMITMENT, 700000),
      INCOMPLETE_COMMITMENT
    )
    const attested = timestamp.allAttestations()
    expect(attested.map(({ attestation }) => attestation)).toEqual([
      expect.objectContaining({ kind: 'bitcoin', height: 700000 }),
    ])
    const expectedLeaf = new Timestamp(INCOMPLETE_COMMITMENT).add(new OpSHA256()).getDigest()
    expect(Array.from(attested[0]!.msg)).toEqual(Array.from(expectedLeaf))
  })

  it('pendingResponseFor is a calendar response that attests the commitment itself as pending', () => {
    const timestamp = parseResponse(
      pendingResponseFor(INCOMPLETE_COMMITMENT, ALICE),
      INCOMPLETE_COMMITMENT
    )
    const attested = timestamp.allAttestations()
    expect(attested.map(({ attestation }) => attestation)).toEqual([
      expect.objectContaining({ kind: 'pending', uri: ALICE }),
    ])
    expect(Array.from(attested[0]!.msg)).toEqual(Array.from(INCOMPLETE_COMMITMENT))
  })
})
