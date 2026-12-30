// GET /api/health — CommonJS wrapper so the platform never has to guess the
// module type. The pipeline itself stays ESM and is loaded dynamically.
module.exports = async function handler(req, res) {
  try {
    const { createRouter } = await import('../src/http.js');
    return await createRouter()(req, res, {});
  } catch (err) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: String((err && err.stack) || err).slice(0, 800) }));
  }
};
