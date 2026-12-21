/**
 * Suite A: valida el corpus de fixtures históricos sin salir a la red (explorador en 127.0.0.1).
 * Todos los datos de Bitcoin vienen del manifiesto.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DetachedTimestampFile, EsploraClient, verifyTimestampAttestation } from '../../dist/index.js'
import { loadManifest, FIXTURES_DIR } from '../lib/manifest.mjs'
import { startLocalBitcoin } from '../lib/local-bitcoin.mjs'
import * as report from '../lib/report.mjs'

async function runConfirmed(f) {
  const otsPath = resolve(FIXTURES_DIR, f.ots_file)
  const otsBytes = new Uint8Array(readFileSync(otsPath))

  // 1. Deserializar
  let dtf
  try {
    dtf = DetachedTimestampFile.deserialize(otsBytes)
  } catch (err) {
    throw new Error(`Deserialization failed: ${err.message}`, { cause: err })
  }

  // 2. Verificar fileDigest contra original_sha256
  const fileDigestHex = Buffer.from(dtf.fileDigest()).toString('hex')
  if (fileDigestHex !== f.original_sha256) {
    throw new Error(`fileDigest mismatch: got ${fileDigestHex}, expected ${f.original_sha256}`)
  }

  // 3. Extraer attestations Bitcoin
  const bitcoinAtts = dtf.timestamp.allAttestations().filter(a => a.attestation.kind === 'bitcoin')
  if (bitcoinAtts.length === 0) throw new Error('No Bitcoin attestation found in proof')

  // 4. Verificar por el mismo camino que producción, contra el explorador local
  const local = await startLocalBitcoin(f)
  const explorer = new EsploraClient({
    url: local.url,
    allowPrivate: true, // el explorador local escucha en 127.0.0.1
    resilience: { retries: { enabled: false } },
  })
  let verified = false
  let lastErr
  try {
  for (let i = 0; i < bitcoinAtts.length; i++) {
    const { msg, attestation } = bitcoinAtts[i]
    try {
      // msg va tal cual: es la raíz en el orden en que la guarda la cabecera
      const time = await verifyTimestampAttestation(msg, attestation, explorer)
      if (time !== f.expected_timestamp) {
        throw new Error(`timestamp mismatch: got ${time}, expected ${f.expected_timestamp}`)
      }
      if (attestation.height !== f.expected_block_height) {
        throw new Error(`blockHeight mismatch: got ${attestation.height}, expected ${f.expected_block_height}`)
      }
      verified = true
      break
    } catch (err) {
      lastErr = err
    }
  }
  } finally {
    await local.close()
  }

  if (!verified) throw lastErr ?? new Error('No Bitcoin attestation verified successfully')
}

export async function run() {
  report.section('Suite A: Corpus histórico')
  const { fixtures } = loadManifest({ checkHashes: true })

  if (fixtures.length === 0) {
    report.fail('No fixtures found in manifest — Suite A requires fixtures to be meaningful. Run Task 13 to acquire fixtures.')
    return false
  }

  let passed = 0, failed = 0

  for (const f of fixtures) {
    try {
      await runConfirmed(f)
      report.pass(f.id)
      passed++
    } catch (err) {
      report.fail(`${f.id}: ${err.message}`)
      failed++
    }
  }

  report.section(`Resultados: ${passed} passed, ${failed} failed`)
  return failed === 0
}
