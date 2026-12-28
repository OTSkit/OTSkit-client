/**
 * Shared upgrade logic, expressed over Uint8Array so it runs in both Node and the browser.
 * Queries, once and at the same time, the calendars named by the pending attestations of a proof without Bitcoin
 * (or of any proof, with `askPending`; those the client's allowlist admits), merges the returned Timestamps, and returns the proof to
 * keep with what the round found. A calendar that answers 404 has nothing yet: that is not a
 * failure. Throws UpgradeError if nothing changed and a calendar failed (an answer a browser kept
 * from the page is listed in `failures` but does not make the round throw), or if none can be asked.
 * No Buffer here, so the browser bundle stays free of node: built-ins.
 */
import { DetachedTimestampFile, type Timestamp } from '@otskit/core'
import { ResilientNetworkLayer } from '../network/resilience.js'
import { CalendarClient, calendarNamed, type UrlWhitelist } from '../network/calendar.js'
import {
  ValidationError,
  NetworkError,
  UpgradeError,
  CommitmentNotFoundError,
  interruption,
  type ClientErrorCode,
} from '../errors.js'
import { Logger, UpgradeFailure, UpgradeResult } from '../types.js'
import { copyBytes, oversize, readProof, tooCostly } from './shared.js'
import { MAX_QUESTIONS } from './options.js'
import { bytesToHex } from '../utils/hex.js'

/** Failures that say why a calendar was not heard, not that it failed: they reject nothing. */
const QUIET: ReadonlySet<unknown> = new Set([
  'OTS_CLIENT_ANSWER_UNREADABLE',
  'OTS_CLIENT_CALENDAR_NOT_ALLOWED',
  'OTS_CLIENT_TOO_MANY_CALENDARS',
])
/** The calendars not asked that one call lists one by one. */
const MAX_NOT_ASKED_LISTED = 16
const isQuiet = (error: Error): boolean => QUIET.has((error as { code?: unknown }).code)

/**
 * Every pending attestation of the tree with the node that holds it, at any depth and whatever
 * else the nodes above attest: each one is a calendar that may know the way to Bitcoin.
 */
