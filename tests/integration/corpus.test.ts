/**
 * The twenty example files of the OpenTimestamps projects, through the public client.
 *
 * Nothing leaves the machine: an explorer on loopback serves the real block headers of
 * `tests/fixtures/ots/headers.json`, and the client reaches it over its real Node transport.
 * What each file must give is written by hand from facts this library did not produce (see the
 * README of the fixtures): the hash of the file, its heights and its block times.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { OpenTimestampsClient } from '../../src/client.js'
import {
  DetachedTimestampFile,
  EsploraClient,
  verifyTimestampAttestation,
} from '../../src/index.js'
import { listen, server as msw } from '../mocks/server.js'

const FIXTURES = new URL('../fixtures/ots/', import.meta.url)
const HEADERS = JSON.parse(readFileSync(new URL('headers.json', FIXTURES), 'utf8')) as Record<
  string,
  { hash: string; header: string }
>

/** The two requests that check a block: the hash of its height, then its header. */
const asked = (height: number) => [
  `GET /block-height/${height}`,
  `GET /block/${HEADERS[height]?.hash}/header`,
]
/** A proof whose Bitcoin attestation matches the block at that height. */
const verified = (blockHeight: number, blockTime: number): [object, string[]] => [
  { status: 'verified', blockHeight, blockHash: HEADERS[blockHeight]?.hash, blockTime },
  asked(blockHeight),
]
/** A proof that is not verified, the code that says why, and the requests it costs. */
const not = (status: string, code: string, requests: string[] = []): [object, string[]] => [
  { status, code },
  requests,
]

/** File, its SHA-256, what `verify` gives, and what the explorer is asked. */
const CASES: Array<[file: string, sha256: string, ...expected: [object, string[]]]> = [
  // A Bitcoin attestation that matches its block: the hash of the height, then its header.
  [
    'opentimestamps-client/hello-world.txt.ots',
    'be61ecb940db2e4a6f89fbed59c8d4f7f74fa756cbc1fad1ad7aabcb2bf59c30',
    ...verified(358391, 1432827678),
  ],
  [
    'opentimestamps-client/empty.ots',
    '3bc98a0c89639e3e0b717701877a849bb8b38147402dfb19643cb3bd39894535',
    ...verified(129405, 1307549734),
  ],
  [
    'opentimestamps-client/gdp2q25-2nd.pdf.ots',
    '0a63adf8a7b47b68d42aec05f365f78a631e64f734b8af5bc594188ee2d751e9',
    ...verified(912095, 1756386670),
  ],
  [
    'javascript-opentimestamps/osdsp.txt.ots',
    '080ccfea9748ea0c7ee1abe0a11d6ce7745bed5b2d881fe1f24b59ba6373ecdd',
    ...verified(523364, 1526719849),
  ],
  // Bitcoin beside an Ethereum attestation, whose path goes through Keccak-256.
  [
    'opentimestamps-client/different-blockchains.txt.ots',
    'f5c9b3c73ee7858e8349d3c1f9c4c78fa13596d7cbc42dd577bd1bb0699891b2',
    ...verified(455605, 1488561937),
  ],
  // The attested message is not the merkle root of block 358391.
  [
    'opentimestamps-client/bad-stamp.txt.ots',
    'ffea851e316c968e5142df3ea8aa668621d2fec30153e0bd0ef912782e2af7cc',
    ...not('invalid', 'OTS_CLIENT_ATTESTATION_MISMATCH', asked(358391)),
  ],
  // Not readable as an .ots file.
  [
    'opentimestamps-client/invalid/bad-major-version.ots',
    '7e8c585cc6669f216cff6ee2a322cd2e8856d5d878f72aa2b89803188e37a747',
    ...not('invalid', 'OTS_CLIENT_INVALID_PROOF'),
  ],
  [
    'opentimestamps-client/invalid/exceeds-max-msg-length.ots',
    '0adc53bb9768ae961bd40861298af030e059f1915163abbe9177eac389a61905',
    ...not('invalid', 'OTS_CLIENT_INVALID_PROOF'),
  ],
  [
    'opentimestamps-client/invalid/invalid-file-digest-type.ots',
    '68aa269dc4ff27a9b76891d9a4423408f10d0413c2c429f9237ce9bfa2ca690b',
    ...not('invalid', 'OTS_CLIENT_INVALID_PROOF'),
  ],
  // The file was hashed with SHA-1 or RIPEMD-160: the attestation is not checked.
  [
    'opentimestamps-client/bitcoin.pdf.ots',
    '3d3ec15890e6ee66cfe6a84d4bb2805fa66e59a569b4fad86d4b8c2a71859620',
    ...not('indeterminate', 'OTS_CLIENT_WEAK_HASH'),
  ],
  [
    'opentimestamps-client/sha1/a-or-b.ots',
    '0ac37bbc1b8545636597183c7ec2c9f37ff44bf3363d0aa845bc02cfa6e0b5eb',
    ...not('indeterminate', 'OTS_CLIENT_WEAK_HASH'),
  ],
  [
    'javascript-opentimestamps/ripemd160/README.md.ots',
    'cf8a9f27e6c40b55f14f80c3c6169401a7790c2f8a16e4c21a83c25a01803125',
    ...not('indeterminate', 'OTS_CLIENT_WEAK_HASH'),
  ],
  // Neither a Bitcoin attestation nor a calendar to ask.
  [
    'opentimestamps-client/unknown-notary.txt.ots',
    '8e9b2d5941745ce822e01c8aedf3725671960d0932699107d4531db7df3c841e',
    ...not('indeterminate', 'OTS_CLIENT_NO_BITCOIN_ATTESTATION'),
  ],
  // A calendar has still to confirm.
  [
    'opentimestamps-client/incomplete.txt.ots',
    '95673f2878cbcfdddded530bd2ad5f3fb04e13d2e659760d7c1386346fdd036c',
    ...not('pending', 'OTS_CLIENT_NOT_CONFIRMED_YET'),
  ],
  [
    'opentimestamps-client/two-calendars.txt.ots',
    '1f0fe002dc50f6bc96bcab1fffa9d22f8fa71ac1f99b91bd5ece04d06d8b4d64',
    ...not('pending', 'OTS_CLIENT_NOT_CONFIRMED_YET'),
  ],
  [
    'opentimestamps-client/known-and-unknown-notary.txt.ots',
    'f49b05b941c4d2512b0f0569b57c2592d501ef6036f7965d667eae07b80721aa',
    ...not('pending', 'OTS_CLIENT_NOT_CONFIRMED_YET'),
  ],
  [
    'opentimestamps-client/merkle1.txt.ots',
    '90ba8251d3f3c67e7a0f1610503912b522deeac4662267f8b38d7e81d697c300',
    ...not('pending', 'OTS_CLIENT_NOT_CONFIRMED_YET'),
  ],
  [
    'opentimestamps-client/merkle2.txt.ots',
    '3603fe0d3de5cde8408c1ce2c79210c9428a4e30c24a79b702f99ff1702f02f5',
    ...not('pending', 'OTS_CLIENT_NOT_CONFIRMED_YET'),
  ],
  [
    'opentimestamps-client/merkle3.txt.ots',
    'ad1f4b14c09dc037afbbc3bea91c3e464df668b994c034bdf11d3eda5d3fc082',
    ...not('pending', 'OTS_CLIENT_NOT_CONFIRMED_YET'),
  ],
  // An Ethereum attestation and the calendar that gave it: Ethereum is not checked.
  [
    'java-opentimestamps/hello-world.txt.eth.ots',
    '771918f30c21ae3dd7c2ae2de3cbf0a5610b0479574d93bf7b52cdd819d4c8ec',
    ...not('pending', 'OTS_CLIENT_NOT_CONFIRMED_YET'),
  ],
]

