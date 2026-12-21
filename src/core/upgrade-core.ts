/**
 * Shared upgrade logic, expressed over Uint8Array so it runs in both Node and the browser.
 * Queries, once and at the same time, the calendars named by the pending attestations of a proof without Bitcoin
 * (those the client's allowlist admits), merges the returned Timestamps, and returns the proof to
 * keep with what the round found. A calendar that answers 404 has nothing yet: that is not a
 * failure. Throws UpgradeError if nothing changed and a calendar failed (an answer a browser kept
 * from the page is listed in `failures` but does not make the round throw), or if none can be asked.
 * No Buffer here, so the browser bundle stays free of node: built-ins.
 */
import { DetachedTimestampFile, type Timestamp } from '@otskit/core'
import { ResilientNetworkLayer } from '../network/resilience.js'
import { CalendarClient, type UrlWhitelist } from '../network/calendar.js'
import {
  ValidationError,
  UpgradeError,
  CommitmentNotFoundError,
  interruption,
  type ClientErrorCode,
} from '../errors.js'
import { Logger, UpgradeFailure, UpgradeResult } from '../types.js'
import { copyBytes, oversize } from './shared.js'
import { bytesToHex } from '../utils/hex.js'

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
 * How many calendars one call asks. A proof made by `stamp` names four; the limit is what keeps
 * a proof from elsewhere from sending the client to the public calendars thousands of times.
 * ponytail: the first 16 in the order of the proof, every call; a proof with more never has
 * the rest asked. Rotate if such proofs turn out to exist.
 */
const MAX_QUESTIONS = 16

/** Failures that say why a calendar was not heard, not that it failed: they reject nothing. */
const QUIET: ReadonlySet<unknown> = new Set([
  'OTS_CLIENT_ANSWER_UNREADABLE',
  'OTS_CLIENT_CALENDAR_NOT_ALLOWED',
  'OTS_CLIENT_TOO_MANY_CALENDARS',
])
const isQuiet = (error: Error): boolean => QUIET.has((error as { code?: unknown }).code)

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
  const tooLarge = oversize(incompleteProof)
  if (tooLarge !== undefined) {
    throw new ValidationError(tooLarge, { code: 'OTS_CLIENT_PROOF_TOO_LARGE' })
  }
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
  // One question per calendar and commitment, however many nodes of the proof ask it.
  const questions = new Map<string, { uri: string; nodes: Timestamp[] }>()
  // A calendar that is not asked is said once, however many times the proof names it.
  const notAsked = new Set<string>()
  const skip = (uri: string, code: ClientErrorCode, why: string): void => {
    if (notAsked.has(uri)) return
    notAsked.add(uri)
    logger?.warn(`Not asking ${uri}: ${why}`)
    failures.push({ calendar: uri, error: new ValidationError(why, { code }) })
  }
  for (const { node, uri } of pendingAttestations(detached.timestamp)) {
    if (!allowed.contains(uri)) {
      skip(
        uri,
        'OTS_CLIENT_CALENDAR_NOT_ALLOWED',
        'the calendar is not in the list this client may ask'
      )
      continue
    }
    // The calendar as it is asked: a slash at the end of its URL does not make it another one.
    const key = `${uri.replace(/\/+$/, '')} ${bytesToHex(node.getDigest())}`
    const question = questions.get(key)
    if (question) question.nodes.push(node)
    else if (questions.size < MAX_QUESTIONS) questions.set(key, { uri, nodes: [node] })
    else {
      skip(
        uri,
        'OTS_CLIENT_TOO_MANY_CALENDARS',
        `the proof names more than ${MAX_QUESTIONS} calendars to ask; this one was left out`
      )
    }
  }
  const asked = questions.size
  // All at once: a calendar that is slow costs the call its own time limit, not one per calendar.
  const answers = await Promise.all(
    [...questions.values()].map(async ({ uri, nodes }) => {
      try {
        // Every node of a question holds the same commitment.
        const commitment = nodes[0]!.getDigest()
        const upgraded = await new CalendarClient(uri, networkLayer, logger).getTimestamp(
          commitment,
          signal
        )
        return { ok: true as const, uri, nodes, upgraded }
      } catch (failure: unknown) {
        return { ok: false as const, uri, failure }
      }
    })
  )
  // The caller stopped the round: nothing is returned, whatever had arrived.
  if (signal?.aborted) throw interruption(signal)
  // Merged in the order of the proof, not of arrival.
  for (const answer of answers) {
    const { uri } = answer
    if (answer.ok) {
      for (const node of answer.nodes) node.merge(answer.upgraded)
    } else if (answer.failure instanceof CommitmentNotFoundError) {
      logger?.debug(`Calendar ${uri} has not confirmed yet`)
    } else {
      const { failure } = answer
      const error = failure instanceof Error ? failure : new Error(String(failure))
      logger?.warn(`Failed to query ${uri}: ${error.message}`)
      failures.push({ calendar: uri, error })
    }
  }

  if (asked === 0) {
    throw new UpgradeError(
      'The proof has no Bitcoin attestation and names no calendar that can be asked',
      failures,
      { code: 'OTS_CLIENT_NO_CALENDAR_TO_ASK' }
    )
  }

  const after = detached.serializeToBytes()
  const changed = !bytesEqual(before, after)
  // A calendar that could not be heard may be the one that knows: without anything new, the
  // round says nothing about the proof. An answer the browser kept from the page is listed but
  // does not reject: it is how a public calendar says "not yet" to a page.
  if (!changed && failures.some((failure) => !isQuiet(failure.error))) {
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
