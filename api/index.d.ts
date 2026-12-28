import { Attestation } from '@otskit/core';
export { Attestation, BitcoinAttestation, DetachedTimestampFile, PendingAttestation, Timestamp } from '@otskit/core';

/**
 * Error classes of the OpenTimestamps Client SDK.
 */
/**
 * Stable identifier of a failure. It is the contract: a code keeps its meaning within a major
 * version, while `message` is a diagnostic for people and may change in any release.
 *
 * A minor version may add codes, and the type says so: besides the codes of this version it
 * admits any other `OTS_CLIENT_…` string, so a `switch` over `code` needs a `default` branch.
 * A table typed with every code will ask for the new one.
 *
 * The code says what failed for the caller of this SDK. When the failure started somewhere else
 * (the proof parser of `@otskit/core`, `fetch`, DNS), that error is in `cause`, with its own
 * code if it has one. `error.code` also works where `instanceof` does not: between two
 * installed copies of the package and after a bundler renames the classes.
 */
type ClientErrorCode = KnownClientCode | LaterCode;
/** A code a later version may add. The `& {}` keeps the listed codes in an editor's suggestions. */
type LaterCode = `OTS_CLIENT_${string}` & {};
/** The codes of the errors this version raises. */
type KnownClientCode = 
/** An argument or option of the call is wrong. */
'OTS_CLIENT_INVALID_ARGUMENT'
/** The bytes given as a proof are not a readable .ots file. `cause` is the parser's error. */
 | 'OTS_CLIENT_INVALID_PROOF'
/**
 * The proof is larger than this client reads (1 MiB). Nothing was read: `upgrade` throws it,
 * `verify` gives it as the code of an `indeterminate` result.
 */
 | 'OTS_CLIENT_PROOF_TOO_LARGE'
/**
 * Reading the proof would take more work than a read may (`OTS_READ_BUDGET_EXCEEDED` of
 * `@otskit/core`, in `cause`). The reading stopped, so nothing is known about the proof:
 * `upgrade` throws it, `verify` gives it as the code of an `indeterminate` result.
 */
 | 'OTS_CLIENT_PROOF_TOO_COSTLY'
/** The request got no response: the name did not resolve or the connection failed. */
 | 'OTS_CLIENT_NETWORK_ERROR'
/**
 * The server is at an address that is not public (private, loopback, link-local, reserved) and
 * the client was not told to allow that. Nothing was sent.
 */
 | 'OTS_CLIENT_ADDRESS_REFUSED'
/**
 * The runtime gives the client no way to check the address of a server before connecting
 * (Deno before 2.7.13, Supabase Edge Functions, Cloudflare Workers), and the client was not
 * told to allow private addresses. Nothing was sent, and asking again changes nothing.
 */
 | 'OTS_CLIENT_ADDRESS_CHECK_UNAVAILABLE'
/**
 * Browser only: a GET gave no answer the page may read. The server is down, or it answered
 * without CORS permission, as a public calendar does while a timestamp is not confirmed yet;
 * a browser does not let a page tell the two apart.
 */
 | 'OTS_CLIENT_ANSWER_UNREADABLE'
/** The caller's signal aborted the call. `cause` is the reason the signal gave. */
 | 'OTS_CLIENT_ABORTED'
/** A server did not answer within a time limit of this SDK (`resilience.*TimeoutMs`). */
 | 'OTS_CLIENT_TIMEOUT'
/** The server answered with an error status, available in `status`. */
 | 'OTS_CLIENT_HTTP_ERROR'
/** The server answered with a redirect, which is never followed. `status` has it, except in a browser. */
 | 'OTS_CLIENT_REDIRECT_REFUSED'
/** The circuit breaker of that server is open; nothing was sent. */
 | 'OTS_CLIENT_CIRCUIT_OPEN'
/** The calendar does not know the commitment yet (HTTP 404). */
 | 'OTS_CLIENT_COMMITMENT_NOT_FOUND'
/** The response is larger than allowed. */
 | 'OTS_CLIENT_RESPONSE_TOO_LARGE'
/**
 * The calendar answered with bytes that are not a timestamp (`cause` is the parser's error),
 * or with a timestamp `stamp` cannot use: no pending or Bitcoin attestation, or too deep to
 * fit in a proof.
 */
 | 'OTS_CLIENT_INVALID_CALENDAR_RESPONSE'
/** The block explorer answered with something that is not what was asked for. */
 | 'OTS_CLIENT_INVALID_ESPLORA_RESPONSE'
/**
 * The block explorer has no block at that height (HTTP 404). It says nothing about why: the
 * explorer may be behind, or the height may not exist.
 */
 | 'OTS_CLIENT_BLOCK_NOT_FOUND'
