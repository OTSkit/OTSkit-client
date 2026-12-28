// Compiles TypeScript consumers against the packed package, the files npm would publish.
// CI runs it after the build.
//
// The package ships one ESM build with one declaration file per entry. An ES module consumer
// imports it; a CommonJS consumer loads the same file with require(), which TypeScript accepts
// under `module: node20` and `module: nodenext`. Each consumer holds a valid use and a wrong one
// marked `@ts-expect-error`: if the types resolved to `any`, the wrong use would compile and
// the marker itself would be the error.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { log } from 'node:console'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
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

// The codes this version lists, as its source declares them.
const listed = [
  ...readFileSync(join(root, 'src', 'errors.ts'), 'utf8').matchAll(
    /^ {2}\| ('OTS_CLIENT_[A-Z_]+')$/gm
  ),
].map(([, code]) => code)
assert.ok(listed.length > 0, 'src/errors.ts lists the codes of this version')

// What both entries promise about codes: a minor version may add one.
const codes = (entry) => `
    import { NetworkError, type ClientErrorCode, type OpenTimestampsClientError } from '${entry}';
    // A later version may add codes: one this version does not list is still a code.
    export const later: ClientErrorCode = 'OTS_CLIENT_ADDED_LATER';
    // @ts-expect-error every code starts with OTS_CLIENT_
    export const foreign: ClientErrorCode = 'ENOENT';
    // The code read from one error can be given to another.
    export const again = (e: NetworkError): NetworkError => new NetworkError('again', { code: e.code }, e.code);
    export function known(error: OpenTimestampsClientError): boolean {
      switch (error.code) {
${listed.map((code) => `        case ${code}:`).join('\n')}
          return true;
        default:
          // @ts-expect-error the codes of this version are not the whole list: keep a default branch
          return error.code satisfies never;
      }
    }
    // @ts-expect-error a table typed with every code asks for each one this version lists
    export const table: Record<ClientErrorCode, string> = { OTS_CLIENT_TIMEOUT: 'again later' };
`

// A Node.js application: the root entry, whose results are Buffers, so it has the Node types.
const onNode = {
  // CommonJS by extension. `import x = require()` is the typed form; a bare `require()` is `any`.
  'cjs.cts': `
    import sdk = require('@otskit/client');
    import web = require('@otskit/client/browser');
    export const client: sdk.OpenTimestampsClient = new sdk.OpenTimestampsClient();
    export const inBrowser: web.OpenTimestampsBrowserClient = new web.OpenTimestampsBrowserClient();
    export const code: sdk.ClientErrorCode = 'OTS_CLIENT_TIMEOUT';
    // @ts-expect-error calendars is a list of URLs, not one URL
    new sdk.OpenTimestampsClient({ calendars: 'https://a.pool.opentimestamps.org' });
  `,
  // ES module by extension. The client crosses from the CommonJS file: both sides must see
  // the same class, which has #private fields.
  'esm.mts': `
    import { OpenTimestampsClient, isVerified, type UpgradeResult, type VerificationResult } from '@otskit/client';
    import { client } from './cjs.cjs';
    const same: OpenTimestampsClient = client;
    export async function height(proof: Uint8Array): Promise<number | undefined> {
      const result: VerificationResult = await same.verify(proof);
      return isVerified(result) ? result.blockHeight : undefined;
    }
    export const upgraded: Promise<UpgradeResult<Buffer>> = same.upgrade(new Uint8Array(1));
    // @ts-expect-error upgrade resolves to a result object, not to the bytes of the proof
    export const bytes: Promise<Buffer> = same.upgrade(new Uint8Array(1));
    export async function old(proof: Uint8Array): Promise<void> {
      const result = await same.verify(proof);
      // @ts-expect-error a result never had "valid": status, or isVerified(), says what it is
      void result.valid;
      // @ts-expect-error the 0.7 status network_error is now indeterminate
      if (result.status === 'network_error') return;
    }
  `,
  'codes.mts': `${codes('@otskit/client')}
    import type { VerificationResult } from '@otskit/client';
    // The four statuses are the whole list; the codes under three of them are not.
    export function told(result: VerificationResult): ClientErrorCode | undefined {
      switch (result.status) {
        case 'verified':
          // @ts-expect-error a verified result has no code
          return result.code;
        case 'pending':
        case 'invalid':
        case 'indeterminate':
          return result.code;
        default:
          return result satisfies never;
      }
    }
    type CodeOf<S extends VerificationResult['status']> = Extract<VerificationResult, { status: S; code: string }>['code'];
    export const pending: CodeOf<'pending'> = 'OTS_CLIENT_ADDED_LATER';
    export const invalid: CodeOf<'invalid'> = 'OTS_CLIENT_ADDED_LATER';
    export const indeterminate: CodeOf<'indeterminate'> = 'OTS_CLIENT_ADDED_LATER';
    // @ts-expect-error a code of a result starts with OTS_CLIENT_ too
    export const elsewhere: CodeOf<'invalid'> = 'OTS_BAD_MAGIC';
  `,
  // CommonJS because the consumer's package.json has no "type".
  'plain.ts': `
    import { DEFAULT_CALENDARS, DetachedTimestampFile, NetworkError, OpenTimestampsClient } from '@otskit/client';
    export const stamped: Promise<Buffer> = new OpenTimestampsClient().stamp(new Uint8Array(32));
    export const first: string | undefined = DEFAULT_CALENDARS[0];
    export const retry = (e: unknown): boolean => e instanceof NetworkError && e.retryable === true;
    export const read = (bytes: Uint8Array): DetachedTimestampFile => DetachedTimestampFile.deserialize(bytes);
    // @ts-expect-error the default calendars are read-only
    DEFAULT_CALENDARS.push('https://example.com');
    // @ts-expect-error the calendar client is not exported
    import('@otskit/client').then((sdk) => sdk.CalendarClient);
  `,
}

