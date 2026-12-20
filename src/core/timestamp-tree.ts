/**
 * Reads a bare timestamp tree: the bytes a calendar answers with.
 */
import * as core from '@otskit/core'
import type { Timestamp } from '@otskit/core'

/** The two shapes of the reader: core 0.2 takes a stream context, core 1.0 takes the bytes. */
interface TreeReader {
  StreamDeserializationContext?: new (bytes: Uint8Array) => { assertEof(): void }
  Timestamp: { deserialize(input: unknown, initialMsg: Uint8Array): Timestamp }
}

const api: TreeReader = core

/**
 * The tree in `bytes`, computed over `commitment` (the format does not carry the message).
 * Fail-closed: the tree must take up the whole input.
 */
export function readCalendarTree(bytes: Uint8Array, commitment: Uint8Array): Timestamp {
  // Temporary: the core 0.2 branch goes away when the dependency moves to core 1.0 (P1).
  if (api.StreamDeserializationContext) {
    const ctx = new api.StreamDeserializationContext(bytes)
    const timestamp = api.Timestamp.deserialize(ctx, commitment)
    ctx.assertEof()
    return timestamp
  }
  return api.Timestamp.deserialize(bytes, commitment)
}