/** The two explorers report different blocks for the same height. */
 | 'OTS_CLIENT_EXPLORERS_DISAGREE'
/** The answers name too few calendars, or no calendar could be used. */
 | 'OTS_CLIENT_STAMP_FAILED'
/**
 * The proof names no calendar this client may ask: it has no pending attestation, or none
 * names a calendar in the client's list. Asking again with the same proof cannot help.
 */
 | 'OTS_CLIENT_NO_CALENDAR_TO_ASK'
/**
 * In `failures` of `upgrade`: the proof names a calendar outside the client's list, so it was
 * not asked. It does not make the call fail.
 */
 | 'OTS_CLIENT_CALENDAR_NOT_ALLOWED'
/**
 * In `failures` of `upgrade`: the proof holds more questions than one call asks (16; a
 * question is one calendar and one commitment), and this calendar has one left out, the same
 * in every call. It does not make the call fail.
 */
 | 'OTS_CLIENT_TOO_MANY_CALENDARS'
/** Nothing new came for the proof and at least one calendar failed. See `failures`. */
 | 'OTS_CLIENT_UPGRADE_FAILED';
/** What every error of this SDK accepts besides its message. */
interface ClientErrorOptions {
    /** Whatever was caught. Any value, not only an `Error`. */
    cause?: unknown;
    /** A narrower code than the default of the class. */
    code?: ClientErrorCode;
}
/**
 * Base class for all SDK-specific errors. `name` and `code` are written out as literals, so
 * they survive a minifier that renames the classes.
 */
declare abstract class OpenTimestampsClientError extends Error {
    abstract readonly name: string;
    readonly code: ClientErrorCode;
    constructor(message: string, code: ClientErrorCode, options?: ClientErrorOptions);
}
/**
 * The caller's signal aborted the call. Whatever the signal gave as its reason is in `cause`,
 * unchanged: the platform's `AbortError` for a plain `abort()`, its `TimeoutError` for
 * `AbortSignal.timeout()`, or the value passed to `abort(reason)`.
 */
declare class AbortError extends OpenTimestampsClientError {
    readonly name = "AbortError";
    constructor(reason: unknown);
}
/** A wrong argument, option, URL or proof file. */
declare class ValidationError extends OpenTimestampsClientError {
    readonly name = "ValidationError";
    constructor(message: string, options?: ClientErrorOptions);
}
/** What `StampError` accepts besides what every error does. */
interface StampErrorOptions extends ClientErrorOptions {
    /** The proof built from the answers that did arrive. */
    partialProof?: Uint8Array;
}
/** Too few calendars took the digest. Says who did, who did not, and keeps what arrived. */
declare class StampError extends OpenTimestampsClientError {
    readonly name = "StampError";
    /** The destinations whose answer is in the proof. */
    readonly successfulSubmissions: ReadonlyArray<{
        readonly calendar: string;
    }>;
    /** The destinations that were not used or gave nothing usable, each with its error. */
    readonly failedSubmissions: ReadonlyArray<{
        readonly calendar: string;
        readonly error: Error;
    }>;
    /**
     * A complete `.ots` file with the answers that did arrive, when there was at least one. It
     * is a proof of the moment of this call with fewer calendars than were asked for: keep it
     * and `upgrade()` it later, or stamp again and get a later date.
     */
    readonly partialProof?: Uint8Array;
    constructor(message: string, successful: ReadonlyArray<{
        calendar: string;
    }>, failed: ReadonlyArray<{
        calendar: string;
        error: Error;
    }>, options?: StampErrorOptions);
}
/**
 * The round could not say anything about the proof: nothing new came and at least one calendar
 * failed (see `failures`), or the proof names no calendar that can be asked.
 */
declare class UpgradeError extends OpenTimestampsClientError {
    readonly name = "UpgradeError";
    /**
     * The calendars that failed or were not asked, each with its error. Of those not asked it holds
     * the first 16: when the proof names more, the message of the last of them says how many.
     */
    readonly failures: ReadonlyArray<{
        calendar: string;
        error: Error;
    }>;
    constructor(message: string, failures?: ReadonlyArray<{
        calendar: string;
        error: Error;
    }>, options?: ClientErrorOptions);
}
interface NetworkErrorOptions extends ClientErrorOptions {
    status?: number;
    retryable?: boolean;
    retryAfterMs?: number;
}
/** A server could not be reached, or what it answered could not be used. */
declare class NetworkError extends OpenTimestampsClientError {
    readonly name: string;
    /** HTTP status code when the failure originates from an HTTP response. */
    readonly status?: number;
    /**
     * `true` for a failure that may pass (no connection, no answer in time, HTTP 408, 429, 500,
     * 502, 503, 504): the SDK repeats such a request while attempts and time remain. `false` when
     * repeating the same request cannot help. Absent when the SDK does not know; it does not
     * repeat that request either.
     */
    readonly retryable?: boolean;
    /**
     * How long the server asked to wait before asking again (its `Retry-After` header), in
     * milliseconds. Present when the server sent it with a status that may pass.
     */
    readonly retryAfterMs?: number;
    constructor(message: string, options?: NetworkErrorOptions, code?: ClientErrorCode);
}
/**
 * A server did not answer within a time limit of this SDK. The message names the option that
 * set the limit. A limit the caller sets with its own signal is an `AbortError` instead.
 */
