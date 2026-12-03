// GET /api/area?slug=<area>&lang=en|es — per-area landing page. 404 unless AREA_PAGES_ENABLED=true.
const areas = require('../lib/areas');

module.exports = async (req, res) => {
  const q = req.query || {};
  const html = areas.enabled() ? areas.render(String(q.slug || ''), q.lang === 'es' ? 'es' : 'en') : null;
  res.statusCode = html ? 200 : 404;
  res.setHeader('Content-Type', html ? 'text/html; charset=utf-8' : 'text/plain');
  res.end(html || 'Not found');
};
