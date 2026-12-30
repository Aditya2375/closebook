// Local development server: static files plus the same router the deployment uses.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRouter, readBody } from '../src/http.js';

const PORT = process.env.PORT || 3000;
const router = createRouter();
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };

http.createServer(async (req, res) => {
  if (req.url.startsWith('/api/')) {
    const body = req.method === 'POST' ? await readBody(req) : {};
    return router(req, res, body);
  }
  const rel = req.url.split('?')[0] === '/' ? '/index.html' : req.url.split('?')[0];
  const file = path.join(process.cwd(), 'public', path.normalize(rel).replace(/^([.]{2}[\/])+/, ''));
  if (!file.startsWith(path.join(process.cwd(), 'public')) || !fs.existsSync(file)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('not found');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, () => console.log(`closebook on http://localhost:${PORT}`));