// A web page: the browser entry alone, with the DOM and without the Node types.
const onPage = {
  'page.mts': `
    import { OpenTimestampsBrowserClient, ValidationError, hashBlob } from '@otskit/client/browser';
    const client = new OpenTimestampsBrowserClient();
    export const proof: Promise<Uint8Array> = hashBlob(new Blob(['abc'])).then((digest) => client.stamp(digest));
    export const refused = (e: unknown): boolean => e instanceof ValidationError;
    // @ts-expect-error a page cannot choose its calendars
    new OpenTimestampsBrowserClient({ calendars: ['https://example.com'] });
    // @ts-expect-error upgrade resolves to a result object, not to the bytes of the proof
    export const bytes: Promise<Uint8Array> = client.upgrade(new Uint8Array(1));
    // @ts-expect-error a page does not verify against the chain
    client.verify(new Uint8Array(1));
  `,
  'codes.mts': codes('@otskit/client/browser'),
}

const modes = [
  { module: 'nodenext' },
  { module: 'node20' },
  { module: 'preserve', moduleResolution: 'bundler' },
]
const programs = [
  { consumers: onNode, lib: ['es2022'], types: ['node'] },
  { consumers: onPage, lib: ['es2022', 'dom'], types: [] },
]

// Outside the repository, so nothing resolves through the working tree.
const dir = mkdtempSync(join(tmpdir(), 'otskit-client-types-'))
try {
  execFileSync('npm', ['pack', '--pack-destination', dir], { cwd: root, stdio: 'ignore' })
  const [filename] = readdirSync(dir)
  const scope = join(dir, 'node_modules', '@otskit')
  mkdirSync(join(scope, 'client'), { recursive: true })
  execFileSync('tar', [
    '-xzf',
    join(dir, filename),
    '-C',
    join(scope, 'client'),
    '--strip-components=1',
  ])
  // The dependencies a consumer would have next to it: the installed core and the Node types.
  symlinkSync(join(root, 'node_modules', '@otskit', 'core'), join(scope, 'core'))
  symlinkSync(join(root, 'node_modules', '@types'), join(dir, 'node_modules', '@types'))

  writeFileSync(join(dir, 'package.json'), '{}')
  for (const { consumers, lib, types } of programs) {
    for (const [name, source] of Object.entries(consumers)) writeFileSync(join(dir, name), source)
    for (const mode of modes) {
      const compilerOptions = {
        ...mode,
        noEmit: true,
        strict: true,
        skipLibCheck: false,
        target: 'es2022',
        lib,
        types,
      }
      writeFileSync(
        join(dir, 'tsconfig.json'),
        JSON.stringify({ compilerOptions, files: Object.keys(consumers) })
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
        `${Object.keys(consumers).join(', ')} compile against the packed package with ${JSON.stringify(mode)}`
      )
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}

log('types smoke ok')
