// The public surface of the package is `api/`: an approved copy of the declarations the build
// emits for each entry. This fails when a built `dist/*.d.ts` differs from its copy, so no change
// of the surface (a name, a signature, a doc comment a consumer sees) goes out unreviewed.
//
// After a change that is meant: `npm run build && npm run api:update`, review the diff of
// `api/`, decide what it means for the version (removing or changing = major) and commit it.
// Never update it in the same step that checks it.
import { readFileSync, writeFileSync } from 'node:fs'
import { argv, exit } from 'node:process'
import { error, log } from 'node:console'

const ENTRIES = ['index.d.ts', 'browser.d.ts']
const update = argv.includes('--update')
let failed = false

for (const entry of ENTRIES) {
  const approved = new URL(`../api/${entry}`, import.meta.url)
  const now = readFileSync(new URL(`../dist/${entry}`, import.meta.url), 'utf8')
  if (update) {
    writeFileSync(approved, now)
    log(`api/${entry} updated: review its diff before committing`)
    continue
  }
  const before = readFileSync(approved, 'utf8').split('\n')
  const after = now.split('\n')
  const at = after.findIndex((line, i) => line !== before[i])
  if (at === -1 && before.length === after.length) {
    log(`dist/${entry} matches api/${entry}`)
    continue
  }
  const line = at === -1 ? Math.min(before.length, after.length) : at
  error(`The built declarations differ from api/${entry} at line ${line + 1}:`)
  error(`  approved: ${before[line] ?? '(end of file)'}`)
  error(`  built:    ${after[line] ?? '(end of file)'}`)
  failed = true
}

if (failed) {
  error('If the change is meant, run `npm run api:update` and review the diff.')
  exit(1)
}
