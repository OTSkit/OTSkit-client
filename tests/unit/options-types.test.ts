import { describe, it, expect } from 'vitest'
import { OpenTimestampsClient } from '../../src/client.js'
import type { ClientOptions, ResilienceOptions } from '../../src/types.js'

// The assertions here are made by `npm run typecheck`: each literal must compile, and each
// expected error must still be an error.
describe('the type of the resilience options', () => {
  it('lets a caller set one nested value at any level', () => {
    const accepted: ClientOptions[] = [
      { resilience: { retries: { enabled: false } } },
      { resilience: { retries: { maxAttempts: 1 } } },
      { resilience: { retries: { backoff: { jitter: 'none' } } } },
      { resilience: { circuitBreaker: { halfOpenMaxAttempts: 2 } } },
      { resilience: { totalTimeoutMs: 1000 } },
    ]
    // At run time the same literals are accepted too.
    for (const options of accepted) {
      expect(new OpenTimestampsClient(options)).toBeInstanceOf(OpenTimestampsClient)
    }
  })

  it('still rejects a value outside the published ones and an incomplete resolved config', () => {
    // @ts-expect-error 'bogus' is not a jitter
    const badLiteral: ClientOptions = { resilience: { retries: { backoff: { jitter: 'bogus' } } } }
    // @ts-expect-error the resolved configuration requires every field
    const incomplete: ResilienceOptions = { totalTimeoutMs: 1 }
    void incomplete
    // The literal the compiler rejects is rejected at run time as well.
    expect(() => new OpenTimestampsClient(badLiteral)).toThrow(
      /^resilience\.retries\.backoff\.jitter must be/
    )
  })
})
