/**
 * What the package promises about its runtime and its dependency on @otskit/core.
 */
import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

interface Manifest {
  engines: { node: string }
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

describe('package — publishing', () => {
  const publishable = (core: string): string => {
    const file = join(mkdtempSync(join(tmpdir(), 'otskit-')), 'package.json')
    writeFileSync(file, JSON.stringify({ dependencies: { '@otskit/core': core } }))
    try {
      execFileSync(process.execPath, ['scripts/publishable.mjs', file], { stdio: 'pipe' })
      return 'published'
    } catch {
      return 'refused'
    }
  }

  it('is published when @otskit/core is a version range of the registry', () => {
    expect(publishable('^1.0.0')).toBe('published')
  })

  it.each(['file:otskit-core-0.2.0.tgz', 'file:../otskit-core', 'link:../core', '../otskit-core', '*', ''])(
    'is not published while @otskit/core is %j',
    (core) => {
      expect(publishable(core)).toBe('refused')
    },
  )

  it('runs that check before every publish', () => {
    expect(JSON.parse(read('package.json'))).toMatchObject({
      scripts: { prepublishOnly: 'node scripts/publishable.mjs' },
    })
  })
})
