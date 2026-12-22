/**
 * @otskit/client
 *
 * Client SDK for OpenTimestamps with resilience patterns
 *
 * @module
 */

// Main client
export { OpenTimestampsClient } from './client.js'

// Types
export type {
  ClientOptions,
  OperationOptions,
  ResilienceInput,
  ResilienceOptions,
  RetryOptions,
  CircuitBreakerOptions,
  Logger,
  UpgradeFailure,
  UpgradeOptions,
  UpgradeResult,
  VerificationResult,
  VerificationSuccess,
  VerificationPending,
  VerificationInvalid,
  VerificationIndeterminate,
  BackoffStrategy,
  JitterType,
} from './types.js'

export { DEFAULT_CALENDARS, DEFAULT_RESILIENCE, isVerified } from './types.js'

// Errors
export type {
  ClientErrorCode,
  ClientErrorOptions,
  NetworkErrorOptions,
  StampErrorOptions,
} from './errors.js'
export {
  OpenTimestampsClientError,
  ValidationError,
  StampError,
  UpgradeError,
  AbortError,
  NetworkError,
  TimeoutError,
  CircuitBreakerError,
} from './errors.js'

// The three states getCircuitState() reports
export { CircuitState } from './network/circuit-breaker.js'

// Errors a calendar or the explorer can answer with
export { CommitmentNotFoundError } from './errors.js'

// Checking one attestation against one explorer
export { EsploraClient, verifyTimestampAttestation, PUBLIC_ESPLORA_URL } from './network/esplora.js'
export type { EsploraClientOptions } from './network/esplora.js'
export { EsploraResponseError } from './errors.js'

// Re-exported core types, for callers that need to work with proofs directly
export type { Attestation, BitcoinAttestation, PendingAttestation } from '@otskit/core'
export { DetachedTimestampFile, Timestamp } from '@otskit/core'

// Hashing utilities
export { hashBuffer, hashFile } from './utils/hash.js'

export { SizeLimitExceededError } from './errors.js'
