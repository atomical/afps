import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  server: {
    fs: {
      allow: [resolve(__dirname, '..')]
    }
  },
  test: {
    environment: 'happy-dom',
    exclude: ['tests/ui/**/*.spec.ts', '**/node_modules/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/**/*.ts'],
      // Keep coverage strict on core gameplay/networking modules, but exclude
      // integration-heavy UI/asset code that is better covered via Playwright.
      exclude: [
        'src/**/types.ts',
        '**/src/main.ts',
        '**/src/ui/prejoin.ts',
        '**/src/players/**',
        'src/editor/**',
        'src/net/fbs/**',
        'src/ui/**',
        'src/audio/**',
        'src/environment/**'
      ],
      // Just under the level of December 2026, so this only fails when coverage drops. Raise as it improves.
      thresholds: {
        lines: 98.7,
        functions: 99.2,
        statements: 98.7,
        branches: 94.9
      }
    }
  }
});
