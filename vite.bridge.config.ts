import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    sourcemap: false,
    minify: 'esbuild',
    target: 'es2022',
    lib: {
      entry: resolve(__dirname, 'src/content/pageBridge.ts'),
      name: 'TelegramVideoDownloaderBridge',
      formats: ['iife'],
      fileName: () => 'page-bridge.js',
    },
  },
});
