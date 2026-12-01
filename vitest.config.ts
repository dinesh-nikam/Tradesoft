import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'tooling/**/*.test.js'],
    hookTimeout: 60_000,
    testTimeout: 60_000,
  },
});
