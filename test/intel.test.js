// Aggregate-only crash intelligence + flagged area pages. No network, no messaging.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { aggregate } = require('../lib/intel');
const area = require('../api/area');

test('aggregate: counts only, small cells suppressed, extra fields ignored', () => {
  const rows = [];
  for (let i = 0; i < 6; i++) rows.push({ county: 'Harris', zip: '77002-1234', corridor: 'i-10', hour: 8, name: 'Jane Doe', phone: '+17135550100' });
  rows.push({ county: 'Fort Bend', zip: '77478', corridor: 'US-59', time: '2026-01-01T22:00:00' });
  const out = aggregate(rows);
  assert.equal(out.total, 7);
  assert.deepEqual(out.county, { harris: 6 });
  assert.equal(out.suppressed.county, 1);
  assert.deepEqual(out.zip, { 77002: 6 });
  assert.deepEqual(out.time_of_day, { morning_rush: 6 });
  assert.ok(!/Jane|713|555/.test(JSON.stringify(out)));
  assert.equal(aggregate(null).total, 0);
});

test('intel/areas modules never touch messaging or leads', () => {
  for (const f of ['lib/intel.js', 'lib/areas.js', 'api/area.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    assert.ok(!/require\([^)]*(twilio|email|leads|crm|radar)/.test(src), f);
  }
});

function call(q) {
  return new Promise((resolve) => {
    const res = { setHeader() {}, end(b) { resolve({ status: this.statusCode, body: b }); } };
    area({ query: q }, res);
  });
}

test('area pages: 404 when flag off; EN/ES when on', async () => {
  delete process.env.AREA_PAGES_ENABLED;
  assert.equal((await call({ slug: 'katy-freeway' })).status, 404);
  process.env.AREA_PAGES_ENABLED = 'true';
  const en = await call({ slug: 'katy-freeway' });
  const es = await call({ slug: 'katy-freeway', lang: 'es' });
  assert.equal(en.status, 200);
  assert.match(en.body, /lang="en"/);
  assert.match(es.body, /lang="es"/);
  assert.equal((await call({ slug: 'nope' })).status, 404);
  delete process.env.AREA_PAGES_ENABLED;
});
