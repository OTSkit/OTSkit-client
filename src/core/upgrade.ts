/**
 * Node entry point for upgrade. Delegates to the shared, Uint8Array-native implementation and
 * adapts the public contract to Buffer, which the Node client and its callers expect. The protocol
 * logic lives in upgrade-core.ts so the browser bundle can reuse it without pulling in Buffer.
 */
import { ResilientNetworkLayer } from '../network/resilience.js'
import type { UrlWhitelist } from '../network/calendar.js'
import { Logger, UpgradeResult } from '../types.js'
import { upgradeProofBytes } from './upgrade-core.js'

export async function orchestrateUpgrade(
  incompleteProof: Uint8Array,
  allowed: UrlWhitelist,
  checkDestination: (uri: string) => Promise<void>,
  networkLayer: ResilientNetworkLayer,
  logger?: Logger,
  signal?: AbortSignal
): Promise<UpgradeResult<Buffer>> {
  const result = await upgradeProofBytes(
    incompleteProof,
    allowed,
    checkDestination,
    networkLayer,
    logger,
    signal
  )
  return { ...result, proof: Buffer.from(result.proof) }
}
