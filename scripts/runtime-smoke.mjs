// Runs the built package on the Node.js that executes this file. CI calls it on the exact
// minimum version declared in package.json "engines".
//
// The package is loaded by its name, the way a consumer does, with `import` and with
// `require()`. Both must hand out the very same classes, and so must the two entries: the SDK
// tells its errors apart with `instanceof`, so two copies in one process do not recognise
// each other.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { log } from 'node:console'
import { createRequire } from 'node:module'
import { version } from 'node:process'

const require = createRequire(import.meta.url)
const abc = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'

const loaded = {}
for (const entry of ['@otskit/client', '@otskit/client/browser']) {
  const viaImport = await import(entry)
  const viaRequire = require(entry)
  const names = Object.keys(viaImport).sort()
  assert.ok(names.length > 0, `${entry} exports something`)
  assert.deepEqual(
    Object.keys(viaRequire).sort(),
    names,
    `${entry}: import and require() export the same names`
  )
  for (const name of names) {
    assert.equal(
      viaRequire[name],
      viaImport[name],
      `${entry}: ${name} is the same value through import and require()`
    )
  }
  loaded[entry] = { viaImport, viaRequire }
}

const node = loaded['@otskit/client']
const browser = loaded['@otskit/client/browser']

const shared = Object.keys(browser.viaImport).filter((name) => name in node.viaImport)
assert.ok(shared.includes('ValidationError'), 'the two entries share the error classes')
for (const name of shared) {
  assert.equal(
    browser.viaImport[name],
    node.viaImport[name],
    `${name} is the same value in both entries`
  )
}

for (const [made, used, direction] of [
  [node.viaImport, node.viaRequire, 'import → require()'],
  [node.viaRequire, browser.viaImport, 'require() → browser entry'],
]) {
  assert.throws(
    () => new made.OpenTimestampsClient({ calendars: [] }),
    (error) =>
      error instanceof used.ValidationError && error.code === 'OTS_CLIENT_INVALID_ARGUMENT',
    `${direction}: an error is an instance of the other side's class`
  )
}

for (const [format, sdk] of [
  ['import', node.viaImport],
  ['require()', node.viaRequire],
]) {
  assert.equal(
    typeof sdk.DetachedTimestampFile,
    'function',
    `${format}: the classes of @otskit/core arrive`
  )
  assert.equal(sdk.hashBuffer(Buffer.from('abc')).toString('hex'), abc, `${format}: SHA-256`)
}

// The package has two doors. A file inside it is not reachable by name.
for (const inside of ['@otskit/client/dist/index.js', '@otskit/client/package.json']) {
  await assert.rejects(
    import(inside),
    { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' },
    `${inside} is not importable`
  )
}
log(`Built package is one copy through import, require() and both entries on ${version}`)
