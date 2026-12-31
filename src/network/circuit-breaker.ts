/**
 * Circuit Breaker implementation for protecting against cascading failures
 */

import { CircuitBreakerOptions, Logger } from '../types.js'
import { CircuitBreakerError, NetworkError, isRetryable } from '../errors.js'

/**
 * The states `getCircuitState()` reports. `CLOSED`: requests go through. `OPEN`: the server
 * failed too many times in a row and nothing is sent to it. `HALF_OPEN`: one request is let
 * through as a probe, and its outcome closes or reopens the circuit.
 */
export enum CircuitState {
  CLOSED = 'CLOSED',
  OPEN = 'OPEN',
  HALF_OPEN = 'HALF_OPEN',
}
// An enum is a plain object at run time; callers compare against these values.
Object.freeze(CircuitState)

interface Circuit {
  state: CircuitState
  consecutiveFailures: number
  /** A `performance.now()` value: setting the wall clock neither stretches nor skips the wait. */
  openedAt: number
  /** The one request allowed through in HALF_OPEN is in flight. */
  probing: boolean
  /** Goes up each time the circuit starts probing; a request only decides for its own. */
  generation: number
}

/** What the end of a request says about the server. */
type Outcome = 'alive' | 'failed' | 'nothing'

function outcomeOf(error: unknown): Outcome {
  // The caller's abort and errors from outside this SDK say nothing about the server.
  if (!(error instanceof NetworkError)) return 'nothing'
  // Nothing was sent: it is this runtime that cannot check the address, whatever the server.
  if (error.code === 'OTS_CLIENT_ADDRESS_CHECK_UNAVAILABLE') return 'nothing'
  // A 4xx that will not pass ("no such commitment yet") is an answer: the server is there.
  const { status } = error
  const answered = status !== undefined && status >= 400 && status < 500 && !isRetryable(error)
  return answered ? 'alive' : 'failed'
}

/**
 * How many servers are remembered. Whoever names servers (a list of calendars, the proofs given
 * to `upgrade`) cannot make the state grow past this: the one used longest ago makes room, and
 * its circuit starts closed again. A server that goes unused while 256 others are asked is
 * still forgotten.
 */
const MAX_CIRCUITS = 256

/**
 * The server a key names: the same for the spellings of one base URL (letter case of the host,
 * default port, dot segments, slashes at the end). A key is a base as the options take it: the
 * parser reads it first and the slashes at the end go after, so "/ots//." is "/ots" here. A
 * calendar named by a proof is read the other way round (`calendarNamed`) and is only asked
 * when that gives a listed base. A key that is not a URL, or that carries a query, a fragment
 * or credentials, is no such base and names itself.
 */
function serverOf(key: string): string {
  try {
    const { origin, pathname, username, password } = new URL(key)
    const base = origin !== 'null' && username === '' && password === '' && !/[?#]/.test(key)
    if (!base) return key
    // No pattern: one that takes the slashes at the end tries again from every slash before them.
    let end = pathname.length
    while (end > 0 && pathname[end - 1] === '/') end--
    return origin + pathname.slice(0, end)
  } catch {
    return key
  }
}

export class CircuitBreaker {
  private readonly circuits = new Map<string, Circuit>()

  constructor(
    private readonly options: CircuitBreakerOptions,
    private readonly logger?: Logger
  ) {}

  /**
   * Runs `fn` unless the circuit of `key` is open. After the recovery wait one request goes
   * through as a probe; the others are rejected until it ends, without changing anything.
   */
  async execute<T>(key: string, fn: () => Promise<T>): Promise<T> {
    if (!this.options.enabled) {
      return fn()
    }

    const server = serverOf(key)
    let circuit = this.circuits.get(server)
    if (circuit) {
      // A Map keeps the order of insertion: inserted again, this server is the last to go.
      this.circuits.delete(server)
      this.circuits.set(server, circuit)
    } else {
      if (this.circuits.size >= MAX_CIRCUITS) {
        // The first key is the server used longest ago.
        this.circuits.delete(this.circuits.keys().next().value!)
      }
      circuit = {
        state: CircuitState.CLOSED,
        consecutiveFailures: 0,
        openedAt: 0,
        probing: false,
        generation: 0,
      }
      this.circuits.set(server, circuit)
    }

    if (circuit.state === CircuitState.OPEN) {
      if (performance.now() - circuit.openedAt < this.options.recoveryTimeoutMs) {
        throw new CircuitBreakerError(key)
      }
      this.logger?.info(`Circuit breaker for ${key} entering HALF_OPEN state`)
      circuit.state = CircuitState.HALF_OPEN
      circuit.probing = false
      circuit.generation++
    }

    if (circuit.state === CircuitState.HALF_OPEN) {
      if (circuit.probing) throw new CircuitBreakerError(key)
      circuit.probing = true
    }

    const { generation } = circuit
    let outcome: Outcome = 'alive'
    try {
      return await fn()
    } catch (error) {
      outcome = outcomeOf(error)
      throw error
    } finally {
      // A request admitted before the circuit opened, or before reset(), decides nothing now.
      if (circuit.generation === generation && this.circuits.get(server) === circuit) {
        this.settle(key, circuit, outcome)
      }
    }
  }

  private settle(key: string, circuit: Circuit, outcome: Outcome): void {
    if (circuit.state === CircuitState.OPEN) return

    if (circuit.state === CircuitState.HALF_OPEN) {
      circuit.probing = false
      if (outcome === 'alive') {
        this.logger?.info(`Circuit breaker for ${key} closing after successful HALF_OPEN attempt`)
        circuit.state = CircuitState.CLOSED
        circuit.consecutiveFailures = 0
      } else if (outcome === 'failed') {
        this.logger?.warn(`Circuit breaker for ${key} reopening after failed HALF_OPEN attempt`)
        circuit.state = CircuitState.OPEN
        circuit.openedAt = performance.now()
      }
      return
    }

    if (outcome === 'alive') {
      circuit.consecutiveFailures = 0
    } else if (outcome === 'failed') {
      circuit.consecutiveFailures++
      if (circuit.consecutiveFailures >= this.options.failureThreshold) {
        this.logger?.warn(
          `Circuit breaker for ${key} opening after ${circuit.consecutiveFailures} consecutive failures`
        )
        circuit.state = CircuitState.OPEN
        circuit.openedAt = performance.now()
      }
    }
  }

  /** Get current state for debugging/monitoring */
  getState(key: string): CircuitState | undefined {
    return this.circuits.get(serverOf(key))?.state
  }

  /** Reset a specific circuit */
  reset(key: string): void {
    this.circuits.delete(serverOf(key))
  }

  /** Reset all circuits */
  resetAll(): void {
    this.circuits.clear()
  }
}
