const test = require('node:test');
const assert = require('node:assert');
const { notifyBot } = require('../lib/botalert');

const env = { BOT_ALERT_URL: 'https://bot.example/alerts/ingest', BOT_ALERT_SECRET: 's' };
test('posts the lead to the bot with the secret, keyed by lead_id', async () => {
  let got;
  const r = await notifyBot({ first_name: 'Ana', phone: '555', crash_city: 'Katy', source: 'web_form' }, { lead_id: 'L-1' }, { env, fetchImpl: async (u, i) => { got = { u, i }; return { ok: true }; } });
  assert.equal(r.sent, true);
  assert.equal(got.i.headers.authorization, 'Bearer s');
  const b = JSON.parse(got.i.body); assert.equal(b.id, 'L-1'); assert.equal(b.kind, 'lead'); assert.equal(b.city, 'Katy');
});
test('does nothing when not configured, for duplicates and partners; never throws', async () => {
  const f = async () => { throw new Error('boom'); };
  assert.equal((await notifyBot({}, { lead_id: 'x' }, { env: {}, fetchImpl: f })).sent, false);
  assert.equal((await notifyBot({}, { lead_id: 'x', duplicate: true }, { env, fetchImpl: f })).sent, false);
  assert.equal((await notifyBot({ source: 'partner-tow' }, { lead_id: 'x' }, { env, fetchImpl: f })).sent, false);
  assert.equal((await notifyBot({}, { lead_id: 'x' }, { env, fetchImpl: f })).sent, false);
});
test('generator sources are labelled as generator inquiries', async () => {
  let b; await notifyBot({ source: 'generator-form' }, { lead_id: 'G1' }, { env, fetchImpl: async (u, i) => { b = JSON.parse(i.body); return { ok: true }; } });
  assert.equal(b.kind, 'generator');
});
