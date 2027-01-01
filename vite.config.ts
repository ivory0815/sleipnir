import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative Pfade, damit die App auch unter einem Unterpfad läuft (GitHub Pages: /<repository>/).
  base: './',
  build: {
    target: 'safari16.4',
    // Die Lizenztexte der mitgelieferten Bibliotheken (three.js) liegen dem Build bei.
    license: { fileName: 'lizenzen.md' },
    // Three.js liegt bewusst in einem eigenen, nachgeladenen Chunk.
    chunkSizeWarningLimit: 900,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/noNetwork.ts'],
    // Ganze Welten zu bauen dauert auf einem ausgelasteten Rechner länger als die üblichen 5 s.
    testTimeout: 30_000,
  },
});
