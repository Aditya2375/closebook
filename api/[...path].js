// Catch-all API entry: /api/health, /api/run/start, /api/run/stage, and so on.
import { createRouter, readBody } from '../src/http.js';

const router = createRouter();

export default async function handler(req, res) {
  const body = req.method === 'POST' ? await readBody(req) : {};
  return router(req, res, body);
}
