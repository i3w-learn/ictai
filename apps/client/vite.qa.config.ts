import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
const target = 'https://127.0.0.1:7951';
export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: { __APP_VERSION__: JSON.stringify('0.1.0') },
  server: {
    port: 1457, strictPort: true,
    proxy: {
      '/api': { target, secure: false }, '/health': { target, secure: false },
      '/relay': {
        target, secure: false, ws: true,
        configure: (proxy) => proxy.on('proxyReqWs', (proxyReq, req) => {
          const token = new URL(req.url ?? '', 'http://x').searchParams.get('token');
          if (token) proxyReq.setHeader('authorization', `Bearer ${token}`);
        }),
      },
    },
  },
});
