import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const API = process.env.API_URL ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  build: { target: 'es2022', sourcemap: false },
  server: {
    port: 5173,
    // Mismo origen que en producción: la cookie de sesión y el WebSocket funcionan igual.
    proxy: {
      '/api': { target: API },
      '/ws': { target: API.replace(/^http/, 'ws'), ws: true },
    },
  },
  test: { environment: 'jsdom', include: ['src/**/*.test.{js,jsx}'] },
});
