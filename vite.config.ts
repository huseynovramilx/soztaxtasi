import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  base: './',
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    allowedHosts: true,
  },
  preview: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    allowedHosts: true,
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'maskable-icon.svg'],
      workbox: {
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        globPatterns: ['**/*.{js,css,html,svg,json}'],
        ignoreURLParametersMatching: [/^utm_/, /^fbclid$/, /^room$/],
        navigateFallbackDenylist: [/^\/api\//],
      },
      manifest: {
        name: 'SözTaxtası — Azərbaycan Söz Oyunu',
        short_name: 'SözTaxtası',
        description: '32 hərfli Azərbaycan əlifbası ilə Scrabble tipli intellektual söz oyunu.',
        theme_color: '#2d1e14',
        background_color: '#f6f1e7',
        display: 'standalone',
        lang: 'az',
        icons: [
          {
            src: 'favicon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any',
          },
          {
            src: 'maskable-icon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'maskable',
          },
        ],
      },
    }),
  ],
});
