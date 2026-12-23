/**
 * The public client against the public servers: the calendars and the two block explorers.
 *
 * Not part of `npm test`: run it with `npm run live:check`. It tells whether the servers still
 * answer the way the test doubles of this repository say they do; a failure here may be theirs.
 * Each run stamps one random digest on the public calendars.
 *
 * Only the public entry is used, with its defaults. The expected values come from elsewhere:
 * block 358391 from the corpus (see tests/fixtures/ots/README.md), block 428648 from
 * blockstream.info and mempool.space, read on 2026-12-21.
 *
 * With `OTS_PYTHON_BIN` set to the `ots` executable of the reference client, it also checks
 * that the reference client reads what this one writes. On CI that is not optional.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OpenTimestampsClient, DetachedTimestampFile } from '../../src/index.js'

const FIXTURES = new URL('../fixtures/ots/opentimestamps-client/', import.meta.url)
const PYTHON = process.env.OTS_PYTHON_BIN
const client = new OpenTimestampsClient()
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')

/** The calendars a proof still waits for. */
const pendingCalendars = (proof: Uint8Array) =>
  DetachedTimestampFile.deserialize(new Uint8Array(proof))
    .timestamp.allAttestations()
    .flatMap(({ attestation }) => (attestation.kind === 'pending' ? [attestation.uri] : []))

const scratch = mkdtempSync(join(tmpdir(), 'otskit-live-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))
/** What `ots info` of the reference client prints for a proof. */
const referenceInfo = (proof: Uint8Array) => {
  const file = join(scratch, `${randomBytes(8).toString('hex')}.ots`)
  writeFileSync(file, proof)
  return execFileSync(PYTHON as string, ['info', file], { encoding: 'utf8', timeout: 30_000 })
}

const digest = new Uint8Array(randomBytes(32))
let stamped: Buffer | undefined
let completed: Buffer | undefined

describe('the public servers', () => {
  it('both explorers report the block of a proof from 2015', async () => {
    const proof = readFileSync(new URL('hello-world.txt.ots', FIXTURES))

    const result = await client.verify(
      proof,
      '03ba204e50d126e4674c005e04d82e84c21366780af1f43bd54a37816b6ab340'
    )

    expect(result).toEqual({
      status: 'verified',
      blockHeight: 358391,
      blockHash: '000000000000000003e892881a8cdcdc117c06d444057c98b6f04a9ee75a2319',
      blockTime: 1432827678,
    })
  })

  it('a calendar completes a proof it was given in 2016, and the result verifies', async () => {
    const pending = readFileSync(new URL('incomplete.txt.ots', FIXTURES))

    const upgrade = await client.upgrade(pending)
    completed = upgrade.proof

    expect(upgrade).toMatchObject({ complete: true, changed: true, failures: [] })
    expect(
      await client.verify(
        upgrade.proof,
        '05c4f616a8e5310d19d938cfd769864d7f4ccdc2ca8b479b10af83564b097af9'
      )
    ).toEqual({
      status: 'verified',
      blockHeight: 428648,
      blockHash: '000000000000000000ca478eb185560e1f1178746ee05e3d9bc9a31765f6f4a3',
      blockTime: 1473227803,
    })
  })

  it('the default calendars stamp a digest, and at least two of them are named in the proof', async () => {
    stamped = await client.stamp(digest)

    expect(hex(DetachedTimestampFile.deserialize(new Uint8Array(stamped)).fileDigest())).toBe(
      hex(digest)
    )
    const calendars = pendingCalendars(stamped)
    expect(new Set(calendars).size).toBe(calendars.length)
    expect(calendars.length).toBeGreaterThanOrEqual(2)
    for (const calendar of calendars) expect(calendar).toMatch(/^https:\/\/[a-z0-9.-]+$/)
  })

  it('every calendar of a proof just stamped answers that it has nothing yet', async () => {
    const upgrade = await client.upgrade(stamped as Buffer)

    expect(upgrade).toMatchObject({ complete: false, changed: false, failures: [] })
    expect(await client.verify(upgrade.proof, digest)).toMatchObject({
      status: 'pending',
      code: 'OTS_CLIENT_NOT_CONFIRMED_YET',
    })
  })
})

describe('the reference client', () => {
  it('is there to be asked whenever this runs on CI', () => {
    expect(Boolean(PYTHON) || !process.env.CI).toBe(true)
  })

  it.skipIf(!PYTHON)('reads a proof this client has just stamped', () => {
    const info = referenceInfo(stamped as Buffer)

    expect(info).toContain(`File sha256 hash: ${hex(digest)}`)
    for (const calendar of pendingCalendars(stamped as Buffer)) {
      expect(info).toContain(`verify PendingAttestation('${calendar}')`)
    }
  })

  it.skipIf(!PYTHON)('reads a proof this client has completed', () => {
    const info = referenceInfo(completed as Buffer)

    expect(info).toContain(
      'File sha256 hash: 05c4f616a8e5310d19d938cfd769864d7f4ccdc2ca8b479b10af83564b097af9'
    )
    expect(info).toContain('verify BitcoinBlockHeaderAttestation(428648)')
  })
})