function pendingAttestations(
  node: Timestamp
): Array<{ node: Timestamp; uri: string; key: string }> {
  const here = node.attestations.flatMap((att) =>
    // The calendar as it is asked: another spelling of its URL (a slash at the end, the host
    // in capitals, the default port) does not make it another one.
    att.kind === 'pending'
      ? [
          {
            node,
            uri: att.uri,
            key: `${calendarNamed(att.uri)} ${bytesToHex(node.getDigest())}`,
          },
        ]
      : []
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
  signal?: AbortSignal,
  askPending = false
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
    throw tooCostly(error)
      ? new ValidationError(error.message, { cause: error, code: 'OTS_CLIENT_PROOF_TOO_COSTLY' })
      : new ValidationError('Invalid .ots proof format', {
          cause: error,
          code: 'OTS_CLIENT_INVALID_PROOF',
        })
  }

  // Complete means Bitcoin: the only chain `verify` can check. Any other attestation leaves the
  // pending ones worth asking. It is taken at its word: only `verify` checks it, and a caller
  // whose Bitcoin attestation did not verify asks the pending ones with `askPending`.
  if (!askPending && detached.timestamp.hasBitcoinAttestation()) {
    logger?.info('Proof already complete; nothing to upgrade')
    return { proof, complete: true, changed: false, failures: [] }
  }

  const before = detached.serializeToBytes()

  // One round over what the proof names on entry: the list is taken before the first request,
  // so a pending attestation that arrives in a response waits for the next call.
  const failures: UpgradeFailure[] = []
  // One question per calendar and commitment, however many nodes of the proof ask it.
  const questions = new Map<string, { uri: string; commitment: Uint8Array }>()
  // A calendar that is not asked is said once, however many times the proof names it, and only
  // the first ones are listed: a proof can name tens of thousands. The rest are counted.
  const notAsked = new Set<string>()
  let outside = 0
  let lastListed: { uri: string; code: ClientErrorCode; why: string } | undefined
  const skip = (uri: string, code: ClientErrorCode, why: string): void => {
    if (notAsked.has(uri)) return
    notAsked.add(uri)
    if (notAsked.size > MAX_NOT_ASKED_LISTED) {
      if (code === 'OTS_CLIENT_CALENDAR_NOT_ALLOWED') outside++
      return
    }
    logger?.warn(
      code === 'OTS_CLIENT_CALENDAR_NOT_ALLOWED'
        ? `Not asking ${uri}: ${why}`
        : `Left out a question for ${uri}: the proof holds more than the ${MAX_QUESTIONS} questions of one call`
    )
    // The last one waits for the count of those that follow it.
    if (notAsked.size === MAX_NOT_ASKED_LISTED) lastListed = { uri, code, why }
    else failures.push({ calendar: uri, error: new ValidationError(why, { code }) })
  }
  for (const { node, uri, key } of pendingAttestations(detached.timestamp)) {
    if (!allowed.contains(uri)) {
      skip(
        uri,
        'OTS_CLIENT_CALENDAR_NOT_ALLOWED',
        'the calendar is not in the list this client may ask'
      )
      continue
    }
    if (questions.has(key)) continue
    if (questions.size < MAX_QUESTIONS) questions.set(key, { uri, commitment: node.getDigest() })
    else {
      skip(
        uri,
        'OTS_CLIENT_TOO_MANY_CALENDARS',
        `the proof holds more than the ${MAX_QUESTIONS} questions of one call; this calendar has one left out`
      )
    }
  }
  if (lastListed !== undefined) {
    const { uri, code, why } = lastListed
    const more = notAsked.size - MAX_NOT_ASKED_LISTED
    const rest =
      more === 1
        ? '; 1 more calendar the proof names was not asked and is not listed'
        : `; ${more} more calendars the proof names were not asked and are not listed`
    failures.push({
      calendar: uri,
      error: new ValidationError(more === 0 ? why : why + rest, { code }),
    })
    if (more > 0) {
      // One line for all of them, before the first request.
      logger?.warn(
        `Not listing ${more} more ${more === 1 ? 'calendar' : 'calendars'} the proof names: ` +
          `${outside} outside the list, ${more - outside} with a question left out`
      )
    }
  }
  const asked = questions.size
  // All at once: a calendar that is slow costs the call its own time limit, not one per calendar.
  const answers = await Promise.all(
    [...questions].map(async ([key, { uri, commitment }]) => {
      try {
        const upgraded = await new CalendarClient(uri, networkLayer, logger).getTimestamp(
          commitment,
          signal
        )
        return { ok: true as const, uri, key, upgraded }
      } catch (failure: unknown) {
        return { ok: false as const, uri, failure }
      }
    })
  )
  // The caller stopped the round: nothing is returned, whatever had arrived.
  if (signal?.aborted) throw interruption(signal)
  // Merged in the order of the proof, not of arrival. Each answer goes into a copy of the proof
  // as accepted so far, under every node that asks for it, and stays only if the whole can be
  // read again: one that fits its node can still make the proof too deep, too large or too
  // costly to read, and a proof that cannot be read back is no proof.
  let accepted = before
  for (const answer of answers) {
    const { uri } = answer
    if (answer.ok) {
      try {
        const candidate = DetachedTimestampFile.deserialize(accepted)
        for (const { node, key } of pendingAttestations(candidate.timestamp)) {
          if (key === answer.key) node.merge(answer.upgraded)
        }
        const bytes = candidate.serializeToBytes()
        readProof(bytes)
        accepted = bytes
        detached = candidate
      } catch (cause) {
        const error = new NetworkError(
          `calendar ${uri} answered with a timestamp that does not fit in the proof`,
          { cause, code: 'OTS_CLIENT_INVALID_CALENDAR_RESPONSE' }
        )
        logger?.warn(`Failed to query ${uri}: ${error.message}`)
        failures.push({ calendar: uri, error })
      }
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
      notAsked.size === 0
        ? 'The proof names no calendar to ask'
        : 'The proof names no calendar in the list this client may ask',
      failures,
      { code: 'OTS_CLIENT_NO_CALENDAR_TO_ASK' }
    )
  }

  const after = accepted
  // A merge only ever adds, and what it adds takes bytes: longer means changed.
  const changed = after.length !== before.length
  // A calendar that could not be heard may be the one that knows: without anything new, the
  // round says nothing about the proof. A GET a page got no readable answer to is listed but
  // does not reject: it is how a public calendar says "not yet" to a page.
  // Counted in questions, the unit of the round: a calendar asked about two commitments that
  // fails both is two. An answer that did not fit brought something, so "nothing new" is not said.
  const failed = changed ? 0 : failures.filter((failure) => !isQuiet(failure.error)).length
  if (failed > 0) {
    throw new UpgradeError(
      `${failed} calendar ${failed === 1 ? 'query' : 'queries'} failed and the proof is unchanged`,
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
