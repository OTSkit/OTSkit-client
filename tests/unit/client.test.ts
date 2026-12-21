/**
 * OpenTimestampsClient: which calendars it uses and its circuit-breaker controls, plus what the
 * package entry exports.
 */
import { describe, it, expect } from 'vitest'
import { http, HttpResponse } from 'msw'
import { server } from '../mocks/server.js'
import * as entry from '../../src/index.js'
import { OpenTimestampsClient } from '../../src/client.js'
import { describeProof, recordRequests, recordingLogger } from '../mocks/inspect.js'

const HASH = 'a'.repeat(64)
const DEFAULTS = [
  'https://alice.btc.calendar.opentimestamps.org',
  'https://bob.btc.calendar.opentimestamps.org',
  'https://finney.calendar.eternitywall.com',
  'https://btc.calendar.catallaxy.com',
]

// allowPrivateCalendars skips the DNS lookup so the handlers alone decide the scenario.
const offline = { allowPrivateCalendars: true, resilience: { retries: { enabled: false } } }

describe('OpenTimestampsClient — calendars', () => {
  it('stamps against the four public aggregators when no calendars are given', async () => {
    const requests = recordRequests()
    const proof = await new OpenTimestampsClient(offline).stamp(HASH)
    expect(requests.sort()).toEqual(
      [
        'POST https://a.pool.eternitywall.com/digest',
        'POST https://a.pool.opentimestamps.org/digest',
        'POST https://b.pool.opentimestamps.org/digest',
        'POST https://ots.btc.catallaxy.com/digest',
      ].sort()
    )
    // The proof names the calendar behind each aggregator: that is where upgrade asks.
    expect(describeProof(proof).attestations).toEqual(DEFAULTS.map((u) => `pending ${u}`).sort())
  })

  it('upgrade asks the four calendars a default stamp names, not the aggregators', async () => {
    const client = new OpenTimestampsClient(offline)
    const proof = await client.stamp(HASH)
    const requests = recordRequests()
    const result = await client.upgrade(proof)
    expect(requests.map((r) => new URL(r.split(' ')[1]!).origin).sort()).toEqual(
      [...DEFAULTS].sort()
    )
    expect(result).toMatchObject({ complete: false, changed: false, failures: [] })
  })

  it('stamps against the given calendars and no others', async () => {
    const custom = 'https://custom.calendar.example.com'
    server.use(http.post(`${custom}/digest`, () => new HttpResponse(null, { status: 503 })))
    const requests = recordRequests()
    await expect(
      new OpenTimestampsClient({
        ...offline,
        calendars: [custom],
        minimumSuccessfulSubmissions: 1,
      }).stamp(HASH)
    ).rejects.toThrow('Insufficient successful submissions (0/1 required)')
    expect(requests).toEqual([`POST ${custom}/digest`])
  })

  it('logs how many calendars it starts with, and that it fell back to the defaults', () => {
    const logger = recordingLogger()
    new OpenTimestampsClient({ logger })
    expect(logger.lines).toEqual([
      'info: No calendars provided, using defaults',
      'info: OpenTimestamps client initialized with 4 calendars',
    ])

    const given = recordingLogger()
    new OpenTimestampsClient({ logger: given, calendars: DEFAULTS.slice(0, 2) })
    expect(given.lines).toEqual(['info: OpenTimestamps client initialized with 2 calendars'])
  })
})

