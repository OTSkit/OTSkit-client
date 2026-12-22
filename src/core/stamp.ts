/**
 * Browser-safe stamp path: builds the tree (digest -> append(nonce) -> SHA256 -> merkle root),
 * submits it to calendars, and merges the responses. Requires the answers to name >= M calendars
 * that `upgrade` may ask later. Returns the canonical `.ots` as a Uint8Array. Which addresses may be contacted is decided by the transport
 * of the network layer, on the way to each connection.
 */
import {
  DetachedTimestampFile,
  OpSHA256,
  OpAppend,
  makeMerkleTree,
  type Timestamp,
} from '@otskit/core'
import { ResilientNetworkLayer } from '../network/resilience.js'
import { CalendarClient, calendarNamed, type UrlWhitelist } from '../network/calendar.js'
import { ValidationError, StampError, NetworkError, interruption } from '../errors.js'
import { Logger } from '../types.js'
import { validateHash, secureNonce, readProof } from './shared.js'

export async function orchestrateStamp(
  hash: Uint8Array | string,
  calendarList: readonly string[],
  /** What `upgrade` may ask: a calendar outside it completes nothing for this client. */
  allowed: UrlWhitelist,
  networkLayer: ResilientNetworkLayer,
  logger?: Logger,
  signal?: AbortSignal,
  minimumSuccessfulSubmissions = 2
): Promise<Uint8Array> {
  // Before the first await: a bad hash costs no request, and the caller cannot change the
  // bytes afterwards.
  const digest = validateHash(hash)
  // Own copy, also before the first await: whatever the caller does to their array later.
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
  // nothing else: no request.
  if (signal?.aborted) throw interruption(signal)

  // The digest says what is being stamped: it is the caller's to record, never a log line's.
  logger?.info('Starting stamp')

  const nonce = secureNonce(16)
  /** The proof of the digest with these calendar answers under it, built from nothing. */
  const proofWith = (answers: readonly Timestamp[]) => {
    const detached = DetachedTimestampFile.fromHash(new OpSHA256(), digest)
    const merkleRoot = detached.timestamp.add(new OpAppend(nonce)).add(new OpSHA256())
    const merkleTip = makeMerkleTree([merkleRoot])
    for (const answer of answers) merkleTip.merge(answer)
    return { detached, merkleTip }
  }
  // The answers taken so far, and the proof they make: written, and read back.
  const taken: Timestamp[] = []
  let proof: Uint8Array | undefined

  const commitment = proofWith([]).merkleTip.getDigest()
  const results = await Promise.allSettled(
    calendars.map((url) => new CalendarClient(url, networkLayer, logger).submit(commitment, signal))
  )

  // The caller gave up: no proof, even if enough calendars had answered by then. They did
  // receive the digest; nothing can take that back.
  if (signal?.aborted) throw interruption(signal)

  const successful: Array<{ calendar: string }> = []
  // The calendars the answers name: where each one says the proof can be completed later.
  const named = new Set<string>()
  // The answers that name at least one, and the names `upgrade` would not follow.
  let voters = 0
  const unasked = new Set<string>()
  const failed: Array<{ calendar: string; error: Error }> = []
  results.forEach((r, i) => {
    const calendar = calendars[i]!
    if (r.status === 'rejected') {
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
        // Tried first on a proof of its own with the answers already taken, written and read
        // back: an answer can fit alone and still make the whole too deep, too large or too
        // costly to read, and a proof that cannot be read again is no proof.
        // ponytail: rebuilds the proof per answer, quadratic in calendars; they are a handful.
        const bytes = proofWith([...taken, r.value]).detached.serializeToBytes()
        readProof(bytes)
        proof = bytes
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
    taken.push(r.value)
    successful.push({ calendar })
    // Only a calendar `upgrade` may ask counts, by the same rule and on the name as written: the
    // rest is kept in the proof for whoever may ask it, and said.
    const askable = pending.filter((uri) => allowed.contains(uri))
    for (const uri of pending) {
      if (askable.includes(uri)) continue
      unasked.add(uri)
      logger?.warn(
        `${calendar} names ${JSON.stringify(uri)}, which upgrade will not ask: it is outside the list of this client`
      )
    }
    // An answer already attested by Bitcoin and naming no such calendar stands for its destination.
    const bitcoin = attestations.some((a) => a.kind === 'bitcoin')
    const votes = askable.length > 0 ? askable : bitcoin ? [calendar] : []
    if (votes.length > 0) voters++
    // Counted by where each name leads: another spelling of a URL is not another calendar.
    for (const uri of votes) named.add(calendarNamed(uri))
    logger?.info(`Submitted to ${calendar}`)
  })

  // An answer is one vote at most, and so is a calendar: the same destination twice, or an
  // aggregator next to the calendar behind it, leave the proof depending on a single calendar.
  // ponytail: min() overcounts only when aliases and multi-calendar aggregators are mixed; a
  // bipartite matching would be exact.
  const counted = Math.min(voters, named.size)
  if (counted < minimumSuccessfulSubmissions) {
    throw new StampError(
      unasked.size > 0
        ? `Insufficient calendars that upgrade may ask (${counted}/${minimumSuccessfulSubmissions} required): the answers name ${[...unasked].map((uri) => JSON.stringify(uri)).join(', ')}, outside the list of this client`
        : counted < voters
          ? `Insufficient distinct calendars (${counted}/${minimumSuccessfulSubmissions} required): ${voters} answers name ${named.size} calendar${named.size === 1 ? '' : 's'}`
          : `Insufficient successful submissions (${counted}/${minimumSuccessfulSubmissions} required)`,
      successful,
      failed,
      // What did arrive is a proof of this moment: stamping again later gives a later one.
      proof ? { partialProof: proof } : undefined
    )
  }

  return proof!
}
