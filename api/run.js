// POST /api/run — one endpoint for the whole run, chosen by the `cmd` field.
// Keeping it to one function avoids any routing trickery on the platform.
import { createRouter, readBody } from '../src/http.js';

const router = createRouter();

export default async function handler(req, res) {
  const body = req.method === 'POST' ? await readBody(req) : {};
  const cmd = body && body.cmd;
  req.url = cmd === 'start' ? '/api/run/start'
    : cmd === 'stage' ? '/api/run/stage'
    : cmd === 'resolve' ? '/api/run/resolve'
    : cmd === 'export' ? '/api/export'
    : '/api/unknown';
  return router(req, res, body);
}
