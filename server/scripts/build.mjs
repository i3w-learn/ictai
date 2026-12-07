// Makes dist/server.cjs, the one file the Windows installer ships as the server.
// When ICT_CONTENT_KEY is set (GitHub sets it from a secret), the key that opens our locked videos
// is written into that file. Without it the server is built the same, but cannot open locked files.
import { build } from 'esbuild';

const key = process.env.ICT_CONTENT_KEY ?? '';
if (key && !/^[0-9a-f]{64}$/i.test(key)) {
  console.error('ICT_CONTENT_KEY must be 64 letters and digits (hex).');
  process.exit(1);
}

// The key that lets the server add its logs to our bucket (the secret ICT_LOG_UPLOAD_KEY: the service
// account's JSON file, as text or base64). Without it the server keeps its logs on the Server PC only.
const uploadKey = (process.env.ICT_LOG_UPLOAD_KEY ?? '').trim();
if (uploadKey) {
  try {
    const json = JSON.parse(uploadKey.startsWith('{') ? uploadKey : Buffer.from(uploadKey, 'base64').toString('utf8'));
    if (!json.client_email || !json.private_key) throw new Error('no client_email or private_key');
  } catch (err) {
    console.error(`ICT_LOG_UPLOAD_KEY is not a service account key file: ${err.message}`);
    process.exit(1);
  }
}

await build({
  entryPoints: ['src/main.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['better-sqlite3'],
  outfile: 'dist/server.cjs',
  define: { ...(key ? { __ICT_CONTENT_KEY__: JSON.stringify(key) } : {}), ...(uploadKey ? { __ICT_LOG_UPLOAD_KEY__: JSON.stringify(uploadKey) } : {}) },
  logLevel: 'info',
});
console.log(key ? 'Built with the key for locked videos.' : 'Built WITHOUT a key: this server cannot open locked videos.');
console.log(uploadKey ? 'Built with the key for sending logs.' : 'Built WITHOUT a log key: this server never sends its logs anywhere.');
