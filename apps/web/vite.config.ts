import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 8480,
    strictPort: true,
    // dev only: in the sandbox the api serves the built bundle, so there is no second server in prod
    proxy: {
      '/api': process.env.API_URL ?? 'http://127.0.0.1:8481',
      '/health': process.env.API_URL ?? 'http://127.0.0.1:8481',
      '/config': process.env.API_URL ?? 'http://127.0.0.1:8481',
    },
  },
  preview: {
    port: 8480,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    globals: false,
  },
});
