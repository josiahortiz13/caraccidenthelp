// Partner CRM + referral gates: real HTTP into api/admin, real SQL (PGlite).
// Nothing in this feature sends anything: the fake Twilio / email / CRM recorders must stay empty for referral actions.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');
const db = require('../lib/db');

const fakeTw = global.__crashhelpFakeTwilio;
const fakeMail = global.__crashhelpFakeEmail;
let base, server, ownerCookie, staffCookie;

async function admin(action, { cookie = ownerCookie, method = 'GET', body, params = {}, csrf = true, headers = {} } = {}) {
  const r = await fetch(`${base}/api/admin?${new URLSearchParams({ a: action, ...params })}`, {
    method,
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(method === 'POST' ? { 'Content-Type': 'application/json', ...(csrf ? { 'X-CrashHelp': '1' } : {}) } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, json: await r.json().catch(() => ({})), headers: r.headers };
}
const post = (action, body, opts = {}) => admin(action, { method: 'POST', body, ...opts });

async function login(name, password) {
  const r = await admin('login', { cookie: null, method: 'POST', body: { name, password } });
  assert.equal(r.status, 200);
  return r.headers.get('set-cookie').split(';')[0];
}

let n = 0;
async function makeLead({ contact = true, share = false, dupOf = null } = {}) {
  const id = `CH-261204-T${String(++n).padStart(4, '0')}`;
  await db.query(
    `INSERT INTO leads (lead_id, first_name, last_name, phone, email, crash_city, crash_county, description, contact_consent, consent_at,
       partner_share_consent, partner_share_consent_at, partner_share_consent_text, partner_share_consent_by, duplicate_of, lead_status)
     VALUES ($1,'Maria','Lopez','+18325550199','maria@example.com','Houston','Harris','Rear-ended on Beltway 8',$2, CASE WHEN $2 THEN now() END,
       $3, CASE WHEN $3 THEN now() END, CASE WHEN $3 THEN 'Verbal on call: OK to share with the firm' END, CASE WHEN $3 THEN 'Josiah' END, $4, $5)`,
    [id, contact, share, dupOf, dupOf ? 'DUPLICATE' : 'QUALIFIED']);
  return id;
}

async function makePartner(over = {}, cookie = ownerCookie) {
  const r = await post('partner-create', { kind: 'law_firm', name: 'Example Injury Law', contact_name: 'Pat Doe', contact_email: 'pat@example.com',
    contact_phone: '713-555-0100', website: 'example.com', bar_number: '24000000', counties: 'Harris, Fort Bend', case_types: ['auto', 'truck'],
    languages: 'English, Spanish', monthly_cap: 10, ...over }, { cookie });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json.partner;
}
async function sign(id, extra = {}) {
  const r = await post('partner-status', { id, status: 'signed', agreement_doc_ref: 'Drive / Agreements / example-2026.pdf', ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json.partner;
}
async function audits(action) { return (await db.query('SELECT actor, action, lead_id, detail FROM audit WHERE action = $1 ORDER BY id', [action])).rows; }

test.before(async () => {
  server = await h.start(); base = 'http://localhost:' + server.address().port;
  ownerCookie = await login('Josiah', 'owner-pass');
  staffCookie = await login('Staff', 'staff-pass');
});
test.after(() => { server.close(); delete process.env.REFERRALS_ENABLED; });
test.beforeEach(async () => {
  delete process.env.REFERRALS_ENABLED;
  for (const t of ['referrals', 'partner_activity', 'partners', 'leads', 'audit', 'rate_limits']) await db.query(`DELETE FROM ${t}`);
  fakeTw.sent.length = 0; fakeTw.calls.length = 0; fakeMail.sent.length = 0; h.crmFake.calls.length = 0;
});

test('P1. auth required: every partner and referral action rejects anonymous requests', async () => {
  for (const a of ['partners', 'partner', 'referrals']) assert.equal((await admin(a, { cookie: null, params: { id: '1', lead_id: 'x' } })).status, 401, a);
  for (const a of ['partner-create', 'partner-update', 'partner-status', 'partner-activity', 'referral-create', 'referral-status', 'share-consent']) {
    assert.equal((await post(a, { name: 'X' }, { cookie: null })).status, 401, a);
  }
  assert.equal((await db.query('SELECT count(*)::int AS n FROM partners')).rows[0].n, 0);
});

test('P2. CSRF: writes without the X-CrashHelp header or via GET are refused', async () => {
  assert.equal((await post('partner-create', { name: 'No Header LLC' }, { csrf: false })).status, 403);
  assert.equal((await admin('partner-create', { params: { name: 'Via GET' } })).status, 403);
  const p = await makePartner();
  assert.equal((await post('partner-activity', { partner_id: p.id, type: 'note', text: 'x' }, { csrf: false })).status, 403);
  assert.equal((await post('referral-create', { lead_id: 'x', partner_id: p.id }, { csrf: false })).status, 403);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM partners')).rows[0].n, 1);
});

test('P3. CRUD: create, read, update, add activity; validation; audit on every write', async () => {
  const p = await makePartner();
  assert.equal(p.agreement_status, 'prospect', 'new partners start as prospects');
  assert.equal(p.contact_phone, '+17135550100'); assert.equal(p.website, 'https://example.com');
  assert.deepEqual(p.counties, ['Harris', 'Fort Bend']); assert.deepEqual(p.languages, ['English', 'Spanish']); assert.equal(p.monthly_cap, 10);

  assert.equal((await post('partner-create', { name: '' })).status, 400);
  assert.equal((await post('partner-create', { name: 'Bad Email', contact_email: 'nope' })).status, 400);
  assert.equal((await post('partner-create', { name: 'Bad Cap', monthly_cap: 2.5 })).status, 400);
  assert.equal((await post('partner-create', { name: 'Signed Already', agreement_status: 'signed' })).json.partner.agreement_status, 'prospect', 'cannot be created signed');

  const u = await post('partner-update', { id: p.id, notes: 'Met at bar event', counties: ['Harris', 'Galveston'], monthly_cap: '' });
  assert.equal(u.status, 200);
  assert.equal(u.json.partner.notes, 'Met at bar event'); assert.deepEqual(u.json.partner.counties, ['Harris', 'Galveston']); assert.equal(u.json.partner.monthly_cap, null);
  assert.equal(u.json.partner.name, 'Example Injury Law', 'absent fields untouched');
  assert.equal((await post('partner-update', { id: p.id, agreement_status: 'signed' })).json.code, 'use_status_action');
  assert.equal((await post('partner-update', { id: 99999, notes: 'x' })).status, 404);

  assert.equal((await post('partner-activity', { partner_id: p.id, type: 'call', text: 'Intro call with Pat' })).status, 200);
  assert.equal((await post('partner-activity', { partner_id: p.id, type: 'status_change', text: 'forged' })).status, 400, 'system activity types are not manual');
  assert.equal((await post('partner-activity', { partner_id: p.id, type: 'note', text: '' })).status, 400);

  const d = await admin('partner', { params: { id: String(p.id) } });
  assert.equal(d.status, 200);
  assert.equal(d.json.partner.name, 'Example Injury Law');
  assert.deepEqual(d.json.activity.map((x) => x.type), ['call', 'note']);
  assert.equal(d.json.activity[0].actor, 'Josiah');
  assert.equal((await admin('partner', { params: { id: '99999' } })).status, 404);

  assert.equal((await audits('partner_created')).length, 2);
  assert.deepEqual((await audits('partner_updated'))[0].detail.fields.sort(), ['counties', 'monthly_cap', 'notes']);
  assert.equal((await audits('partner_activity'))[0].detail.type, 'call');
});

test('P4. roles: staff can read and log activity; only the owner changes partners, agreements, consent and referrals', async () => {
  const p = await makePartner();
  assert.equal((await admin('partners', { cookie: staffCookie })).status, 200);
  assert.equal((await admin('partner', { cookie: staffCookie, params: { id: String(p.id) } })).status, 200);
  assert.equal((await post('partner-activity', { partner_id: p.id, type: 'email', text: 'Sent intro email' }, { cookie: staffCookie })).status, 200);
  for (const [a, b] of [['partner-create', { name: 'Staff Co' }], ['partner-update', { id: p.id, notes: 'x' }], ['partner-status', { id: p.id, status: 'in_talks' }],
    ['referral-create', { lead_id: 'x', partner_id: p.id }], ['referral-status', { id: 1, status: 'sent' }], ['share-consent', { lead_id: 'x', consent: true, text: 'x' }]]) {
    assert.equal((await post(a, b, { cookie: staffCookie })).status, 403, a);
  }
  const list = await admin('partners', { cookie: staffCookie });
  assert.equal(list.json.can_edit, false);
});

test('P5. status changes are logged; signing needs a filed agreement and, for law firms, a bar number', async () => {
  const p = await makePartner({ bar_number: '' });
  assert.equal((await post('partner-status', { id: p.id, status: 'married' })).status, 400);
  assert.equal((await post('partner-status', { id: p.id, status: 'in_talks', note: 'Second meeting set' })).status, 200);
  const noDoc = await post('partner-status', { id: p.id, status: 'signed' });
  assert.equal(noDoc.status, 400); assert.equal(noDoc.json.code, 'doc_ref_required');
  const noBar = await post('partner-status', { id: p.id, status: 'signed', agreement_doc_ref: 'Drive/agreement.pdf' });
  assert.equal(noBar.status, 400); assert.equal(noBar.json.code, 'bar_number_required');
  await post('partner-update', { id: p.id, bar_number: '24000001' });
  const s = await sign(p.id);
  assert.equal(s.agreement_status, 'signed'); assert.ok(s.agreement_signed_at); assert.equal(s.agreement_doc_ref, 'Drive / Agreements / example-2026.pdf');
  await post('partner-status', { id: p.id, status: 'paused' });
  const d = await admin('partner', { params: { id: String(p.id) } });
  assert.deepEqual(d.json.activity.filter((x) => x.type === 'status_change').map((x) => x.text).reverse(),
    ['prospect → in_talks · Second meeting set', 'in_talks → signed', 'signed → paused']);
  assert.ok(d.json.partner.agreement_signed_at, 'signing date kept as history after pausing');
  assert.deepEqual((await audits('partner_status')).map((x) => `${x.detail.from}>${x.detail.to}`), ['prospect>in_talks', 'in_talks>signed', 'signed>paused']);
  // a body shop needs no bar number
  const shop = await makePartner({ kind: 'body_shop', name: 'Example Collision', bar_number: '' });
  assert.equal((await sign(shop.id)).agreement_status, 'signed');
});

test('P6. filters: kind, status, county and text search (via X-Search header like the dashboard)', async () => {
  const a = await makePartner({ name: 'Alpha Law', counties: ['Harris'] });
  await makePartner({ name: 'Bravo Clinic', kind: 'medical', bar_number: '', counties: ['Dallas'], notes: 'chiropractic' });
  await makePartner({ name: 'Charlie Towing', kind: 'towing', bar_number: '', counties: ['harris', 'Montgomery'], contact_email: 'dispatch@charlie.example' });
  await sign(a.id);
  const names = async (params, headers) => (await admin('partners', { params, headers })).json.partners.map((p) => p.name).sort();
  assert.deepEqual(await names({}), ['Alpha Law', 'Bravo Clinic', 'Charlie Towing']);
  assert.deepEqual(await names({ kind: 'medical' }), ['Bravo Clinic']);
  assert.deepEqual(await names({ status: 'signed' }), ['Alpha Law']);
  assert.deepEqual(await names({ status: 'prospect' }), ['Bravo Clinic', 'Charlie Towing']);
  assert.deepEqual(await names({ county: 'HARRIS' }), ['Alpha Law', 'Charlie Towing'], 'county match ignores case');
  assert.deepEqual(await names({ search: 'chiro' }), ['Bravo Clinic']);
  assert.deepEqual(await names({}, { 'X-Search': encodeURIComponent('dispatch@') }), ['Charlie Towing']);
  assert.deepEqual(await names({ kind: 'towing', county: 'Dallas' }), []);
  assert.equal((await admin('partners', { params: { kind: 'bank' } })).status, 400);
  assert.equal((await admin('partners', { params: { status: 'nope' } })).status, 400);
  const first = (await admin('partners')).json.partners[0];
  assert.equal(first.name, 'Alpha Law', 'signed partners listed first');
});

test('P7. referral blocked while REFERRALS_ENABLED is off (the default), even when everything else is in order', async () => {
  const p = await makePartner(); await sign(p.id);
  const lead = await makeLead({ share: true });
  const r = await post('referral-create', { lead_id: lead, partner_id: p.id });
  assert.equal(r.status, 403); assert.equal(r.json.code, 'referrals_disabled');
  process.env.REFERRALS_ENABLED = 'yes';
  assert.equal((await post('referral-create', { lead_id: lead, partner_id: p.id })).json.code, 'referrals_disabled', 'only the exact value true turns it on');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM referrals')).rows[0].n, 0);
  assert.equal((await audits('referral_blocked'))[0].detail.code, 'referrals_disabled');
  assert.equal((await admin('partners')).json.referrals_enabled, false);
});

test('P8. referral blocked without a signed agreement (every non-signed status)', async () => {
  process.env.REFERRALS_ENABLED = 'true';
  const p = await makePartner();
  const lead = await makeLead({ share: true });
  for (const st of ['prospect', 'in_talks', 'agreement_sent', 'paused', 'ended']) {
    if (st !== 'prospect') await post('partner-status', { id: p.id, status: st, agreement_doc_ref: 'Drive/x.pdf' });
    const r = await post('referral-create', { lead_id: lead, partner_id: p.id });
    assert.equal(r.status, 409, st); assert.equal(r.json.code, 'partner_not_signed', st);
  }
  assert.equal((await db.query('SELECT count(*)::int AS n FROM referrals')).rows[0].n, 0);
});

test('P9. referral blocked without consent: no contact consent, or no share consent (missing = not allowed)', async () => {
  process.env.REFERRALS_ENABLED = 'true';
  const p = await makePartner(); await sign(p.id);
  const noContact = await makeLead({ contact: false });
  const r1 = await post('referral-create', { lead_id: noContact, partner_id: p.id });
  assert.equal(r1.status, 409); assert.equal(r1.json.code, 'no_contact_consent');
  const contactOnly = await makeLead({ contact: true, share: false });
  const r2 = await post('referral-create', { lead_id: contactOnly, partner_id: p.id });
  assert.equal(r2.status, 409); assert.equal(r2.json.code, 'no_share_consent');
  // share consent cannot be recorded without contact consent, and needs a real description
  assert.equal((await post('share-consent', { lead_id: noContact, consent: true, text: 'Verbal on call today, OK to share with firm' })).json.code, 'no_contact_consent');
  assert.equal((await post('share-consent', { lead_id: contactOnly, consent: true, text: 'ok' })).json.code, 'consent_text_required');
  assert.equal((await post('share-consent', { lead_id: contactOnly, consent: 'true', text: 'Verbal on call today, OK to share with firm' })).json.partner_share_consent, false, 'only boolean true records consent');
  assert.equal((await post('referral-create', { lead_id: contactOnly, partner_id: p.id })).json.code, 'no_share_consent');
  // duplicates point at the original lead
  const orig = await makeLead({ share: true });
  const dup = await makeLead({ share: true, dupOf: orig });
  assert.equal((await post('referral-create', { lead_id: dup, partner_id: p.id })).json.code, 'duplicate_lead');
  assert.equal((await post('referral-create', { lead_id: 'CH-NOPE', partner_id: p.id })).status, 404);
  assert.equal((await post('referral-create', { lead_id: orig, partner_id: 424242 })).status, 404);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM referrals')).rows[0].n, 0);
  assert.deepEqual((await audits('referral_blocked')).map((x) => x.detail.code).slice(0, 2), ['no_contact_consent', 'no_share_consent']);
});

test('P10. allowed when all gates pass; nothing is sent anywhere; sent re-checks the gates; audit + timeline written', async () => {
  process.env.REFERRALS_ENABLED = 'true';
  const p = await makePartner(); await sign(p.id);
  const lead = await makeLead({ contact: true, share: false });
  const c = await post('share-consent', { lead_id: lead, consent: true, text: 'Verbal on recorded call 12/4 3:10pm: OK to share name, phone and crash details with Example Injury Law' });
  assert.equal(c.status, 200);
  const r = await post('referral-create', { lead_id: lead, partner_id: p.id, notes: 'Spanish speaker, prefers evenings' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.referral.status, 'proposed'); assert.equal(r.json.referral.sent_at, null);
  const row = await db.one('SELECT * FROM referrals WHERE id = $1', [r.json.referral.id]);
  assert.equal(row.consent_verified, true); assert.equal(row.actor, 'Josiah'); assert.match(row.consent_snapshot, /Example Injury Law/);

  assert.equal((await post('referral-create', { lead_id: lead, partner_id: p.id })).json.code, 'referral_exists', 'no second open referral to the same partner');

  // Consent revoked → cannot mark sent.
  await post('share-consent', { lead_id: lead, consent: false, text: 'Called back, changed their mind' });
  const blockedSend = await post('referral-status', { id: row.id, status: 'sent' });
  assert.equal(blockedSend.status, 409); assert.equal(blockedSend.json.code, 'no_share_consent');
  await post('share-consent', { lead_id: lead, consent: true, text: 'Confirmed again on call 12/5: OK to share with Example Injury Law' });
  // Flag switched off → cannot mark sent.
  process.env.REFERRALS_ENABLED = 'false';
  assert.equal((await post('referral-status', { id: row.id, status: 'sent' })).json.code, 'referrals_disabled');
  process.env.REFERRALS_ENABLED = 'true';
  const sent = await post('referral-status', { id: row.id, status: 'sent', notes: 'Called Pat with details' });
  assert.equal(sent.status, 200);
  const after = await db.one('SELECT status, sent_at, notes FROM referrals WHERE id = $1', [row.id]);
  assert.equal(after.status, 'sent'); assert.ok(after.sent_at); assert.match(after.notes, /sent: Called Pat with details/);
  assert.equal((await post('referral-status', { id: row.id, status: 'won' })).status, 400);
  assert.equal((await post('referral-status', { id: 99999, status: 'closed' })).status, 404);
  // Declined/closed are always allowed, even with the flag off (clean-up).
  process.env.REFERRALS_ENABLED = 'false';
  assert.equal((await post('referral-status', { id: row.id, status: 'declined' })).status, 200);

  assert.equal(fakeTw.sent.length + fakeTw.calls.length, 0, 'no texts or calls');
  assert.equal(fakeMail.sent.length, 0, 'no email');
  assert.equal(h.crmFake.calls.length, 0, 'no CRM push');

  assert.equal((await audits('referral_created'))[0].lead_id, lead);
  assert.deepEqual((await audits('referral_status')).map((x) => x.detail.to), ['sent', 'declined']);
  assert.deepEqual((await audits('share_consent_recorded')).length, 2);
  assert.equal((await audits('share_consent_revoked')).length, 1);
  const ev = (await db.query(`SELECT type FROM events WHERE lead_id = $1 ORDER BY id`, [lead])).rows.map((e) => e.type);
  assert.deepEqual(ev, ['share_consent_recorded', 'partner_referral', 'share_consent_revoked', 'share_consent_recorded', 'partner_referral', 'partner_referral']);
  const acts = (await admin('partner', { params: { id: String(p.id) } })).json.activity.filter((x) => x.type === 'referral');
  assert.equal(acts.length, 3);
});

test('P11. monthly cap is a count limit, enforced on create', async () => {
  process.env.REFERRALS_ENABLED = 'true';
  const p = await makePartner({ monthly_cap: 1 }); await sign(p.id);
  const a = await makeLead({ share: true }), b = await makeLead({ share: true });
  assert.equal((await post('referral-create', { lead_id: a, partner_id: p.id, status: 'sent' })).status, 200);
  const r = await post('referral-create', { lead_id: b, partner_id: p.id });
  assert.equal(r.status, 409); assert.equal(r.json.code, 'monthly_cap_reached');
});

test('P12. referral lists: per lead and per partner, audited on view, no extra lead PII', async () => {
  process.env.REFERRALS_ENABLED = 'true';
  const p = await makePartner(); await sign(p.id);
  const lead = await makeLead({ share: true });
  await post('referral-create', { lead_id: lead, partner_id: p.id });
  await db.query('DELETE FROM audit');

  const byLead = await admin('referrals', { cookie: staffCookie, params: { lead_id: lead } });
  assert.equal(byLead.status, 200);
  assert.equal(byLead.json.referrals.length, 1);
  assert.equal(byLead.json.referrals[0].partner_name, 'Example Injury Law');
  const byPartner = await admin('referrals', { params: { partner_id: String(p.id) } });
  assert.equal(byPartner.json.referrals[0].lead_id, lead);
  const detail = await admin('partner', { params: { id: String(p.id) } });
  assert.equal(detail.json.referrals.length, 1);
  assert.equal((await admin('referrals')).status, 400, 'a lead or partner filter is required');

  for (const body of [byLead.json, byPartner.json, detail.json.referrals]) {
    const s = JSON.stringify(body);
    for (const pii of ['Maria', 'Lopez', '8325550199', 'maria@example.com', 'Beltway', 'Verbal on call']) assert.ok(!s.includes(pii), `referral list must not include ${pii}`);
  }
  const list = JSON.stringify((await admin('partners')).json);
  for (const pii of ['Maria', '8325550199', 'maria@example.com']) assert.ok(!list.includes(pii), 'partner list has no lead data');

  const views = await audits('viewed_referrals');
  assert.equal(views.length, 3);
  assert.deepEqual(views.map((v) => v.actor), ['Staff', 'Josiah', 'Josiah']);
  assert.equal(views[0].lead_id, lead);
  assert.equal(views[1].detail.partner_id, p.id);
});

test('P13. the partners tab exists in the dashboard and shows the no-auto-send notice', async () => {
  const html = await (await fetch(base + '/admin')).text();
  assert.match(html, /data-tab="partners"/);
  assert.match(html, /data-panel="partners"/);
  assert.match(html, /never sends lead details/i);
});

test('A new opt-out blocks both recording and marking a referral sent', async () => {
  process.env.REFERRALS_ENABLED = 'true';
  const p = await makePartner();
  await sign(p.id);
  const lead = await makeLead({ share: true });
  const body = { lead_id: lead, partner_id: p.id };
  await post('referral-create', body);
  const ref = await db.one('SELECT id FROM referrals WHERE lead_id = $1', [lead]);
  await db.query('UPDATE leads SET sms_opt_out = true WHERE lead_id = $1', [lead]);
  assert.equal((await post('referral-create', body)).json.code, 'contact_opt_out');
  assert.equal((await post('referral-status', { id: ref.id, status: 'sent' })).status, 409);
});
