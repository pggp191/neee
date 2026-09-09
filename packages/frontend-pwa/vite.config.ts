import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

const apiProxy = {
  '/api': { target: 'http://127.0.0.1:3000', changeOrigin: true },
  '/media': { target: 'http://127.0.0.1:3000', changeOrigin: true },
  '/health': { target: 'http://127.0.0.1:3000', changeOrigin: true },
};

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg'],
      manifest: {
        name: 'Gwen Control',
        short_name: 'Gwen',
        description: 'AI-powered ledger, document scanner, and human-in-the-loop gateway',
        theme_color: '#1677ff',
        background_color: '#ffffff',
        display: 'standalone',
        orientation: 'portrait',
        icons: [
          { src: 'pwa-192x192.svg', sizes: '192x192', type: 'image/svg+xml', purpose: 'any' },
          { src: 'pwa-512x512.svg', sizes: '512x512', type: 'image/svg+xml', purpose: 'any' },
        ],
      },
      workbox: {
        navigateFallbackDenylist: [/^\/api\//, /^\/health/, /^\/media\//],
        runtimeCaching: [],
      },
    }),
  ],
  server: {
    port: 5173,
    strictPort: true,
    host: '127.0.0.1',
    proxy: apiProxy,
  },
  preview: {
    port: 4173,
    strictPort: true,
    host: '127.0.0.1',
    proxy: apiProxy,
  },
});
