<p align="center">
  <img src=".github/otskit-client-header.png" alt="OTSkit Client" width="480" />
</p>

# @otskit/client

> Stamp, upgrade and verify OpenTimestamps proofs from Node.js and from a web page

[![CI](https://github.com/OTSkit/OTSkit-client/actions/workflows/ci.yml/badge.svg)](https://github.com/OTSkit/OTSkit-client/actions/workflows/ci.yml)
[![CodeQL](https://github.com/OTSkit/OTSkit-client/actions/workflows/codeql.yml/badge.svg)](https://github.com/OTSkit/OTSkit-client/actions/workflows/codeql.yml)
[![npm version](https://img.shields.io/npm/v/@otskit/client.svg)](https://www.npmjs.com/package/@otskit/client)
[![npm downloads](https://img.shields.io/npm/dt/@otskit/client.svg)](https://www.npmjs.com/package/@otskit/client)
[![TypeScript](https://img.shields.io/badge/TypeScript-6-blue.svg)](https://www.typescriptlang.org/)
[![Node ≥22.12](https://img.shields.io/badge/node-%3E%3D22.12-brightgreen)](https://nodejs.org)
[![Coverage](https://codecov.io/gh/OTSkit/OTSkit-client/branch/main/graph/badge.svg)](https://codecov.io/gh/OTSkit/OTSkit-client)
[![Quality Gate](https://sonarcloud.io/api/project_badges/measure?project=OTSkit_OTSkit-client&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=OTSkit_OTSkit-client)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

`@otskit/client` talks to the servers of [OpenTimestamps](https://opentimestamps.org): it submits a commitment to your digest to the public calendars, asks them later for the Bitcoin attestation, and checks a proof against the block a block explorer reports. It sits on top of [@otskit/core](https://github.com/OTSkit/OTSkit-core), which reads and writes the `.ots` format and does no network access.

> This is an independent implementation of the OpenTimestamps protocol. It is not affiliated with, endorsed by, or maintained by the OpenTimestamps project.

Coming from 0.7? See [MIGRATION.md](https://github.com/OTSkit/OTSkit-client/blob/main/MIGRATION.md), which is also in the package.

## Contents

- [What it does, and what it leaves to you](#what-it-does-and-what-it-leaves-to-you)
- [Installation](#installation)
- [Quick start](#quick-start)
- [Usage](#usage)
- [In a browser](#in-a-browser)
- [Configuration](#configuration)
- [API reference](#api-reference)
- [Module format](#module-format)
- [Contributing](#contributing)
- [Security](#security)
- [Support](#support)
- [License](#license)

## What it does, and what it leaves to you

- **`stamp(digest)`** takes the SHA-256 digest of your data, submits a commitment to it to several calendars and returns a pending `.ots` proof. It needs answers that name at least two different calendars (configurable).
- **`upgrade(proof)`** asks, once, the calendars a pending proof names and merges what they have. Until Bitcoin mines the commitment, typically an hour or more after stamping, the answer is "not yet", which is a result and not an error.
- **`verify(proof)`** compares the Bitcoin attestation of a proof with the block two public explorers report, and answers `verified`, `pending`, `invalid` or `indeterminate`.
- **Failures you can act on.** Every error and every result that is not `verified` carries a `code` that keeps its meaning within a major version.
- **Network behaviour you can set.** Time limits per request and per attempt, retries of the failures that may pass (with `Retry-After`), an opt-in circuit breaker, and cancellation with `AbortSignal` per call or per client.
- **Connections only to public addresses**, checked where the socket is opened, and no redirects followed.

What it leaves to you:

- **Hashing is yours to call.** `stamp` takes a digest, never your data; `hashFile` and `hashBuffer` compute one. Your data never leaves the machine.
- **Asking again is yours to schedule.** `upgrade` makes one round; nothing polls in the background.
- **`verified` is the explorers' word about the chain.** Proof of work, confirmations and membership in the best chain are not checked: see [Verifying a proof](#verifying-a-proof).
- **Keeping the proof is yours.** Nothing is stored.

`@otskit/core` is the only runtime dependency.

## Installation

```bash
npm install @otskit/client
```

Node.js 22.12 or later (tested on 22, 24 and 26), or Deno 2.7.13 or later (`npm:@otskit/client`, with `--allow-net`). Earlier Deno, Supabase Edge Functions and Cloudflare Workers load the root entry too, but cannot check the address of a server: there it only sends with both `allowPrivateCalendars` and `allowPrivateEsplora` set ([Which servers the client connects to](#which-servers-the-client-connects-to)). The root entry needs one of those runtimes; a web page uses [`@otskit/client/browser`](#in-a-browser). `@otskit/core` installs with it. In a TypeScript project the root entry needs `@types/node`, because its results are `Buffer`s; see [Module format](#module-format) for CommonJS.

## Quick start

```ts
import { readFile, writeFile } from 'node:fs/promises'
import { OpenTimestampsClient, hashFile } from '@otskit/client'

const client = new OpenTimestampsClient()

// 1. Hash the file. The calendars never see the file or this digest.
const digest = await hashFile('contract.pdf')

// 2. Submit it: a pending proof comes back. Save it next to the file.
await writeFile('contract.pdf.ots', await client.stamp(digest))

// 3. Later (Bitcoin typically takes an hour or more): ask the calendars, once.
const { proof, complete, changed } = await client.upgrade(await readFile('contract.pdf.ots'))
if (changed) await writeFile('contract.pdf.ots', proof)

// 4. Once complete, check the proof against the chain and against the file.
if (complete) {
  const result = await client.verify(proof, digest)
  if (result.status === 'verified') {
    console.log(
      `The explorers report it in Bitcoin block ${result.blockHeight} (${result.blockHash})`
    )
    console.log(`Block time: ${new Date(result.blockTime * 1000).toISOString()}`)
  } else {
    console.error(`${result.status} (${result.code}): ${result.reason}`)
  }
} else {
  console.log('Not confirmed yet: run step 3 again later.')
}
```

## Usage

Create one client and use it for every call, not one for each request: a client keeps its own connections, and in Node one that is thrown away holds them open for a few more seconds.

### Hashing files and data

```ts
import { hashBuffer, hashFile } from '@otskit/client'

// From a file path, read as a stream: safe for large files
const ofFile = await hashFile('contract.pdf')

// From bytes already in memory
const ofBytes = hashBuffer(new TextEncoder().encode('hello world'))

console.log(ofFile.toString('hex'), ofBytes.toString('hex'))
```

Both return a 32-byte `Buffer` ready to pass to `stamp()`. `hashBuffer` takes a `Uint8Array` (a `Buffer` is one) and refuses anything else.

### Stamping data

`stamp()` takes the SHA-256 digest as 32 bytes (`Uint8Array`) or as 64 hex characters:

```ts
import { OpenTimestampsClient, hashFile } from '@otskit/client'

const client = new OpenTimestampsClient()

// From hashFile / hashBuffer
const proof = await client.stamp(await hashFile('contract.pdf'))

// Or a hex string
const another = await client.stamp('a'.repeat(64))

console.log(proof.length, another.length)
```

`stamp()` appends a random 16-byte nonce to the digest and hashes the two together, so a calendar never sees the digest of your file. It sends that one commitment to every calendar at the same time, merges the answers and returns them as a standard `.ots` file.

The proof is returned when the answers name at least `minimumSuccessfulSubmissions` different calendars (default 2). An answer counts once and so does a calendar: the same URL twice, however it is spelled, or an aggregator next to the calendar behind it, are one. Only a calendar that `upgrade()` of the same client may ask counts: one outside the public calendars and `upgradeCalendars` stays in the proof, for a client that does list it, and adds nothing to the count (the logger gets a warning). Below that it throws `StampError`; when at least one usable answer arrived, `error.partialProof` is a complete `.ots` with it: a proof of that moment with fewer calendars than you asked for, which `upgrade()` takes. Stamping again would give a later date.

### Upgrading a pending proof

Call `upgrade()` from time to time until the proof is complete. Each call is one round: the calendars the proof names are asked once, at the same time.

```ts
import { readFile, writeFile } from 'node:fs/promises'
import { OpenTimestampsClient, UpgradeError } from '@otskit/client'

const client = new OpenTimestampsClient()
const path = 'contract.pdf.ots'

try {
  const { proof, complete, changed, failures } = await client.upgrade(await readFile(path))
  if (changed) await writeFile(path, proof)
  if (complete) console.log('The proof holds a Bitcoin attestation: stop asking, verify it')
  else console.log('Not yet: ask again later')
  for (const { calendar, error } of failures) console.log(`${calendar}: ${error.message}`)
} catch (error) {
  if (!(error instanceof UpgradeError)) throw error
  if (error.code === 'OTS_CLIENT_NO_CALENDAR_TO_ASK') {
    console.log('The proof names no calendar this client may ask: asking again cannot help')
  } else {
    console.log('Nothing new and at least one calendar failed: ask again later', error.failures)
  }
}
```

- `complete` says the proof holds a Bitcoin attestation. Nothing was checked against the chain: only `verify()` does that. A proof that is already complete is returned as it is, with no request.
- `askPending: true` asks the calendars of a proof that already holds a Bitcoin attestation. It is for a proof that `verify()` found `invalid` with `OTS_CLIENT_ATTESTATION_MISMATCH` and that still names a calendar: the calendar may hold the attestation that does verify. `await client.upgrade(proof, { askPending: true })` runs the usual round, with the same errors (`OTS_CLIENT_NO_CALENDAR_TO_ASK` when the proof names none), and `complete` still says only that there is a Bitcoin attestation: verify what it returns.
- `changed` says this round added something. Save the proof then; it can be `true` without `complete`.
- `failures` lists calendars that failed or were not asked, in a round that did not reject. It can hold entries when nothing went wrong: a calendar outside the client's list (`OTS_CLIENT_CALENDAR_NOT_ALLOWED`) or one past the limit of a call (`OTS_CLIENT_TOO_MANY_CALENDARS`). The limit takes the first 16 questions of the proof in every call, so calling again does not reach the ones left out. That is why `calendars` takes 16 at most. Of the calendars that were not asked, `failures` holds the first 16: when the proof names more, the message of the last of them says how many, and the logger gets one warning for all of them.

The calendars asked are the ones the proof names, not the ones in `calendars`. A proof may send the client to the public calendars and to those listed in `upgradeCalendars`, nowhere else: a calendar of your own goes in both options, or `stamp()` does not count it.

### Verifying a proof

`verify()` asks a block explorer which block sits at the height the proof names, and checks the proof against the merkle root in that block's header. Passing `originalDataHash` adds an extra integrity check that the proof was created for that specific hash.

**What `verified` means.** The proof commits to the block that the explorer reports. By default two independent public explorers are asked, blockstream.info and mempool.space, and both must report the same block hash; if they disagree, or the second one cannot be reached, the result is not `verified`. With `esploraUrl`, only that explorer is asked. The SDK does not check proof of work, confirmations or membership in the best chain: that part is the explorers' word. For an independent check, compare `result.blockHash` with a Bitcoin node you run (`bitcoin-cli getblockhash <height>`), or point `esploraUrl` at an explorer backed by your own node. `blockTime` is the time the miner wrote in the header, usually accurate to within a few hours.

**The public explorer limits how much you can ask.** Without an API key, blockstream.info answers 700 requests an hour from one IP address and 500,000 a month (the figures in its own HTTP 429 answer on 23 December 2026). `verify()` sends it two requests for each block height it checks, and a request that fails is tried again, so a 429 costs more of them. Once the limit is spent the result is `indeterminate` with `OTS_CLIENT_HTTP_ERROR`: the proof is not at fault, and asking again later can verify it. If you verify many proofs, set `esploraUrl` to an explorer of your own. Then only that explorer is asked, and no second one confirms the block.

```ts
import { readFile } from 'node:fs/promises'
import { OpenTimestampsClient, hashFile } from '@otskit/client'

const client = new OpenTimestampsClient()
const result = await client.verify(
  await readFile('contract.pdf.ots'),
  await hashFile('contract.pdf')
)

switch (result.status) {
  case 'verified':
    console.log(result.blockHeight) // Bitcoin block number
    console.log(result.blockHash) // Hash of that block, to check against your own node
    console.log(result.blockTime) // Unix timestamp of the block
    break
  case 'pending':
    console.log(result.code) // A calendar has still to confirm: upgrade() again later
    break
  case 'invalid':
    console.log(result.code) // The check was completed and contradicts the proof
    break
  case 'indeterminate':
    console.log(result.code) // The check could not be completed; the proof remains unknown
    break
}
```

`verify()` answers with a `VerificationResult` for anything it can say about the proof, bytes that are not an `.ots` file included (`invalid`, `OTS_CLIENT_INVALID_PROOF`). It throws only for a wrong call (`ValidationError`, `OTS_CLIENT_INVALID_ARGUMENT`), when the signal aborts it, or on a failure of the SDK itself. It does not contact calendars: for a `pending` proof, call `upgrade()` and verify what it returns.

The four states are distinct on purpose. Only `verified` means the explorers report a Bitcoin block that commits to the proof. `invalid` means verifying again will not change it: the bytes are not a proof, the file is not the one that was stamped, or every Bitcoin attestation was compared with its block and none matches. In that last case a proof that still names a calendar may yet be completed with another attestation: `upgrade(proof, { askPending: true })` asks for it. `indeterminate` says nothing either way: an explorer could not be reached, the explorers disagree, or the proof is one this client does not check, such as one whose file was hashed with SHA-1 or RIPEMD-160 (`OTS_CLIENT_WEAK_HASH`). The three carry a stable `code` and a `reason` for people; [the table below](#result-of-verify) lists the codes. With several Bitcoin attestations, the lowest block that verifies is the one reported, and a block that could not be checked is never passed over for a higher one: the result is then `indeterminate`, so the same proof does not show one date today and an earlier one tomorrow. For a plain check, the exported `isVerified(result)` type guard narrows to the success variant.

### Error handling

`stamp` and `upgrade` reject with an error of the SDK; what each server did is inside it. Tell errors apart by class or by `code`, never by `message`.

```ts
import { AbortError, OpenTimestampsClient, StampError, ValidationError } from '@otskit/client'

const client = new OpenTimestampsClient()

try {
  await client.stamp('a'.repeat(64))
} catch (error) {
  if (error instanceof ValidationError) {
    console.log('The digest is not 32 bytes or 64 hex characters')
  } else if (error instanceof StampError) {
    // Too few calendars. Why each one failed is in failedSubmissions, with its own code.
    for (const { calendar, error: why } of error.failedSubmissions)
      console.log(calendar, why.message)
    console.log(`Answered: ${error.successfulSubmissions.map((s) => s.calendar).join(', ')}`)
    console.log(`Kept: ${error.partialProof?.length ?? 0} bytes`)
  } else if (error instanceof AbortError) {
    console.log('Cancelled through the signal')
  } else {
    throw error
  }
}
```

A failure of one server (`NetworkError` and its subclasses) does not reject a call by itself: it is in `StampError.failedSubmissions`, in `failures` of `upgrade()` or the `code` of an `indeterminate` verification. [Errors](#errors) lists the classes and the codes.

### Cancellation with AbortController

You can cancel one call, give it a time limit, or cancel everything a client is doing:

```ts
import { OpenTimestampsClient } from '@otskit/client'

// Every call of a client, in flight or made later
const everything = new AbortController()
const client = new OpenTimestampsClient({ signal: everything.signal })

// One call
const one = new AbortController()
const proof = await client.stamp('a'.repeat(64), { signal: one.signal })

// A time limit for the whole call (the resilience limits are per request, not per call)
const result = await client.verify(proof, undefined, { signal: AbortSignal.timeout(20_000) })
console.log(result.status)

everything.abort()
```

A cancelled call rejects with `AbortError` (`code: 'OTS_CLIENT_ABORTED'`), also when the signal was aborted before the call; a wrong argument is still a `ValidationError`. `error.cause` is the reason the signal gave, unchanged: the platform's `AbortError` for a plain `abort()`, its `TimeoutError` for `AbortSignal.timeout()`, or the value passed to `abort(reason)`. A call with its own signal is cancelled by either that signal or the client's. Cancelling returns nothing, even if `stamp()` already had enough calendars: those calendars did receive the digest.

A server that does not answer within the SDK's own limits is a different failure, `TimeoutError` (`code: 'OTS_CLIENT_TIMEOUT'`): it counts against that server only, so it appears in `StampError.failedSubmissions`, in `failures` of `upgrade()` or as the `code` of an `indeterminate` verification, and the call goes on with the other servers.

### Observability with a logger

Any object with `debug`, `info`, `warn` and `error` methods works: `console`, or a logger such as pino or winston.

```ts
import { OpenTimestampsClient } from '@otskit/client'

export const client = new OpenTimestampsClient({ logger: console })
```

What the log lines hold: the servers contacted, HTTP statuses, error codes, block heights and timings. They never hold the digest you stamp or the commitment a calendar is asked about (record those yourself if you need them), nor the status text or the body a server sent: an HTTP failure carries the status number only, and a refused redirect names the two servers. `warn` is for an operation that did not do what it was asked; a calendar that answers "not yet" is `debug`. Nothing is logged at `error`.

### Limits

A proof given to `upgrade` or `verify` is read up to 1 MiB (`OTS_CLIENT_PROOF_TOO_LARGE`: `upgrade` throws it, `verify` returns it as `indeterminate`), and so is one that would take more work to read than `@otskit/core` lets a read cost (`OTS_CLIENT_PROOF_TOO_COSTLY`, the same way). What `stamp` and `upgrade` return is within both limits: a calendar answer that would take the proof past them, or make it too deep to read back, is left out as that calendar's failure (`OTS_CLIENT_INVALID_CALENDAR_RESPONSE`) and the other answers are kept. One `upgrade` call asks 16 questions at most, all at the same time: a question is one calendar and one commitment, and each is asked once. A calendar left out, or one outside the client's list, is in `failures` with `OTS_CLIENT_TOO_MANY_CALENDARS` or `OTS_CLIENT_CALENDAR_NOT_ALLOWED`, and does not make the call fail. `failures` holds 16 such calendars at most, whatever the proof names: the message of the last one says how many more were not asked. `verify` checks the ten lowest Bitcoin attestations of a proof. A calendar answer is read up to 10 000 bytes and an explorer answer up to 100 000. No operation has a time limit of its own beyond the per-request ones: pass `AbortSignal.timeout(ms)` as `signal` to bound a whole call.

### Monitoring circuit breakers

The circuit breaker is off by default; `getCircuitState` reports `undefined` until it is enabled and that server has been asked something.

```ts
import { OpenTimestampsClient } from '@otskit/client'

const client = new OpenTimestampsClient({ resilience: { circuitBreaker: { enabled: true } } })

const state = client.getCircuitState('https://alice.btc.calendar.opentimestamps.org')
console.log(state) // 'CLOSED' | 'OPEN' | 'HALF_OPEN' | undefined

// Manually recover a server after a known incident
client.resetCircuit('https://alice.btc.calendar.opentimestamps.org')

// Reset every server at once
client.resetAllCircuits()
```

## In a browser

`@otskit/client/browser` is the entry for a web page: it stamps and upgrades with `fetch`, and has no `node:` import.

```ts
import { OpenTimestampsBrowserClient, hashBlob } from '@otskit/client/browser'

const client = new OpenTimestampsBrowserClient()

export async function stampFile(file: File): Promise<Uint8Array> {
  const digest = await hashBlob(file) // the file never leaves the page
  return client.stamp(digest) // a pending .ots, to download or store
}

export async function askAgain(pending: Uint8Array): Promise<Uint8Array> {
  const { proof, complete } = await client.upgrade(pending)
  console.log(complete ? 'Complete' : 'Not yet')
  return proof
}
```

What is different from the Node client:

- **No `verify`.** Checking against the chain stays in Node. A page that fetches a block header itself can [check it with `@otskit/core`](#checking-one-attestation-yourself).
- **Fixed servers.** `stamp` goes to three public aggregators (`BROWSER_CALENDARS`, the ones that accept requests from a page) and needs two by default; `upgrade` asks the public calendars. A page cannot choose others: a URL from outside could make a visitor's browser send requests into their own network.
- **Bytes are `Uint8Array`**, not `Buffer`.
- **"Not yet" cannot be read.** The public calendars answer it without CORS permission, and a browser shows a page the same thing for that as for a calendar that is down. Such a calendar is in `failures` with `OTS_CLIENT_ANSWER_UNREADABLE` and the round resolves with `complete: false`; it is asked once, with no second request to find out which of the two it was.
- **Options**: `minimumSuccessfulSubmissions` and `logger` only. `stamp` and `upgrade` take `{ signal }`; `upgrade` also takes `askPending`.

`hashBlob(blob)` hashes a file of any size (above 64 MiB piece by piece, without loading it whole), `hashBytes(bytes)` hashes bytes in memory and works on a page without Web Crypto, and `bytesToHex(bytes)` writes lowercase hex. The entry exports the error classes a page can receive (`ValidationError`, `StampError`, `UpgradeError`, `AbortError`, `NetworkError`, `TimeoutError`, `SizeLimitExceededError`). Its JavaScript imports `@otskit/core` by name, so a page needs a bundler or an import map.

## Configuration

### `ClientOptions`

Every option is optional, and a wrong one is a `ValidationError` when the client is built.

```ts
import { DEFAULT_CALENDARS, OpenTimestampsClient } from '@otskit/client'

const controller = new AbortController()

export const client = new OpenTimestampsClient({
  // Where stamp() submits (default: DEFAULT_CALENDARS, the four public aggregators).
  // An empty list is rejected: leave the option out for the defaults.
  calendars: [...DEFAULT_CALENDARS, 'https://calendar.example.org'],

  // Calendars upgrade() may ask besides the public ones, as exact base URLs (default: none)
  upgradeCalendars: ['https://calendar.example.org'],

  // How many different calendars the proof must name before stamp() returns it (default: 2)
  minimumSuccessfulSubmissions: 2,

  // The block explorer verify() asks, alone. Leave it out to ask blockstream.info and
  // require mempool.space to report the same block. Set it if you verify many proofs:
  // blockstream.info limits the requests of one IP address.
  esploraUrl: 'https://explorer.example.org/api',

  // Time limits, retries and circuit breaker (see below)
  resilience: { attemptTimeoutMs: 5_000 },

  // An object with debug, info, warn and error
  logger: console,

  // Cancels every call of this client; a call's own signal is added to it, not swapped for it
  signal: controller.signal,

  // Let calendars / the block explorer be at private addresses, and over plain http
  // (default: false, see below)
  allowPrivateCalendars: false,
  allowPrivateEsplora: false,
})
```

### Which servers the client connects to

`calendars`, `upgradeCalendars` and `esploraUrl` are base URLs: `https`, with no credentials, query or fragment (a path such as `/api` is kept). Anything else is rejected when the client is built, and so is a `calendars` of more than 16. Two base URLs that differ only in slashes at the end are the same calendar; a longer path, other letter case in the path or a slash more inside it is another one. The client keeps each as the URL parser writes it (`HTTPS://Cal.Example ` is `https://cal.example/`), and that is the name errors and logs give it.

In Node, a connection is only opened to a public address. Private, loopback, link-local and otherwise reserved addresses ([IANA special-purpose registries](https://www.iana.org/assignments/iana-ipv4-special-registry/)) are refused, whether the URL carries the address or a name that resolves to it. The check is made on the address each connection is opened to, so a name that changes after being checked gains nothing (DNS rebinding), and redirects are never followed. A refused server fails with `NetworkError` `OTS_CLIENT_ADDRESS_REFUSED` and nothing is sent to it; in `stamp()` it is one failed calendar among the others.

For a calendar or an explorer of your own on localhost or on the local network, set `allowPrivateCalendars` or `allowPrivateEsplora`. Each opens only its own kind of server and also allows `http://` for it. With `allowPrivateCalendars`, a public calendar whose name resolved to a private address would be contacted too.

Some runtimes give the client no way to choose the address of a connection: Deno before 2.7.13, Supabase Edge Functions (Deno 2.1) and Cloudflare Workers. There a request to a server named by a URL fails with `NetworkError` `OTS_CLIENT_ADDRESS_CHECK_UNAVAILABLE` and nothing is sent: `stamp()` reaches no calendar and `verify()` answers `indeterminate` with that code. To use the client there, set both `allowPrivateCalendars` and `allowPrivateEsplora`. That gives up the address check, which such a runtime cannot make, and nothing else: redirects are still never followed and `upgrade()` still asks only the calendars it is allowed to. Whatever keeps a function away from private addresses is then the platform's.

This does not know your network: an address that is public and also routed inside your organisation passes. If the URLs come from your users, keep an egress filter as well. In a browser a page cannot see or choose addresses; there the client only talks to the public calendars.

### `ResilienceOptions`

All fields are optional at every level; what is left out takes the default shown.

```ts
import { OpenTimestampsClient } from '@otskit/client'

export const client = new OpenTimestampsClient({
  resilience: {
    // Time limit of one request to one server, its retries and waits included (ms).
    // A call makes several requests: this is not a limit for the call.
    requestTimeoutMs: 30_000,

    // Time limit of each attempt, from sending it to the last byte of the answer (ms).
    // Resolving the server's name is part of the attempt.
    attemptTimeoutMs: 5_000,

    retries: {
      enabled: true,
      maxAttempts: 3, // in all, the first one included

      backoff: {
        strategy: 'exponential', // 'exponential' | 'linear' | 'constant'
        initialDelayMs: 200,
        maxDelayMs: 5_000, // caps the computed delay (0 = no computed wait)
        jitter: 'full', // 'full' | 'equal' | 'none'
      },
    },

    circuitBreaker: {
      enabled: false, // off by default
      failureThreshold: 5, // consecutive failed requests before OPEN
      recoveryTimeoutMs: 15_000, // time in OPEN before one probe is let through
    },

    // Most bytes read of one answer. A calendar answer is never read past 10 000.
    maxResponseBytes: 100_000,
  },
})
```

Time limits are whole milliseconds from 1 to 2 147 483 647. The frozen `DEFAULT_RESILIENCE` holds the defaults.

**What is retried.** A request is sent again, up to `maxAttempts` times in all, only after a
failure that may pass: no connection, no answer within `attemptTimeoutMs`, or HTTP 408, 429, 500,
502, 503 or 504. Any other answer ends the request at the first attempt: another 4xx or 5xx, a
redirect, a response that is too large or that is not what was asked for. `stamp` retries its
submission too: a calendar treats every submission as a new one, so sending a digest twice only
leaves an unused entry there.

**`Retry-After`.** When a 408, 429 or 5xx answer carries it (seconds or an HTTP date), the next
attempt waits that long if it is longer than the backoff. If the wait would not be over within
`requestTimeoutMs`, the request ends at once with that HTTP error, and `error.retryAfterMs` says
how long the server asked for. A browser only sees the header if the server exposes it to CORS.

**Backoff strategies:**

| Strategy      | Delay formula                      |
| ------------- | ---------------------------------- |
| `exponential` | `initialDelayMs × 2^(attempt - 1)` |
| `linear`      | `initialDelayMs × attempt`         |
| `constant`    | `initialDelayMs`                   |

**Jitter modes:**

| Mode    | Effect                                                             |
| ------- | ------------------------------------------------------------------ |
| `full`  | Random value in `[0, delay]` — best for thundering-herd prevention |
| `equal` | Random value in `[delay/2, delay]`                                 |
| `none`  | Deterministic delay                                                |

**Circuit breaker states:**

```text
CLOSED ──(failureThreshold consecutive failures)──► OPEN
OPEN   ──(recoveryTimeoutMs elapsed)             ──► HALF_OPEN
HALF_OPEN ──(the probe is answered)              ──► CLOSED
HALF_OPEN ──(the probe fails)                    ──► OPEN
```

One request, retries included, counts once. It counts as a failure when the server could not be
reached, did not answer in time, or answered something that cannot be used (a 5xx, a 429 that
outlasted the retries, bytes that are not a timestamp). A final 4xx such as the 404 of "not
confirmed yet" is an answer: it resets the count and closes a probing circuit. A call the caller
aborts counts as neither. In `HALF_OPEN` one request goes through as the probe; the others are
rejected with `CircuitBreakerError` until it ends.

## API reference

The doc comments of the package say the same in your editor, next to each name.

### `OpenTimestampsClient`

```text
new OpenTimestampsClient(options?: ClientOptions)

stamp(hash: Uint8Array | string, options?: { signal?: AbortSignal }): Promise<Buffer>
upgrade(proof: Uint8Array, options?: { signal?: AbortSignal; askPending?: boolean }): Promise<UpgradeResult<Buffer>>
verify(proof: Uint8Array, originalDataHash?: Uint8Array | string, options?: { signal?: AbortSignal }): Promise<VerificationResult>

getCircuitState(serverUrl: string): 'CLOSED' | 'OPEN' | 'HALF_OPEN' | undefined
resetCircuit(serverUrl: string): void
resetAllCircuits(): void
```

| Method      | Resolves with                                                                            | Rejects with                                                                                                                                                                           |
| ----------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| constructor |                                                                                          | `ValidationError` for a wrong option                                                                                                                                                   |
| `stamp`     | The pending `.ots` proof                                                                 | `ValidationError` (wrong digest), `StampError` (too few calendars), `AbortError`                                                                                                       |
| `upgrade`   | `{ proof, complete, changed, failures }`; "not yet" is `complete: false, changed: false` | `ValidationError` (not a proof: `OTS_CLIENT_INVALID_PROOF`; over 1 MiB: `OTS_CLIENT_PROOF_TOO_LARGE`; too costly to read: `OTS_CLIENT_PROOF_TOO_COSTLY`), `UpgradeError`, `AbortError` |
| `verify`    | A `VerificationResult`, also for bytes that are not a proof                              | `ValidationError` (wrong argument), `AbortError`                                                                                                                                       |

`getCircuitState` reports the circuit of a calendar or an explorer by its base URL: `undefined` while the circuit breaker is off, before that server is asked anything and after a reset. The exported `CircuitState` holds the three names.

### Result of `upgrade()`

| Field      | Meaning                                                                                                                      |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `proof`    | The proof to keep: the merged one when `changed`, otherwise a copy of the one given                                          |
| `complete` | The proof holds a Bitcoin attestation. Not a verification                                                                    |
| `changed`  | This round added something to the proof                                                                                      |
| `failures` | `{ calendar, error }` for each calendar that failed and for the first 16 that were not asked, in a round that did not reject |

### Result of `verify()`

| `status`        | Fields                                                  | `code`                                                                                                                                                                                                              |
| --------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `verified`      | `blockHeight`, `blockHash`, `blockTime` (epoch seconds) |                                                                                                                                                                                                                     |
| `pending`       | `code`, `reason`                                        | `OTS_CLIENT_NOT_CONFIRMED_YET`: a calendar has still to confirm; `upgrade()` later                                                                                                                                  |
| `invalid`       | `code`, `reason`                                        | `OTS_CLIENT_INVALID_PROOF`: the bytes are not a readable `.ots` file                                                                                                                                                |
|                 |                                                         | `OTS_CLIENT_FILE_HASH_MISMATCH`: the proof is for another file than `originalDataHash`                                                                                                                              |
|                 |                                                         | `OTS_CLIENT_ATTESTATION_MISMATCH`: every Bitcoin attestation was compared with its block and none matches; if the proof still names a calendar, `upgrade()` with `askPending`                                       |
| `indeterminate` | `code`, `reason`                                        | `OTS_CLIENT_NO_BITCOIN_ATTESTATION`: only attestations this client cannot check, and no calendar left to ask                                                                                                        |
|                 |                                                         | `OTS_CLIENT_WEAK_HASH`: the file was hashed with SHA-1 or RIPEMD-160; the attestation is not checked                                                                                                                |
|                 |                                                         | `OTS_CLIENT_TOO_MANY_ATTESTATIONS`: the ten lowest attestations do not match and the proof has more                                                                                                                 |
|                 |                                                         | `OTS_CLIENT_PROOF_TOO_LARGE`: over 1 MiB, not read                                                                                                                                                                  |
|                 |                                                         | `OTS_CLIENT_PROOF_TOO_COSTLY`: reading it would take more work than a read may; given up                                                                                                                            |
|                 |                                                         | Any error code below: what kept the lowest unchecked attestation from being compared, such as `OTS_CLIENT_BLOCK_NOT_FOUND`, `OTS_CLIENT_EXPLORERS_DISAGREE`, `OTS_CLIENT_TIMEOUT`. Most are worth another try later |

`code` is the contract; `reason` is a diagnostic for people and may change in any release.

### Errors

Every error the SDK creates extends `OpenTimestampsClientError` and has a `code`. Errors from elsewhere pass through as they are: `hashFile` rejects with the error of `node:fs`, and `verifyTimestampAttestation` throws the `VerificationError` of `@otskit/core` when the attestation does not match.

| Class                                          | When                                                                                                                                                                                                      |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ValidationError`                              | A wrong argument or option, or (in `upgrade`) bytes that are not a proof                                                                                                                                  |
| `StampError`                                   | `stamp()` got fewer calendars than `minimumSuccessfulSubmissions`. Has `.successfulSubmissions`, `.failedSubmissions` and, when something usable arrived, `.partialProof`                                 |
| `UpgradeError`                                 | The round could say nothing: nothing new came and a calendar failed, or the proof names no calendar that may be asked. Has `.failures`                                                                    |
| `AbortError`                                   | The caller's signal aborted the call. `.cause` is the signal's reason                                                                                                                                     |
| `NetworkError`                                 | A server could not be reached, was refused, or answered something that cannot be used. Has `.status?`, `.retryable?` (`true` for a failure that may pass) and `.retryAfterMs?` (what `Retry-After` asked) |
| `TimeoutError extends NetworkError`            | A server did not answer within `requestTimeoutMs` or `attemptTimeoutMs`                                                                                                                                   |
| `CircuitBreakerError extends NetworkError`     | The circuit of that server is open, or probing with another request. Only with the circuit breaker enabled                                                                                                |
| `CommitmentNotFoundError extends NetworkError` | A calendar answered 404 for a commitment. `upgrade()` reads it as "not yet" and does not report it                                                                                                        |
| `SizeLimitExceededError extends NetworkError`  | An answer exceeded its size limit. Has `.maxBytes`, `.actualBytes?` and `.status?`                                                                                                                        |
| `EsploraResponseError extends NetworkError`    | The explorer answered something that is not what was asked for, or the two explorers disagree                                                                                                             |

The codes, exported as the type `ClientErrorCode`. A minor version may add codes, so keep a default branch when you switch on one; a table typed with every code will ask for the new one.

| `code`                                 | Class                     | Meaning                                                                                                                                                              | Worth another try                       |
| -------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `OTS_CLIENT_INVALID_ARGUMENT`          | `ValidationError`         | An argument or option of the call is wrong                                                                                                                           | No                                      |
| `OTS_CLIENT_INVALID_PROOF`             | `ValidationError`         | The bytes are not a readable `.ots` file; `cause` is the error of `@otskit/core`                                                                                     | No                                      |
| `OTS_CLIENT_PROOF_TOO_LARGE`           | `ValidationError`         | The proof is over 1 MiB; nothing was read                                                                                                                            | No                                      |
| `OTS_CLIENT_PROOF_TOO_COSTLY`          | `ValidationError`         | Reading the proof would take more work than a read may; the reading was given up                                                                                     | No                                      |
| `OTS_CLIENT_STAMP_FAILED`              | `StampError`              | The answers name too few calendars                                                                                                                                   | Yes; keep `partialProof`                |
| `OTS_CLIENT_UPGRADE_FAILED`            | `UpgradeError`            | Nothing new came and at least one calendar failed                                                                                                                    | Yes                                     |
| `OTS_CLIENT_NO_CALENDAR_TO_ASK`        | `UpgradeError`            | The proof names no calendar this client may ask                                                                                                                      | No, unless `upgradeCalendars` changes   |
| `OTS_CLIENT_ABORTED`                   | `AbortError`              | The caller's signal aborted the call                                                                                                                                 |                                         |
| `OTS_CLIENT_TIMEOUT`                   | `TimeoutError`            | No answer within a time limit of the SDK                                                                                                                             | Yes                                     |
| `OTS_CLIENT_NETWORK_ERROR`             | `NetworkError`            | No response: the name did not resolve or the connection failed                                                                                                       | Yes                                     |
| `OTS_CLIENT_HTTP_ERROR`                | `NetworkError`            | The server answered with an error status (`.status`), or a success other than 200                                                                                    | See `.retryable`                        |
| `OTS_CLIENT_REDIRECT_REFUSED`          | `NetworkError`            | The server answered with a redirect, which is never followed                                                                                                         | No                                      |
| `OTS_CLIENT_ADDRESS_REFUSED`           | `NetworkError`            | The server is at an address that is not public; nothing was sent                                                                                                     | No, unless `allowPrivate…` is set       |
| `OTS_CLIENT_ADDRESS_CHECK_UNAVAILABLE` | `NetworkError`            | The runtime cannot check the address of a server before connecting; nothing was sent                                                                                 | No, unless both `allowPrivate…` are set |
| `OTS_CLIENT_ANSWER_UNREADABLE`         | `NetworkError`            | Browser only: no answer the page may read, from a server that is down or one that answered without CORS permission. How the public calendars say "not yet" to a page | Yes                                     |
| `OTS_CLIENT_INVALID_CALENDAR_RESPONSE` | `NetworkError`            | The calendar answered bytes that are not a timestamp, or a timestamp that does not fit in the proof                                                                  | No                                      |
| `OTS_CLIENT_RESPONSE_TOO_LARGE`        | `SizeLimitExceededError`  | The answer is larger than allowed                                                                                                                                    | No                                      |
| `OTS_CLIENT_CIRCUIT_OPEN`              | `CircuitBreakerError`     | The circuit of that server is open; nothing was sent                                                                                                                 | After `recoveryTimeoutMs`               |
| `OTS_CLIENT_COMMITMENT_NOT_FOUND`      | `CommitmentNotFoundError` | The calendar does not know the commitment yet                                                                                                                        | Yes                                     |
| `OTS_CLIENT_INVALID_ESPLORA_RESPONSE`  | `EsploraResponseError`    | The explorer answered something that is not what was asked for                                                                                                       | No                                      |
| `OTS_CLIENT_EXPLORERS_DISAGREE`        | `EsploraResponseError`    | The two explorers report different blocks for the same height                                                                                                        | Later, or check with your own node      |
| `OTS_CLIENT_BLOCK_NOT_FOUND`           | `NetworkError`            | The explorer has no block at that height                                                                                                                             | Later: the explorer may be behind       |
| `OTS_CLIENT_CALENDAR_NOT_ALLOWED`      | `ValidationError`         | Only in `failures` of `upgrade`: a calendar outside the client's list was not asked                                                                                  | No, unless `upgradeCalendars` changes   |
| `OTS_CLIENT_TOO_MANY_CALENDARS`        | `ValidationError`         | Only in `failures` of `upgrade`: past the 16 questions of one call                                                                                                   |                                         |

### Utility functions

```text
hashFile(path: string): Promise<Buffer>
hashBuffer(data: Uint8Array): Buffer
isVerified(result: VerificationResult): result is VerificationSuccess
```

`hashFile` reads the file as a stream and rejects with the error of `node:fs` when it cannot be read. `hashBuffer` is synchronous.

### Checking one attestation yourself

`verify()` decides which attestation and which explorers. To decide that yourself, `EsploraClient` asks one [Esplora](https://github.com/Blockstream/esplora/blob/master/API.md) explorer and `verifyTimestampAttestation` checks one attestation against it:

```ts
import { readFile } from 'node:fs/promises'
import { DetachedTimestampFile, EsploraClient, verifyTimestampAttestation } from '@otskit/client'

// Defaults to PUBLIC_ESPLORA_URL (blockstream.info). `allowPrivate: true` for one on localhost.
const explorer = new EsploraClient({
  url: 'https://mempool.space/api',
  resilience: { requestTimeoutMs: 10_000 },
})

const file = DetachedTimestampFile.deserialize(await readFile('contract.pdf.ots'))
for (const { msg, attestation } of file.timestamp.allAttestations()) {
  if (attestation.kind !== 'bitcoin') continue
  // Throws the VerificationError of @otskit/core when the block does not commit to msg
  const blockTime = await verifyTimestampAttestation(msg, attestation, explorer)
  console.log(`Block ${attestation.height}, ${new Date(blockTime * 1000).toISOString()}`)
}
```

`explorer.blockHash(height)` gives the hash of the block at a height and `explorer.rawBlockHeader(hash)` its 80-byte header, checked to be the header of that hash. Which block sits at a height is that explorer's word: nothing here asks a second one.

With a block header you already hold (fetched by your own code, or kept from before), nothing asks an explorer: `verifyAgainstRawHeader` of `@otskit/core` checks a commitment against the 80 bytes. This package does not re-export it, so add `@otskit/core` to your own dependencies. It is also what a web page uses, since the browser entry has no `verify`:

```ts
import { DetachedTimestampFile, verifyAgainstRawHeader } from '@otskit/core'

/** The time of the block, or undefined when no Bitcoin attestation of the proof at that height is in it. */
export function checkAgainstHeader(
  proof: Uint8Array,
  height: number,
  rawHeader: Uint8Array
): number | undefined {
  const file = DetachedTimestampFile.deserialize(proof)
  for (const { msg, attestation } of file.timestamp.allAttestations()) {
    if (attestation.kind !== 'bitcoin' || attestation.height !== height) continue
    try {
      return verifyAgainstRawHeader(msg, rawHeader)
    } catch (error) {
      if ((error as { code?: string }).code !== 'OTS_VERIFICATION_FAILED') throw error
    }
  }
  return undefined
}
```

Both functions tell a commitment the block does not hold with the `VerificationError` of core, code `OTS_VERIFICATION_FAILED`. The class is not exported here: tell it by `code`, never by the text. That the header is the block at that height of the chain is yours to establish: the function only checks the 80 bytes it is given.

### Constants and re-exports

| Name                                 | What it is                                                                                                                                     |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `DEFAULT_CALENDARS`                  | `readonly string[]`: the four public aggregators `stamp` submits to. Frozen                                                                    |
| `DEFAULT_RESILIENCE`                 | The default `ResilienceOptions`. Frozen at every level                                                                                         |
| `PUBLIC_ESPLORA_URL`                 | `'https://blockstream.info/api'`                                                                                                               |
| `CircuitState`                       | `CLOSED`, `OPEN`, `HALF_OPEN`                                                                                                                  |
| `DetachedTimestampFile`, `Timestamp` | The classes of `@otskit/core`, to read and walk a proof. The types `Attestation`, `BitcoinAttestation` and `PendingAttestation` come with them |

The exported types are `ClientOptions`, `OperationOptions`, `UpgradeOptions`, `ResilienceInput`, `ResilienceOptions`, `RetryOptions`, `CircuitBreakerOptions`, `BackoffStrategy`, `JitterType`, `Logger`, `UpgradeResult`, `UpgradeFailure`, `VerificationResult` and its four variants, `EsploraClientOptions`, `ClientErrorCode`, `ClientErrorOptions`, `NetworkErrorOptions` and `StampErrorOptions`.

## Module format

The package is ESM only, and CommonJS code can still `require()` it:

| Consumer                         | Needs                                                                                                             |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| ES modules                       | Nothing                                                                                                           |
| Bundlers                         | A target of `es2020` or later: `@otskit/core` uses BigInt, which a bundler cannot rewrite for older browsers      |
| CommonJS on Node.js              | Nothing (Node.js 22.12 can print an experimental warning; 22.13 and later do not)                                 |
| TypeScript compiling to CommonJS | `module: "nodenext"` with TypeScript ≥ 5.8, or `module: "node20"` with ≥ 5.9. With `node16`, use `await import()` |
| Jest in CommonJS mode            | Node.js ≥ 24.9 and `NODE_OPTIONS=--experimental-vm-modules`                                                       |

`instanceof` works between `import` and `require()`, and between the root entry and `./browser`. Two installed copies of the package are different classes; `error.code` works across them. The exported names, their signatures and the meaning of each code follow [semantic versioning](https://semver.org).

## Contributing

Contributions are welcome. Please open an issue before starting significant work so we can align on approach. [CONTRIBUTING.md](CONTRIBUTING.md) has the details.

```bash
git clone https://github.com/OTSkit/OTSkit-client.git
cd OTSkit-client
npm install
npm test          # unit + integration tests
npm run lint      # ESLint
npm run build     # tsup → dist/
```

The test suite uses [Vitest](https://vitest.dev), [MSW](https://mswjs.io) for HTTP mocking, and [fast-check](https://fast-check.dev) for property-based testing. The tests run in Node.js; `npm run browser:check` runs the fetch transport and the file hashing in a real Chrome (set `CHROME_PATH` if it is not in the usual place). Neither reaches the public network, and a test that tries to fails: `npm run live:check` runs the client against the public calendars and explorers, and CI does so once a week. After a build, `node scripts/docs-smoke.mjs` compiles every example of this README, of the migration guide and of the doc comments against the packed package.

```bash
npm test                    # run all tests once
npm run test:watch          # watch mode
npm run coverage            # with coverage report; fails under 99% lines and statements, 97% branches, 100% functions
npm run mutation            # mutation testing (minutes); fails under a 90% score
```

This repository uses [Conventional Commits](https://www.conventionalcommits.org). Releases are automated via [semantic-release](https://semantic-release.gitbook.io).

## Security

To report a vulnerability, follow the [security policy](https://github.com/OTSkit/OTSkit-client/blob/main/SECURITY.md): it gives the private channel, the versions that receive fixes and what is in scope.

## Links

- [OpenTimestamps Protocol](https://opentimestamps.org)
- [@otskit/core](https://github.com/OTSkit/OTSkit-core) — the proof format this SDK is built on
- [npm Package](https://www.npmjs.com/package/@otskit/client)
- [Issue Tracker](https://github.com/OTSkit/OTSkit-client/issues)

## Support

For bug reports and questions, open a [GitHub issue](https://github.com/OTSkit/OTSkit-client/issues). For commercial support or integration consulting, contact [alex@alexalves87.dev](mailto:alex@alexalves87.dev?subject=OTSkit%20integration).

## License

MIT © OTSkit contributors — see [LICENSE](LICENSE).
