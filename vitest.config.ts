import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./vitest.setup.ts'],
    // The runners of the CI take over ten times longer than a laptop, more with coverage.
    testTimeout: 60_000,
    // tests/live talks to the public servers: it has its own config and `npm run live:check`.
    exclude: [...configDefaults.exclude, 'tests/live/**'],
    // A test that reaches its end without running a single assertion fails.
    expect: { requireAssertions: true },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html', 'lcov'],
      include: ['src/**'],
      // Regression floor set just below the current measured coverage. Vitest only reads these
      // under `thresholds`; placed directly on `coverage` they are silently ignored.
      thresholds: {
        lines: 99,
        branches: 97,
        functions: 100,
        statements: 99,
      },
      exclude: ['node_modules/', 'dist/', 'tests/', 'vitest.config.ts', 'vitest.setup.ts'],
    },
  },
})
