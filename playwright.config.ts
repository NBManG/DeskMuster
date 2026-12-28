import { defineConfig } from '@playwright/test';

export default defineConfig({
  globalSetup: ['./tests/e2e/sweep.ts'],
  testDir: 'tests/e2e', testMatch: '*.spec.ts', timeout: 30_000, workers: 1, fullyParallel: false, forbidOnly: true, retries: 0,
  reporter: [['list']], outputDir: 'out/e2e', expect: { timeout: 6000 },
});