declare class TimeoutError extends NetworkError {
    readonly name = "TimeoutError";
    constructor(message: string, options?: NetworkErrorOptions);
}
/** The circuit of that server is open, or probing with another request: nothing was sent. */
declare class CircuitBreakerError extends NetworkError {
    readonly name = "CircuitBreakerError";
    constructor(calendar: string);
}
/** The calendar does not yet know the queried commitment (HTTP 404). */
declare class CommitmentNotFoundError extends NetworkError {
    readonly name = "CommitmentNotFoundError";
    constructor(message: string, options?: NetworkErrorOptions);
}
/** The explorer answered something that is not what was asked for, or the two explorers disagree. */
declare class EsploraResponseError extends NetworkError {
    readonly name = "EsploraResponseError";
    constructor(message: string, options?: NetworkErrorOptions);
}
/** Response exceeds the allowed byte limit (DoS defense). */
declare class SizeLimitExceededError extends NetworkError {
    readonly name = "SizeLimitExceededError";
    readonly maxBytes: number;
    readonly actualBytes?: number;
    constructor(maxBytes: number, actualBytes?: number, options?: NetworkErrorOptions);
}

/**
 * Type definitions for the OpenTimestamps Client SDK
 */

/** Logger interface for observability. */
interface Logger {
    debug(message: string, ...args: unknown[]): void;
    info(message: string, ...args: unknown[]): void;
    warn(message: string, ...args: unknown[]): void;
    error(message: string, ...args: unknown[]): void;
}
/** Backoff strategy for retries */
type BackoffStrategy = 'exponential' | 'linear' | 'constant';
/** Jitter type for randomizing backoff delays */
type JitterType = 'none' | 'full' | 'equal';
/**
 * Retry configuration. Only a failure that may pass is retried: no connection, no answer within
 * `attemptTimeoutMs`, HTTP 408, 429, 500, 502, 503 or 504. A `Retry-After` longer than the
 * backoff is waited for when it fits in `requestTimeoutMs`; otherwise the request ends there.
 */
interface RetryOptions {
    enabled: boolean;
    /** Attempts in all, the first one included. */
    maxAttempts: number;
    backoff: {
        strategy: BackoffStrategy;
        initialDelayMs: number;
        /** Cap of the computed delay; 0 means no wait at all. */
        maxDelayMs?: number;
        jitter: JitterType;
    };
}
/**
 * Circuit breaker configuration, per server. Off by default: it is for a process that keeps
 * asking the same servers, where it saves requests to one that is down.
 */
interface CircuitBreakerOptions {
    /** @default false */
    enabled: boolean;
    /**
     * Consecutive failed requests (each with its retries) that open the circuit. A final 4xx
     * answer and a call the caller aborts are not failures.
     */
    failureThreshold: number;
    /** How long the circuit stays open before one request is let through as a probe. */
    recoveryTimeoutMs: number;
}
/** Network resilience configuration */
interface ResilienceOptions {
    /**
     * Time limit of one request to one server, its retries and the waits between them included.
     * A call makes several requests (one per calendar, up to three per Bitcoin attestation), so
     * this is not a limit for the call: for that, pass `AbortSignal.timeout(ms)` as `signal`.
     */
    requestTimeoutMs: number;
    /** Time limit of each attempt, from sending the request to the last byte of the answer. */
    attemptTimeoutMs: number;
    retries: RetryOptions;
    circuitBreaker: CircuitBreakerOptions;
    /**
     * Maximum bytes allowed in the response body. Defaults to 100 KB. A calendar response is
     * never read past 10 000 bytes, whatever this says.
     */
    maxResponseBytes?: number;
}
/**
 * Resilience values a caller may set. Every field is optional at every level; what is left out
 * takes its default from DEFAULT_RESILIENCE.
 */