describe('OpenTimestampsClient — circuit breaker controls', () => {
  const CAL = 'https://flaky.example.com'
  const OTHER = 'https://also-flaky.example.com'

  /** A client whose two calendars are down and whose circuits open at the first failure. */
  async function withOpenCircuits(logger = recordingLogger()) {
    server.use(
      ...[CAL, OTHER].map((url) =>
        http.post(`${url}/digest`, () => new HttpResponse(null, { status: 503 }))
      )
    )
    const client = new OpenTimestampsClient({
      allowPrivateCalendars: true,
      calendars: [CAL, OTHER],
      logger,
      resilience: {
        retries: { enabled: false },
        circuitBreaker: { enabled: true, failureThreshold: 1 },
      },
    })
    await client.stamp(HASH).catch(() => {})
    return client
  }

  it('getCircuitState is undefined for a calendar that was never contacted', () => {
    expect(new OpenTimestampsClient().getCircuitState(CAL)).toBeUndefined()
  })

  it('getCircuitState reports a calendar that keeps failing as OPEN', async () => {
    const client = await withOpenCircuits()
    expect([client.getCircuitState(CAL), client.getCircuitState(OTHER)]).toEqual(['OPEN', 'OPEN'])
  })

  it('resetCircuit clears that calendar only, and says so', async () => {
    const logger = recordingLogger()
    const client = await withOpenCircuits(logger)
    client.resetCircuit(CAL)
    expect([client.getCircuitState(CAL), client.getCircuitState(OTHER)]).toEqual([
      undefined,
      'OPEN',
    ])
    expect(logger.lines).toContain(`info: Manually resetting circuit breaker for ${CAL}`)
  })

  it('resetAllCircuits clears every calendar, and says so', async () => {
    const logger = recordingLogger()
    const client = await withOpenCircuits(logger)
    client.resetAllCircuits()
    expect([client.getCircuitState(CAL), client.getCircuitState(OTHER)]).toEqual([
      undefined,
      undefined,
    ])
    expect(logger.lines).toContain('info: Manually resetting all circuit breakers')
  })

  it('the controls work without a logger', async () => {
    const client = new OpenTimestampsClient()
    client.resetCircuit(CAL)
    client.resetAllCircuits()
    expect(client.getCircuitState(CAL)).toBeUndefined()
  })
})

describe('package entry', () => {
  it('exports exactly these values: anything added or removed is a decision, not an accident', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'AbortError',
      'CircuitBreakerError',
      'CircuitState',
      'CommitmentNotFoundError',
      'DEFAULT_CALENDARS',
      'DEFAULT_RESILIENCE',
      'DetachedTimestampFile',
      'EsploraClient',
      'EsploraResponseError',
      'NetworkError',
      'OpenTimestampsClient',
      'OpenTimestampsClientError',
      'PUBLIC_ESPLORA_URL',
      'SizeLimitExceededError',
      'StampError',
      'TimeoutError',
      'Timestamp',
      'UpgradeError',
      'ValidationError',
      'hashBuffer',
      'hashFile',
      'isVerified',
      'verifyTimestampAttestation',
    ])
  })

  it('ignores a network layer slipped into the options: requests go out through its own', async () => {
    const reached: string[] = []
    const planted = {
      request: (url: string) => Promise.reject(new Error(`planted ${reached.push(url)}`)),
    }
    const requests = recordRequests()
    const options = { ...offline, _networkLayer: planted, networkLayer: planted }
    await new OpenTimestampsClient(options).stamp(HASH)
    expect(reached).toEqual([])
    expect(requests).toHaveLength(4)
  })

  it('keeps its state and its helpers out of reach of the caller', () => {
    expect(Object.keys(new OpenTimestampsClient(offline))).toEqual([])
    expect(Object.getOwnPropertyNames(OpenTimestampsClient.prototype).sort()).toEqual([
      'constructor',
      'getCircuitState',
      'resetAllCircuits',
      'resetCircuit',
      'stamp',
      'upgrade',
      'verify',
    ])
  })

  it('does not hand out the block-header check of core, which takes another byte order in each core major', () => {
    expect(Object.keys(entry)).not.toContain('verifyAgainstBlockheader')
  })

  it('isVerified is true only for a verified result', () => {
    expect(
      entry.isVerified({ status: 'verified', blockHeight: 1, blockHash: 'ab', blockTime: 2 })
    ).toBe(true)
    expect(
      entry.isVerified({ status: 'pending', code: 'OTS_CLIENT_NOT_CONFIRMED_YET', reason: 'r' })
    ).toBe(false)
    expect(
      entry.isVerified({ status: 'invalid', code: 'OTS_CLIENT_INVALID_PROOF', reason: 'r' })
    ).toBe(false)
    expect(
      entry.isVerified({ status: 'indeterminate', code: 'OTS_CLIENT_NETWORK_ERROR', reason: 'r' })
    ).toBe(false)
  })
})
