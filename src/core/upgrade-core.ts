/**
 * Shared upgrade logic, expressed over Uint8Array so it runs in both Node and the browser.
 * Queries, once, the calendars named by the pending attestations of a proof without Bitcoin
 * (validated against the allowlist), merges the returned Timestamps, and returns the updated
 * proof bytes. Throws UpgradeError if nothing changed and the proof was not already complete.
 * No Buffer here, so the browser bundle stays free of node: built-ins.
 */
import { DetachedTimestampFile, type Timestamp } from '@otskit/core'
import { ResilientNetworkLayer } from '../network/resilience.js'
import { CalendarClient, DEFAULT_CALENDAR_WHITELIST } from '../network/calendar.js'
import { ValidationError, UpgradeError, CommitmentNotFoundError } from '../errors.js'
import { Logger } from '../types.js'
import { copyBytes } from './shared.js'

/** Byte comparison for public data where timing does not matter. Accumulates instead of
 * short-circuiting so a single length check is the only branch. */
function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    // Both indices are in range: the loop is bounded by a.length and the lengths match.
    diff |= a[i]! ^ b[i]!
  }
  return diff === 0
}

/**
 * Every pending attestation of the tree with the node that holds it, at any depth and whatever
 * else the nodes above attest: each one is a calendar that may know the way to Bitcoin.
 */
function pendingAttestations(node: Timestamp): Array<{ node: Timestamp; uri: string }> {
  const here = node.attestations.flatMap((att) =>
    att.kind === 'pending' ? [{ node, uri: att.uri }] : []
  )
  return here.concat(node.branches.flatMap((branch) => pendingAttestations(branch.stamp)))
}

export async function upgradeProofBytes(
  incompleteProof: Uint8Array,
  networkLayer: ResilientNetworkLayer,
  logger?: Logger,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const proof = copyBytes(incompleteProof, 'Proof')
  let detached: DetachedTimestampFile
  try {
    detached = DetachedTimestampFile.deserialize(proof)
  } catch (error) {
    throw new ValidationError('Invalid .ots proof format', {
      cause: error,
      code: 'OTS_CLIENT_INVALID_PROOF',
    })
  }

  // Complete means Bitcoin: the only chain `verify` can check. Any other attestation leaves the
  // pending ones worth asking.
  if (detached.timestamp.hasBitcoinAttestation()) {
    logger?.info('Proof already complete; nothing to upgrade')
    return proof
  }

  const before = detached.serializeToBytes()

  // One round over what the proof names on entry: the list is taken before the first request,
  // so a pending attestation that arrives in a response waits for the next call.
  for (const { node, uri } of pendingAttestations(detached.timestamp)) {
    if (!DEFAULT_CALENDAR_WHITELIST.contains(uri)) {
      logger?.warn(`Ignoring attestation from non-whitelisted calendar ${uri}`)
      continue
    }
    try {
      const upgraded = await new CalendarClient(uri, networkLayer, logger).getTimestamp(
        node.getDigest(),
        signal
      )
      node.merge(upgraded)
    } catch (err) {
      if (err instanceof CommitmentNotFoundError) {
        logger?.debug(`Calendar ${uri} has not confirmed yet`)
        continue
      }
      /* v8 ignore next */
      logger?.warn(`Failed to query ${uri}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const after = detached.serializeToBytes()
  if (bytesEqual(before, after)) {
    throw new UpgradeError('No calendar has confirmed the timestamp yet (Bitcoin not yet mined)')
  }
  return after
}
