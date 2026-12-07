import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

// Android's WebView and some servers give .mjs files no JavaScript content type.
const assetFileNames = (asset) => ((asset.names?.[0] || asset.name || '').endsWith('.mjs') ? 'assets/[name]-[hash].js' : 'assets/[name]-[hash][extname]');

export default defineConfig({
  // Relative paths: the same build is served by nginx, by Tauri and from inside the Android app.
  base: './',
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(version) },
  // The wasm codecs are loaded by URL; letting Vite pre-bundle them breaks that.
  optimizeDeps: { exclude: ['@cornerstonejs/codec-charls', '@cornerstonejs/codec-openjpeg'], include: ['@cornerstonejs/codec-charls/decodewasmjs', '@cornerstonejs/codec-openjpeg/decodewasmjs'] },
  worker: { format: 'es', rollupOptions: { output: { assetFileNames } } },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
    rollupOptions: { output: { assetFileNames } },
  },
  server: {
    port: 5184,
    proxy: {
      '/api/auth': { target: process.env.VOXA_AUTH_TARGET || 'http://localhost:3902', changeOrigin: true },
      // The backend compares the page's origin with the Host header, so the Host is left as it is.
      '/api': { target: process.env.VOXA_API_TARGET || 'http://localhost:3912', changeOrigin: false },
    },
  },
});
