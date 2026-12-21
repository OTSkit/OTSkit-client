/**
 * Shared upgrade logic, expressed over Uint8Array so it runs in both Node and the browser.
 * Queries, once, the calendars named by the pending attestations of a proof without Bitcoin
 * (those the client's allowlist admits), merges the returned Timestamps, and returns the proof to
 * keep with what the round found. A calendar that answers 404 has nothing yet: that is not a
 * failure. Throws UpgradeError if nothing changed and a calendar failed (an answer a browser kept
 * from the page is listed in `failures` but does not make the round throw), or if none can be asked.
 * No Buffer here, so the browser bundle stays free of node: built-ins.
 */
import { DetachedTimestampFile, type Timestamp } from '@otskit/core'
import { ResilientNetworkLayer } from '../network/resilience.js'
import { CalendarClient, type UrlWhitelist } from '../network/calendar.js'
import { ValidationError, UpgradeError, CommitmentNotFoundError, interruption } from '../errors.js'
import { Logger, UpgradeFailure, UpgradeResult } from '../types.js'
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

const isUnreadable = (error: Error): boolean =>
  (error as { code?: unknown }).code === 'OTS_CLIENT_ANSWER_UNREADABLE'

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

/**
 * `allowed` decides which calendars a proof may send the client to. Which addresses those may
 * be at is decided by the transport of the network layer; a refusal is that calendar's failure.
 */
export async function upgradeProofBytes(
  incompleteProof: Uint8Array,
  allowed: UrlWhitelist,
  networkLayer: ResilientNetworkLayer,
  logger?: Logger,
  signal?: AbortSignal
): Promise<UpgradeResult> {
  const proof = copyBytes(incompleteProof, 'Proof')
  // A cancelled call says so whatever the proof is, complete or unreadable.
  if (signal?.aborted) throw interruption(signal)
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
    return { proof, complete: true, changed: false, failures: [] }
  }

  const before = detached.serializeToBytes()

  // One round over what the proof names on entry: the list is taken before the first request,
  // so a pending attestation that arrives in a response waits for the next call.
  const failures: UpgradeFailure[] = []
  let asked = 0
  for (const { node, uri } of pendingAttestations(detached.timestamp)) {
    if (!allowed.contains(uri)) {
      logger?.warn(`Ignoring attestation from non-whitelisted calendar ${uri}`)
      continue
    }
    asked++
    let upgraded: Timestamp
    try {
      upgraded = await new CalendarClient(uri, networkLayer, logger).getTimestamp(
        node.getDigest(),
        signal
      )
    } catch (err) {
      // The caller stopped the round: no calendar is asked after that, and nothing is returned.
      if (signal?.aborted) throw interruption(signal)
      if (err instanceof CommitmentNotFoundError) {
        logger?.debug(`Calendar ${uri} has not confirmed yet`)
        continue
      }
      const error = err instanceof Error ? err : new Error(String(err))
      logger?.warn(`Failed to query ${uri}: ${error.message}`)
      failures.push({ calendar: uri, error })
      continue
    }
    node.merge(upgraded)
  }

  if (asked === 0) {
    throw new UpgradeError(
      'The proof has no Bitcoin attestation and names no calendar that can be asked',
      [],
      { code: 'OTS_CLIENT_NO_CALENDAR_TO_ASK' }
    )
  }

  const after = detached.serializeToBytes()
  const changed = !bytesEqual(before, after)
  // A calendar that could not be heard may be the one that knows: without anything new, the
  // round says nothing about the proof. An answer the browser kept from the page is listed but
  // does not reject: it is how a public calendar says "not yet" to a page.
  if (!changed && failures.some((failure) => !isUnreadable(failure.error))) {
    throw new UpgradeError(
      `${failures.length} calendar(s) failed and none gave anything new`,
      failures
    )
  }
  return {
    proof: changed ? after : proof,
    complete: detached.timestamp.hasBitcoinAttestation(),
    changed,
    failures,
  }
}