interface ResilienceInput {
    /** Time limit of one request to one server, retries included. Not a limit for the call. */
    requestTimeoutMs?: number;
    /** Time limit of each attempt, from sending the request to the last byte of the answer. */
    attemptTimeoutMs?: number;
    retries?: Partial<Omit<RetryOptions, 'backoff'>> & {
        backoff?: Partial<RetryOptions['backoff']>;
    };
    circuitBreaker?: Partial<CircuitBreakerOptions>;
    /**
     * Maximum bytes allowed in the response body. Defaults to 100 KB. A calendar response is
     * never read past 10 000 bytes, whatever this says.
     */
    maxResponseBytes?: number;
}
/** Client configuration options */
interface ClientOptions {
    /**
     * Where `stamp` submits digests: https base URLs with no credentials, query or fragment,
     * 16 at most (what one `upgrade` call asks). Defaults to the public aggregators
     * (DEFAULT_CALENDARS).
     */
    calendars?: readonly string[];
    /**
     * Calendars `upgrade` may ask besides the public ones, as exact base URLs (no wildcard). A
     * proof names the calendar that can complete it; one outside the public list is only asked if
     * it is listed here. `calendars` does not imply it: a calendar of your own goes in both.
     * `stamp` counts only the calendars `upgrade` may ask, so one left out here adds nothing to
     * `minimumSuccessfulSubmissions`.
     * A listed calendar is under the same address rule as the rest (see `allowPrivateCalendars`).
     *
     * @default [] (only the public calendars)
     */
    upgradeCalendars?: readonly string[];
    /** Network resilience configuration */
    resilience?: ResilienceInput;
    /** Optional logger for observability */
    logger?: Logger;
    /**
     * Cancels every call of this client, in flight or made later: each rejects with `AbortError`
     * (`OTS_CLIENT_ABORTED`). A call that brings its own signal is cancelled by either.
     */
    signal?: AbortSignal;
    /**
     * How many different calendars the proof must name before `stamp` returns it (default: 2),
     * among those `upgrade` of this client may ask: the public ones and `upgradeCalendars`.
     * An answer counts once and so does a calendar: the same URL twice, or an aggregator next to
     * the calendar behind it, are one. It is redundancy between calendars, not between operators.
     */
    minimumSuccessfulSubmissions?: number;
    /**
     * Base URL for the Esplora block explorer used by verify().
     * By default verify() asks Blockstream (https://blockstream.info/api) and requires
     * mempool.space to report the same block. Set this to use a self-hosted or alternative
     * explorer: then only that one is asked, and what it reports is taken as the chain. That
     * holds for any value, the default URL included: leave it unset to keep the second explorer.
     * An https base URL with no credentials, query or fragment; see `allowPrivateEsplora` for an
     * explorer on localhost or on the local network.
     */
    esploraUrl?: string;
    /**
     * Lets calendars be at private addresses, and over plain http: the ones in `calendars` and
     * `upgradeCalendars`, and also any public calendar whose name resolves to one.
     *
     * Without it, a connection to a calendar is only opened to a public address: not to a
     * private, loopback, link-local or otherwise reserved one, whether the URL carries the address
     * or a name that resolves to it. The check is made on the address each connection is opened
     * to, so a name that changes after being checked gains nothing. A refusal is a `NetworkError`
     * `OTS_CLIENT_ADDRESS_REFUSED`. It does not know your network: addresses that are public and
     * routed inside your organisation pass, so keep taking calendar URLs from users out of reach
     * or filter egress as well.
     *
     * @default false
     */
    allowPrivateCalendars?: boolean;
    /**
     * The same for the block explorer: lets `esploraUrl` be on localhost or on the local
     * network, and over plain http. It does not relax the rule for calendars.
     *
     * @default false
     */
    allowPrivateEsplora?: boolean;
}
/** Operation-specific options */
interface OperationOptions {
    /**
     * Cancels this call: it rejects with `AbortError` (`OTS_CLIENT_ABORTED`), the signal's reason
     * in `cause`, also when the signal was aborted beforehand. `AbortSignal.timeout(ms)` gives the
     * whole call a time limit. The client's own signal, if any, still cancels the call too.
     */
    signal?: AbortSignal;
}
/** What `upgrade` takes besides the signal. */
interface UpgradeOptions extends OperationOptions {
    /**
     * Ask the calendars the proof names even when it already holds a Bitcoin attestation.
     * `upgrade` takes a Bitcoin attestation at its word and stops there; this is the way out when
     * `verify` answered `invalid` with `OTS_CLIENT_ATTESTATION_MISMATCH` for a proof that still
     * names a calendar, which may hold the attestation that does verify. The round is the usual
     * one, errors included; `complete` still means only that the proof holds a Bitcoin attestation.
     *
     * @default false
     */
    askPending?: boolean;
}
/**
 * The proof commits to the merkle root of the block that the explorer reports at `blockHeight`.
 *
 * Which block sits at that height is the explorer's word. With the default explorer
 * (blockstream.info) a second one (mempool.space) must report the same block hash; with
 * `esploraUrl`, only that explorer is asked. Proof of work, confirmations and membership in
 * the best chain are not checked: for that, compare `blockHash` with a Bitcoin node you run,
 * or point `esploraUrl` at an explorer backed by one.
 *
 * When the proof has several Bitcoin attestations, this is the lowest block that verifies. A
 * block that could not be checked is never passed over for a higher one: that result is
 * `indeterminate`, so the same proof does not give two different blocks.
 */
