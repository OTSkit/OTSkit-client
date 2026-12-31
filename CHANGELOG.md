## [2.0.1](https://github.com/OTSkit/OTSkit-client/compare/v2.0.0...v2.0.1) (2026-12-31)


### Bug Fixes

* **bytes:** only a real Uint8Array is bytes, and its size is the one it has ([096b7d1](https://github.com/OTSkit/OTSkit-client/commit/096b7d160430097125cc95af212da6d22ce7232d))
* **calendar:** a calendar under a path is the same with and without the slash at the end ([d2dd8b2](https://github.com/OTSkit/OTSkit-client/commit/d2dd8b2df85eb00ff436e51bde5852823bc15be3))
* **calendar:** the log of submit names the URL the digest is sent to ([8870783](https://github.com/OTSkit/OTSkit-client/commit/8870783476cb322f56e0d4394108dc2ccfe74a7c))
* **circuit-breaker:** a key with a query, a fragment or credentials names no configured server ([4b80b69](https://github.com/OTSkit/OTSkit-client/commit/4b80b6948e6c43db31555c552179f61052ed47a6))
* **circuit-breaker:** a key with thousands of slashes in its path is read at once ([c920585](https://github.com/OTSkit/OTSkit-client/commit/c92058540c86be67ede1e6214092ee562ab038f3))
* **errors:** the type of a code admits the ones a later version adds ([3460355](https://github.com/OTSkit/OTSkit-client/commit/3460355ebcfbc7d066317321f76902d8dafaf67a))
* **errors:** UpgradeError keeps its own frozen copy of failures ([a67e97c](https://github.com/OTSkit/OTSkit-client/commit/a67e97c3ceb4dceb1caa12e7830b0774763aaeff))
* **esplora:** a wrong digest or attestation is refused before any explorer is asked ([f744b93](https://github.com/OTSkit/OTSkit-client/commit/f744b93d2cd582e78df2d845c10658cece90f0a6))
* **esplora:** EsploraClient checks its options and the signal of each call ([8d4597a](https://github.com/OTSkit/OTSkit-client/commit/8d4597a0f0d3b2217fabd73ff8f3e69fd7b3f32b))
* **fetch:** a body that cannot be cancelled does not change the answer ([c142688](https://github.com/OTSkit/OTSkit-client/commit/c14268899acd2c49b10b388344ebebdec76324eb))
* **hash-web:** hashBytes and hashBlob hash where there is no crypto at all ([4fe5149](https://github.com/OTSkit/OTSkit-client/commit/4fe51497600819e039219845e74c2bbfcc39010a))
* **hash-web:** hashBytes checks its input and hashes shared memory ([32c5620](https://github.com/OTSkit/OTSkit-client/commit/32c562081079e6c8b7531aa33732a0205a6b04bb))
* **hash:** hashBuffer hashes the bytes where they are ([5a276cb](https://github.com/OTSkit/OTSkit-client/commit/5a276cb8a015028f0ac52b1c39bab74283ef34c9))
* **options:** a wildcard written percent-encoded is refused in upgradeCalendars ([abbca08](https://github.com/OTSkit/OTSkit-client/commit/abbca088c82318c69df1b5069bf2060600b4a94d))
* **options:** minimumSuccessfulSubmissions: null is rejected, not taken as 2 ([c003cef](https://github.com/OTSkit/OTSkit-client/commit/c003cef6304babd03842d6b008e6117ca96447d8))
* **retry:** a backoff of zero stays zero past attempt 1024 ([e15b8d1](https://github.com/OTSkit/OTSkit-client/commit/e15b8d14f6fccb452295de1e66522c75778ff463))
* **upgrade:** a proof that names thousands of calendars gets 16 of them listed and one warning for the rest ([409d5d8](https://github.com/OTSkit/OTSkit-client/commit/409d5d8fece650bc7ad40fc256acad3591d9125a))
* **upgrade:** the error says why no calendar was asked and counts only failed queries ([029f4fb](https://github.com/OTSkit/OTSkit-client/commit/029f4fb1af055eb0a73f60f4d43c13054d6cce61))
* **verify:** the block of a height is fetched once in a call ([03b89b5](https://github.com/OTSkit/OTSkit-client/commit/03b89b584e6970dc6c2f0955d42fab749cbf303f))

# [2.0.0](https://github.com/OTSkit/OTSkit-client/compare/v1.0.4...v2.0.0) (2026-12-23)


### Bug Fixes

* a base URL is kept as the URL parser reads it, not as it was written ([96b8843](https://github.com/OTSkit/OTSkit-client/commit/96b8843c530e7f2d13d8095f95803f9569d960eb))
* a calendar answers 200 within 10 000 bytes, and a redirect says it is one ([94cd4e3](https://github.com/OTSkit/OTSkit-client/commit/94cd4e3b0bbbb12bf5bcb805e339c14adae2a227))
* a client takes at most 16 calendars, as many as one upgrade call asks ([40c9512](https://github.com/OTSkit/OTSkit-client/commit/40c9512c853e4ef77357ad0fa75645a5df2b83f7))
* a connection that fails on every address of a name says why ([a856246](https://github.com/OTSkit/OTSkit-client/commit/a856246a095996117ab3a40206292e8f60a54d96))
* a connection that no request is using is closed after five seconds ([dbbaa9c](https://github.com/OTSkit/OTSkit-client/commit/dbbaa9c11b3b6280886a6ea632b9d09750900b8c))
* a GET a page gets no readable answer to is asked once, so no redirect is ever followed ([848b7f4](https://github.com/OTSkit/OTSkit-client/commit/848b7f4b4831b0c42fd01f464b01e27d1c5b0d8e))
* a proof cannot make the client work without limit, and logs no longer hold what is stamped ([f7d7b84](https://github.com/OTSkit/OTSkit-client/commit/f7d7b84ee6f90ea67a41a974284196852e9949f8))
* a runtime that cannot check addresses sends nothing and says so, and works once private addresses are allowed ([fb21922](https://github.com/OTSkit/OTSkit-client/commit/fb21922f88d04ac5a54e4d7d9b0911c7190e2053))
* a wall clock that is set does not stretch or skip the recovery wait of a circuit ([11e9a08](https://github.com/OTSkit/OTSkit-client/commit/11e9a089364a2e10c8d03be833e6ca2da8162733))
* add SSRF protection for configurable calendar URLs ([faf1788](https://github.com/OTSkit/OTSkit-client/commit/faf17888f352bd1d6ae9ce405e1d0d5b4395acfb))
* apply response size limit via ReadableStream before loading full body ([088c9d7](https://github.com/OTSkit/OTSkit-client/commit/088c9d7961602f4e31e69cd658369c51d30b1ad8))
* **client:** decode %2A so the wildcard calendar allowlist works in browsers ([4c4c5d5](https://github.com/OTSkit/OTSkit-client/commit/4c4c5d5d612aed59cc7b8e37f2bebfee2acf79a3))
* each address of a name is given 2.5 seconds to connect, not 250 ms ([f83710f](https://github.com/OTSkit/OTSkit-client/commit/f83710f5177bd6186d516871b249a7aeb75bf0c2))
* limit Bitcoin attestation verification to prevent DoS via crafted proofs ([e72e5ca](https://github.com/OTSkit/OTSkit-client/commit/e72e5ca56ff8436d5cce36cd78d963a257c83af6))
* make on-chain verify work against the real Esplora API ([e5b2cd7](https://github.com/OTSkit/OTSkit-client/commit/e5b2cd75add702bbe25c431e76ecf389b59b3e50))
* nothing a caller holds can reconfigure a client behind its back ([4427e75](https://github.com/OTSkit/OTSkit-client/commit/4427e75a3978d5604b2fbcd803d8ebb02401b336))
* only a failure that may pass is retried, Retry-After is honoured, and the circuit breaker is opt-in and counts what the server did ([eee4bee](https://github.com/OTSkit/OTSkit-client/commit/eee4bee75463ffa2676d6b8647c9bed0ded15c38))
* preserve distinct attestations and tolerate calendar DNS failures ([f1e0194](https://github.com/OTSkit/OTSkit-client/commit/f1e019451844673d98ac1c9e82d2dfcf0c9f00f1))
* remove unused assertHttpUrl after SSRF migration ([39681cf](https://github.com/OTSkit/OTSkit-client/commit/39681cf90cbd2417135faf09b19ffcac2496dd62))
* rewrite UrlWhitelist to use URL parsing instead of wildcardToRegExp ([7968731](https://github.com/OTSkit/OTSkit-client/commit/7968731e84109bd926c8b5ac754d47b307d32a7e))
* rewrite UrlWhitelist using URL.hostname to prevent bypass attacks ([23344eb](https://github.com/OTSkit/OTSkit-client/commit/23344ebf453cadc23504469c94c367d194b5791e))
* run build before semantic-release so dist/ is included in npm publish ([04a7bd3](https://github.com/OTSkit/OTSkit-client/commit/04a7bd34fe4bd049a68d0d3000faa82bc0bef192))
* silence TS6 baseUrl deprecation warning in tsup dts build ([0d325e9](https://github.com/OTSkit/OTSkit-client/commit/0d325e9f220ec0932b06bc769c054b8f307ca87d))
* stamp counts a calendar once however its URL is spelled ([930d036](https://github.com/OTSkit/OTSkit-client/commit/930d03634dd37e4f89fc4386ba3b3d9aa3cebbfd))
* stamp counts only the calendars upgrade of the same client may ask ([62d0c2c](https://github.com/OTSkit/OTSkit-client/commit/62d0c2c4eae5aecef156f078fd4c513e979ebeae))
* strip IPv6 brackets before isIP check in assertSafeCalendarUrl ([f917493](https://github.com/OTSkit/OTSkit-client/commit/f917493731edb527eceb48c09c900d5ef4e18c76))
* the circuit breaker forgets the server used longest ago, not the one seen first ([c66b704](https://github.com/OTSkit/OTSkit-client/commit/c66b70422d487a62a81ec42bda53ace002ce3440))
* the stamp threshold counts calendars, not answers, and what arrived below it is kept ([4edb9b5](https://github.com/OTSkit/OTSkit-client/commit/4edb9b5126c77331bcb657484ecbe08b5e01bd8d))
* upgrade asks every pending calendar of a proof without Bitcoin ([94ebea3](https://github.com/OTSkit/OTSkit-client/commit/94ebea3ba8c44919b743eb6c1e12013636bc315a))
* use constant-time comparison for file hash verification ([5c7c458](https://github.com/OTSkit/OTSkit-client/commit/5c7c4585f8e46e9a8d52503fc6d0c06139336f51))
* use fatal UTF-8 decoding in EsploraClient ([2c03f04](https://github.com/OTSkit/OTSkit-client/commit/2c03f047b5340c890f5c254f151417ea0ef3146e))
* validate inputs and options when they are given ([ae50478](https://github.com/OTSkit/OTSkit-client/commit/ae50478c7a8949281b6b19f62df658a892e86eaa))
* verify gives no block when a lower one could not be checked ([ada0770](https://github.com/OTSkit/OTSkit-client/commit/ada07704389ec2c9ac5ba814cbf6f9bea1240d8a))
* what stamp and upgrade return can always be read again, and a proof too costly to read gets no verdict ([e836cbe](https://github.com/OTSkit/OTSkit-client/commit/e836cbe72f8eb8621786a2981eaf520941b22ede))


### Features

* a cancelled call rejects with AbortError, a silent server with TimeoutError, and the two time limits say what they limit ([53a70ee](https://github.com/OTSkit/OTSkit-client/commit/53a70ee0cd4445edfaefaae5098600c107369cb9))
* add hashBuffer and hashFile utilities to public API ([cb67373](https://github.com/OTSkit/OTSkit-client/commit/cb673732d3e1987dc67746afc73116438e7c5209))
* **client:** add browser-safe @otskit/client/browser stamp entry ([#21](https://github.com/OTSkit/OTSkit-client/issues/21)) ([e19c17e](https://github.com/OTSkit/OTSkit-client/commit/e19c17eb57b564d8e14857a59efd57ad8d4f710f))
* **client:** expose upgrade() in the browser entry ([e9ca336](https://github.com/OTSkit/OTSkit-client/commit/e9ca3363230183348f07259339fcb657c8947f0b))
* connections are only opened to public addresses, checked where the socket is opened ([8154f51](https://github.com/OTSkit/OTSkit-client/commit/8154f5169562c66a5b1b02cf1bcbf7048c40ae5b))
* derive calendar data from @otskit/core and depend on it at runtime ([1135364](https://github.com/OTSkit/OTSkit-client/commit/11353648cc8d83d4ecd701e5ec17de1a4d529d06))
* every error carries a stable code ([9ca1c6a](https://github.com/OTSkit/OTSkit-client/commit/9ca1c6abed976508c33e0d20d620262bde478270))
* in a browser, "not yet" is no longer a failed upgrade, and a file of any size can be hashed ([c6ba6f3](https://github.com/OTSkit/OTSkit-client/commit/c6ba6f32d8db05c43d7755109df517dd65423632))
* Node.js 22.12 is the lowest version accepted, and the client is built on @otskit/core 1.0 ([15ee1f4](https://github.com/OTSkit/OTSkit-client/commit/15ee1f466e3e1c8b44e6757ad6cce7109847ac90))
* replace VerificationResult with discriminated union for unambiguous verify() semantics ([cced2fa](https://github.com/OTSkit/OTSkit-client/commit/cced2fad4b9545bc6185b88e3bb124aca2e22a1e))
* stamp goes to the public aggregators and a client can list calendars for upgrade ([9963ca0](https://github.com/OTSkit/OTSkit-client/commit/9963ca054c7f59b7f8aab8a67f51f8045b4fc90d))
* the entry no longer re-exports verifyAgainstBlockheader ([bdbeb32](https://github.com/OTSkit/OTSkit-client/commit/bdbeb329c51d6bf25e91d1aeafebaa572d63c5db))
* the package ships one ES module build, loaded by import and by require() ([d6082fc](https://github.com/OTSkit/OTSkit-client/commit/d6082fc6b40ba9844454df8cb5309e906e2afbbd))
* the public surface is the client, one explorer and the errors ([ae4c9e8](https://github.com/OTSkit/OTSkit-client/commit/ae4c9e8ebc8b3a62dba114ace06effe0a2f0faf2))
* upgrade says what the round found instead of "not yet mined" ([e5288e8](https://github.com/OTSkit/OTSkit-client/commit/e5288e8a9c62cd55e898a7ee8afef5e9418f0d21))
* upgrade takes askPending to ask the calendars of a proof that already holds Bitcoin ([b7c877e](https://github.com/OTSkit/OTSkit-client/commit/b7c877e9070953df7574a26486b2799af127abc5))
* verify against raw 80-byte block headers (self-authenticating) ([792b963](https://github.com/OTSkit/OTSkit-client/commit/792b96388f5da0e67474ef6bd4272644793296a1))
* verify answers for unreadable and weak-hash proofs, and takes a signal per call ([4372137](https://github.com/OTSkit/OTSkit-client/commit/43721376bb1f9e26730005921e4643e8e2a6b740))
* verify is invalid only when every attestation was checked, and says why with a code ([ca3c1e1](https://github.com/OTSkit/OTSkit-client/commit/ca3c1e1024ee6a46e0e2dd60c756c1a3501da4d0))
* verify needs two explorers to report the same block, and names the block ([0160689](https://github.com/OTSkit/OTSkit-client/commit/0160689acdc9163b12743017e95e438b42de8b04))


### BREAKING CHANGES

* `verify` returns `indeterminate` instead of `verified`
with a higher block when a lower Bitcoin attestation could not be compared
with its block. Verify again later to get the lowest block.
* `calendars` with more than 16 URLs throws ValidationError
(OTS_CLIENT_INVALID_ARGUMENT) when the client is built.
* `stamp` throws `StampError` when fewer than
`minimumSuccessfulSubmissions` of the calendars named in the answers are ones
`upgrade` may ask (the public calendars and `upgradeCalendars`). A calendar of
your own must be listed in `upgradeCalendars` as well as in `calendars`.
* `dist/index.cjs` and `dist/index.d.cts` are no longer
published. `require('@otskit/client')` keeps working on Node.js 22.12 or later,
which loads the ES module build. A CommonJS TypeScript project needs
`module: node20` or `nodenext` (TypeScript 5.8 or later); with `node16` use a
dynamic `import()`. Jest in CommonJS mode needs `--experimental-vm-modules`.
* Node.js 22.12.0 or later is required (it was 20). The client depends on
@otskit/core 1.x; the Timestamp and DetachedTimestampFile classes it re-exports are the ones of
core 1.0 (see the migration guide of @otskit/core).
* `upgrade()` throws `ValidationError`
`OTS_CLIENT_PROOF_TOO_LARGE` for a proof over 1 MiB and `verify()` returns
`indeterminate` with that code. `upgrade()` asks 16 calendars per call at most,
in parallel, and its `failures` now also lists the calendars it did not ask,
with `OTS_CLIENT_CALENDAR_NOT_ALLOWED` or `OTS_CLIENT_TOO_MANY_CALENDARS`;
those do not make the call fail, so `failures` can be non-empty when nothing
went wrong. `OTS_CLIENT_NO_CALENDAR_TO_ASK` carries them too. The message of an
HTTP error is `HTTP 503`, without the status phrase, and the message of
`OTS_CLIENT_REDIRECT_REFUSED` names origins, not full URLs. The logger receives
no call at `error`, a failed request is one `debug` line with its code, and the
stamp and query lines no longer include the digest or the commitment.
* `@otskit/client/browser` no longer exports
CircuitBreakerError, CommitmentNotFoundError and EsploraResponseError, which a
page could never receive. In a browser, `upgrade()` resolves with the
calendars it could not read in `failures` (code OTS_CLIENT_ANSWER_UNREADABLE)
where it used to reject with OTS_CLIENT_UPGRADE_FAILED.
* in Node the SDK sends through `node:http`/`node:https`, not
`fetch`: replacing `globalThis.fetch` no longer intercepts its requests. A
server at a non-public address fails with `NetworkError`
`OTS_CLIENT_ADDRESS_REFUSED` (not retried); `OTS_CLIENT_CALENDAR_URL_REJECTED`
and `OTS_CLIENT_DNS_LOOKUP_FAILED` are removed, and a name that does not resolve
is a retryable `OTS_CLIENT_NETWORK_ERROR`. `stamp()` no longer stops before
sending when a calendar is refused: it is one failed submission and the rest
are asked. `esploraUrl` and `EsploraClient` refuse private addresses unless
`allowPrivateEsplora` / `allowPrivate` is set. The constructor rejects
`calendars`, `upgradeCalendars` and `esploraUrl` that carry credentials, a
query or a fragment, and `http://` URLs without the matching permission.
* `minimumSuccessfulSubmissions` now counts different calendars
named in the proof: a configuration that repeats a calendar, or lists an
aggregator with its own calendar, no longer meets the threshold with them.
`stamp()` rejects with `StampError` (`OTS_CLIENT_STAMP_FAILED`), not
`ValidationError`, when every calendar URL is refused; each reason is in
`failedSubmissions`. `StampError.successfulSubmissions[].proof` is removed (it
was never set): use `StampError.partialProof`. Both lists of `StampError` are
read-only.
* resilience.circuitBreaker.enabled defaults to false; pass
`circuitBreaker: { enabled: true }` to keep it. `halfOpenMaxAttempts` is gone
and is rejected with a ValidationError: one probe is always sent. HTTP 408 and
429 are retried and their errors have `retryable: true`; 501, 505, other
unexpected statuses and responses over the size limit are no longer retried.
`NetworkError.retryable` is `true` for a failure that may pass (it was absent)
and a request may now wait as long as Retry-After asks, within
requestTimeoutMs. `maxDelayMs: 0` means no wait instead of no cap. An explorer
answer with a 2xx other than 200 is an OTS_CLIENT_HTTP_ERROR.
* `resilience.totalTimeoutMs` is now `requestTimeoutMs` and
`resilience.connectTimeoutMs` is now `attemptTimeoutMs`; the old names are
rejected with a ValidationError that gives the new one. The first never was a
limit for the whole call (it is one request to one server, retries included)
and the second never was a connection limit (it covers the whole attempt, body
included). For a limit on the call, pass `AbortSignal.timeout(ms)` as `signal`.
* a cancelled call rejects with AbortError
(`OTS_CLIENT_ABORTED`) instead of NetworkError "Request aborted" or StampError,
and an unanswered request fails with TimeoutError (`OTS_CLIENT_TIMEOUT`)
instead of NetworkError "Network request failed: Timeout". A signal passed to
a call no longer replaces the client's.
* CalendarResponseTooLargeError is removed; a response over
the limit is always a SizeLimitExceededError (same code
OTS_CLIENT_RESPONSE_TOO_LARGE, with status, maxBytes and actualBytes). A
calendar that answers a success other than 200 is now a failed request.
A redirect has the new code OTS_CLIENT_REDIRECT_REFUSED instead of
OTS_CLIENT_NETWORK_ERROR. Requests from Node carry User-Agent:
otskit-client instead of the runtime default.
* verify() no longer throws ValidationError for bytes that
are not a proof: it resolves with { status: 'invalid', code:
'OTS_CLIENT_INVALID_PROOF' }. OTS_CLIENT_WEAK_HASH moves from `invalid` to
`indeterminate`. A verification cancelled through the signal rejects with
NetworkError instead of resolving with `indeterminate`.
* the status `network_error` is now `indeterminate`, and the type
`VerificationNetworkError` is `VerificationIndeterminate`. The `pending`,
`invalid` and `indeterminate` results have a required `code`. A proof with only
Litecoin or unknown attestations, and no pending calendar, is `indeterminate`
(`OTS_CLIENT_NO_BITCOIN_ATTESTATION`) instead of `pending`. With several Bitcoin
attestations the lowest block that verifies is returned, not the first in the
file. A proof with a mismatched attestation and another that could not be
checked is `indeterminate` instead of `invalid`. An explorer answering 404 for a
block height rejects with the new code `OTS_CLIENT_BLOCK_NOT_FOUND`, and two
explorers that disagree with `OTS_CLIENT_EXPLORERS_DISAGREE`.
* verify() with the default explorer sends one more request, to
https://mempool.space/api, and returns `network_error` when that explorer is
unreachable or reports another block. Set `esploraUrl` to ask a single explorer.
`VerificationSuccess.blockHash` is now always present.
* `DEFAULT_CALENDARS`, and so the hosts a client without
`calendars` submits to, are now the four public aggregators instead of the
four calendars behind them. Egress rules that named the calendar hosts need
the aggregator hosts for stamp; upgrade still asks the calendars. To keep
the old destinations, pass them as `calendars`.
* upgrade() resolves with an object instead of the proof
bytes, in the Node client and in @otskit/client/browser: use
`(await client.upgrade(proof)).proof`. It no longer throws when no
calendar has anything new; check `complete` and `changed`. UpgradeError
now means a failed round or a proof with no calendar to ask, carries
`failures`, and its constructor takes them as second argument. New code
OTS_CLIENT_NO_CALENDAR_TO_ASK; new exported types UpgradeResult and
UpgradeFailure.
* upgrade() no longer treats a Litecoin attestation as
complete. A proof with Litecoin and a pending attestation now queries
the calendar; a proof with nothing but Litecoin throws UpgradeError
instead of being returned unchanged. Pending attestations nested below
an attested node are now queried.
* CalendarClient, ResilientNetworkLayer, UrlWhitelist,
DEFAULT_CALENDAR_WHITELIST, DEFAULT_AGGREGATORS,
MAX_CALENDAR_RESPONSE_SIZE, MAX_ESPLORA_RESPONSE_SIZE and
assertSafeCalendarUrl are no longer exported. EsploraClient takes one
options object instead of (networkLayer, options): pass `resilience`
there for its timeouts. EsploraClient.block() is removed; the raw header
from rawBlockHeader() is what verification reads. hashBuffer throws a
ValidationError for a string or an array. BROWSER_CALENDARS is typed
`readonly string[]`.
* the exported defaults are read-only. Writing to
DEFAULT_CALENDARS, DEFAULT_RESILIENCE (any level), DEFAULT_AGGREGATORS,
BROWSER_CALENDARS or CircuitState throws a TypeError; copy them
(`[...DEFAULT_CALENDARS]`) and pass the copy as options instead.
UrlWhitelist.add() is removed: pass every pattern to the constructor.
DEFAULT_CALENDAR_WHITELIST can no longer be extended, so there is currently
no way to make upgrade() trust a calendar outside the default list. Changing
the array passed as `calendars` after building a client no longer changes
that client: build a new one.
* `CalendarClient` and `UrlWhitelist` throw `ValidationError` for a wrong
argument instead of `TypeError`/`RangeError`. A calendar response that cannot be parsed is a
`NetworkError` whose `cause` is the `@otskit/core` error, instead of that error itself.
`OpenTimestampsClientError` is abstract and `error.cause` is typed `unknown`. `error.name` no
longer follows the name of a subclass. Tell errors apart by `error.code`, not by `message`.
* `verifyAgainstBlockheader` is no longer exported from
`@otskit/client`. Use `verifyTimestampAttestation` to check an attestation
against an explorer, or import the function from `@otskit/core` 1.x, which
takes the commitment as the proof holds it (do not reverse it).
* stamp(), upgrade() and verify() reject anything that is not
a Uint8Array (or, for a hash, a 64-character hex string); wrap an array of
numbers in Uint8Array.from(). `calendars: []` is rejected instead of
selecting the default calendars; leave the option out to get them. Invalid
options (non-integer or out-of-range numbers, non-boolean flags, unknown
strategy or jitter, an incomplete logger, a malformed calendar URL, a null
options object) now throw ValidationError from the constructor. The browser
client validates minimumSuccessfulSubmissions in its constructor.
ResilientNetworkLayer validates its options and completes them with the
defaults.

## [0.7.2](https://github.com/OTSkit/OTSkit-client/compare/v0.7.1...v0.7.2) (2026-09-13)


### Bug Fixes

* preserve distinct attestations and tolerate calendar DNS failures ([f1e0194](https://github.com/OTSkit/OTSkit-client/commit/f1e019451844673d98ac1c9e82d2dfcf0c9f00f1))

## [0.7.1](https://github.com/OTSkit/OTSkit-client/compare/v0.7.0...v0.7.1) (2026-07-30)


### Bug Fixes

* **client:** decode %2A so the wildcard calendar allowlist works in browsers ([4c4c5d5](https://github.com/OTSkit/OTSkit-client/commit/4c4c5d5d612aed59cc7b8e37f2bebfee2acf79a3))

# [0.7.0](https://github.com/OTSkit/OTSkit-client/compare/v0.6.1...v0.7.0) (2026-07-29)


### Features

* **client:** expose upgrade() in the browser entry ([e9ca336](https://github.com/OTSkit/OTSkit-client/commit/e9ca3363230183348f07259339fcb657c8947f0b))

## [0.6.1](https://github.com/OTSkit/OTSkit-client/compare/v0.6.0...v0.6.1) (2026-07-29)


### Bug Fixes

* make on-chain verify work against the real Esplora API ([e5b2cd7](https://github.com/OTSkit/OTSkit-client/commit/e5b2cd75add702bbe25c431e76ecf389b59b3e50))

# [0.6.0](https://github.com/OTSkit/OTSkit-client/compare/v0.5.0...v0.6.0) (2026-07-28)


### Features

* **client:** add browser-safe @otskit/client/browser stamp entry ([#21](https://github.com/OTSkit/OTSkit-client/issues/21)) ([e19c17e](https://github.com/OTSkit/OTSkit-client/commit/e19c17eb57b564d8e14857a59efd57ad8d4f710f))

# [0.5.0](https://github.com/OTSkit/OTSkit-client/compare/v0.4.0...v0.5.0) (2026-06-11)


### Bug Fixes

* silence TS6 baseUrl deprecation warning in tsup dts build ([0d325e9](https://github.com/OTSkit/OTSkit-client/commit/0d325e9f220ec0932b06bc769c054b8f307ca87d))


### Features

* verify against raw 80-byte block headers (self-authenticating) ([792b963](https://github.com/OTSkit/OTSkit-client/commit/792b96388f5da0e67474ef6bd4272644793296a1))

# [0.4.0](https://github.com/OTSkit/OTSkit-client/compare/v0.3.0...v0.4.0) (2026-06-10)


### Features

* derive calendar data from @otskit/core and depend on it at runtime ([1135364](https://github.com/OTSkit/OTSkit-client/commit/11353648cc8d83d4ecd701e5ec17de1a4d529d06))

# [0.3.0](https://github.com/OTSkit/OTSkit-client/compare/v0.2.0...v0.3.0) (2026-06-07)


### Bug Fixes

* add SSRF protection for configurable calendar URLs ([faf1788](https://github.com/OTSkit/OTSkit-client/commit/faf17888f352bd1d6ae9ce405e1d0d5b4395acfb))
* apply response size limit via ReadableStream before loading full body ([088c9d7](https://github.com/OTSkit/OTSkit-client/commit/088c9d7961602f4e31e69cd658369c51d30b1ad8))
* limit Bitcoin attestation verification to prevent DoS via crafted proofs ([e72e5ca](https://github.com/OTSkit/OTSkit-client/commit/e72e5ca56ff8436d5cce36cd78d963a257c83af6))
* remove unused assertHttpUrl after SSRF migration ([39681cf](https://github.com/OTSkit/OTSkit-client/commit/39681cf90cbd2417135faf09b19ffcac2496dd62))
* rewrite UrlWhitelist to use URL parsing instead of wildcardToRegExp ([7968731](https://github.com/OTSkit/OTSkit-client/commit/7968731e84109bd926c8b5ac754d47b307d32a7e))
* rewrite UrlWhitelist using URL.hostname to prevent bypass attacks ([23344eb](https://github.com/OTSkit/OTSkit-client/commit/23344ebf453cadc23504469c94c367d194b5791e))
* strip IPv6 brackets before isIP check in assertSafeCalendarUrl ([f917493](https://github.com/OTSkit/OTSkit-client/commit/f917493731edb527eceb48c09c900d5ef4e18c76))
* use constant-time comparison for file hash verification ([5c7c458](https://github.com/OTSkit/OTSkit-client/commit/5c7c4585f8e46e9a8d52503fc6d0c06139336f51))
* use fatal UTF-8 decoding in EsploraClient ([2c03f04](https://github.com/OTSkit/OTSkit-client/commit/2c03f047b5340c890f5c254f151417ea0ef3146e))


### Features

* replace VerificationResult with discriminated union for unambiguous verify() semantics ([cced2fa](https://github.com/OTSkit/OTSkit-client/commit/cced2fad4b9545bc6185b88e3bb124aca2e22a1e))

# [0.2.0](https://github.com/OTSkit/OTSkit-client/compare/v0.1.3...v0.2.0) (2026-06-05)


### Features

* add hashBuffer and hashFile utilities to public API ([cb67373](https://github.com/OTSkit/OTSkit-client/commit/cb673732d3e1987dc67746afc73116438e7c5209))

## [0.1.3](https://github.com/OTSkit/OTSkit-client/compare/v0.1.2...v0.1.3) (2026-06-05)


### Bug Fixes

* run build before semantic-release so dist/ is included in npm publish ([04a7bd3](https://github.com/OTSkit/OTSkit-client/commit/04a7bd34fe4bd049a68d0d3000faa82bc0bef192))

## 1.0.4 (2026-06-04)

> Published by mistake and deprecated on npm. Never supported: use 0.7.2 or 2.x.


### Bug Fixes

* **ci:** restore otskit-core clone, revert actions to v4 ([2cef9da](https://github.com/OTSkit/OTSkit-client/commit/2cef9da970f5df5a5170adb853dccf77d336205a))

## 1.0.3 (2026-06-04)

> Published by mistake and deprecated on npm. Never supported: use 0.7.2 or 2.x.


### Bug Fixes

* restore version to 0.1.1 [skip ci] ([24f5e44](https://github.com/OTSkit/OTSkit-client/commit/24f5e446fe425343c80c2a8bdd50e3c085d2d054))

## 1.0.2 (2026-06-03)

> Published by mistake and deprecated on npm. Never supported: use 0.7.2 or 2.x.


### Bug Fixes

* revert version to 0.1.1 (1.x published by mistake) ([64e1150](https://github.com/OTSkit/OTSkit-client/commit/64e11503abf88f218342fc715cd6fd3ce02c3f45))

## 1.0.1 (2026-06-03)

> Published by mistake and deprecated on npm. Never supported: use 0.7.2 or 2.x.


### Bug Fixes

* move @otskit/core to devDependencies (bundled in dist) ([1f10ee8](https://github.com/OTSkit/OTSkit-client/commit/1f10ee8ab637385192d2a66fe4c08f8d96031ca3))

# 1.0.0 (2026-06-03)

> Published by mistake and deprecated on npm. Never supported: use 0.7.2 or 2.x.


### Bug Fixes

* **ci:** build otskit-core before npm install ([d9888a5](https://github.com/OTSkit/OTSkit-client/commit/d9888a5ca7c813a5ed30879696ffca3762e78085))
* **ci:** revert actions to v4 + FORCE_JAVASCRIPT_ACTIONS_TO_NODE24, fix unquoted step names ([648084a](https://github.com/OTSkit/OTSkit-client/commit/648084a9c762546359b5a88d6d6cf9dfb4cacfbd))
* **ci:** use git clone for otskit-core, upgrade actions to v5 ([b01f1ab](https://github.com/OTSkit/OTSkit-client/commit/b01f1ab1146838018398118b71b9d347f20974f5))
* **ci:** use Node 22 for release job (semantic-release requires >=22.14) ([e1f1df8](https://github.com/OTSkit/OTSkit-client/commit/e1f1df8031147ddfb7ea53e9d9e896d0ac9d4496))
* exclude e2e scripts from eslint ([22865f2](https://github.com/OTSkit/OTSkit-client/commit/22865f208f42ea50e12a0ecdc4b2e66db169363d))
* quote YAML name with colon-space, add yml eol=lf to gitattributes ([f0a378f](https://github.com/OTSkit/OTSkit-client/commit/f0a378fe71d3f885042af5084abb04b71c83ff2d))
* remove unused imports, update all [@alexalves87](https://github.com/alexalves87) refs to [@otskit](https://github.com/otskit) ([ead7bc6](https://github.com/OTSkit/OTSkit-client/commit/ead7bc697d8ca4bd56c7282731a981ef0c7f1530))
* revert GitHub Actions to v4 (v6 does not exist) ([e677387](https://github.com/OTSkit/OTSkit-client/commit/e6773871aca0afbe1e32b237ce9a651661681b9b))
* revert version to 0.1.1 (last published on npm) ([2854338](https://github.com/OTSkit/OTSkit-client/commit/285433888654779e808bcd3b0f4c08fe3427631b))
* update README to @otskit/client ([083a93c](https://github.com/OTSkit/OTSkit-client/commit/083a93c941f5b95ec356a28fb7e49ab99a9a5f46))
