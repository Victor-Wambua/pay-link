import { defineConfig } from 'vitest/config';

// Pure domain logic: plain Node, no Workers runtime, no network, no database. Coverage is measured here.
export default defineConfig({
  test: {
    include: ['unit/**/*.test.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['shared/**/*.ts', 'worker/domain/**/*.ts'],
      reporter: ['text', 'json-summary'],
      thresholds: { lines: 90, branches: 90, functions: 90, statements: 90 },
    },
  },
});
