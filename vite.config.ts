import { defineConfig } from 'vitest/config';

// Relative base so the build runs from any path (GitHub Pages, an artifact, a local folder).
export default defineConfig({
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 1500, assetsInlineLimit: 0 },
  test: { include: ['tests/**/*.test.ts'], testTimeout: 60000 },
});
