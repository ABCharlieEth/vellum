// Vellum server: static files only. Every key, proof and decryption happens in the browser,
// and the browser talks to the Stellar RPC itself. The two headers below switch on
// SharedArrayBuffer, which the prover needs for its threads.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const PORT = Number(process.env.PORT || 8950);
const HOST = process.env.HOST || '127.0.0.1';
const PAGES = { '/': 'index.html', '/wallet': 'wallet.html', '/viewer': 'viewer.html', '/check': 'check.html' };
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

createServer(async (req, res) => {
  const head = {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
  try {
    const path = new URL(`http://x${req.url}`).pathname; // a request line it cannot read is a 404, not a crash
    const file = normalize(join(PUBLIC, PAGES[path] || path));
    if (!file.startsWith(PUBLIC + '/') || (req.method !== 'GET' && req.method !== 'HEAD')) throw new Error('no');
    const body = await readFile(file);
    res.writeHead(200, { ...head, 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    res.writeHead(404, { ...head, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}).listen(PORT, HOST, () => console.log(`Vellum on http://${HOST}:${PORT}`));
