// POST /api/run — one endpoint for the whole run, chosen by the `cmd` field.
module.exports = async function handler(req, res) {
  try {
    const { createRouter, readBody } = await import('../src/http.js');
    const body = req.method === 'POST' ? await readBody(req) : {};
    const cmd = body && body.cmd;
    req.url = cmd === 'start' ? '/api/run/start'
      : cmd === 'stage' ? '/api/run/stage'
      : cmd === 'resolve' ? '/api/run/resolve'
      : cmd === 'export' ? '/api/export'
      : '/api/unknown';
    return await createRouter()(req, res, body);
  } catch (err) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: String((err && err.stack) || err).slice(0, 800) }));
  }
};