interface VerificationSuccess {
    readonly status: 'verified';
    readonly blockHeight: number;
    /** The time the miner wrote in the block header (epoch seconds), not a measured time. */
    readonly blockTime: number;
    /** Hash of that block, in the usual display order (64 lowercase hex characters). */
    readonly blockHash: string;
}
/**
 * No Bitcoin attestation yet, and the proof names a calendar that has still to confirm it:
 * `upgrade()` later. This is the normal state of a fresh timestamp.
 *
 * In the three results that are not `verified`, `code` is the contract and `reason` a diagnostic
 * for people that may change in any release. New codes may come in a minor version, and the
 * types say so: each `code` admits any other `OTS_CLIENT_…` string besides the ones listed.
 */
interface VerificationPending {
    readonly status: 'pending';
    readonly code: 'OTS_CLIENT_NOT_CONFIRMED_YET' | LaterCode;
    readonly reason: string;
}
/**
 * The check was completed and contradicts the proof; asking again will not change it.
 * Every Bitcoin attestation was compared with its block and none matches
 * (`ATTESTATION_MISMATCH`), the file is not the one that was stamped (`FILE_HASH_MISMATCH`),
 * or the bytes are not an .ots proof this client can read (`INVALID_PROOF`).
 */
interface VerificationInvalid {
    readonly status: 'invalid';
    readonly code: 'OTS_CLIENT_INVALID_PROOF' | 'OTS_CLIENT_FILE_HASH_MISMATCH' | 'OTS_CLIENT_ATTESTATION_MISMATCH' | LaterCode;
    readonly reason: string;
}
/**
 * The check could not be completed, so the proof is neither confirmed nor contradicted.
 *
 * - `OTS_CLIENT_NO_BITCOIN_ATTESTATION`: the proof has only attestations this client cannot
 *   check (Litecoin, unknown kinds) and no calendar left to ask. Waiting will not help.
 * - `OTS_CLIENT_WEAK_HASH`: the file was hashed with SHA-1 or RIPEMD-160. The attestation is
 *   not checked, and asking again will not change that.
 * - `OTS_CLIENT_TOO_MANY_ATTESTATIONS`: the lowest attestations do not match their blocks and
 *   the proof has more than this client checks in one call.
 * - `OTS_CLIENT_PROOF_TOO_LARGE`: the proof is over 1 MiB and was not read.
 * - `OTS_CLIENT_PROOF_TOO_COSTLY`: reading the proof would take more work than a read may, and
 *   the reading was given up. Asking again will not change that.
 * - Any other code is that of the error that kept the lowest unchecked attestation from being
 *   compared with its block: the explorer could not be reached, has no block at that height
 *   (`OTS_CLIENT_BLOCK_NOT_FOUND`), disagrees with the second one
 *   (`OTS_CLIENT_EXPLORERS_DISAGREE`)… Most of these are worth another try later.
 */
interface VerificationIndeterminate {
    readonly status: 'indeterminate';
    readonly code: 'OTS_CLIENT_NO_BITCOIN_ATTESTATION' | 'OTS_CLIENT_TOO_MANY_ATTESTATIONS' | 'OTS_CLIENT_WEAK_HASH' | ClientErrorCode;
    readonly reason: string;
}
/** Result of verify(). Switch on result.status for exhaustive narrowing. */
type VerificationResult = VerificationSuccess | VerificationPending | VerificationInvalid | VerificationIndeterminate;
/** Type guard: true when verification succeeded. */
declare const isVerified: (r: VerificationResult) => r is VerificationSuccess;
type DeepReadonly<T> = {
    readonly [K in keyof T]: T[K] extends object ? DeepReadonly<T[K]> : T[K];
};
/**
 * Where a client stamps by default: the public aggregators, the names their operators publish
 * for submitting digests. Each one answers with a pending attestation that names the calendar
 * behind it, which is where `upgrade` asks later. Read-only: pass `calendars` to use others.
 */
