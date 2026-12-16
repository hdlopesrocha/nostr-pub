import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 150_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    // Use a dedicated dev-server port so tests never collide with a locally running app/portfolio dev server.
    baseURL: `http://127.0.0.1:${process.env.E2E_PORT || 5174}`,
    headless: true,
    actionTimeout: 20_000,
    navigationTimeout: 30_000,
    launchOptions: {
      executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
      args: [
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
        '--auto-select-desktop-capture-source=Entire screen',
        '--auto-accept-this-tab-capture',
        '--enable-usermedia-screen-capturing',
      ],
    },
  },
  webServer: [
    {
      command: 'PORT=7777 node scripts/dev-relay.mjs',
      url: 'http://127.0.0.1:7777/stats',
      reuseExistingServer: true,
      timeout: 20_000,
    },
    {
      command: `npm run dev -- --port ${process.env.E2E_PORT || 5174}`,
      url: `http://127.0.0.1:${process.env.E2E_PORT || 5174}`,
      reuseExistingServer: true,
      timeout: 40_000,
    },
  ],
})
