import { defineConfig } from '@playwright/test';

// Two real clients against a real server. The test starts both itself, on free ports.
// AFPS_SERVER_BIN names the server binary (default ../server/build/afps_server).
export default defineConfig({
  testDir: './tests/match',
  testMatch: ['**/*.match.ts'],
  // Generous: on a busy machine without a GPU a page may draw only a few frames per second.
  timeout: 300_000,
  workers: 1,
  use: {
    viewport: { width: 320, height: 180 },
    launchOptions: {
      args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding']
    }
  }
});
