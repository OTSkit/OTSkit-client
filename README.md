<p align="center">
  <img src=".github/otskit-client-header.png" alt="OTSkit Client" width="480" />
</p>

# @otskit/client

> TypeScript/JavaScript client for OpenTimestamps with enterprise-grade resilience patterns

[![CI](https://github.com/OTSkit/OTSkit-client/actions/workflows/ci.yml/badge.svg)](https://github.com/OTSkit/OTSkit-client/actions/workflows/ci.yml)
[![CodeQL](https://github.com/OTSkit/OTSkit-client/actions/workflows/codeql.yml/badge.svg)](https://github.com/OTSkit/OTSkit-client/actions/workflows/codeql.yml)
[![npm version](https://img.shields.io/npm/v/@otskit/client.svg)](https://www.npmjs.com/package/@otskit/client)
[![npm downloads](https://img.shields.io/npm/dt/@otskit/client.svg)](https://www.npmjs.com/package/@otskit/client)
[![TypeScript](https://img.shields.io/badge/TypeScript-6-blue.svg)](https://www.typescriptlang.org/)
[![Node ≥22.12](https://img.shields.io/badge/node-%3E%3D22.12-brightgreen)](https://nodejs.org)
[![Coverage](https://codecov.io/gh/OTSkit/OTSkit-client/branch/main/graph/badge.svg)](https://codecov.io/gh/OTSkit/OTSkit-client)
[![Quality Gate](https://sonarcloud.io/api/project_badges/measure?project=OTSkit_OTSkit-client&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=OTSkit_OTSkit-client)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

`@otskit/client` is a client SDK for submitting, upgrading, and verifying [OpenTimestamps](https://opentimestamps.org) proofs. It sits on top of [@otskit/core](https://github.com/OTSkit/OTSkit-core) — the low-level protocol engine — and wraps it in a high-level API with production-ready resilience patterns built in.

> This is an independent implementation of the OpenTimestamps protocol. It is not affiliated with, endorsed by, or maintained by the OpenTimestamps project.

## Features

### Complete OpenTimestamps Workflow
- **`stamp()`** — Hash your data, build a Merkle tree with a secure nonce, and submit to multiple calendar servers simultaneously
- **`upgrade()`** — Query calendars for Bitcoin confirmations and merge them into the pending proof
- **`verify()`** — Verify a completed proof against the Bitcoin blockchain via Esplora

### Enterprise-Grade Resilience
- **Circuit Breaker (opt-in)** — Per-server isolation for processes that keep asking the same servers; off by default
- **Exponential Backoff** — Three strategies (`exponential`, `linear`, `constant`) with three jitter modes (`full`, `equal`, `none`)
- **Two time limits** — `requestTimeoutMs` (one request to one server, retries included) and `attemptTimeoutMs` (each attempt). For a limit on the whole call, pass `AbortSignal.timeout(ms)` as `signal`
- **Threshold Submissions** — `stamp()` requires N-of-M successful submissions (default 2-of-4); configurable
- **Retries only what may pass** — A failed connection, an attempt that timed out and HTTP 408, 429, 500, 502, 503, 504; any other answer is final. `Retry-After` is honoured when it fits in `requestTimeoutMs`

### Developer Experience
- **TypeScript-first** — Strict types throughout; full IntelliSense for every option and error
- **Node.js 22.12+** (tested on 22, 24 and 26) — Requires Node.js; uses native `crypto`, `dns`, and `net` APIs not available in browsers or edge runtimes
- **Tree-shakeable** — Dual ESM/CJS build; `@otskit/core` is the only runtime dependency, no third-party packages
- **`AbortSignal` support** — Cancel any call, per call or for the whole client; a cancelled call rejects with `AbortError` (`OTS_CLIENT_ABORTED`)
- **Observable** — Drop-in `Logger` interface compatible with `console`, `pino`, `winston`, etc.
- **Built-in SHA-256 helpers** — `hashFile()` and `hashBuffer()` so you don't need to wire up `crypto` yourself

---

> **Note on confirmation times:** After `stamp()`, the proof is `pending` — registered with calendar servers but not yet anchored to Bitcoin. Confirmations typically arrive within **~60 minutes**, but can take **several hours** during network congestion. Call `upgrade()` periodically to check; a pending proof is not a failed proof — an `UpgradeError` simply means the blockchain hasn't confirmed yet.

---

## Installation

```bash
npm install @otskit/client
```

`@otskit/core` is a regular dependency and installs automatically; no separate install is needed.

---

## Quick Start

```typescript
import { OpenTimestampsClient, hashFile } from '@otskit/client'
import { writeFileSync } from 'fs'

const client = new OpenTimestampsClient()

// 1. Hash the file you want to timestamp
const hash = await hashFile('contract.pdf')

// 2. Submit to calendars → get a pending .ots proof
const pendingProof = await client.stamp(hash)
writeFileSync('contract.pdf.ots', pendingProof)
console.log('Proof saved — Bitcoin confirmation usually arrives in ~60 minutes.')

// 3. Later: query calendars for a Bitcoin confirmation
const upgradedProof = await client.upgrade(pendingProof)
writeFileSync('contract.pdf.ots', upgradedProof)

// 4. Verify the completed proof
const result = await client.verify(upgradedProof, hash)
if (result.status === 'verified') {
  console.log(`The explorers report the proof in Bitcoin block ${result.blockHeight} (${result.blockHash})`)
  console.log(`Block time: ${new Date(result.blockTime * 1000).toISOString()}`)
} else {
  console.error(`Not confirmed (${result.status}): ${result.reason}`)
}
```

---

## Usage

### Hashing files and data

Use the built-in helpers to compute SHA-256 without importing `crypto` yourself:

```typescript
import { hashFile, hashBuffer } from '@otskit/client'

// From a file path (streaming — safe for large files)
const hash = await hashFile('contract.pdf')

// From bytes already in memory
const hash = hashBuffer(Buffer.from('hello world'))
const hash = hashBuffer(new Uint8Array([...]))
```

Both return a 32-byte `Buffer` ready to pass directly to `stamp()`.

### Stamping data

`stamp()` accepts either a 32-byte `Buffer` or a 64-character hex string:

```typescript
// From hashFile / hashBuffer
const proof = await client.stamp(await hashFile('contract.pdf'))

// Or a hex string
const proof = await client.stamp('a'.repeat(64))
```

Internally, `stamp()` prepends a 16-byte cryptographic nonce to each submission, builds a Merkle tree over all concurrent submissions, and serializes the result as a standard `.ots` file.

### Upgrading a pending proof

Call `upgrade()` periodically until Bitcoin confirms the timestamp. It queries only the calendars embedded in the proof (validated against a whitelist), so your `calendars` option does not affect this step.

```typescript
import { UpgradeError } from '@otskit/client'

try {
  const upgradedProof = await client.upgrade(pendingProof)
  // Save and stop polling
} catch (err) {
  if (err instanceof UpgradeError) {
    // No calendar has a Bitcoin confirmation yet — try again later
    console.log('Not confirmed yet, retry in 5 minutes')
  }
}
```

### Verifying a proof

`verify()` asks a block explorer which block sits at the height the proof names, and checks the proof against the merkle root in that block's header. Passing `originalDataHash` adds an extra integrity check that the proof was created for that specific hash.

**What `verified` means.** The proof commits to the block that the explorer reports. By default two independent public explorers are asked, blockstream.info and mempool.space, and both must report the same block hash; if they disagree, or the second one cannot be reached, the result is not `verified`. With `esploraUrl`, only that explorer is asked. The SDK does not check proof of work, confirmations or membership in the best chain: that part is the explorers' word. For an independent check, compare `result.blockHash` with a Bitcoin node you run (`bitcoin-cli getblockhash <height>`), or point `esploraUrl` at an explorer backed by your own node. `blockTime` is the time the miner wrote in the header, usually accurate to within a few hours.

```typescript
const result = await client.verify(proof, originalHash)

switch (result.status) {
  case 'verified':
    console.log(result.blockHeight)  // Bitcoin block number
    console.log(result.blockHash)    // Hash of that block, to check against your own node
    console.log(result.blockTime)    // Unix timestamp of the block
    break
  case 'pending':
    console.log(result.code)         // A calendar has still to confirm — upgrade() again later
    break
  case 'invalid':
    console.log(result.code)         // Every check was made and contradicts the proof
    break
  case 'indeterminate':
    console.log(result.code)         // The check could not be completed; the proof remains unknown
    break
}
```

`verify()` answers with a `VerificationResult` for anything it can say about the proof, bytes that are not an `.ots` file included (`invalid`, `OTS_CLIENT_INVALID_PROOF`). It throws only for a wrong call (`ValidationError`, `OTS_CLIENT_INVALID_ARGUMENT`), when the signal aborts it, or on a failure of the SDK itself. It does not contact calendars: for a `pending` proof, call `upgrade()` and verify what it returns. A proof whose file was hashed with SHA-1 or RIPEMD-160 is `indeterminate` (`OTS_CLIENT_WEAK_HASH`): its attestation is not checked. The four states are distinct on purpose: only `verified` means the explorers report a Bitcoin block that commits to the proof (see above for what is and is not checked), and `indeterminate` says nothing either way: `invalid` is only returned when every Bitcoin attestation was compared with its block and none matches. Each of the three carries a stable `code` and a `reason` for people; with several Bitcoin attestations, the lowest block that verifies is the one reported. For a plain check, the exported `isVerified(result)` type guard narrows to the success variant.

### Error handling

```typescript
import {
  StampError,
  UpgradeError,
  ValidationError,
  NetworkError,
  CircuitBreakerError,
} from '@otskit/client'

try {
  await client.stamp(hash)
} catch (err) {
  if (err instanceof ValidationError) {
    // Invalid hash format
  } else if (err instanceof StampError) {
    // Not enough calendars accepted the submission
    console.log(`Succeeded: ${err.successfulSubmissions.map(s => s.calendar)}`)
    console.log(`Failed:    ${err.failedSubmissions.map(s => s.calendar)}`)
  } else if (err instanceof CircuitBreakerError) {
    // A calendar is isolated due to repeated failures
  } else if (err instanceof NetworkError) {
    console.log(`HTTP status: ${err.status}`) // undefined for non-HTTP errors
  }
}
```

### Cancellation with AbortController

You can cancel one call, give it a time limit, or cancel everything a client is doing:

```typescript
// One call
const controller = new AbortController()
const proof = await client.stamp(hash, { signal: controller.signal })

// A time limit for the whole call (the resilience limits are per request, not per call)
const result = await client.verify(proof, hash, { signal: AbortSignal.timeout(20_000) })

// Every call of a client, in flight or made later
const clientController = new AbortController()
const client = new OpenTimestampsClient({ signal: clientController.signal })
clientController.abort()
```

A cancelled call rejects with `AbortError` (`code: 'OTS_CLIENT_ABORTED'`), whatever it was doing and also when the signal was aborted before the call. `error.cause` is the reason the signal gave, unchanged: the platform's `AbortError` for a plain `abort()`, its `TimeoutError` for `AbortSignal.timeout()`, or the value passed to `abort(reason)`. A call with its own signal is cancelled by either that signal or the client's. Cancelling returns nothing, even if `stamp()` already had enough calendars: those calendars did receive the digest.

A server that does not answer within the SDK's own limits is a different failure, `TimeoutError` (`code: 'OTS_CLIENT_TIMEOUT'`): it counts against that server only, so it appears in `StampError.failedSubmissions`, in `failures` of `upgrade()` or as the `code` of an `indeterminate` verification, and the call goes on with the other servers.

### Observability with a logger

Any object with `debug`, `info`, `warn`, and `error` methods works:

```typescript
import pino from 'pino'

const client = new OpenTimestampsClient({
  logger: pino({ level: 'debug' }),
})
```

Using `console` directly:

```typescript
const client = new OpenTimestampsClient({ logger: console })
```

What the log lines hold: the servers contacted, HTTP statuses, error codes, block heights and timings. They never hold the digest you stamp or the commitment a calendar is asked about (record those yourself if you need them), nor any text a server sent: an error message carries the status number only, and a refused redirect names the two servers. `warn` is for an operation that did not do what it was asked; a calendar that answers "not yet" is `debug`. Nothing is logged at `error`.

### Limits

A proof given to `upgrade` or `verify` is read up to 1 MiB (`OTS_CLIENT_PROOF_TOO_LARGE`: `upgrade` throws it, `verify` returns it as `indeterminate`). One `upgrade` call asks 16 calendars at most, all at the same time and each once per commitment; a calendar left out, or one outside the client's list, is in `failures` with `OTS_CLIENT_TOO_MANY_CALENDARS` or `OTS_CLIENT_CALENDAR_NOT_ALLOWED`, and does not make the call fail. No operation has a time limit of its own beyond the per-request ones: pass `AbortSignal.timeout(ms)` as `signal` to bound a whole call.

### Monitoring circuit breakers

The circuit breaker is off by default; these report `undefined` until it is enabled with
`resilience: { circuitBreaker: { enabled: true } }`.

```typescript
const state = client.getCircuitState('https://alice.btc.calendar.opentimestamps.org')
// 'CLOSED' | 'OPEN' | 'HALF_OPEN' | undefined

// Manually recover a calendar after a known incident
client.resetCircuit('https://alice.btc.calendar.opentimestamps.org')

// Reset all calendars at once
client.resetAllCircuits()
```

---

## Configuration

### `ClientOptions`

```typescript
const client = new OpenTimestampsClient({
  // Calendar servers to submit to (default: the four public OTS calendars)
  calendars: [
    'https://alice.btc.calendar.opentimestamps.org',
    'https://bob.btc.calendar.opentimestamps.org',
    'https://finney.calendar.eternitywall.com',
    'https://btc.calendar.catallaxy.com',
  ],

  // How many calendars must succeed for stamp() to resolve (default: 2)
  minimumSuccessfulSubmissions: 2,

  // Resilience configuration (see below)
  resilience: { ... },

  // Logger implementing { debug, info, warn, error }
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

`calendars`, `upgradeCalendars` and `esploraUrl` are base URLs: `https`, with no credentials, query or fragment (a path such as `/api` is kept). Anything else is rejected when the client is built.

In Node, a connection is only opened to a public address. Private, loopback, link-local and otherwise reserved addresses ([IANA special-purpose registries](https://www.iana.org/assignments/iana-ipv4-special-registry/)) are refused, whether the URL carries the address or a name that resolves to it. The check is made on the address each connection is opened to, so a name that changes after being checked gains nothing (DNS rebinding), and redirects are never followed. A refused server fails with `NetworkError` `OTS_CLIENT_ADDRESS_REFUSED` and nothing is sent to it; in `stamp()` it is one failed calendar among the others.

For a calendar or an explorer of your own on localhost or on the local network, set `allowPrivateCalendars` or `allowPrivateEsplora`. Each opens only its own kind of server and also allows `http://` for it. With `allowPrivateCalendars`, a public calendar whose name resolved to a private address would be contacted too.

This does not know your network: an address that is public and also routed inside your organisation passes. If the URLs come from your users, keep an egress filter as well. In a browser a page cannot see or choose addresses; there the client only talks to the public calendars.

### `ResilienceOptions`

All fields are optional — unspecified fields fall back to the defaults shown.

```typescript
resilience: {
  // Time limit of one request to one server, its retries and waits included (ms).
  // A call makes several requests: this is not a limit for the call.
  requestTimeoutMs: 30_000, // default

  // Time limit of each attempt, from sending it to the last byte of the answer (ms).
  // Resolving the server's name is part of the attempt.
  attemptTimeoutMs: 5_000,  // default

  retries: {
    enabled: true,          // default
    maxAttempts: 3,         // default

    backoff: {
      strategy: 'exponential', // 'exponential' | 'linear' | 'constant'
      initialDelayMs: 200,     // default
      maxDelayMs: 5_000,       // default; caps the computed delay (0 = no wait)
      jitter: 'full',          // 'full' | 'equal' | 'none'
    },
  },

  circuitBreaker: {
    enabled: false,           // default: off
    failureThreshold: 5,      // consecutive failed requests before OPEN (default)
    recoveryTimeoutMs: 15_000,// time in OPEN before one probe is let through (default)
  },
}
```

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

| Strategy | Delay formula |
|---|---|
| `exponential` | `initialDelayMs × 2^(attempt - 1)` |
| `linear` | `initialDelayMs × attempt` |
| `constant` | `initialDelayMs` |

**Jitter modes:**

| Mode | Effect |
|---|---|
| `full` | Random value in `[0, delay]` — best for thundering-herd prevention |
| `equal` | Random value in `[delay/2, delay]` |
| `none` | Deterministic delay |

**Circuit breaker states:**

```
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

---

## API Reference

### `OpenTimestampsClient`

#### Constructor

```typescript
new OpenTimestampsClient(options?: ClientOptions)
```

#### `stamp(hash, options?): Promise<Buffer>`

Submits the hash to configured calendars and returns a serialized `.ots` proof.

| Parameter | Type | Description |
|---|---|---|
| `hash` | `Buffer \| string` | SHA-256 hash (32-byte Buffer or 64-char hex string) |
| `options.signal` | `AbortSignal` | Cancels this call (rejects with `AbortError`); the client-level signal still applies |

Throws `ValidationError` if the hash format is invalid.  
Throws `StampError` if the answers name fewer than `minimumSuccessfulSubmissions` different calendars. An answer counts once and so does a calendar: the same URL twice, or an aggregator next to the calendar behind it, are one. An answer with no pending or Bitcoin attestation, or one that does not fit in a proof, is a failed submission of that calendar. When at least one answer arrived, `error.partialProof` is a complete `.ots` with it: a proof of that moment with fewer calendars than you asked for, which `upgrade()` takes.

#### `upgrade(proof, options?): Promise<Buffer>`

Queries the calendars referenced in the proof for Bitcoin confirmations. Returns the updated proof if at least one calendar confirmed; otherwise throws `UpgradeError`.

| Parameter | Type | Description |
|---|---|---|
| `proof` | `Buffer` | Serialized `.ots` proof as returned by `stamp()` |
| `options.signal` | `AbortSignal` | Cancels this call (rejects with `AbortError`); the client-level signal still applies |

Throws `ValidationError` if the proof is malformed.  
Throws `UpgradeError` if no calendar has confirmed the timestamp yet.

#### `verify(proof, originalDataHash?, options?): Promise<VerificationResult>`

Verifies a completed proof against the Bitcoin block the explorers report. Invalid, unreadable and incomplete proofs are returned as a result, not thrown. `options.signal` cancels the call: the promise rejects with `AbortError`.

| Parameter | Type | Description |
|---|---|---|
| `proof` | `Buffer` | Completed `.ots` proof with a Bitcoin attestation |
| `originalDataHash` | `Buffer \| string \| undefined` | If provided, also checks that the proof was created for this hash |

Returns `VerificationResult`:

```typescript
{
  valid: boolean
  blockHeight?: number   // Bitcoin block number
  blockHash?: string     // Block hash (hex)
  timestamp?: number     // Unix epoch of the block
  error?: string         // Set when valid is false
}
```

#### `getCircuitState(calendarUrl): CircuitState | undefined`

Returns the current state of the circuit breaker for a calendar URL (`'CLOSED'`, `'OPEN'`, `'HALF_OPEN'`, or `undefined` if not yet initialized).

#### `resetCircuit(calendarUrl): void`

Manually resets the circuit breaker for a calendar. Use this after a known outage is resolved.

#### `resetAllCircuits(): void`

Resets all circuit breakers across all calendars.

---

### Errors

All errors extend `OpenTimestampsClientError extends Error`.

| Class | When |
|---|---|
| `ValidationError` | Invalid input (bad hash format, malformed proof, invalid URL) |
| `StampError` | `stamp()` did not reach `minimumSuccessfulSubmissions`, or no calendar could be used. Has `.successfulSubmissions`, `.failedSubmissions` and, when something arrived, `.partialProof` |
| `UpgradeError` | No calendar confirmed the timestamp yet |
| `AbortError` | The caller's signal aborted the call (`OTS_CLIENT_ABORTED`). `.cause` is the signal's reason |
| `NetworkError` | A server could not be reached, was at an address the client does not connect to (`OTS_CLIENT_ADDRESS_REFUSED`), its answer could not be used, or (in a browser) the server answered without CORS permission and the page cannot read it (`OTS_CLIENT_ANSWER_UNREADABLE`: how the public calendars say "not yet" to a page; `upgrade()` lists it in `failures` and still resolves). Has `.status?`, `.retryable?` (`true` for a failure that may pass) and `.retryAfterMs?` (what `Retry-After` asked) |
| `TimeoutError extends NetworkError` | A server did not answer within `requestTimeoutMs` or `attemptTimeoutMs` (`OTS_CLIENT_TIMEOUT`) |
| `CircuitBreakerError extends NetworkError` | Request rejected because the circuit is OPEN, or probing with another request. Only with the circuit breaker enabled |
| `CommitmentNotFoundError extends NetworkError` | Calendar returned 404 for a commitment |
| `SizeLimitExceededError extends NetworkError` | A response exceeded its size limit (10 000 bytes for a calendar). Has `.maxBytes`, `.actualBytes?` and `.status?` |
| `EsploraResponseError extends NetworkError` | Esplora returned an invalid, malformed, or oversized response |

---

### Utility functions

#### `hashFile(path): Promise<Buffer>`

Returns the SHA-256 hash of a file as a 32-byte `Buffer`. Reads the file as a stream — safe for large files.

```typescript
import { hashFile } from '@otskit/client'

const hash = await hashFile('contract.pdf')
const proof = await client.stamp(hash)
```

#### `hashBuffer(data): Buffer`

Returns the SHA-256 hash of a `Buffer` or `Uint8Array` synchronously.

```typescript
import { hashBuffer } from '@otskit/client'

const hash = hashBuffer(Buffer.from('my data'))
```

---

### Advanced exports

These are available for custom integrations and advanced use cases.

#### `CalendarClient`

Low-level client for a single OTS calendar server.

```typescript
import { CalendarClient, ResilientNetworkLayer, DEFAULT_RESILIENCE } from '@otskit/client'

const network = new ResilientNetworkLayer(DEFAULT_RESILIENCE)
const calendar = new CalendarClient('https://alice.btc.calendar.opentimestamps.org', network)

const timestamp = await calendar.submit(digest)       // POST /digest
const upgraded  = await calendar.getTimestamp(digest) // GET /timestamp/:hex
```

#### `EsploraClient`

Client for querying a Bitcoin block explorer compatible with the [Esplora API](https://github.com/Blockstream/esplora/blob/master/API.md).

```typescript
import { EsploraClient, ResilientNetworkLayer, DEFAULT_RESILIENCE, PUBLIC_ESPLORA_URL } from '@otskit/client'

const network = new ResilientNetworkLayer(DEFAULT_RESILIENCE)
const esplora = new EsploraClient(network, { url: PUBLIC_ESPLORA_URL })

const blockHash   = await esplora.blockHash(850_000)         // → hex string
const blockHeader = await esplora.block(blockHash)           // → { merkleroot, time }
```

#### `verifyTimestampAttestation`

Verifies a single `Attestation` (Bitcoin or Litecoin) against a block explorer.

```typescript
import { verifyTimestampAttestation } from '@otskit/client'

const blockTime = await verifyTimestampAttestation(digest, attestation, esploraClient)
```

#### `UrlWhitelist`

Wildcard URL allowlist used internally to validate calendar URLs in upgrade proofs.

```typescript
import { UrlWhitelist } from '@otskit/client'

const wl = new UrlWhitelist([
  'https://*.calendar.opentimestamps.org',
  'https://my-calendar.example.com',
])

wl.contains('https://alice.btc.calendar.opentimestamps.org') // true
wl.contains('https://evil.example.com')                      // false
```

#### `ResilientNetworkLayer`

The full timeout + retry + circuit-breaker stack as a standalone class.

```typescript
import { ResilientNetworkLayer, DEFAULT_RESILIENCE } from '@otskit/client'

const network = new ResilientNetworkLayer(DEFAULT_RESILIENCE, logger)
const response = await network.request(calendarUrl, {
  url: 'https://...',
  method: 'POST',
  headers: { 'Content-Type': 'application/octet-stream' },
  body: new Uint8Array([...]),
})
// response.data: Uint8Array, response.ok: boolean, response.status: number
```

#### Constants

```typescript
import {
  DEFAULT_CALENDARS,           // string[] — the four public OTS calendars
  DEFAULT_RESILIENCE,          // ResilienceOptions — default timeout/retry/cb config
  DEFAULT_CALENDAR_WHITELIST,  // UrlWhitelist — trusted calendar domains for upgrade
  DEFAULT_AGGREGATORS,         // string[] — OTS aggregator pool URLs
  PUBLIC_ESPLORA_URL,          // 'https://blockstream.info/api'
  MAX_CALENDAR_RESPONSE_SIZE,  // 10_000 (bytes)
  MAX_ESPLORA_RESPONSE_SIZE,   // 100_000 (bytes)
} from '@otskit/client'
```

---

## Contributing

Contributions are welcome. Please open an issue before starting significant work so we can align on approach.

### Setup

```bash
git clone https://github.com/OTSkit/OTSkit-client.git
cd OTSkit-client
npm install
npm test        # unit + integration tests
npm run lint    # ESLint
npm run build   # tsup → dist/
```

### Testing

The test suite uses [Vitest](https://vitest.dev), [MSW](https://mswjs.io) for HTTP mocking, and [fast-check](https://fast-check.dev) for property-based testing. The tests run in Node.js; `npm run browser:check` runs the fetch transport and the file hashing in a real Chrome (set `CHROME_PATH` if it is not in the usual place). Neither reaches the network, and a test that tries to fails: `npm run live:check` runs the client against the public calendars and explorers, and CI does so once a week.

```bash
npm test                    # run all tests once
npm run test:watch          # watch mode
npm run coverage            # with coverage report; fails under 99% lines and statements, 97% branches, 100% functions
npm run mutation            # mutation testing (minutes); fails under a 90% score
```

### Commit convention

This repository uses [Conventional Commits](https://www.conventionalcommits.org). Releases are automated via [semantic-release](https://semantic-release.gitbook.io).

### Code style

- TypeScript strict mode
- ESLint + Prettier (run `npm run format` before pushing)
- Fail-closed: all external input is validated at the boundary
- No third-party runtime dependencies (`@otskit/core` is the only dependency)

---

## Security

To report a vulnerability, follow the [security policy](https://github.com/OTSkit/OTSkit-client/blob/main/SECURITY.md): it gives the private channel, the versions that receive fixes and what is in scope.

## Links

- [OpenTimestamps Protocol](https://opentimestamps.org)
- [@otskit/core](https://github.com/OTSkit/OTSkit-core) — Protocol engine used by this SDK
- [npm Package](https://www.npmjs.com/package/@otskit/client)
- [Issue Tracker](https://github.com/OTSkit/OTSkit-client/issues)

## License

MIT © OTSkit contributors — see [LICENSE](LICENSE).