declare const DEFAULT_CALENDARS: readonly string[];
/** Default resilience configuration. Read-only at every level (Object.freeze is shallow). */
declare const DEFAULT_RESILIENCE: DeepReadonly<ResilienceOptions>;
/**
 * A calendar named by the proof that was not asked, could not be asked, or whose answer could not
 * be used. Three codes say a calendar was not heard, without the call failing for it:
 * `OTS_CLIENT_CALENDAR_NOT_ALLOWED` (outside the client's list), `OTS_CLIENT_TOO_MANY_CALENDARS`
 * (past the 16 one call asks) and, in a browser, `OTS_CLIENT_ANSWER_UNREADABLE`.
 */
interface UpgradeFailure {
    /** The calendar URL as the proof names it. */
    calendar: string;
    /**
     * Why. Normally an error of this SDK: narrow it with
     * `error instanceof OpenTimestampsClientError` to read its `code`.
     */
    error: Error;
}
/**
 * What one round of `upgrade` left. `Bytes` is `Buffer` in the Node client and `Uint8Array` in
 * the browser one.
 */
interface UpgradeResult<Bytes extends Uint8Array = Uint8Array> {
    /** The proof to keep: the merged one when `changed`, otherwise a copy of the one given. */
    proof: Bytes;
    /**
     * The proof holds a Bitcoin attestation. Nothing was checked against the chain: only `verify`
     * says whether that attestation is true.
     */
    complete: boolean;
    /** This round added something to the proof. It can be `true` without `complete`. */
    changed: boolean;
    /**
     * Calendars the proof names that failed or were not asked, in a round that did not reject.
     * Not empty does not mean something went wrong: see the codes in `UpgradeFailure`.
     * Of the calendars that were not asked it holds the first 16: when the proof names more, the
     * message of the last of them says how many.
     */
    failures: readonly UpgradeFailure[];
}

/**
 * Main OpenTimestamps Client SDK
 */

/**
 * The OpenTimestamps client for Node.js: stamps a digest with the public calendars, asks them
 * later for the Bitcoin attestation, and checks a proof against the block the explorers report.
 * Every request has time limits and retries (see `ResilienceOptions`).
 *
 * @example
 * ```ts
 * import { OpenTimestampsClient, hashFile } from '@otskit/client'
 *
 * const client = new OpenTimestampsClient()
 *
 * // Stamp the digest of a file: a pending proof comes back
 * const digest = await hashFile('contract.pdf')
 * const pending = await client.stamp(digest)
 *
 * // Later (Bitcoin typically takes an hour or more), ask the calendars once
 * const { proof, complete } = await client.upgrade(pending)
 *
 * // Once complete, check it against the chain and against the file
 * if (complete) {
 *   const result = await client.verify(proof, digest)
 *   if (result.status === 'verified') console.log(`In block ${result.blockHeight}`)
 * }
 * ```
 */
