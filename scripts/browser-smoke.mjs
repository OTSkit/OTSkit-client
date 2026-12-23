/**
 * Runs the fetch transport and the file hashing in a real browser (Chrome, headless), against a
 * page and a calendar double on two local origins. No outside network. What only a browser does:
 * keep from the page an answer that has no CORS permission, redirects included.
 *
 * Chrome is taken from CHROME_PATH, or from where macOS and the GitHub runners have it.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { env, exit } from 'node:process'
import { log } from 'node:console'
import { build } from 'esbuild'

const chrome = [
  env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
].find((path) => path && existsSync(path))
assert.ok(chrome, 'No Chrome found: set CHROME_PATH')

const listen = (handler) =>
  new Promise((resolve) => {
    const server = createServer(handler).listen(0, '127.0.0.1', () =>
      resolve({ server, origin: `http://127.0.0.1:${server.address().port}` })
    )
  })

const bundle = await build({
  entryPoints: ['tests/browser/smoke-page.ts'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  write: false,
})
const script = bundle.outputFiles[0].text

// The calendar double: the same answers with and without CORS permission.
const cors = { 'Access-Control-Allow-Origin': '*' }
const answers = {
  '/confirmed': [200, cors, Buffer.from([1, 2, 3])],
  '/not-yet-with-cors': [404, cors, 'Pending'],
  '/not-yet': [404, {}, 'Pending'],
  '/broken': [500, {}, 'oops'],
}
// Where the calendar redirects to. Nothing may ever arrive here.
let followed = 0
const elsewhere = await listen((_request, response) => {
  followed++
  response.end()
})
answers['/moved'] = [302, { Location: `${elsewhere.origin}/landed` }, '']

const calendar = await listen((request, response) => {
  const [status, headers, body] = answers[request.url] ?? [418, {}, '']
  response.writeHead(status, headers).end(body)
})

// A port nobody listens on.
const gone = await listen(() => {})
await new Promise((resolve) => gone.server.close(resolve))

let report
const reported = new Promise((resolve) => (report = resolve))
const page = await listen((request, response) => {
  if (request.url === '/result') {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => response.end(() => report(JSON.parse(body))))
  } else if (request.url === '/page.js') {
    response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(script)
  } else if (request.url.startsWith('/?')) {
    response
      .writeHead(200, { 'Content-Type': 'text/html' })
      .end('<!doctype html><script type="module" src="/page.js"></script>')
  } else {
    response.writeHead(404).end()
  }
})

const profile = mkdtempSync(join(tmpdir(), 'otskit-browser-smoke-'))
const browser = spawn(
  chrome,
  [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--no-first-run',
    `--user-data-dir=${profile}`,
    `${page.origin}/?calendar=${calendar.origin}&closed=${gone.origin}`,
  ],
  { stdio: 'ignore' }
)
const timeout = setTimeout(() => report({ crashed: 'the page reported nothing in 60 s' }), 60_000)

let failed = false
try {
  const seen = await reported
  const unreadable = { code: 'OTS_CLIENT_ANSWER_UNREADABLE', retryable: false }
  const abc = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  assert.deepEqual(seen, {
    readable200: { status: 200, bytes: [1, 2, 3] },
    readable404: { status: 404, bytes: [] },
    // An answer the browser kept and no answer at all look the same to a page.
    hidden404: unreadable,
    hidden500: unreadable,
    hiddenRedirect: unreadable,
    nobodyThere: unreadable,
    hashBytes: abc,
    hashSmallFile: abc,
    hashLargeFile: createHash('sha256')
      .update(Buffer.alloc(513 * 1024 * 1024, 7))
      .digest('hex'),
  })
  assert.equal(followed, 0, 'a request reached the server the calendar redirected to')
  log('The fetch transport and the file hashing work in a real browser')
} catch (error) {
  failed = true
  log(error.message)
} finally {
  clearTimeout(timeout)
  browser.kill()
  page.server.close()
  calendar.server.close()
  elsewhere.server.close()
  await new Promise((resolve) => browser.once('exit', resolve))
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
}
exit(failed ? 1 : 0)
