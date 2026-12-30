// GET /api/health
import { createRouter } from '../src/http.js';

const router = createRouter();

export default async function handler(req, res) {
  return router(req, res, {});
}
