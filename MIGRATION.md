# Migrating from 0.7 to 2.0

2.0 is the first version with a stable API. It is built on
[`@otskit/core` 1.0](https://github.com/OTSkit/OTSkit-core/blob/main/MIGRATION.md) and comes
after 0.7.2: the 1.0.x versions on npm were published by mistake and never supported.

This guide compares 0.7.2 with 2.0.0 and is ordered by what you have to do. Sections 1 to 4
touch almost every application; the rest depend on what you use. The code blocks are compiled
against the package on every change.

## What does not fail by itself

Most of what changed stops a TypeScript build or throws on the first call. These keep
running and give another result:

- `upgrade()` resolves when no calendar has a confirmation yet. Code that took a resolved
  call for a complete proof now stores a pending one as final, and `Uint8Array.from(result)`
  is an empty array (section 2).
- `result.status === 'network_error'` is never true: the status is `indeterminate`, which
  also takes the weak-hash and Litecoin-only proofs that were `invalid` and `pending`
  (section 3).
- The circuit breaker is off, and `DEFAULT_CALENDARS` are the aggregators (section 4).
- A test that replaces `globalThis.fetch` no longer intercepts anything: its requests go to
  the real servers (section 1).
- Alerts that match the old log lines stop matching (section 9).
- `upgrade` can return other bytes for the same proof: a `.ots` identified by its hash looks
  like a new file (section 10).

In JavaScript without type checking, a removed method is only found when its line runs. Check
the code once with `npx tsc --noEmit --allowJs --checkJs --types node` and your files, with
`typescript` and `@types/node` installed: it reports the removed names, the old options and
the old status. Do not let CI pass when the test step fails.

## 1. Loading the package

| 0.7                                                               | 2.0                                                        |
| ----------------------------------------------------------------- | ---------------------------------------------------------- |
| Node.js ≥ 20                                                      | Node.js ≥ 22.12                                            |
| Two builds: `dist/index.js` (ESM) and `dist/index.cjs` (CommonJS) | One ESM build. `import` and `require()` load the same copy |
| `@otskit/client/browser` only by `import`                         | Also by `require()`                                        |

- CommonJS code keeps working with `require('@otskit/client')` on Node.js ≥ 22.12.
- TypeScript compiling to CommonJS needs `module: "nodenext"` (TypeScript ≥ 5.8) or
  `module: "node20"` (≥ 5.9). With `node16`, use `await import('@otskit/client')`.
- Jest in CommonJS mode needs Node.js ≥ 24.9 and `NODE_OPTIONS=--experimental-vm-modules`.
- A bundler needs a target of `es2020` or later: `@otskit/core` 1.0 uses BigInt, which a
  bundler cannot rewrite for older browsers.
- A class from `import` and the same class from `require()` are now one class, so
  `instanceof` works across the two.
- Deno runs the root entry from 2.7.13 (`npm:@otskit/client`). 0.x also ran on earlier Deno,
  on Supabase Edge Functions and on Cloudflare Workers, because it sent with `fetch`. Those
  cannot check the address of a server, so 2.0 sends nothing there
  (`OTS_CLIENT_ADDRESS_CHECK_UNAVAILABLE`) unless the client is built with both
  `allowPrivateCalendars: true` and `allowPrivateEsplora: true`, without the address check.
- In Node the client sends through `node:http` and `node:https`, not `fetch`: a test that
  replaces `globalThis.fetch` no longer sees its requests. Point the client at a local server
  instead (`allowPrivateCalendars`, `allowPrivateEsplora`).

## 2. `upgrade()` returns an object, and "not yet" is not an error

| 0.7                                                           | 2.0                                                                                                                                                                                                                                             |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Resolves with the proof bytes                                 | Resolves with `{ proof, complete, changed, failures }`                                                                                                                                                                                          |
| Throws `UpgradeError` when no calendar has a confirmation yet | Resolves with `complete: false, changed: false`                                                                                                                                                                                                 |
| `UpgradeError` means "not yet"                                | `UpgradeError` means the round failed: nothing new came and a calendar failed (`OTS_CLIENT_UPGRADE_FAILED`, see `error.failures`), or the proof names no calendar that may be asked (`OTS_CLIENT_NO_CALENDAR_TO_ASK`: asking again cannot help) |
| A proof with a Litecoin attestation is complete               | Only a Bitcoin attestation makes a proof complete                                                                                                                                                                                               |

```ts
import { readFile, writeFile } from 'node:fs/promises'
import { OpenTimestampsClient, UpgradeError } from '@otskit/client'

const client = new OpenTimestampsClient()
const path = 'contract.pdf.ots'

// 0.7: const upgraded = await client.upgrade(pending); await writeFile(path, upgraded)
try {
  const { proof, complete, changed } = await client.upgrade(await readFile(path))
  if (changed) await writeFile(path, proof)
  console.log(complete ? 'Bitcoin attestation received' : 'Not yet: ask again later')
} catch (error) {
  if (!(error instanceof UpgradeError)) throw error
  if (error.code === 'OTS_CLIENT_NO_CALENDAR_TO_ASK') console.log('Stop asking for this proof')
  else console.log('The calendars failed: ask again later', error.failures)
}
```

- Keep `result.proof`, not the result. Code that still treats the result as the bytes does not
  always fail: `Buffer.from(result)` throws, `verify(result)` rejects with `ValidationError`,
  and `Uint8Array.from(result)` gives an empty array without a word.
- `complete` says the proof holds a Bitcoin attestation. Nothing was checked against the
  chain: only `verify()` does that.
- `failures` can hold entries in a round that went well: a calendar the proof names outside
  the client's list (`OTS_CLIENT_CALENDAR_NOT_ALLOWED`), one past the 16 questions of a call
  (`OTS_CLIENT_TOO_MANY_CALENDARS`) and, in a browser, a calendar that gave no answer the page
  may read (`OTS_CLIENT_ANSWER_UNREADABLE`). Of the calendars that were not asked it holds the
  first 16: when the proof names more, the message of the last of them says how many.
- A proof that already holds a Bitcoin attestation is returned as a copy, with no request.
- Every pending calendar of the proof is asked (up to the 16 questions of a call, the first
  16 of the proof every time), at the same time, also the ones below a node
  that already has an attestation. A proof over 1 MiB is refused
  (`ValidationError`, `OTS_CLIENT_PROOF_TOO_LARGE`), and so is one that would take more work
  to read than a read may (`OTS_CLIENT_PROOF_TOO_COSTLY`).
- The proof returned can always be read again: a calendar answer that would make it too deep,
  larger than 1 MiB or too costly to read is in `failures`
  (`OTS_CLIENT_INVALID_CALENDAR_RESPONSE`), and the answers of the other calendars are kept.
- The constructor of `UpgradeError` is `(message, failures?, options?)`.

## 3. `verify()` results

| 0.7                                                                         | 2.0                                                                                                                                                                      |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Status `network_error`, type `VerificationNetworkError`                     | Status `indeterminate`, type `VerificationIndeterminate`                                                                                                                 |
| `pending`, `invalid` and `network_error` carry `reason`                     | They also carry a required `code`. `code` is the contract; `reason` is for people and may change                                                                         |
| `blockHash` optional, never set                                             | `blockHash` always set on `verified`                                                                                                                                     |
| Bytes that are not a proof throw `ValidationError`                          | Resolve with `invalid`, `OTS_CLIENT_INVALID_PROOF`                                                                                                                       |
| A file hashed with SHA-1 or RIPEMD-160 is `invalid`                         | `indeterminate`, `OTS_CLIENT_WEAK_HASH`                                                                                                                                  |
| A proof with only Litecoin or unknown attestations is `pending`             | `indeterminate`, `OTS_CLIENT_NO_BITCOIN_ATTESTATION`. `pending` is only for a proof that names a calendar still to confirm                                               |
| A mismatched attestation next to one that could not be checked is `invalid` | `indeterminate`. `OTS_CLIENT_ATTESTATION_MISMATCH` is only given when every Bitcoin attestation was compared with its block                                              |
| With several Bitcoin attestations, the first in the file that verifies      | The lowest block that verifies. If a lower block could not be checked, the result is `indeterminate`, not a higher block                                                 |
| One explorer (blockstream.info)                                             | Two: mempool.space must report the same block hash, or the result is `indeterminate`. Allow that host in your egress rules, or set `esploraUrl` to ask a single explorer |
| `verify(proof, hash?)`                                                      | `verify(proof, hash?, { signal })`                                                                                                                                       |
| A cancelled verification resolves with `network_error`                      | It rejects with `AbortError`                                                                                                                                             |

```ts
import { readFile } from 'node:fs/promises'
import { OpenTimestampsClient } from '@otskit/client'

const client = new OpenTimestampsClient()
const result = await client.verify(await readFile('contract.pdf.ots'))

switch (result.status) {
  case 'verified':
    console.log(result.blockHeight, result.blockHash, result.blockTime)
    break
  case 'pending': // upgrade() later
  case 'invalid': // asking again will not change it
  case 'indeterminate': // was 'network_error': the check could not be completed
    console.log(result.status, result.code, result.reason)
    break
}
```

No version had `result.valid`: only `status === 'verified'`, or `isVerified(result)`, says the
proof was checked against the chain.

## 4. Options

| 0.7                                                                                     | 2.0                                                                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resilience.totalTimeoutMs`                                                             | `resilience.requestTimeoutMs`: one request to one server, retries included. The old name is rejected                                                                                                                                    |
| `resilience.connectTimeoutMs`                                                           | `resilience.attemptTimeoutMs`: each attempt, body included. The old name is rejected                                                                                                                                                    |
| Circuit breaker on                                                                      | Off. Pass `resilience: { circuitBreaker: { enabled: true } }` to keep it                                                                                                                                                                |
| `circuitBreaker.halfOpenMaxAttempts`                                                    | Rejected: one probe is always sent                                                                                                                                                                                                      |
| `calendars: []` means the defaults                                                      | Rejected. Leave the option out for the defaults                                                                                                                                                                                         |
| `DEFAULT_CALENDARS` are the four calendars (`alice.btc.calendar.opentimestamps.org`, …) | The four public aggregators: `a.pool.opentimestamps.org`, `b.pool.opentimestamps.org`, `a.pool.eternitywall.com`, `ots.btc.catallaxy.com`. `stamp` goes there; `upgrade` still asks the calendars. Egress rules need both sets of hosts |
| `upgrade` asks only the public calendars                                                | Also the ones in the new option `upgradeCalendars`. A calendar of your own goes in `calendars` and in `upgradeCalendars`: listed only in `calendars`, `stamp` does not count it and throws `StampError` below the minimum               |
| `http://` URLs accepted                                                                 | `https` only, with no credentials, query or fragment, unless `allowPrivateCalendars` (calendars) or the new `allowPrivateEsplora` (explorer) is set                                                                                     |
| `esploraUrl` is not checked                                                             | It is under the same address rule as calendars: a private address needs `allowPrivateEsplora`                                                                                                                                           |
| `DEFAULT_CALENDARS.push(url)`, writing to `DEFAULT_RESILIENCE`                          | Both are frozen: writing throws. Copy them and pass the copy as options                                                                                                                                                                 |

```ts
import { DEFAULT_CALENDARS, OpenTimestampsClient } from '@otskit/client'

const mine = 'https://calendar.example.org'
export const client = new OpenTimestampsClient({
  calendars: [...DEFAULT_CALENDARS, mine], // where stamp() submits
  upgradeCalendars: [mine], // what upgrade() may ask besides the public calendars
  resilience: {
    requestTimeoutMs: 30_000, // was totalTimeoutMs
    attemptTimeoutMs: 5_000, // was connectTimeoutMs
    circuitBreaker: { enabled: true }, // was on by default
  },
})
```

- Every option is validated when the client is built, and a wrong one is a `ValidationError`
  that names it. Time limits are integers from 1 to 2 147 483 647 ms.
- No limit covers a whole call. For one, pass `AbortSignal.timeout(ms)` as `signal`.
- A connection is only opened to a public address, checked where the socket is opened. A
  server at another one fails with `NetworkError`, `OTS_CLIENT_ADDRESS_REFUSED`.

## 5. Inputs and outputs

- `stamp`, `upgrade`, `verify` and `hashBuffer` take a `Uint8Array` (a `Buffer` is one) and
  refuse anything else: a plain array or an array-like object used to be converted. Convert
  it yourself with `Uint8Array.from(values)`.
- In Node, `stamp` and `upgrade().proof` are still `Buffer`.
- `minimumSuccessfulSubmissions` counts different calendars named in the proof, not answers:
  the same URL twice, or an aggregator next to the calendar behind it, count once.
  Only calendars `upgrade` of the same client may ask count: the public ones and
  `upgradeCalendars`.
- When `stamp` gets fewer calendars than that, `StampError.partialProof` holds a complete
  `.ots` with what did arrive. Keep it: stamping again gives a later date.
  `StampError.successfulSubmissions[].proof` is gone (it was never set), and both lists of the
  error are read-only.
- `calendars` takes 16 URLs at most: one `upgrade` call asks 16 questions, and a calendar
  past them would never be asked. A longer list is rejected when the client is built.
- A URL given in `calendars`, `upgradeCalendars` or `esploraUrl` is kept as the URL parser
  writes it: `HTTPS://Cal.Example:443 ` is `https://cal.example/`. That is the name in
  `StampError.successfulSubmissions[].calendar`, `failedSubmissions[].calendar` and the logs,
  so `https://cal.example` shows with its final `/`. A space after the host used to be
  accepted and then fail every request.
- `stamp` no longer stops before sending when one calendar URL is refused: that calendar is
  one failed submission among the others.

## 6. Errors

Every error of the SDK carries a stable `code`. Tell errors apart by `code` or by class, never
by `message`. A minor version may add codes, so keep a default branch.

| 0.7                                                                               | 2.0                                                                       |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| A cancelled call rejects with `StampError` or `NetworkError` "Request aborted"    | `AbortError`, `OTS_CLIENT_ABORTED`. `cause` is the reason the signal gave |
| A server that does not answer is `NetworkError` "Network request failed: Timeout" | `TimeoutError` (a `NetworkError`), `OTS_CLIENT_TIMEOUT`                   |
| `stamp` cancelled after enough calendars answered resolves with the proof         | It rejects with `AbortError`                                              |
| A signal passed to a call replaces the client's                                   | Either one cancels the call                                               |
| `CalendarResponseTooLargeError`                                                   | `SizeLimitExceededError` (`maxBytes`, `actualBytes?`, `status?`)          |
| A wrong argument can be a native `TypeError` or `RangeError`                      | Always `ValidationError`, `OTS_CLIENT_INVALID_ARGUMENT`                   |
| `new OpenTimestampsClientError(…)`                                                | The class is abstract                                                     |
| `error.cause` is an `Error`                                                       | `unknown`: it is whatever was caught                                      |
| `NetworkError.retryable` absent                                                   | `true` for a failure that may pass, `false` when repeating cannot help    |
| A redirect is a network error                                                     | `OTS_CLIENT_REDIRECT_REFUSED`; redirects are still never followed         |

```ts
import { AbortError, OpenTimestampsClient, StampError } from '@otskit/client'

const client = new OpenTimestampsClient()

export async function stampWithin(digest: Uint8Array, ms: number): Promise<Uint8Array | undefined> {
  try {
    return await client.stamp(digest, { signal: AbortSignal.timeout(ms) })
  } catch (error) {
    if (error instanceof AbortError) return undefined // the time limit, or the caller
    if (error instanceof StampError) return error.partialProof // fewer calendars than asked for
    throw error
  }
}
```

What is retried changed too: HTTP 408 and 429 are now retried, `Retry-After` is honoured,
and 501, 505 and a response over the size limit are not retried. A calendar or an explorer
must answer 200: another success status is a failed request. The README lists every code.

## 7. Removed exports

| 0.7                                                       | 2.0                                                                                                       |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `CalendarClient`                                          | `OpenTimestampsClient` with `calendars`                                                                   |
| `ResilientNetworkLayer`                                   | The `resilience` option of the client or of `EsploraClient`                                               |
| `UrlWhitelist`, `DEFAULT_CALENDAR_WHITELIST`              | The `upgradeCalendars` option                                                                             |
| `assertSafeCalendarUrl`                                   | Nothing to call: every connection is checked when it is opened                                            |
| `DEFAULT_AGGREGATORS`                                     | `DEFAULT_CALENDARS`, which now holds them                                                                 |
| `MAX_CALENDAR_RESPONSE_SIZE`, `MAX_ESPLORA_RESPONSE_SIZE` | Not exported: 10 000 and 100 000 bytes                                                                    |
| `new EsploraClient(networkLayer, { url })`                | `new EsploraClient({ url, resilience, logger, allowPrivate })`. The old form throws                       |
| `esplora.block(hash)`                                     | `esplora.rawBlockHeader(hash)`: the 80 bytes of the header                                                |
| `verifyAgainstBlockheader`                                | `verifyTimestampAttestation`, or import it from `@otskit/core`, which no longer wants the digest reversed |
| The `_networkLayer` option                                | Gone                                                                                                      |

Checking one attestation against explorers of your choice:

```ts
import { readFile } from 'node:fs/promises'
import { DetachedTimestampFile, EsploraClient, verifyTimestampAttestation } from '@otskit/client'

// 0.7: new EsploraClient(new ResilientNetworkLayer({ ...DEFAULT_RESILIENCE }), { url })
const explorer = new EsploraClient({
  url: 'https://mempool.space/api',
  resilience: { requestTimeoutMs: 10_000 },
})

const file = DetachedTimestampFile.deserialize(await readFile('contract.pdf.ots'))
for (const { msg, attestation } of file.timestamp.allAttestations()) {
  if (attestation.kind !== 'bitcoin') continue
  const blockTime = await verifyTimestampAttestation(msg, attestation, explorer)
  console.log(`Block ${attestation.height}, ${new Date(blockTime * 1000).toISOString()}`)
}
```

To check a header you already hold, with no explorer, use `verifyAgainstRawHeader` of
`@otskit/core` and add core to your own dependencies: this package does not re-export it. The
README has the recipe under
[Checking one attestation yourself](README.md#checking-one-attestation-yourself). A mismatch is
the `VerificationError` of core in both cases; tell it by `error.code ===
'OTS_VERIFICATION_FAILED'`, since the class is not exported here.

## 8. Browser entry

- `upgrade` resolves with the object of section 2; `proof` is a `Uint8Array`.
- `stamp` and `upgrade` take `{ signal }`; `upgrade` also takes `askPending`.
- The entry now exports the error classes a page can receive, `ClientErrorCode` and the
  result types.
- The public calendars answer "not yet" without CORS permission, so a page cannot read it,
  nor tell it from a calendar that is down. Such a calendar is in `failures` with
  `OTS_CLIENT_ANSWER_UNREADABLE` and the round still resolves with `complete: false`.
- `hashBlob` takes a file of any size, and `hashBytes` works on a page without Web Crypto
  (plain `http://`).

## 9. Logs

The log lines no longer hold the digest that is stamped nor the commitment a calendar is
asked about. Nothing is logged at `error`, and a calendar that answers "not yet" is logged at
`debug`. An HTTP failure reads `HTTP 503`, without the server's text. Alerts that matched the
old lines need another look.

## 10. Proof files and the classes of `@otskit/core`

The client reads and writes proofs with `@otskit/core` 1.0. That changes which files it
accepts, whether or not you import core yourself:

- **Refused now**: a file with the same operation twice in one node (the `merge` of the
  official JavaScript library can write one), more than 255 operations in a row, a block
  height above 2³² − 1, or a version written in more than one byte. `verify` answers `invalid`
  (`OTS_CLIENT_INVALID_PROOF`) and `upgrade` throws `ValidationError` with that code; the error
  of core is in `cause`.
- **Read now**: files with a `keccak256` operation, which used to throw.
- **Different bytes**: a proof written by another tool can come back from `upgrade` with other
  bytes for the same proof (order of branches). If you identify a `.ots` file by its hash, keep
  the original bytes.

`Timestamp` and `DetachedTimestampFile`, re-exported here, are the classes of core 1.0:

| 0.7 (core 0.2)                                               | 2.0 (core 1.0)                                                  |
| ------------------------------------------------------------ | --------------------------------------------------------------- |
| `timestamp.isTimestampComplete()`                            | `timestamp.hasBitcoinAttestation()` (Litecoin no longer counts) |
| `timestamp.serialize(ctx)`                                   | `timestamp.serializeToBytes()`                                  |
| `Timestamp.deserialize(ctx, msg)`                            | `Timestamp.deserialize(bytes, msg)`                             |
| `DetachedTimestampFile.fromBytesWithHashOp(op, content)`     | `DetachedTimestampFile.fromBytes(op, content)`                  |
| `timestamp.addExisting(op, sub)`                             | `timestamp.add(op).merge(sub)`                                  |
| `timestamp.directlyVerified()`, `timestamp.verifyBitcoin(…)` | Gone                                                            |

The [migration guide of `@otskit/core`](https://github.com/OTSkit/OTSkit-core/blob/main/MIGRATION.md)
has the replacement for each, the error codes of core and the rest of what it changed.
