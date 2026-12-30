// Vercel serverless entry point. Everything under /api is handled here.
import { createRouter, readBody } from '../src/http.js';

const router = createRouter();

export default async function handler(req, res) {
  const body = req.method === 'POST' ? await readBody(req) : {};
  return router(req, res, body);
}
