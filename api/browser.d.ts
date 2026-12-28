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

/** SHA-256 of the bytes: Web Crypto where the page has it, the same digest in JavaScript where not. */
declare function hashBytes(data: Uint8Array): Promise<Uint8Array>;
/**
 * SHA-256 of a user-selected File/Blob of any size. Up to 64 MiB it is loaded whole and hashed as
 * `hashBytes` does; a larger one is read piece by piece with a fixed memory cost, about four
 * times slower.
 */
declare function hashBlob(blob: Blob): Promise<Uint8Array>;

/** The bytes as lowercase hex. Anything that is not a Uint8Array is rejected. */
declare function bytesToHex(bytes: Uint8Array): string;

/** Calendars confirmed to accept browser-origin CORS requests (verified 2026-07-28). */
declare const BROWSER_CALENDARS: readonly string[];
interface BrowserClientOptions {
    /**
     * How many different calendars the proof must name before `stamp` returns it: 1 to 3.
     *
     * @default 2
     */
    minimumSuccessfulSubmissions?: number;
    /** An object with debug, info, warn and error. The digest that is stamped is never logged. */
    logger?: Logger;
}
/**
 * The OpenTimestamps client for a web page: `stamp` a digest with the public aggregators and
 * `upgrade` the pending .ots later. Bytes are `Uint8Array`. There is no `verify` here.
 *
 * @example
 * ```ts
 * import { OpenTimestampsBrowserClient, hashBlob } from '@otskit/client/browser'
 *
 * const client = new OpenTimestampsBrowserClient()
 * export const stampFile = async (file: File): Promise<Uint8Array> =>
 *   client.stamp(await hashBlob(file))
 * ```
 */
declare class OpenTimestampsBrowserClient {
    #private;
    /** @throws {ValidationError} `OTS_CLIENT_INVALID_ARGUMENT` for a wrong option. */
    constructor(options?: BrowserClientOptions);
    /**
     * hash: 32-byte Uint8Array or 64-char hex. Returns the pending .ots as Uint8Array.
     * Throws ValidationError for a wrong digest and StampError when the answers name fewer
     * calendars of the public list than `minimumSuccessfulSubmissions`; its `partialProof` keeps what did arrive.
     * `options.signal` cancels the call: it rejects with `AbortError` (`OTS_CLIENT_ABORTED`).
     */
    stamp(hash: Uint8Array | string, options?: OperationOptions): Promise<Uint8Array>;
    /**
     * proof: a pending .ots as bytes. Asks, once, the calendars it references (allowlisted) and
     * resolves with the proof to keep, whether it now holds a Bitcoin attestation (`complete`),
     * whether the round added anything (`changed`) and the calendars that failed (`failures`).
     * "Not yet" is `complete: false, changed: false`, the normal state until Bitcoin mines the
     * commitment (typically an hour or more after stamping). The public calendars say "not yet"
     * without CORS permission, so a page cannot read it, nor tell it from a calendar that is down:
     * such a calendar is listed in `failures` with `OTS_CLIENT_ANSWER_UNREADABLE` and the round
     * still resolves. Throws UpgradeError when nothing new came and a calendar failed any other
     * way, or when the proof names no calendar that may be asked.
     * `options.signal` cancels the round: it rejects with `AbortError` (`OTS_CLIENT_ABORTED`).
     * A proof that already holds a Bitcoin attestation is returned with no request, unless
     * `options.askPending` is true: then its pending calendars are asked all the same.
     */
    upgrade(proof: Uint8Array, options?: UpgradeOptions): Promise<UpgradeResult>;
}

export { AbortError, BROWSER_CALENDARS, NetworkError, OpenTimestampsBrowserClient, OpenTimestampsClientError, SizeLimitExceededError, StampError, TimeoutError, UpgradeError, ValidationError, bytesToHex, hashBlob, hashBytes };
export type { BrowserClientOptions, ClientErrorCode, ClientErrorOptions, Logger, NetworkErrorOptions, OperationOptions, StampErrorOptions, UpgradeFailure, UpgradeOptions, UpgradeResult };