declare class OpenTimestampsClient {
    #private;
    /**
     * Create a new OpenTimestamps client. Nothing is sent until a method is called.
     *
     * @param options Client configuration options
     *
     * @throws {ValidationError} `OTS_CLIENT_INVALID_ARGUMENT` for a wrong option, naming it: a URL
     *   that is not an https base URL, an empty `calendars`, a `minimumSuccessfulSubmissions`
     *   above the number of calendars, a time limit out of range…
     */
    constructor(options?: ClientOptions);
    /**
     * Create a timestamp by submitting a hash to calendar servers
     *
     * @param hash SHA-256 hash of the data to timestamp (32 bytes as a Uint8Array, a Buffer being one, or 64 hex characters)
     * @param options Operation-specific options
     * @returns The .ots proof, normally with one pending attestation per calendar that answered
     *
     * @throws {ValidationError} If the hash is invalid
     * @throws {StampError} If the answers name fewer calendars that `upgrade` may ask than
     *   `minimumSuccessfulSubmissions` (one outside `upgradeCalendars` and the public list is not counted),
     *   or none could be used (see `failedSubmissions`); `partialProof` keeps what did arrive
     * @throws {AbortError} `OTS_CLIENT_ABORTED` if the signal aborts the call, even when enough
     *   calendars had already answered
     *
     * @example
     * ```ts
     * import { writeFile } from 'node:fs/promises'
     * import { OpenTimestampsClient, hashBuffer } from '@otskit/client'
     *
     * const client = new OpenTimestampsClient()
     * const digest = hashBuffer(new TextEncoder().encode('my data'))
     * await writeFile('my-data.ots', await client.stamp(digest))
     * ```
     */
    stamp(hash: Uint8Array | string, options?: OperationOptions): Promise<Buffer>;
    /**
     * Ask, once and at the same time, the calendars a proof without Bitcoin names for what they
     * have, and merge it. One call asks 16 questions at most (a question is one calendar and one
     * commitment, asked once, however the proof spells the calendar's URL), the first 16 of the
     * proof in every call; a proof of more than 1 MiB is not read.
     *
     * "Not yet" is not an error: when every calendar answers and none has anything new, the
     * result is the same proof with `complete: false` and `changed: false`. Ask again later
     * (Bitcoin typically takes an hour or more after stamping).
     *
     * @param incompleteProof The .ots proof returned by stamp() or by an earlier upgrade()
     * @param options `signal`, and `askPending` to ask the calendars of a proof that already
     *   holds a Bitcoin attestation (one `verify` found `invalid` with
     *   `OTS_CLIENT_ATTESTATION_MISMATCH`); without it such a proof is returned with no request
     * @returns The proof to keep, whether it now holds a Bitcoin attestation (`complete`), whether
     *   this round added anything (`changed`) and the calendars that failed (`failures`).
     *   `complete` is not a verification: only verify() checks the attestation against the chain.
     *
     * @throws {ValidationError} If the proof format is invalid, `OTS_CLIENT_PROOF_TOO_COSTLY`, or `OTS_CLIENT_PROOF_TOO_LARGE`
     * @throws {UpgradeError} `OTS_CLIENT_UPGRADE_FAILED` when nothing new came and at least one
     *   calendar that was asked failed (see `failures`); `OTS_CLIENT_NO_CALENDAR_TO_ASK` when the
     *   proof names no calendar this client may ask
     * @throws {AbortError} `OTS_CLIENT_ABORTED` if the signal aborts the round
     *
     * @example
     * ```ts
     * import { readFile, writeFile } from 'node:fs/promises'
     * import { OpenTimestampsClient } from '@otskit/client'
     *
     * const client = new OpenTimestampsClient()
     * const path = 'my-data.ots'
     * const { proof, complete, changed } = await client.upgrade(await readFile(path))
     * if (changed) await writeFile(path, proof)
     * if (!complete) console.log('Not yet: ask again later')
     * ```
     */
    upgrade(incompleteProof: Uint8Array, options?: UpgradeOptions): Promise<UpgradeResult<Buffer>>;
    /**
     * Verify a complete timestamp proof against the Bitcoin block the block explorers report:
     * which block sits at a height is their word. See `VerificationSuccess` for what `verified`
     * does and does not guarantee.
     *
     * @param proof The complete .ots proof with Bitcoin attestation
     * @param originalDataHash Optional: the original data hash to verify against. Without it the
     *   proof is checked against the chain, but not against any document.
     * @param options Operation-specific options
     * @returns What could be said about the proof. Bytes that are not an .ots file are `invalid`;
     *   a proof with no Bitcoin attestation that names a calendar still to confirm is `pending`:
     *   calendars are not asked, so call upgrade() first and verify the proof it returns. A proof
     *   this client cannot check either way is `indeterminate` (see `VerificationIndeterminate`).
     *
     * @throws {ValidationError} `OTS_CLIENT_INVALID_ARGUMENT` for a wrong argument or option
     * @throws {AbortError} `OTS_CLIENT_ABORTED` if the signal aborts the check
     *
     * @example
     * ```ts
     * import { readFile } from 'node:fs/promises'
     * import { OpenTimestampsClient, hashFile } from '@otskit/client'
     *
     * const client = new OpenTimestampsClient()
     * const completeProof = await readFile('contract.pdf.ots')
     * const result = await client.verify(completeProof, await hashFile('contract.pdf'))
     *
     * if (result.status === 'verified') {
     *   console.log(`Block ${result.blockHeight}, ${new Date(result.blockTime * 1000)}`)
     * } else {
     *   console.error(`${result.status} (${result.code}): ${result.reason}`)
     * }
     * ```
     */
    verify(proof: Uint8Array, originalDataHash?: Uint8Array | string, options?: OperationOptions): Promise<VerificationResult>;
    /**
     * Get the current state of the circuit breaker for a calendar or an explorer
     * Useful for monitoring and debugging
     *
     * @param calendarUrl The base URL of the server to check
     * @returns Circuit state: 'CLOSED', 'OPEN', or 'HALF_OPEN'; undefined if nothing was asked of
     * that server yet, after a reset, or when the circuit breaker is not enabled (it is off by
     * default)
     */
    getCircuitState(calendarUrl: string): 'CLOSED' | 'OPEN' | 'HALF_OPEN' | undefined;
    /**
     * Reset the circuit breaker for a specific calendar
     * Use this to manually recover a calendar that has been marked as failing
     *
     * @param calendarUrl The calendar URL to reset
     */
    resetCircuit(calendarUrl: string): void;
    /**
     * Reset all circuit breakers
     * Use this to clear all failure states
     */
    resetAllCircuits(): void;
}

