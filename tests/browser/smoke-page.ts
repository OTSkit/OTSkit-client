/**
 * The page scripts/browser-smoke.mjs loads in a real browser. Node cannot play this part: only a
 * browser withholds an answer that comes without CORS permission, and only a browser has Blob
 * streams and a platform digest of its own. It reports what the page could observe; the script
 * decides whether that is right.
 */
import { executeRequest } from '../../src/adapters/fetch-adapter.js'
import { hashBlob, hashBytes } from '../../src/utils/hash-web.js'
import { bytesToHex } from '../../src/utils/hex.js'

// The tests are type-checked for Node, which has neither a page address nor a page's file store.
declare const location: { search: string }
interface PageFile {
  createWritable(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void> }>
  getFile(): Promise<Blob>
}
interface PageDirectory {
  getFileHandle(name: string, options: { create: boolean }): Promise<PageFile>
}
declare const navigator: { storage: { getDirectory(): Promise<PageDirectory> } }

const query = new URLSearchParams(location.search)
const calendar = query.get('calendar')!
const closed = query.get('closed')!

/** What a GET ends with, as plain data. */
async function get(url: string): Promise<unknown> {
  try {
    const { status, data } = await executeRequest({ url, method: 'GET' }, 100)
    return { status, bytes: Array.from(data) }
  } catch (error) {
    const { code, retryable } = error as { code?: string; retryable?: boolean }
    return { code, retryable }
  }
}

async function run(): Promise<unknown> {
  // A file on disk of 513 MiB: read in pieces, and long enough for its bit count to pass 32 bits.
  const directory = await navigator.storage.getDirectory()
  const handle = await directory.getFileHandle('large.bin', { create: true })
  const writer = await handle.createWritable()
  const piece = new Uint8Array(1024 * 1024).fill(7)
  for (let i = 0; i < 513; i++) await writer.write(piece)
  await writer.close()
  const large = await handle.getFile()
  return {
    readable200: await get(`${calendar}/confirmed`),
    readable404: await get(`${calendar}/not-yet-with-cors`),
    hidden404: await get(`${calendar}/not-yet`),
    hidden500: await get(`${calendar}/broken`),
    hiddenRedirect: await get(`${calendar}/moved`),
    nobodyThere: await get(`${closed}/not-yet`),
    hashBytes: bytesToHex(await hashBytes(new TextEncoder().encode('abc'))),
    hashSmallFile: bytesToHex(await hashBlob(new Blob(['abc']))),
    hashLargeFile: bytesToHex(await hashBlob(large)),
  }
}

void run()
  .catch((error: unknown) => ({ crashed: String(error) }))
  .then((result) => fetch('/result', { method: 'POST', body: JSON.stringify(result) }))
