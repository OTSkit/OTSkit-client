/** upgradeProofBytes with the network layer replaced: what the real layer cannot be made to do. */
import { describe, it, expect } from 'vitest'
import { upgradeProofBytes } from '../../src/core/upgrade-core.js'
import { DEFAULT_CALENDAR_WHITELIST } from '../../src/network/calendar.js'
import { UpgradeError } from '../../src/errors.js'
import type { ResilientNetworkLayer } from '../../src/network/resilience.js'
import { FAKE_INCOMPLETE_OTS } from '../mocks/handlers.js'

const ALICE = 'https://alice.btc.calendar.opentimestamps.org'
const BOB = 'https://bob.btc.calendar.opentimestamps.org'

describe('upgradeProofBytes — a failure that is not an Error', () => {
  it('lists it as an Error that says what was thrown', async () => {
    // Typed as the Error it is not: nothing makes a rejection be one.
    const thrown = 'the socket fell' as unknown as Error
    const double = {
      request: () => Promise.reject(thrown),
    } as unknown as ResilientNetworkLayer

    const error = (await upgradeProofBytes(
      FAKE_INCOMPLETE_OTS,
      DEFAULT_CALENDAR_WHITELIST,
      double
    ).catch((e: unknown) => e)) as UpgradeError

    expect(error).toBeInstanceOf(UpgradeError)
    expect(error.failures).toEqual([
      { calendar: ALICE, error: new Error('the socket fell') },
      { calendar: BOB, error: new Error('the socket fell') },
    ])
  })
})