/**
 * Circuit Breaker implementation for protecting against cascading failures
 */

/**
 * The states `getCircuitState()` reports. `CLOSED`: requests go through. `OPEN`: the server
 * failed too many times in a row and nothing is sent to it. `HALF_OPEN`: one request is let
 * through as a probe, and its outcome closes or reopens the circuit.
 */
declare enum CircuitState {
    CLOSED = "CLOSED",
    OPEN = "OPEN",
    HALF_OPEN = "HALF_OPEN"
}

/** Default public Esplora explorer (Bitcoin mainnet). */
declare const PUBLIC_ESPLORA_URL = "https://blockstream.info/api";
interface EsploraClientOptions {
    /**
     * Base URL of the explorer (defaults to Blockstream): https, with no credentials, query or
     * fragment. Useful for pointing to a Litecoin Esplora.
     */
    url?: string;
    /**
     * Lets the explorer be at a private address (a node on localhost or on the local network),
     * and over plain http. Without it a connection is only opened to a public address.
     *
     * @default false
     */
    allowPrivate?: boolean;
    /** Timeouts, retries and circuit breaker of this explorer's requests. Defaults as in the client. */
    resilience?: ResilienceInput;
    /** Receives what this explorer is asked and what fails. */
    logger?: Logger;
}
/**
 * Asks one Esplora block explorer, with its own time limits and retries. For checking an
 * attestation against a source of your choice with `verifyTimestampAttestation`; `verify()` of
 * the client needs none of this.
 */
declare class EsploraClient {
    #private;
    /**
     * @throws {ValidationError} For a wrong option, and for the `(networkLayer, options)` form of
     *   0.7, which would otherwise ask the default explorer whatever URL was meant.
     */
    constructor(options?: EsploraClientOptions);
    /**
     * Returns the block hash (64-char hex, lowercase) at the given height.
     *
     * @throws {ValidationError} If the height is not a non-negative safe integer
     * @throws {NetworkError} `OTS_CLIENT_BLOCK_NOT_FOUND` when the explorer has no block there,
     *   or the code of whatever kept it from answering
     */
    blockHash(height: number, signal?: AbortSignal): Promise<string>;
    /**
     * Fetches the raw 80-byte block header for `hash` and checks that it is that header:
     * sha256d(rawHeader) reversed must equal `hash`. This binds the header to the hash that was
     * asked for; that the hash is a block of the Bitcoin chain is still the explorer's word.
     */
    rawBlockHeader(hash: string, signal?: AbortSignal): Promise<Uint8Array>;
}
/**
 * Verifies a Bitcoin/Litecoin attestation against the corresponding block header.
 *
 * `digest` is the final tree commitment at the attestation point (32 bytes, must equal the
 * block's merkle root). `explorer` must point to the correct chain (Blockstream for Bitcoin;
 * a Litecoin Esplora for Litecoin). Returns the block time (epoch seconds) on success;
 * throws `VerificationError` if the digest does not match or the attestation is not
 * on-chain verifiable (`pending`/`unknown`). Fail-closed.
 *
 * Which block sits at that height is the explorer's word: neither proof of work nor
 * membership in the best chain is checked. Point `explorer` at a source you trust.
 */
declare function verifyTimestampAttestation(digest: Uint8Array, attestation: Attestation, explorer: EsploraClient, signal?: AbortSignal): Promise<number>;

/** SHA-256 of the bytes. Anything that is not a Uint8Array is rejected, never converted. */
declare function hashBuffer(data: Uint8Array): Buffer;
/**
 * SHA-256 of a file, read as a stream: a large file is never held in memory whole. Rejects with
 * the error of `node:fs` when the file cannot be read.
 */
declare function hashFile(path: string): Promise<Buffer>;

export { AbortError, CircuitBreakerError, CircuitState, CommitmentNotFoundError, DEFAULT_CALENDARS, DEFAULT_RESILIENCE, EsploraClient, EsploraResponseError, NetworkError, OpenTimestampsClient, OpenTimestampsClientError, PUBLIC_ESPLORA_URL, SizeLimitExceededError, StampError, TimeoutError, UpgradeError, ValidationError, hashBuffer, hashFile, isVerified, verifyTimestampAttestation };
export type { BackoffStrategy, CircuitBreakerOptions, ClientErrorCode, ClientErrorOptions, ClientOptions, EsploraClientOptions, JitterType, Logger, NetworkErrorOptions, OperationOptions, ResilienceInput, ResilienceOptions, RetryOptions, StampErrorOptions, UpgradeFailure, UpgradeOptions, UpgradeResult, VerificationIndeterminate, VerificationInvalid, VerificationPending, VerificationResult, VerificationSuccess };
