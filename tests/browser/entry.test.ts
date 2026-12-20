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

  it('exports the browser client, the helpers and the three calendars', async () => {
    const mod = (await import('../../dist/browser.js')) as Record<string, unknown>
    expect(Object.keys(mod).sort()).toEqual([
      'BROWSER_CALENDARS',
      'OpenTimestampsBrowserClient',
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
})
