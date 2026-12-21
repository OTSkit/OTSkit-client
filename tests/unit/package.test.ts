/**
 * What the package promises about its runtime and its dependency on @otskit/core.
 */
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

interface Manifest {
  engines: { node: string }
  main: string
  module: string
  types: string
  exports: Record<string, Record<string, unknown>>
}
const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const manifest = JSON.parse(read('package.json')) as Manifest

describe('package — Node.js version', () => {
  it('asks for the Node.js version that @otskit/core asks for', () => {
    const core = JSON.parse(read('node_modules/@otskit/core/package.json')) as Manifest
    expect(manifest.engines.node).toBe(core.engines.node)
  })

  it('is loaded in CI on exactly the lowest Node.js version it accepts', () => {
    const lowest = manifest.engines.node.replace('>=', '')
    expect(read('.github/workflows/ci.yml')).toContain(`node-version: '${lowest}'`)
  })

  it('is built for the Node.js line it accepts', () => {
    const line = manifest.engines.node.replace('>=', '').split('.')[0]
    expect(read('tsup.config.ts')).toContain(`target: 'node${line}'`)
  })
})

// The SDK tells its errors apart with `instanceof`, so a process must hold one copy of each
// class. The package therefore ships one build: `import` and `require()` get the same file.
describe('package — entry points', () => {
  it('each entry is one file, the same for import and require()', () => {
    expect(manifest.exports).toEqual({
      '.': { types: './dist/index.d.ts', default: './dist/index.js' },
      './browser': { types: './dist/browser.d.ts', default: './dist/browser.js' },
    })
  })

  it('tools that still read "main" or "module" get that same file', () => {
    expect([manifest.main, manifest.module, manifest.types]).toEqual([
      './dist/index.js',
      './dist/index.js',
      './dist/index.d.ts',
    ])
  })

  it('the build writes ES modules only', () => {
    expect(read('tsup.config.ts')).not.toMatch(/cjs|iife/)
  })

  it('no source file awaits while loading, so require() can load the build', () => {
    const awaiting = readdirSync(new URL('../../src/', import.meta.url), {
      recursive: true,
      encoding: 'utf8',
    })
      .filter((name) => name.endsWith('.ts'))
      .filter((name) => /^(?!\/\/)(?=\S).*\bawait\b/m.test(read(`src/${name}`)))
    expect(awaiting).toEqual([])
  })
})

describe('package — publishing', () => {
  /** What the check says of a package.json with that dependency: exit code and complaint. */
  const publishable = (core: string): { status: number | null; stderr: string } => {
    const dir = mkdtempSync(join(tmpdir(), 'otskit-'))
    const file = join(dir, 'package.json')
    writeFileSync(file, JSON.stringify({ dependencies: { '@otskit/core': core } }))
    try {
      const { status, stderr } = spawnSync(process.execPath, ['scripts/publishable.mjs', file], {
        encoding: 'utf8',
      })
      return { status, stderr }
    } finally {
      rmSync(dir, { recursive: true })
    }
  }

  it('is published when @otskit/core is a version range of the registry', () => {
    expect(publishable('^1.0.0')).toEqual({ status: 0, stderr: '' })
  })

  it.each([
    'file:otskit-core-0.2.0.tgz',
    'file:../otskit-core',
    'link:../core',
    '../otskit-core',
    '*',
    '',
  ])('is not published while @otskit/core is %j', (core) => {
    expect(publishable(core)).toEqual({
      status: 1,
      stderr: `Not publishable: @otskit/core is ${JSON.stringify(core)}, it must be a range such as ^1.0.0\n`,
    })
  })

  it('runs that check before every publish', () => {
    expect(JSON.parse(read('package.json'))).toMatchObject({
      scripts: { prepublishOnly: 'node scripts/publishable.mjs' },
    })
  })
})

describe('package — documentation', () => {
  it('ships the migration guide next to the README', () => {
    const { files } = JSON.parse(read('package.json')) as { files: string[] }
    expect(files).toContain('MIGRATION.md')
  })

  it('has the examples of its documentation compiled against the packed package on every change', () => {
    expect(read('.github/workflows/ci.yml')).toMatch(/^ {8}run: node scripts\/docs-smoke\.mjs$/m)
  })

  // A second API reference or a loose example file is a copy nothing compiles: it goes stale.
  it.each(['docs', 'examples'])('keeps no %s folder beside the README', (folder) => {
    expect(existsSync(new URL(`../../${folder}`, import.meta.url))).toBe(false)
  })

  it('says of each 1.0.x entry of the changelog that it was published by mistake', () => {
    const changelog = read('CHANGELOG.md')
    expect(changelog).not.toContain('Unreleased')
    const mistaken = changelog
      .split(/^##? (?=\[?\d)/m)
      .filter((entry) => /^\[?1\.0\.\d/.test(entry))
    expect(mistaken).toHaveLength(5)
    for (const entry of mistaken) expect(entry).toContain('Published by mistake')
  })
})
