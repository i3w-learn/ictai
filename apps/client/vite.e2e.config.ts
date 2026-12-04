import { writeFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
// Temporary: serves the real app to the demo windows, plus a small shared notice board.
const state: Record<string, unknown> = {};
const roles = ['s1', 's2'];
export default defineConfig({
  clearScreen: false,
  esbuild: { jsx: 'automatic' },
  define: { __APP_VERSION__: JSON.stringify('0.1.0') },
  server: { port: 1438, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  plugins: [tailwindcss(), {
    name: 'demo',
    configureServer(server) {
      const body = (req: any) => new Promise<string>((r) => { let b = ''; req.on('data', (d: any) => (b += d)).on('end', () => r(b)); });
      server.middlewares.use('/__report', async (req, res) => { const who = new URL(req.url!, 'http://x').searchParams.get('who'); writeFileSync('/private/tmp/claude-501/-Users-manassingh-Downloads-Backend-ictai/96247cd4-d1db-4c1d-9834-cbae4cb9748b/scratchpad/show-' + who + '.json', await body(req)); res.end('ok'); });
      server.middlewares.use('/__state', async (req, res) => { if (req.method === 'POST') Object.assign(state, JSON.parse(await body(req))); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(state)); });
      server.middlewares.use('/__claim', (_req, res) => res.end(roles.shift() ?? 'extra'));
    },
  }],
});
