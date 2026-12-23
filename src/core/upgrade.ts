/**
 * Node entry point for upgrade. Delegates to the shared, Uint8Array-native implementation and
 * adapts the public contract to Buffer, which the Node client and its callers expect. The protocol
 * logic lives in upgrade-core.ts so the browser bundle can reuse it without pulling in Buffer.
 */
// Named, not the global, which Deno gives only to code installed as a package. The types
// stay the global Buffer, the one a caller's code names.
import { Buffer as NodeBuffer } from 'node:buffer'
import { ResilientNetworkLayer } from '../network/resilience.js'
import type { UrlWhitelist } from '../network/calendar.js'
import { Logger, UpgradeResult } from '../types.js'
import { upgradeProofBytes } from './upgrade-core.js'

export async function orchestrateUpgrade(
  incompleteProof: Uint8Array,
  allowed: UrlWhitelist,
  networkLayer: ResilientNetworkLayer,
  logger?: Logger,
  signal?: AbortSignal,
  askPending?: boolean
): Promise<UpgradeResult<Buffer>> {
  const result = await upgradeProofBytes(
    incompleteProof,
    allowed,
    networkLayer,
    logger,
    signal,
    askPending
  )
  return { ...result, proof: NodeBuffer.from(result.proof) }
}
