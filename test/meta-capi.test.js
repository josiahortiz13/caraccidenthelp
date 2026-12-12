// Meta Conversions API: consent gate, env gate, hashing, Pixel dedupe, PII-free custom_data, never blocks a lead.
// Meta is a recording stub (global.__crashhelpMetaFetch): no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const h = require('./harness');
const db = require('../lib/db');
const capi = require('../lib/meta-capi');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const FORBIDDEN = /injur|accident|crash|medical|doctor|insur|description|desc|notes|vehicle|fault|person_type|email|phone|first|last/i;
const meta = { calls: [], mode: 'ok' };
global.__crashhelpMetaFetch = (url, opts) => {
  meta.calls.push({ url, body: JSON.parse(opts.body) });
  if (meta.mode === '500') return Promise.resolve({ ok: false, status: 500, text: async () => '{"error":{}}' });
  if (meta.mode === 'hang') return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  if (meta.mode === 'throw') return Promise.reject(new Error('ECONNRESET'));
  return Promise.resolve({ ok: true, status: 200, text: async () => '{"events_received":1}' });
};

let base, server;
const EVENT_ID = '12345678-1234-4567-890a-123456789abc';
async function submit(over = {}, headers = {}) {
  const body = {
    first_name: 'Maria', last_name: "O'Neil", phone: '(832) 555-0199', email: '  Maria@Example.com ',
    crash_date: new Date().toISOString().slice(0, 10), crash_city: 'Houston', person_type: 'driver', injured: 'yes', medical_care: 'yes',
    vehicle_damage: 'yes', insurance_info: 'unsure', description: 'Rear-ended on Beltway 8', preferred_contact: 'call', meta_consent: true, contact_consent: true,
    utm_source: 'meta', utm_medium: 'paid', utm_campaign: 'crash-video', fbclid: 'IwAR0abc', landing_page: '/start?utm_source=meta&fbclid=IwAR0abc',
    source: 'quiz-funnel', event_id: EVENT_ID, ...over,
  };
  const r = await fetch(base + '/api/lead', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.' + Math.floor(Math.random() * 250), 'User-Agent': 'TestBrowser/1.0', Origin: 'https://www.crashhelptx.com', Referer: 'https://www.crashhelptx.com/quiz?utm_source=meta', ...headers },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json() };
}
async function events(id) { return (await db.query('SELECT type, detail FROM events WHERE lead_id = $1 ORDER BY id', [id])).rows; }
function setEnv(on) {
  if (on) { process.env.META_TEST_EVENT_CODE = 'TEST_ONLY'; process.env.META_CAPI_TOKEN = 'test-token-not-real'; process.env.META_PIXEL_ID = '916414724736743'; }
  else { delete process.env.META_CAPI_TOKEN; delete process.env.META_PIXEL_ID; }
}

test.before(async () => { server = await h.start(); base = 'http://localhost:' + server.address().port; });
test.after(() => { server.close(); setEnv(false); delete process.env.META_TEST_EVENT_CODE; });
test.beforeEach(async () => {
  meta.calls.length = 0; meta.mode = 'ok'; capi.config.timeoutMs = 3000; setEnv(true);
  await db.query('DELETE FROM leads'); await db.query('DELETE FROM rate_limits');
});

test('M1. consent + env: one Lead event with hashed user data, stable event_id, logged on the timeline', async () => {
  const r = await submit({}, { Cookie: '_fbp=fb.1.1700000000000.123456789; other=x' });
  assert.equal(r.status, 200);
  assert.equal(r.json.event_id, EVENT_ID, 'server echoes the event_id');
  assert.equal(meta.calls.length, 1);
  const { url, body } = meta.calls[0];
  assert.equal(url, `https://graph.facebook.com/${capi.GRAPH_API_VERSION}/916414724736743/events`);
  assert.equal(body.access_token, 'test-token-not-real');
  assert.equal(body.test_event_code, 'TEST_ONLY');
  const ev = body.data[0];
  assert.equal(ev.event_name, 'Lead'); assert.equal(ev.event_id, EVENT_ID); assert.equal(ev.action_source, 'website');
  assert.equal(ev.event_source_url, 'https://www.crashhelptx.com/start', 'page URL, query string dropped');
  assert.ok(Math.abs(ev.event_time - Date.now() / 1000) < 60);
  const u = ev.user_data;
  assert.deepEqual(u.em, [sha('maria@example.com')]);
  assert.deepEqual(u.ph, [sha('18325550199')]);
  assert.deepEqual(u.fn, [sha('maria')]); assert.deepEqual(u.ln, [sha('oneil')]);
  assert.equal(u.fbp, 'fb.1.1700000000000.123456789');
  assert.match(u.fbc, /^fb\.1\.\d{13}\.IwAR0abc$/, 'fbc built from fbclid when no _fbc cookie');
  assert.match(u.client_ip_address, /^203\.0\.113\.\d+$/); assert.equal(u.client_user_agent, 'TestBrowser/1.0');
  const raw = JSON.stringify(body);
  for (const s of ['Maria', 'maria@example.com', '8325550199', 'Beltway', 'Houston']) assert.ok(!raw.includes(s), 'no plain-text ' + s);
  const tl = await events(r.json.lead_id);
  const sent = tl.find((e) => e.type === 'meta_capi_sent');
  assert.ok(sent, 'outcome recorded'); assert.equal(sent.detail.event_id, EVENT_ID); assert.equal(sent.detail.status, 200);
});

test('M2. custom_data carries only lead-source/landing fields, never injury/accident/medical/insurance/free text', async () => {
  await submit();
  const cd = meta.calls[0].body.data[0].custom_data;
  for (const k of Object.keys(cd)) {
    assert.ok(capi.CUSTOM_DATA_KEYS.includes(k), 'allowed key ' + k);
    assert.ok(!FORBIDDEN.test(k), 'forbidden key ' + k);
  }
  for (const k of ['injury_status', 'injured', 'medical_status', 'medical_care', 'insurance_available', 'insurance_info', 'description', 'crash_city', 'crash_date', 'vehicle_damage']) assert.ok(!(k in cd), k + ' absent');
  assert.deepEqual(Object.keys(cd), ['landing_page']);
  assert.equal(cd.landing_page, '/start', 'landing path only, no query string');
  // Even when handed a full lead, the builder drops everything off the allowlist.
  const ev = capi.buildLeadEvent({ data: { contact_consent: true, source: 'x', injury_status: 'yes', medical_status: 'yes', description: 'neck pain', insurance_available: 'no', crash_city: 'Houston' }, req: { headers: {} }, ip: '1.2.3.4', eventId: EVENT_ID });
  assert.deepEqual(Object.keys(ev.custom_data), []);
});

test('M3. no consent → no event (lead still saved)', async () => {
  const r = await submit({ contact_consent: false });
  assert.equal(r.status, 200); assert.ok(r.json.lead_id);
  assert.equal(meta.calls.length, 0);
  assert.ok(!(await events(r.json.lead_id)).some((e) => /^meta_capi/.test(e.type)));
});

test('M4. no env → no event; either variable alone is not enough', async () => {
  setEnv(false);
  assert.equal((await submit()).status, 200);
  process.env.META_CAPI_TOKEN = 'test-token-not-real';
  assert.equal((await submit({ phone: '(832) 555-0101' })).status, 200);
  delete process.env.META_CAPI_TOKEN; process.env.META_PIXEL_ID = '916414724736743';
  assert.equal((await submit({ phone: '(832) 555-0102' })).status, 200);
  assert.equal(meta.calls.length, 0);
});

test('M5. Meta returns 500 → lead still succeeds, failure recorded', async () => {
  meta.mode = '500';
  const r = await submit();
  assert.equal(r.status, 200); assert.ok(r.json.lead_id); assert.equal(meta.calls.length, 1);
  const f = (await events(r.json.lead_id)).find((e) => e.type === 'meta_capi_failed');
  assert.equal(f.detail.status, 500); assert.equal(f.detail.reason, 'http_error');
});

test('M6. Meta hangs → request times out, lead still succeeds; network error likewise', async () => {
  capi.config.timeoutMs = 100;
  meta.mode = 'hang';
  const t0 = Date.now();
  const r = await submit();
  assert.equal(r.status, 200); assert.ok(r.json.lead_id);
  assert.ok(Date.now() - t0 < 2500, 'answered without waiting on Meta');
  assert.equal((await events(r.json.lead_id)).find((e) => e.type === 'meta_capi_failed').detail.reason, 'timeout');
  meta.mode = 'throw';
  const r2 = await submit({ phone: '(832) 555-0101', email: 'other@example.com' });
  assert.equal(r2.status, 200);
  assert.equal((await events(r2.json.lead_id)).find((e) => e.type === 'meta_capi_failed').detail.reason, 'network_error');
});

test('M7. event_id: unsafe value refused → falls back to the lead ID', async () => {
  const r = await submit({ event_id: '<script>alert(1)</script>' });
  assert.equal(r.json.event_id, r.json.lead_id);
  assert.equal(meta.calls[0].body.data[0].event_id, r.json.lead_id);
  const r2 = await submit({ event_id: undefined, phone: '(832) 555-0101', email: 'x2@example.com' });
  assert.equal(r2.json.event_id, r2.json.lead_id);
  assert.equal(capi.eventIdFrom('short'), ''); assert.equal(capi.eventIdFrom('a'.repeat(65)), '');
  assert.equal(capi.eventIdFrom('3f2b9c1e-8d4a-4b6f-9e2a-1c3d5e7f9a0b'), '3f2b9c1e-8d4a-4b6f-9e2a-1c3d5e7f9a0b');
});

test('M8. META_TEST_EVENT_CODE is passed through; _fbc cookie wins over fbclid; partner signups never sent', async () => {
  process.env.META_TEST_EVENT_CODE = 'TEST12345';
  await submit({}, { Cookie: '_fbc=fb.1.1690000000000.FromCookie' });
  assert.equal(meta.calls[0].body.test_event_code, 'TEST12345');
  assert.equal(meta.calls[0].body.data[0].user_data.fbc, 'fb.1.1690000000000.FromCookie');
  await submit({ source: 'partner-tow', phone: '(832) 555-0101', email: 'shop@example.com' });
  assert.equal(meta.calls.length, 1, 'partner signup not sent');
});

test('M9. normalization: phone digits with US country code, email trim+lowercase, names lowercase letters only', () => {
  assert.equal(capi.normPhone('(832) 555-0199'), '18325550199');
  assert.equal(capi.normPhone('+1 832-555-0199'), '18325550199');
  assert.equal(capi.normEmail('  Maria@Example.COM '), 'maria@example.com');
  assert.equal(capi.normName(' José-María '), 'josémaría');
  assert.equal(capi.fbcValue({}, 'abc', 1700000000000), 'fb.1.1700000000000.abc');
  assert.equal(capi.fbcValue({}, '', 1), '');
});

test('M10. static pages cannot bootstrap Pixel or send a noscript beacon', () => {
  const fs = require('fs');
  for (const dir of ['.', 'houston']) {
    for (const f of fs.readdirSync(dir).filter(f => /\.(html|js)$/.test(f))) {
      assert.doesNotMatch(fs.readFileSync(dir + '/' + f, 'utf8'), /fbq|facebook\.com\/tr|fbevents\.js/i, f);
    }
  }
});

test('M11. contact permission alone, string consent and missing test code all fail closed', async () => {
  for (const meta_consent of [undefined, false, 'true']) {
    assert.equal((await submit({ meta_consent })).status, 200);
  }
  delete process.env.META_TEST_EVENT_CODE;
  assert.equal((await submit()).status, 200);
  assert.equal(meta.calls.length, 0);
});

test('M12. malformed cookies and sensitive campaign values stay out of Meta', async () => {
  const r = await submit({ fbclid: 'private@example.org', utm_campaign: 'private@example.org',
    landing_page: '/private@example.org' }, { Cookie: '_fbp=%XX; other=%XX' });
  assert.equal(r.status, 200);
  assert.ok((await events(r.json.lead_id)).some(e => e.type === 'meta_consent'));
  assert.equal(meta.calls.length, 1);
  assert.doesNotMatch(JSON.stringify(meta.calls[0].body), /private@example/);
});
