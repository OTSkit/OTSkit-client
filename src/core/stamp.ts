/**
 * Browser-safe stamp path: builds the tree (digest -> append(nonce) -> SHA256 -> merkle root),
 * submits it to calendars, and merges the responses. Requires >= M successes. Returns the
 * canonical `.ots` as a Uint8Array. The calendar-URL validator is injected so this module never
 * imports node:dns/net: the Node client passes a DNS-aware guard, the browser a structural one.
 */
import {
  DetachedTimestampFile,
  OpSHA256,
  OpAppend,
  makeMerkleTree,
  type Timestamp,
} from '@otskit/core'
import { ResilientNetworkLayer } from '../network/resilience.js'
import { CalendarClient } from '../network/calendar.js'
import { ValidationError, StampError, NetworkError, interruption } from '../errors.js'
import { Logger } from '../types.js'
import { validateHash, secureNonce } from './shared.js'
import { bytesToHex } from '../utils/hex.js'

/** Validates a calendar URL, throwing if it must not be contacted. */
export type CalendarUrlValidator = (url: string) => Promise<void>

export async function orchestrateStamp(
  hash: Uint8Array | string,
  calendarList: readonly string[],
  networkLayer: ResilientNetworkLayer,
  validateCalendarUrl: CalendarUrlValidator,
  logger?: Logger,
  signal?: AbortSignal,
  minimumSuccessfulSubmissions = 2
): Promise<Uint8Array> {
  // Before the first await: a bad hash costs no DNS lookup, and the caller cannot change the
  // bytes while the calendars are being validated.
  const digest = validateHash(hash)
  // Own copy, also before the first await: the URL that passes validation is the URL contacted,
  // whatever the caller does to their array while DNS is being resolved.
  const calendars = [...calendarList]
  if (calendars.length === 0) {
    throw new ValidationError('at least one calendar is required to stamp')
  }
  if (!Number.isInteger(minimumSuccessfulSubmissions) || minimumSuccessfulSubmissions < 1) {
    throw new ValidationError('minimumSuccessfulSubmissions must be an integer >= 1')
  }
  if (minimumSuccessfulSubmissions > calendars.length) {
    throw new ValidationError(
      `minimumSuccessfulSubmissions (${minimumSuccessfulSubmissions}) cannot exceed the number of calendars (${calendars.length})`
    )
  }
  // A wrong call is reported as one even when it is also cancelled; a cancelled call does
  // nothing else: no DNS lookup, no request.
  if (signal?.aborted) throw interruption(signal)
  // A calendar that fails validation is never contacted, but it must not sink the others:
  // one unresolvable hostname used to abort the whole stamp even when the rest could have met
  // the threshold. Each rejection still fails closed for that single calendar.
  const validations = await Promise.allSettled(calendars.map((url) => validateCalendarUrl(url)))
  if (signal?.aborted) throw interruption(signal)
  const usable: string[] = []
  const unusable: Array<{ calendar: string; error: Error }> = []
  validations.forEach((v, i) => {
    const calendar = calendars[i]!
    if (v.status === 'fulfilled') {
      usable.push(calendar)
      return
    }
    const error = v.reason instanceof Error ? v.reason : new Error(String(v.reason))
    unusable.push({ calendar, error })
    logger?.warn(`Skipping calendar ${calendar}: ${error.message}`)
  })
  if (usable.length < minimumSuccessfulSubmissions) {
    throw new StampError(
      `Insufficient usable calendars (${usable.length}/${minimumSuccessfulSubmissions} required)`,
      [],
      unusable
    )
  }

  logger?.info(`Starting stamp for ${bytesToHex(digest)}`)

  const nonce = secureNonce(16)
  /** The proof of the digest with these calendar answers under it, built from nothing. */
  const proofWith = (answers: readonly Timestamp[]) => {
    const detached = DetachedTimestampFile.fromHash(new OpSHA256(), digest)
    const merkleRoot = detached.timestamp.add(new OpAppend(nonce)).add(new OpSHA256())
    const merkleTip = makeMerkleTree([merkleRoot])
    for (const answer of answers) merkleTip.merge(answer)
    return { detached, merkleTip }
  }
  const { detached, merkleTip } = proofWith([])

  const results = await Promise.allSettled(
    usable.map((url) =>
      new CalendarClient(url, networkLayer, logger).submit(merkleTip.getDigest(), signal)
    )
  )

  // The caller gave up: no proof, even if enough calendars had answered by then. They did
  // receive the digest; nothing can take that back.
  if (signal?.aborted) throw interruption(signal)

  const successful: Array<{ calendar: string }> = []
  // The calendars the answers name: where each one says the proof can be completed later.
  const named = new Set<string>()
  const failed: Array<{ calendar: string; error: Error }> = [...unusable]
  results.forEach((r, i) => {
    const calendar = usable[i]!
    if (r.status === 'rejected') {
      /* v8 ignore next */
      const error = r.reason instanceof Error ? r.reason : new Error(String(r.reason))
      failed.push({ calendar, error })
      logger?.warn(`Failed to submit to ${calendar}: ${error.message}`)
      return
    }
    // What the answer lets the holder of the proof do later: ask a calendar, or check a block.
    const attestations = r.value.allAttestations().map(({ attestation }) => attestation)
    const pending = attestations.flatMap((a) => (a.kind === 'pending' ? [a.uri] : []))
    let refused: NetworkError | undefined
    if (pending.length === 0 && !attestations.some((a) => a.kind === 'bitcoin')) {
      refused = new NetworkError(
        `calendar ${calendar} answered with a timestamp that holds no pending or Bitcoin attestation`,
        { code: 'OTS_CLIENT_INVALID_CALENDAR_RESPONSE' }
      )
    } else {
      try {
        // Tried on a proof of its own first, written and read back: a merge that fails halfway
        // would leave the answers of the other calendars in a tree that cannot be written, and
        // a proof that cannot be read again is no proof.
        DetachedTimestampFile.deserialize(proofWith([r.value]).detached.serializeToBytes())
      } catch (cause) {
        refused = new NetworkError(
          `calendar ${calendar} answered with a timestamp that does not fit in a proof`,
          { cause, code: 'OTS_CLIENT_INVALID_CALENDAR_RESPONSE' }
        )
      }
    }
    if (refused) {
      failed.push({ calendar, error: refused })
      logger?.warn(`Failed to submit to ${calendar}: ${refused.message}`)
      return
    }
    merkleTip.merge(r.value)
    successful.push({ calendar })
    // An answer already attested by Bitcoin and naming no calendar stands for its destination.
    for (const uri of pending.length > 0 ? pending : [calendar]) named.add(uri)
    logger?.info(`Submitted to ${calendar}`)
  })

  // An answer is one vote at most, and so is a calendar: the same destination twice, or an
  // aggregator next to the calendar behind it, leave the proof depending on a single calendar.
  // ponytail: min() overcounts only when aliases and multi-calendar aggregators are mixed; a
  // bipartite matching would be exact.
  const counted = Math.min(successful.length, named.size)
  if (counted < minimumSuccessfulSubmissions) {
    throw new StampError(
      counted < successful.length
        ? `Insufficient distinct calendars (${counted}/${minimumSuccessfulSubmissions} required): ${successful.length} answers name ${named.size} calendar${named.size === 1 ? '' : 's'}`
        : `Insufficient successful submissions (${counted}/${minimumSuccessfulSubmissions} required)`,
      successful,
      failed,
      // What did arrive is a proof of this moment: stamping again later gives a later one.
      successful.length > 0 ? { partialProof: detached.serializeToBytes() } : undefined
    )
  }

  return detached.serializeToBytes()
}
