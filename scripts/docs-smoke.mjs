// Compiles the examples of the documentation against the packed package, the files npm would
// publish. CI runs it after the build.
//
// Every ```ts block of README.md and MIGRATION.md, and every example in the doc comments of the
// published declarations, is compiled exactly as written, as a module of its own: nothing is
// added, so an example that forgets an import or a variable fails. A signature or a fragment
// that is not a program goes in a ```text block.
//
// The examples are compiled, not run: they stamp and verify against the public servers. What
// an example does when it runs is covered by the tests of the code it calls, not here.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { log } from 'node:console'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execPath } from 'node:process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc')
const DOCUMENTS = ['README.md', 'MIGRATION.md']
const DECLARATIONS = ['dist/index.d.ts', 'dist/browser.d.ts']
const LANGUAGES = new Set(['ts', 'text', 'bash'])

/** The fenced blocks of a Markdown text, in order. */
const fences = (markdown) =>
  [...markdown.matchAll(/^```(\w*)\n([\s\S]*?)^```/gm)].map(([, language, body]) => ({
    language,
    body,
  }))

/** The Markdown inside the doc comments of a declaration file: each line without its ` * `. */
const comments = (declarations) =>
  [...declarations.matchAll(/\/\*\*([\s\S]*?)\*\//g)]
    .map(([, body]) => body.replace(/^[ \t]*\* ?/gm, ''))
    .join('\n')

// Outside the repository, so nothing resolves through the working tree.
const dir = mkdtempSync(join(tmpdir(), 'otskit-client-docs-'))
try {
  execFileSync('npm', ['pack', '--pack-destination', dir], { cwd: root, stdio: 'ignore' })
  const [filename] = readdirSync(dir)
  const scope = join(dir, 'node_modules', '@otskit')
  const installed = join(scope, 'client')
  mkdirSync(installed, { recursive: true })
  execFileSync('tar', ['-xzf', join(dir, filename), '-C', installed, '--strip-components=1'])
  // The dependencies a consumer would have next to it: the installed core and the Node types.
  symlinkSync(join(root, 'node_modules', '@otskit', 'core'), join(scope, 'core'))
  symlinkSync(join(root, 'node_modules', '@types'), join(dir, 'node_modules', '@types'))

  const examples = [] // { name, source }
  const collect = (file, markdown) => {
    const blocks = fences(markdown)
    blocks.forEach(({ language, body }, i) => {
      assert.ok(
        LANGUAGES.has(language),
        `${file}: block ${i + 1} is marked "${language}"; use ts, text or bash`
      )
      if (language !== 'ts') return
      examples.push({ name: `${file.replace(/\W/g, '-')}-${i + 1}`, source: body })
    })
    return blocks.filter(({ language }) => language === 'ts').length
  }
  for (const file of DOCUMENTS) {
    const found = collect(file, readFileSync(join(installed, file), 'utf8'))
    assert.ok(found > 0, `${file} has examples`)
  }
  for (const file of DECLARATIONS) {
    collect(file, comments(readFileSync(join(installed, file), 'utf8')))
  }

  writeFileSync(join(dir, 'package.json'), '{}')
  for (const { name, source } of examples) writeFileSync(join(dir, `${name}.mts`), source)
  // One program for the Node examples and the page ones: Node types and the DOM together.
  const compilerOptions = {
    module: 'nodenext',
    noEmit: true,
    strict: true,
    target: 'es2022',
    lib: ['es2022', 'dom'],
    types: ['node'],
    skipLibCheck: true,
  }
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({ compilerOptions, files: examples.map(({ name }) => `${name}.mts`) })
  )
  // Any failure of the compiler counts, also one that says nothing on stdout.
  let diagnostics = ''
  try {
    execFileSync(execPath, [tsc, '-p', dir], { encoding: 'utf8', stdio: 'pipe' })
  } catch (error) {
    diagnostics =
      `${error.stdout}${error.stderr}` || `tsc ended with ${error.status ?? error.signal}`
  }
  assert.equal(
    diagnostics,
    '',
    'the examples compile against the packed package exactly as written'
  )
  log(`docs smoke ok (${examples.length} examples)`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
