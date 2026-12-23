import { defineConfig } from 'tsup'

// One build, ES modules only: `import` and `require()` load the same files, so a process holds
// one copy of each class. Both entries are built in one pass for the same reason: what they
// share (the error classes) goes to one chunk instead of being copied into each.
// The declarations are built per entry, each self-contained; the browser ones without Node types.
export default defineConfig([
  {
    entry: ['src/index.ts', 'src/browser.ts'],
    format: ['esm'],
    clean: true,
    platform: 'node',
    target: 'node22',
    // Deno runs a file outside node_modules only if its built-ins are spelled `node:fs`.
    removeNodeProtocol: false,
  },
  { entry: ['src/index.ts'], format: ['esm'], dts: { only: true } },
  {
    entry: ['src/browser.ts'],
    format: ['esm'],
    dts: { only: true },
    tsconfig: 'tsconfig.browser.json',
  },
])
