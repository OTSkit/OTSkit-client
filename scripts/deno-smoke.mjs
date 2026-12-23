// Runs the built package on Deno, the way a Deno program uses it: the root entry, whose
// transport is node:http and node:https. CI calls it on the minimum Deno the README names and
// on the current one:
//
//   deno run --allow-net=127.0.0.1 --allow-read scripts/deno-smoke.mjs
//
// The transport checks the address where the socket is opened, with the `lookup` option of
// the request. Deno before 2.7.13 does not implement that option and every request fails
// there: this file is what notices if a Deno release loses it again.
//
// Nothing leaves the machine: one server on loopback plays the calendar and the explorer.
// It runs on Node.js too, which is how it is linted and tried locally.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { log } from 'node:console'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import process from 'node:process'
import { OpenTimestampsClient } from '@otskit/client'

const fixtures = new URL('../tests/fixtures/ots/', import.meta.url)
const headers = JSON.parse(readFileSync(new URL('headers.json', fixtures), 'utf8'))
const published = readFileSync(new URL('opentimestamps-client/hello-world.txt.ots', fixtures))

const server = createServer((request, response) => {
  const height = /^\/block-height\/(\d+)$/.exec(request.url)?.[1]
  const block = Object.values(headers).find(({ hash }) => request.url === `/block/${hash}/header`)
  if (height && headers[height]) {
    response.end(headers[height].hash)
  } else if (block) {
    response.end(block.header)
  } else if (request.method === 'POST' && request.url === '/digest') {
    // The answer of a calendar: a pending attestation that names this server.
    const uri = Buffer.from(origin)
    response.end(
      Buffer.concat([
        Buffer.from('0083dfe30d2ef90c8e', 'hex'),
        Buffer.from([uri.length + 1, uri.length]),
        uri,
      ])
    )
  } else {
    // GET /timestamp/…: the calendar has no confirmation yet.
    response.writeHead(404).end()
  }
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const origin = `http://127.0.0.1:${server.address().port}`

try {
  const client = new OpenTimestampsClient({
    calendars: [origin],
    upgradeCalendars: [origin],
    allowPrivateCalendars: true,
    minimumSuccessfulSubmissions: 1,
    esploraUrl: origin,
    allowPrivateEsplora: true,
    resilience: { retries: { enabled: false } },
  })

  const proof = await client.stamp(new Uint8Array(32).fill(1))
  assert.ok(proof.length > 32, 'stamp gave no proof')

  const { complete, changed, failures } = await client.upgrade(proof)
  assert.deepEqual(
    { complete, changed, failures },
    { complete: false, changed: false, failures: [] }
  )

  assert.deepEqual(await client.verify(published), {
    status: 'verified',
    blockHeight: 358391,
    blockHash: headers[358391].hash,
    blockTime: 1432827678,
  })
  log(`The built package stamps, upgrades and verifies on ${runtime()}`)
} finally {
  server.close()
  server.closeAllConnections()
}

function runtime() {
  return process.versions.deno ? `Deno ${process.versions.deno}` : `Node.js ${process.version}`
}
