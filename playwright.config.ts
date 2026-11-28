import { defineConfig, devices } from '@playwright/test';

// Use a locally installed Chromium if PW_CHROMIUM or CHROME_PATH is set; otherwise Playwright's own.
const executablePath = process.env.PW_CHROMIUM || process.env.CHROME_PATH || undefined;

// The gateway is always the local stub (fast timings). These tests never call a real gateway.
export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'list' : 'line',
  use: {
    baseURL: 'http://localhost:8791',
    trace: 'retain-on-failure',
    serviceWorkers: 'block',
    launchOptions: { executablePath },
  },
  projects: [
    {
      name: 'phone',
      use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, launchOptions: { executablePath } },
    },
    // The other two engines run the core flows in CI (ENGINES=all). The builder's machine had Chromium only.
    ...(process.env.ENGINES === 'all'
      ? [
          { name: 'firefox', use: { ...devices['Desktop Firefox'], viewport: { width: 390, height: 844 } } },
          { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 390, height: 844 } } },
        ]
      : []),
  ],
  webServer: [
    {
      command: 'npm run e2e:stub',
      url: 'http://127.0.0.1:8788/v1/health',
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: 'npm run e2e:server',
      url: 'http://localhost:8791/api/health',
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
