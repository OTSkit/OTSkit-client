/**
 * Helpers that let a test state what a proof contains and which requests left the client,
 * instead of settling for "some bytes came back".
 */
import { onTestFinished } from 'vitest'
import { DetachedTimestampFile } from '@otskit/core'
import { server } from './server.js'

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex')

/** The file digest and every attestation of a serialized proof, in a stable order. */
export function describeProof(proof: Uint8Array): { fileDigest: string; attestations: string[] } {
  const detached = DetachedTimestampFile.deserialize(new Uint8Array(proof))
  const attestations = detached.timestamp.allAttestations().map(({ attestation }) => {
    if (attestation.kind === 'pending') return `pending ${attestation.uri}`
    if (attestation.kind === 'bitcoin') return `bitcoin ${attestation.height}`
    return attestation.kind
  })
  return { fileDigest: hex(detached.fileDigest()), attestations: attestations.sort() }
}

/** Every request the code under test sends during this test, as "METHOD url", in order. */
export function recordRequests(): string[] {
  const seen: string[] = []
  const listener = ({ request }: { request: Request }) => {
    seen.push(`${request.method} ${request.url}`)
  }
  server.events.on('request:start', listener)
  onTestFinished(() => {
    server.events.removeListener('request:start', listener)
  })
  return seen
}

/** A logger that records every call. */
export function recordingLogger() {
  const lines: string[] = []
  const at =
    (level: string) =>
    (message: string): void => {
      lines.push(`${level}: ${message}`)
    }
  return { lines, debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') }
}
