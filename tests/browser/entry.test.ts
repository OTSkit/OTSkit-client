import { describe, it, expect, beforeAll } from 'vitest'
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, resolve } from 'node:path'

/** Every module specifier a bundle file loads: static imports, re-exports, import() and require(). */
function specifiersOf(code: string): string[] {
  const patterns = [
    /\b(?:import|export)\b[^'"`;]*?\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ]
  return patterns.flatMap((re) => Array.from(code.matchAll(re), (m) => m[1]!))
}

/** The specifiers of `entry` and of every local chunk it reaches. */
function reachableSpecifiers(entry: string): string[] {
  const seen = new Set<string>()
  const external = new Set<string>()
  const visit = (file: string): void => {
    if (seen.has(file)) return
    seen.add(file)
    for (const specifier of specifiersOf(readFileSync(file, 'utf8'))) {
      if (specifier.startsWith('.')) visit(resolve(dirname(file), specifier))
      else external.add(specifier)
    }
  }
  visit(resolve(entry))
  return [...external].sort()
}

import type { BrowserClientOptions, ClientErrorCode, Logger } from '../../src/browser.js'

// The build under test is dist; its types are the ones of the source entry.
type BrowserEntry = typeof import('../../src/browser.js')

describe('browser bundle', () => {
  beforeAll(() => execSync('npm run build', { stdio: 'inherit' }), 120_000)

  it('the scanner sees every way of loading a module', () => {
    const code = [
      'import a from "node:fs";',
      "import{b}from'crypto';",
      'export * from "./chunk.js";',
      'import "side-effect";',
      'const c = await import("node:dns");',
      'const d = require("net");',
    ].join('\n')
    expect(specifiersOf(code).sort()).toEqual([
      './chunk.js',
      'crypto',
      'net',
      'node:dns',
      'node:fs',
      'side-effect',
    ])
  })

  it('loads nothing but @otskit/core: no Node built-in, in any spelling, in any chunk', () => {
    const loaded = reachableSpecifiers('dist/browser.js')
    expect(loaded).toEqual(['@otskit/core'])
    const builtins = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)])
    expect(loaded.filter((specifier) => builtins.has(specifier))).toEqual([])
  })

  it('exports the browser client, the helpers, the three calendars and the error classes a page can receive', async () => {
    const mod = (await import('../../dist/browser.js')) as Record<string, unknown>
    expect(Object.keys(mod).sort()).toEqual([
      'AbortError',
      'BROWSER_CALENDARS',
      'NetworkError',
      'OpenTimestampsBrowserClient',
      'OpenTimestampsClientError',
      'SizeLimitExceededError',
      'StampError',
      'TimeoutError',
      'UpgradeError',
      'ValidationError',
      'bytesToHex',
      'hashBlob',
      'hashBytes',
    ])
    expect(mod.BROWSER_CALENDARS).toEqual([
      'https://a.pool.opentimestamps.org',
      'https://b.pool.opentimestamps.org',
      'https://a.pool.eternitywall.com',
    ])
  })

  it('throws the error classes it exports, so a page can tell them apart', async () => {
    const mod = (await import('../../dist/browser.js')) as unknown as BrowserEntry
    const failure: unknown = await new mod.OpenTimestampsBrowserClient()
      .upgrade(new Uint8Array([1, 2, 3]))
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(mod.ValidationError)
    expect(failure).toBeInstanceOf(mod.OpenTimestampsClientError)
    expect(failure).toMatchObject({ code: 'OTS_CLIENT_INVALID_PROOF' })
  })

  it.each([
    ['a string', 'abc'],
    ['an array', [1, 2]],
    ['a Uint16Array', new Uint16Array([0x1234])],
    [
      'a Uint16Array that names itself Uint8Array',
      Object.defineProperty(new Uint16Array([0x1234]), Symbol.toStringTag, { value: 'Uint8Array' }),
    ],
  ])('bytesToHex rejects %s instead of printing something else', async (_what, value) => {
    const mod = (await import('../../dist/browser.js')) as unknown as BrowserEntry
    expect(() => mod.bytesToHex(value as unknown as Uint8Array)).toThrow(
      expect.objectContaining({ name: 'ValidationError', code: 'OTS_CLIENT_INVALID_ARGUMENT' })
    )
  })

  it('types the calendars as a list, not as three literal URLs a provider change would break', async () => {
    const mod = (await import('../../dist/browser.js')) as unknown as BrowserEntry
    const typed = (options: BrowserClientOptions) => {
      const logger: Logger | undefined = options.logger
      const code: ClientErrorCode = 'OTS_CLIENT_STAMP_FAILED'
      // A later version may add codes: one this version does not list is still a code.
      const later: ClientErrorCode = 'OTS_CLIENT_ADDED_LATER'
      return [logger, code, later]
    }
    // Compiles only while the type is a list: a tuple of three has no index 3.
    const beyond: string | undefined = mod.BROWSER_CALENDARS[3]
    expect(beyond).toBeUndefined()
    expect(typed).toBeTypeOf('function')
  })
})
