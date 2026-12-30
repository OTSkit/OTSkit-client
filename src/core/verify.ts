/**
 * verify: locates the Bitcoin attestation and verifies it on-chain (Esplora).
 * Returns a discriminated union so callers can do exhaustive narrowing. Node-only
 * (node:crypto timing-safe compare + Esplora HTTP client).
 */
import { DetachedTimestampFile, OpSHA1, OpRIPEMD160, VerificationError } from '@otskit/core'
import { timingSafeEqual } from 'node:crypto'
import { ResilientNetworkLayer } from '../network/resilience.js'
import { WITNESS_ESPLORA_URL, checkAttestation, esploraOver } from '../network/esplora.js'
import type { BlockMemory } from '../network/esplora.js'
import { NetworkError, interruption } from '../errors.js'
import { Logger, VerificationResult } from '../types.js'
import { copyBytes, oversize, tooCostly, validateHash } from './shared.js'
import { bytesToHex } from '../utils/hex.js'

/** Maximum number of Bitcoin attestations to verify per proof. */
export const MAX_BITCOIN_ATTESTATIONS = 10

/** Constant-time byte comparison — used for user-supplied hashes. */
function timingSafeEq(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export async function orchestrateVerify(
  proof: Uint8Array,
  networkLayer: ResilientNetworkLayer,
  originalDataHash?: Uint8Array | string,
  logger?: Logger,
  signal?: AbortSignal,
  esploraUrl?: string
): Promise<VerificationResult> {
  // Arguments first, so a wrong call is never reported as a bad file or a failed verification.
  const tooLarge = oversize(proof)
  const proofBytes = tooLarge === undefined ? copyBytes(proof, 'Proof') : new Uint8Array(0)
  const expected = originalDataHash === undefined ? undefined : validateHash(originalDataHash)
  // A cancelled call gives no verdict, not even one that needs no request.
  if (signal?.aborted) throw interruption(signal)

  // Nothing was read, so nothing is known about the proof.
  if (tooLarge !== undefined) {
    return { status: 'indeterminate', code: 'OTS_CLIENT_PROOF_TOO_LARGE', reason: tooLarge }
  }

  // Bytes that are not a proof answer the question verify() is asked: a verdict, not an exception.
  let detached: DetachedTimestampFile
  try {
    detached = DetachedTimestampFile.deserialize(proofBytes)
  } catch (cause) {
    // The reading was given up, not finished: nothing was found wrong with the proof.
    if (tooCostly(cause)) {
      return { status: 'indeterminate', code: 'OTS_CLIENT_PROOF_TOO_COSTLY', reason: cause.message }
    }
    return {
      status: 'invalid',
      code: 'OTS_CLIENT_INVALID_PROOF',
      reason: `Not a readable .ots proof: ${cause instanceof Error ? cause.message : String(cause)}`,
    }
  }

  if (detached.fileHashOp instanceof OpSHA1 || detached.fileHashOp instanceof OpRIPEMD160) {
    // Not a verdict on the proof: nothing was compared with a block. A collision lets one such
    // proof stand for two files, so this client does not call it verified either.
    return {
      status: 'indeterminate',
      code: 'OTS_CLIENT_WEAK_HASH',
      reason:
        `The file was hashed with ${detached.fileHashOp.tagName}, which this client does not ` +
        `accept: the Bitcoin attestation was not checked`,
    }
  }

  if (expected !== undefined) {
    if (!timingSafeEq(expected, detached.fileDigest())) {
      return {
        status: 'invalid',
        code: 'OTS_CLIENT_FILE_HASH_MISMATCH',
        reason: 'File hash does not match proof — file may have been modified',
      }
    }
  }

  const all = detached.timestamp.allAttestations()

  // Deduplicate by height AND commitment: several calendars can anchor in the same block by
  // different merkle paths, so the height alone does not identify an attestation. Keying on it
  // would discard a valid branch without ever checking it.
  const seen = new Set<string>()
  const deduped = all.flatMap(({ msg, attestation }) => {
    if (attestation.kind !== 'bitcoin') return []
    const key = `${attestation.height}:${bytesToHex(msg)}`
    if (seen.has(key)) {
      logger?.debug(`Skipping duplicate Bitcoin attestation at height ${attestation.height}`)
      return []
    }
    seen.add(key)
    return [{ msg, attestation }]
  })

  if (deduped.length === 0) {
    // Only a calendar can still bring a Bitcoin attestation. Without one, waiting is no use.
    if (all.some(({ attestation }) => attestation.kind === 'pending')) {
      return {
        status: 'pending',
        code: 'OTS_CLIENT_NOT_CONFIRMED_YET',
        reason: 'No Bitcoin attestation yet — a calendar has still to confirm this timestamp',
      }
    }
    return {
      status: 'indeterminate',
      code: 'OTS_CLIENT_NO_BITCOIN_ATTESTATION',
      reason:
        'No Bitcoin attestation and no calendar left to ask: this client cannot verify the proof',
    }
  }

  // Lowest block first: the first that verifies is the lowest block the proof commits to.
  // Capped against crafted proofs that could trigger a DoS via excessive HTTP calls.
  const bitcoinAtts = deduped
    .sort((a, b) => a.attestation.height - b.attestation.height)
    .slice(0, MAX_BITCOIN_ATTESTATIONS)
  const skipped = deduped.length - bitcoinAtts.length
  if (skipped > 0) {
    logger?.warn(
      `Proof has ${deduped.length} unique Bitcoin attestations; verifying only the ${MAX_BITCOIN_ATTESTATIONS} lowest`
    )
  }

  const explorer = esploraOver(networkLayer, {
    ...(esploraUrl !== undefined ? { url: esploraUrl } : {}),
    ...(logger !== undefined ? { logger } : {}),
  })
  // The default explorer is cross-checked with a second one. An explorer the caller named is
  // the caller's chosen source and stands alone.
  const witness =
    esploraUrl === undefined
      ? esploraOver(networkLayer, {
          url: WITNESS_ESPLORA_URL,
          ...(logger !== undefined ? { logger } : {}),
        })
      : undefined
  /** The lowest attestation that could not be compared with its block, and why. */
  let unchecked: { height: number; error: NetworkError } | undefined
  let mismatch: string | undefined
  const memory: BlockMemory = {}

  // One attestation that verifies is enough. The raw block header stores the merkle root in
  // the same internal byte order as the OTS tree digest, so the digest is compared against
  // the header as-is (no reversal).
  for (const { msg, attestation } of bitcoinAtts) {
    const { height } = attestation
    // A higher block is no answer while a lower one is unchecked: the same proof would show
    // one date today and an earlier one tomorrow. Another branch at that same height still is.
    if (unchecked !== undefined && height > unchecked.height) break
    // A block already fetched is compared with no request, so no request would notice.
    if (signal?.aborted) throw interruption(signal)
    let block: { blockHash: string; blockTime: number }
    try {
      block = await checkAttestation(msg, attestation, explorer, witness, signal, memory)
    } catch (err) {
      // The caller gave up: no result, the same rejection `upgrade` gives.
      if (signal?.aborted) throw interruption(signal)
      if (err instanceof VerificationError) {
        mismatch = err.message
        logger?.warn(`Attestation does not match block ${height}: ${err.message}`)
      } else if (err instanceof NetworkError) {
        unchecked ??= { height, error: err }
        logger?.warn(`Could not check block ${height}: ${err.message}`)
      } else {
        // Not a finding about the proof nor about the explorer: a failure of this code.
        throw err
      }
      continue
    }
    logger?.info(`Verified against Bitcoin block ${height}`)
    return { status: 'verified', blockHeight: height, ...block }
  }

  // Invalid only when every attestation was compared with its block and none matches. One
  // left unchecked could still verify, so it is not a verdict on the proof, and nothing above
  // it was asked for.
  if (unchecked !== undefined) {
    return {
      status: 'indeterminate',
      code: unchecked.error.code,
      reason:
        `Could not check Bitcoin block ${unchecked.height}: ${unchecked.error.message}` +
        (mismatch !== undefined ? ' (another attestation does not match its block)' : ''),
    }
  }
  if (skipped > 0) {
    return {
      status: 'indeterminate',
      code: 'OTS_CLIENT_TOO_MANY_ATTESTATIONS',
      reason:
        `None of the ${MAX_BITCOIN_ATTESTATIONS} lowest Bitcoin attestations matches its block ` +
        `and ${skipped} more ${skipped === 1 ? 'was' : 'were'} not checked`,
    }
  }
  return {
    status: 'invalid',
    code: 'OTS_CLIENT_ATTESTATION_MISMATCH',
    reason: `Cryptographic verification failed: ${mismatch}`,
  }
}
