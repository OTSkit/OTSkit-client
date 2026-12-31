/**
 * MSW handlers — canonical OTS protocol (calendars) + Esplora, with fixtures built
 * in memory using the canonical core. Disk .ots files are NOT read (they are not canonical).
 */
import { createHash } from 'node:crypto'
import { http, HttpResponse } from 'msw'
import {
  Timestamp,
  DetachedTimestampFile,
  OpAppend,
  OpReverse,
  OpSHA256,
  makePending,
  makeBitcoin,
} from '@otskit/core'
import { bytesToHex, hexToBytes } from '../../src/utils/hex.js'

const CALENDAR_URLS = [
  'https://alice.btc.calendar.opentimestamps.org',
  'https://bob.btc.calendar.opentimestamps.org',
  'https://finney.calendar.eternitywall.com',
  'https://btc.calendar.catallaxy.com',
]

/**
 * The public aggregators and the calendar each one names in the pending attestation it answers
 * with (what the real servers did on 2026-12-21): a pool never names itself.
 */
export const CALENDAR_BEHIND: Readonly<Record<string, string>> = {
  'https://a.pool.opentimestamps.org': 'https://alice.btc.calendar.opentimestamps.org',
  'https://b.pool.opentimestamps.org': 'https://bob.btc.calendar.opentimestamps.org',
  'https://a.pool.eternitywall.com': 'https://finney.calendar.eternitywall.com',
  'https://ots.btc.catallaxy.com': 'https://btc.calendar.catallaxy.com',
}

/** PENDING calendar response (not yet confirmed) committed to `commitment`. */
export function pendingResponseFor(commitment: Uint8Array, uri: string): Uint8Array {
  const ts = new Timestamp(commitment)
  ts.addAttestation(makePending(uri))
  return ts.serializeToBytes()
}

/** COMPLETE (Bitcoin) calendar response committed to `commitment`. */
export function bitcoinResponseFor(commitment: Uint8Array, height: number): Uint8Array {
  const ts = new Timestamp(commitment)
  const leaf = ts.add(new OpSHA256())
  leaf.addAttestation(makeBitcoin(height))
  return ts.serializeToBytes()
}

/**
 * A calendar response under 10 kB that core reads on its own at about three quarters of what
 * it lets one read cost: 22 chains of 248 reversals of a 4 kB message, each ending in Bitcoin
 * at height `seed`. Two of them with different seeds do not fit in one proof.
 */
export function heavyResponseFor(commitment: Uint8Array, seed: number): Uint8Array {
  const answer = new Timestamp(commitment)
  const wide = answer.add(new OpAppend(new Uint8Array(4000).fill(seed)))
  for (let chain = 0; chain < 22; chain++) {
    let tip = wide.add(new OpAppend(Uint8Array.of(chain)))
    for (let i = 0; i < 248; i++) tip = tip.add(new OpReverse())
    tip.addAttestation(makeBitcoin(seed))
  }
  return answer.serializeToBytes()
}

/** A proof under 20 kB that takes more to read than core lets one read cost. */
export const COSTLY_OTS: Uint8Array = (() => {
  const digest = new Uint8Array(32).fill(0xaa)
  // Put together by hand, branch by branch: core does not write what it would not read.
  const light = DetachedTimestampFile.fromHash(new OpSHA256(), digest)
  light.timestamp.addAttestation(makeBitcoin(1))
  const whole = light.serializeToBytes()
  const header = whole.subarray(0, whole.length - light.timestamp.serializeToBytes().length)
  return Uint8Array.from([
    ...header,
    0xff,
    ...heavyResponseFor(digest, 1),
    ...heavyResponseFor(digest, 2),
  ])
})()

const arrayBufferOf = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer

const otsResponse = (bytes: Uint8Array) =>
  HttpResponse.arrayBuffer(arrayBufferOf(bytes), {
    status: 200,
    headers: { 'Content-Type': 'application/octet-stream' },
  })

