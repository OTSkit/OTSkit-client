import { defineConfig } from 'vitest/config'

// The checks against the public servers (`npm run live:check`): no test doubles, one file,
// tests in order, and time for servers that are not ours.
export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/live/**/*.test.ts'],
    expect: { requireAssertions: true },
    testTimeout: 120_000,
  },
})
