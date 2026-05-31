import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

export default defineConfig({
  plugins: [preact()],
  base: '/dashboard/',
  build: {
    outDir: '../dist/web',
    emptyOutDir: true,
    // Emit the AudioWorklet as a real asset file (not an inlined data URL) so
    // audioWorklet.addModule() loads it reliably across browsers.
    assetsInlineLimit: (filePath: string) => (filePath.includes('audio-worklet') ? false : undefined),
  },
  server: {
    proxy: {
      // Jarvis voice WebSocket relay (Phase 1). Listed before the generic
      // /api proxy so the upgrade is matched first; harmless at Phase 0 where
      // the WS endpoint is not yet wired.
      '/api/jarvis/voice': {
        target: 'https://origin.claudeclaw-enterprise.com',
        changeOrigin: true,
        secure: true,
        ws: true,
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq) => {
            proxyReq.removeHeader('cookie');
            proxyReq.removeHeader('sec-fetch-site');
            proxyReq.removeHeader('sec-fetch-mode');
            proxyReq.removeHeader('sec-fetch-dest');
            proxyReq.removeHeader('sec-ch-ua');
            proxyReq.removeHeader('sec-ch-ua-mobile');
            proxyReq.removeHeader('sec-ch-ua-platform');
          });
        },
      },
      '/api': {
        target: 'https://origin.claudeclaw-enterprise.com',
        changeOrigin: true,
        secure: true,
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq) => {
            proxyReq.removeHeader('cookie');
            proxyReq.removeHeader('sec-fetch-site');
            proxyReq.removeHeader('sec-fetch-mode');
            proxyReq.removeHeader('sec-fetch-dest');
            proxyReq.removeHeader('sec-ch-ua');
            proxyReq.removeHeader('sec-ch-ua-mobile');
            proxyReq.removeHeader('sec-ch-ua-platform');
          });
        },
      },
      '/warroom': {
        target: 'https://origin.claudeclaw-enterprise.com',
        changeOrigin: true,
        secure: true,
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq) => {
            proxyReq.removeHeader('cookie');
            proxyReq.removeHeader('sec-fetch-site');
            proxyReq.removeHeader('sec-fetch-mode');
            proxyReq.removeHeader('sec-fetch-dest');
            proxyReq.removeHeader('sec-ch-ua');
            proxyReq.removeHeader('sec-ch-ua-mobile');
            proxyReq.removeHeader('sec-ch-ua-platform');
          });
        },
      },
    },
  },
});