let requests: string[] = []
/** An Esplora that knows the blocks of `headers.json` and nothing else. */
const explorer = http.createServer((req, res) => {
  requests.push(`${req.method} ${req.url}`)
  for (const [height, { hash, header }] of Object.entries(HEADERS)) {
    if (req.url === `/block-height/${height}`) return res.end(hash)
    if (req.url === `/block/${hash}/header`) return res.end(header)
  }
  res.writeHead(404).end('Block not found')
})
let client: OpenTimestampsClient

beforeAll(async () => {
  // msw answers in place of the socket; here the requests go through the real transport.
  msw.close()
  await new Promise<void>((done) => explorer.listen(0, '127.0.0.1', done))
  client = new OpenTimestampsClient({
    esploraUrl: `http://127.0.0.1:${(explorer.address() as AddressInfo).port}`,
    allowPrivateEsplora: true,
    resilience: { retries: { enabled: false } },
  })
})
afterAll(async () => {
  explorer.closeAllConnections()
  await new Promise((done) => explorer.close(done))
  listen()
})

describe('the example files of the OpenTimestamps projects', () => {
  it('has a row for every .ots file of the corpus, twenty in all', () => {
    const files = readdirSync(FIXTURES, { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.ots'))
      .map((name) => name.replaceAll('\\', '/'))
    expect(files.sort()).toEqual(CASES.map(([file]) => file).sort())
    expect(CASES).toHaveLength(20)
  })

  it.each(CASES)(
    '%s is the published file and verifies as expected',
    async (file, sha256, expected, sent) => {
      const proof = readFileSync(new URL(file, FIXTURES))
      expect(createHash('sha256').update(proof).digest('hex')).toBe(sha256)
      requests = []

      const result = await client.verify(proof)

      expect(result).toMatchObject(expected)
      expect(requests).toEqual(sent)
    }
  )
})

// What a consumer does when it decides the attestation and the explorer itself: the recipe of
// the README, "Checking one attestation yourself", run on a published file.
describe('one attestation of a published file, against an explorer the caller chose', () => {
  const bitcoinRows = (file: string) =>
    DetachedTimestampFile.deserialize(readFileSync(new URL(file, FIXTURES)))
      .timestamp.allAttestations()
      .filter(({ attestation }) => attestation.kind === 'bitcoin')
  const own = () =>
    new EsploraClient({
      url: `http://127.0.0.1:${(explorer.address() as AddressInfo).port}`,
      allowPrivate: true,
      resilience: { retries: { enabled: false } },
    })

  it('the attestation chosen by its height gives the time of that block, asking that explorer alone', async () => {
    const rows = bitcoinRows('opentimestamps-client/hello-world.txt.ots')
    const chosen = rows.filter(
      ({ attestation }) => attestation.kind === 'bitcoin' && attestation.height === 358391
    )
    expect(chosen).toHaveLength(1)
    requests = []

    const time = await verifyTimestampAttestation(chosen[0]!.msg, chosen[0]!.attestation, own())

    expect(time).toBe(1432827678)
    expect(requests).toEqual(asked(358391))
  })

  it('a commitment the block does not hold is told by the code of core, not by the text', async () => {
    const [other] = bitcoinRows('opentimestamps-client/empty.ots')
    const [row] = bitcoinRows('opentimestamps-client/hello-world.txt.ots')

    await expect(
      verifyTimestampAttestation(other!.msg, row!.attestation, own())
    ).rejects.toMatchObject({ name: 'VerificationError', code: 'OTS_VERIFICATION_FAILED' })
  })
})
