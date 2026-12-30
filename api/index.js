// Vercel serverless entry point. Everything under /api is handled here.
// The router is imported lazily so a load-time failure comes back as a readable
// error instead of an empty 500 from the platform.
export default async function handler(req, res) {
  try {
    const { createRouter, readBody } = await import('../src/http.js');
    const router = createRouter();
    const body = req.method === 'POST' ? await readBody(req) : {};
    return await router(req, res, body);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: String((err && err.stack) || err).slice(0, 1200) }));
  }
}
