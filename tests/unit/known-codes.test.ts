/**
 * The type of a code admits any `OTS_CLIENT_…` string, so the compiler no longer stops a
 * misspelt one inside the SDK. This does: every code written in the source is one the approved
 * declarations list.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'

const QUOTED = /'(OTS_CLIENT_[A-Z_]+)'/g
const root = new URL('../../', import.meta.url)
const codesIn = (path: string): string[] =>
  [...readFileSync(new URL(path, root), 'utf8').matchAll(QUOTED)].map(([, code]) => code as string)

describe('codes written in the source', () => {
  const declared = new Set(codesIn('api/index.d.ts'))
  const sources = readdirSync(new URL('src/', root), { recursive: true, encoding: 'utf8' }).filter(
    (name) => name.endsWith('.ts')
  )

  it('finds the declared codes and the source files', () => {
    expect(declared.size).toBeGreaterThan(0)
    expect(sources.length).toBeGreaterThan(0)
  })

  it.each(sources)('%s names only codes the declarations list', (name) => {
    expect(codesIn(`src/${name}`).filter((code) => !declared.has(code))).toEqual([])
  })
})
