/**
 * verify: locates the Bitcoin attestation and verifies it on-chain (Esplora).
 * Returns a discriminated union so callers can do exhaustive narrowing. Node-only
 * (node:crypto timing-safe compare + Esplora HTTP client).
 */
import { DetachedTimestampFile, OpSHA1, OpRIPEMD160 } from '@otskit/core'
import { timingSafeEqual } from 'node:crypto'
import { ResilientNetworkLayer } from '../network/resilience.js'
import { WITNESS_ESPLORA_URL, checkAttestation, esploraOver } from '../network/esplora.js'
import { ValidationError, NetworkError, EsploraResponseError } from '../errors.js'
import { Logger, VerificationResult } from '../types.js'
import { copyBytes, validateHash } from './shared.js'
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
  const proofBytes = copyBytes(proof, 'Proof')
  const expected = originalDataHash === undefined ? undefined : validateHash(originalDataHash)

  // Corrupt .ots → throw ValidationError (consistent with orchestrateUpgrade API)
  let detached: DetachedTimestampFile
  try {
    detached = DetachedTimestampFile.deserialize(proofBytes)
  } catch (cause) {
    throw new ValidationError('Invalid .ots proof format', {
      cause,
      code: 'OTS_CLIENT_INVALID_PROOF',
    })
  }

  if (detached.fileHashOp instanceof OpSHA1 || detached.fileHashOp instanceof OpRIPEMD160) {
    return {
      status: 'invalid',
      reason:
        `This proof uses ${detached.fileHashOp.tagName} (a weak hash algorithm). ` +
        `Re-stamp the original file with SHA-256 to get a verifiable proof.`,
    }
  }

  if (expected !== undefined) {
    if (!timingSafeEq(expected, detached.fileDigest())) {
      return {
        status: 'invalid',
        reason: 'File hash does not match proof — file may have been modified',
      }
    }
  }

  const allBitcoin = detached.timestamp
    .allAttestations()
    .filter(({ attestation }) => attestation.kind === 'bitcoin')

  // Deduplicate by height AND commitment: several calendars can anchor in the same block by
  // different merkle paths, so the height alone does not identify an attestation. Keying on it
  // would discard a valid branch without ever checking it.
  const seen = new Set<string>()
  const deduped = allBitcoin.filter(({ msg, attestation }) => {
    if (attestation.kind !== 'bitcoin') return false
    const key = `${attestation.height}:${bytesToHex(msg)}`
    if (seen.has(key)) {
      logger?.debug(`Skipping duplicate Bitcoin attestation at height ${attestation.height}`)
      return false
    }
    seen.add(key)
    return true
  })

  // Cap against crafted proofs that could trigger a DoS via excessive HTTP calls.
  const bitcoinAtts = deduped.slice(0, MAX_BITCOIN_ATTESTATIONS)
  if (deduped.length > MAX_BITCOIN_ATTESTATIONS) {
    logger?.warn(
      `Proof has ${deduped.length} unique Bitcoin attestations; verifying only the first ${MAX_BITCOIN_ATTESTATIONS}`
    )
  }

  if (bitcoinAtts.length === 0) {
    const hasLitecoin = detached.timestamp
      .allAttestations()
      .some(({ attestation }) => attestation.kind === 'litecoin')
    return {
      status: 'pending',
      reason: hasLitecoin
        ? 'Litecoin-only attestation is not supported by this client'
        : 'No Bitcoin attestation found — timestamp not yet confirmed',
    }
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
  let lastNetworkError: string | undefined
  let lastCryptoError: string | undefined

  // Try ALL Bitcoin attestations: valid if ANY of them verifies. The raw block header
  // stores the merkle root in the same internal byte order as the OTS tree digest, so
  // the digest is compared against the header as-is (no reversal).
  for (const { msg, attestation } of bitcoinAtts) {
    /* v8 ignore next */
    if (attestation.kind !== 'bitcoin') continue
    try {
      const block = await checkAttestation(msg, attestation, explorer, witness, signal)
      logger?.info(`Verified against Bitcoin block ${attestation.height}`)
      return { status: 'verified', blockHeight: attestation.height, ...block }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (err instanceof NetworkError || err instanceof EsploraResponseError) {
        lastNetworkError = message
        logger?.warn(`Network error at block ${attestation.height}: ${message}`)
      } else {
        lastCryptoError = message
        logger?.warn(`Crypto verification failed at block ${attestation.height}: ${message}`)
      }
    }
  }

  if (lastCryptoError !== undefined) {
    return { status: 'invalid', reason: `Cryptographic verification failed: ${lastCryptoError}` }
  }

  return {
    status: 'network_error',
    reason: `Could not reach Bitcoin blockchain: ${lastNetworkError ?? 'unknown error'}`,
  }
}
