/**
 * Basic Usage Example
 *
 * Demonstrates the core stamp → upgrade → verify workflow
 */

import { OpenTimestampsClient } from '../src/index.js'
import { createHash } from 'crypto'

async function main() {
  // Initialize client with default calendars
  const client = new OpenTimestampsClient()

  // 1. Create a hash of your data
  const data = 'Hello, OpenTimestamps!'
  const hash = createHash('sha256').update(data).digest()
  console.log(`Hash: ${hash.toString('hex')}`)

  // 2. Create timestamp proof
  console.log('\n📝 Creating timestamp...')
  const proof = await client.stamp(hash)
  console.log(`✅ Timestamp created (${proof.length} bytes)`)

  // 3. Upgrade to get Bitcoin confirmation (may take time)
  console.log('\n⏫ Upgrading timestamp...')
  const { proof: upgraded, complete } = await client.upgrade(proof)

  if (complete) {
    console.log('✅ Bitcoin attestation received!')
  } else {
    console.log('⏳ No Bitcoin attestation yet (try again later)')
  }

  // 4. Verify the timestamp
  console.log('\n✓ Verifying timestamp...')
  const result = await client.verify(upgraded, hash)

  switch (result.status) {
    case 'verified':
      console.log('✅ Timestamp is backed by Bitcoin')
      console.log(`   Block: ${result.blockHeight}`)
      console.log(`   Time:  ${new Date(result.blockTime * 1000).toISOString()}`)
      break
    case 'pending':
      console.log(`⏳ Not in a block yet: ${result.reason}`)
      break
    case 'invalid':
      console.log(`❌ The chain contradicts this proof: ${result.reason}`)
      break
    case 'indeterminate':
      console.log(`⚠️  Could not complete the check (${result.code}): ${result.reason}`)
      break
  }
}

main().catch(console.error)
