// Crash intel: aggregate-only counts from radar rows; small cells suppressed; no individual fields leak.
process.env.RADAR_ENABLED = 'true';
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');
const db = require('../lib/db');
const intel = require('../lib/intel');

test('aggregate groups by corridor (direction dropped) and time of day, suppressing small cells', () => {
  const out = intel.aggregate([
    { road: 'SH-288 Northbound', hour: 8, n: 4 }, { road: 'SH-288 Southbound', hour: 17, n: 3 },
    { road: 'IH-10 Katy Eastbound', hour: 8, n: 2 },
  ]);
  assert.equal(out.total, 9);
  assert.deepEqual(out.corridor, { 'SH-288': 7 });
  assert.equal(out.suppressed.corridor, 2);
  assert.deepEqual(out.time_of_day, { morning_rush: 6 });
  assert.equal(out.suppressed.time_of_day, 3);
  assert.equal(out.county, null); assert.equal(out.zip, null);
});

test('summary reads only radar_incidents, excludes baseline rows, and exposes no individual fields', async () => {
  await db.query('DELETE FROM radar_incidents');
  for (let i = 0; i < 6; i++) await db.query(
    `INSERT INTO radar_incidents (source, incident_id, title, road, cross_street, status, baseline) VALUES ('houston_transtar',$1,'SECRET TITLE','SH-288 Northbound','Holly Hall St','ACTIVE',false)`, ['9' + i]);
  await db.query(`INSERT INTO radar_incidents (source, incident_id, road, status, baseline) VALUES ('houston_transtar','b1','SH-288 Northbound','ACTIVE',true)`);
  const out = await intel.summary({ days: 30 });
  assert.equal(out.total, 6);
  assert.equal(out.corridor['SH-288'], 6);
  const json = JSON.stringify(out);
  assert.ok(!/SECRET|Holly|\b90\b|incident/i.test(json));
});

test('/api/radar?a=intel requires sign-in', async () => {
  const server = await h.start();
  try {
    const r = await fetch(`http://localhost:${server.address().port}/api/radar?a=intel`);
    assert.equal(r.status, 401);
  } finally { server.close(); }
});