// --- INCOMPLETE fixture: digest 0xaa×32, SHA256 leaf with two pendings (alice + bob) ---
const FILE_DIGEST = new Uint8Array(32).fill(0xaa)
const incomplete = DetachedTimestampFile.fromHash(new OpSHA256(), FILE_DIGEST)
const incompleteLeaf = incomplete.timestamp.add(new OpSHA256())
incompleteLeaf.addAttestation(makePending('https://alice.btc.calendar.opentimestamps.org'))
incompleteLeaf.addAttestation(makePending('https://bob.btc.calendar.opentimestamps.org'))
export const FAKE_INCOMPLETE_OTS: Uint8Array = incomplete.serializeToBytes()
/** Commitment of the pending sub-stamp (what `upgrade` sends as /timestamp/{hex}). */
export const INCOMPLETE_COMMITMENT: Uint8Array = incompleteLeaf.getDigest()

// --- COMPLETE fixture (for verify): SHA256 leaf with Bitcoin at height 123456 ---
const BITCOIN_HEIGHT = 123456
const BLOCK_TIME = 1609459200
const complete = DetachedTimestampFile.fromHash(new OpSHA256(), FILE_DIGEST)
const completeLeaf = complete.timestamp.add(new OpSHA256())
completeLeaf.addAttestation(makeBitcoin(BITCOIN_HEIGHT))
export const FAKE_COMPLETE_OTS: Uint8Array = complete.serializeToBytes()

// Raw block header for the complete fixture.
// Merkle root at bytes 36..68 = leaf digest as-is: real block headers store the merkle
// root in the same internal byte order as the OTS tree digest.
// sha256d(header) reversed = block hash (self-authenticating, mirrors real Bitcoin).
const sha256d = (data: Uint8Array): Uint8Array => {
  const first = createHash('sha256').update(data).digest()
  return new Uint8Array(createHash('sha256').update(first).digest())
}
export const COMPLETE_RAW_HEADER: Uint8Array = (() => {
  const h = new Uint8Array(80)
  h.set(Uint8Array.from(completeLeaf.getDigest()), 36)
  h[68] = BLOCK_TIME & 0xff
  h[69] = (BLOCK_TIME >> 8) & 0xff
  h[70] = (BLOCK_TIME >> 16) & 0xff
  h[71] = (BLOCK_TIME >> 24) & 0xff
  return h
})()
export const COMPLETE_BLOCK_HASH: string = Buffer.from(sha256d(COMPLETE_RAW_HEADER))
  .reverse()
  .toString('hex')

export { BITCOIN_HEIGHT, BLOCK_TIME }

export const handlers = [
  // Real OTS protocol: submit. Returns a pending Timestamp committed to the sent digest.
  ...CALENDAR_URLS.map((url) =>
    http.post(`${url}/digest`, async ({ request }) => {
      const digest = new Uint8Array(await request.arrayBuffer())
      return otsResponse(pendingResponseFor(digest, url))
    })
  ),
  // An aggregator takes the digest and answers for the calendar behind it.
  ...Object.entries(CALENDAR_BEHIND).map(([pool, calendar]) =>
    http.post(`${pool}/digest`, async ({ request }) => {
      const digest = new Uint8Array(await request.arrayBuffer())
      return otsResponse(pendingResponseFor(digest, calendar))
    })
  ),
  // Real OTS protocol: upgrade. Default is pending (not yet confirmed).
  ...CALENDAR_URLS.map((url) =>
    http.get(`${url}/timestamp/:hex`, ({ params }) => {
      const commitment = hexToBytes(String(params.hex))
      return otsResponse(pendingResponseFor(commitment, url))
    })
  ),
  // Esplora — block-height (text), raw header as a hex string (matches the real API,
  // which serves this endpoint as text/plain hex, not binary), self-authenticating.
  // The second explorer (mempool.space) is only asked for the hash, and reports the same block.
  ...['https://blockstream.info/api', 'https://mempool.space/api'].map((explorer) =>
    http.get(`${explorer}/block-height/:height`, ({ params }) => {
      if (String(params.height) === String(BITCOIN_HEIGHT))
        return HttpResponse.text(COMPLETE_BLOCK_HASH)
      return new HttpResponse(null, { status: 404 })
    })
  ),
  http.get('https://blockstream.info/api/block/:hash/header', ({ params }) => {
    if (String(params.hash) === COMPLETE_BLOCK_HASH) {
      return HttpResponse.text(bytesToHex(COMPLETE_RAW_HEADER))
    }
    return new HttpResponse(null, { status: 404 })
  }),
]
