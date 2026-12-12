// Partner CRM: attorneys, clinics, body shops and towing companies, their activity history, and referral records.
//
// What this module never does:
// - It never sends lead data anywhere. A referral marked 'sent' only records that a staff member shared the lead
//   manually (phone call, in person, the firm's own intake). No email, SMS, webhook or CRM push happens from here.
//   Any future automated delivery channel needs counsel's written approval first (docs/PARTNERS.md, "Delivery").
// - It has no price-per-lead, per-case, fee or revenue-share fields, on purpose. Texas forbids paying or being paid
//   for attorney referrals outside the rules (Tex. Disciplinary Rules 7.03 and 5.04, Tex. Occ. Code ch. 952 lawyer
//   referral services, Penal Code §38.12 barratry). Do not add money fields here; see LEGAL_REVIEW.md items 11 and 14.
//
// Referral gates (all must pass, checked on create and again when marking 'sent'):
//   1. REFERRALS_ENABLED=true in the environment (default off)
//   2. the partner's agreement_status is 'signed'
//   3. the lead has contact_consent AND partner_share_consent (missing = not allowed)
const db = require('./db');
const store = require('./store');
const { clean, normalizePhone, normalizeEmail } = require('./util');

const KINDS = ['law_firm', 'medical', 'body_shop', 'towing', 'other'];
const STATUSES = ['prospect', 'in_talks', 'agreement_sent', 'signed', 'paused', 'ended'];
const ACTIVITY_TYPES = ['note', 'call', 'email', 'meeting', 'status_change', 'referral'];
const MANUAL_ACTIVITY = ['note', 'call', 'email', 'meeting']; // the others are written by the system
const REFERRAL_STATUSES = ['proposed', 'sent', 'accepted', 'declined', 'retained', 'closed'];
const OPEN_REFERRAL = ['proposed', 'sent', 'accepted', 'retained'];

class GateError extends Error {
  constructor(httpStatus, code, message) { super(message); this.httpStatus = httpStatus; this.code = code; }
}
const fail = (s, code, msg) => { throw new GateError(s, code, msg); };

const referralsEnabled = () => String(process.env.REFERRALS_ENABLED || '').trim().toLowerCase() === 'true';

function list(v, maxItems = 40, maxLen = 60) {
  const raw = Array.isArray(v) ? v : String(v ?? '').split(/[,;\n]/);
  const out = [];
  for (const x of raw) {
    const s = clean(x, maxLen);
    if (s && !out.some((o) => o.toLowerCase() === s.toLowerCase())) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

// Validates partner fields from a request body. partial=true ignores absent keys (update).
function parsePartner(body, partial) {
  const b = body || {};
  const has = (k) => !partial || k in b;
  const p = {};
  if (has('name')) { p.name = clean(b.name, 160); if (!p.name) fail(400, 'name_required', 'Partner name is required.'); }
  if (has('kind')) { p.kind = KINDS.includes(b.kind) ? b.kind : (partial ? fail(400, 'bad_kind', 'Unknown partner type.') : 'other'); }
  if (has('contact_name')) p.contact_name = clean(b.contact_name, 120) || null;
  if (has('contact_email')) {
    const raw = clean(b.contact_email, 200);
    p.contact_email = raw ? normalizeEmail(raw) || fail(400, 'bad_email', 'That email address does not look right.') : null;
  }
  if (has('contact_phone')) {
    const raw = clean(b.contact_phone, 40);
    p.contact_phone = raw ? normalizePhone(raw) || fail(400, 'bad_phone', 'That phone number does not look right.') : null;
  }
  if (has('website')) {
    let w = clean(b.website, 300);
    if (w && !/^https?:\/\//i.test(w)) w = 'https://' + w;
    if (w) { try { const u = new URL(w); if (!/^https?:$/.test(u.protocol)) throw new Error(); } catch { fail(400, 'bad_website', 'That website does not look right.'); } }
    p.website = w || null;
  }
  if (has('bar_number')) p.bar_number = clean(b.bar_number, 40) || null;
  if (has('counties')) p.counties = list(b.counties);
  if (has('case_types')) p.case_types = list(b.case_types);
  if (has('languages')) p.languages = list(b.languages, 12, 40);
  if (has('agreement_doc_ref')) p.agreement_doc_ref = clean(b.agreement_doc_ref, 300) || null;
  if (has('monthly_cap')) {
    if (b.monthly_cap === '' || b.monthly_cap === null || b.monthly_cap === undefined) p.monthly_cap = null;
    else {
      const n = Number(b.monthly_cap);
      if (!Number.isInteger(n) || n < 0 || n > 10000) fail(400, 'bad_cap', 'Monthly cap must be a whole number of referrals (or blank).');
      p.monthly_cap = n;
    }
  }
  if (has('notes')) p.notes = clean(b.notes, 4000) || null;
  return p;
}

const PARTNER_COLS = `p.id, p.kind, p.name, p.contact_name, p.contact_email, p.contact_phone, p.website, p.bar_number, p.counties, p.case_types,
  p.languages, p.agreement_status, p.agreement_signed_at, p.agreement_doc_ref, p.monthly_cap, p.notes, p.created_at, p.updated_at`;
const MONTH_START = `(date_trunc('month', now() AT TIME ZONE 'America/Chicago') AT TIME ZONE 'America/Chicago')`;

async function listPartners(q = {}) {
  const params = [];
  const where = ['true'];
  if (q.kind) { if (!KINDS.includes(q.kind)) fail(400, 'bad_kind', 'Unknown partner type.'); params.push(q.kind); where.push(`p.kind = $${params.length}`); }
  if (q.status) { if (!STATUSES.includes(q.status)) fail(400, 'bad_status', 'Unknown agreement status.'); params.push(q.status); where.push(`p.agreement_status = $${params.length}`); }
  if (q.county) { params.push(clean(q.county, 60).toLowerCase()); where.push(`EXISTS (SELECT 1 FROM unnest(p.counties) c WHERE lower(c) = $${params.length})`); }
  if (q.search) {
    params.push(`%${clean(q.search, 100).toLowerCase()}%`);
    const n = params.length;
    where.push(`(lower(p.name) LIKE $${n} OR lower(coalesce(p.contact_name,'')) LIKE $${n} OR lower(coalesce(p.contact_email,'')) LIKE $${n}
      OR lower(coalesce(p.website,'')) LIKE $${n} OR lower(coalesce(p.bar_number,'')) LIKE $${n} OR lower(coalesce(p.notes,'')) LIKE $${n}
      OR lower(array_to_string(p.case_types, ' ')) LIKE $${n} OR lower(array_to_string(p.counties, ' ')) LIKE $${n})`);
  }
  const r = await db.query(
    `SELECT ${PARTNER_COLS},
       (SELECT count(*)::int FROM referrals r WHERE r.partner_id = p.id AND r.status = ANY($${params.length + 1})) AS open_referrals,
       (SELECT count(*)::int FROM referrals r WHERE r.partner_id = p.id AND r.status <> 'declined' AND r.created_at >= ${MONTH_START}) AS referrals_this_month,
       (SELECT max(a.at) FROM partner_activity a WHERE a.partner_id = p.id) AS last_activity_at
     FROM partners p WHERE ${where.join(' AND ')}
     ORDER BY CASE p.agreement_status WHEN 'signed' THEN 0 WHEN 'agreement_sent' THEN 1 WHEN 'in_talks' THEN 2 WHEN 'prospect' THEN 3 WHEN 'paused' THEN 4 ELSE 5 END, lower(p.name)
     LIMIT 500`, [...params, OPEN_REFERRAL]);
  return r.rows;
}

async function getPartnerRow(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return null;
  return db.one(`SELECT ${PARTNER_COLS} FROM partners p WHERE p.id = $1`, [n]);
}

async function partnerDetail(id, actor) {
  const partner = await getPartnerRow(id);
  if (!partner) fail(404, 'partner_not_found', 'Partner not found.');
  const activity = (await db.query('SELECT id, at, actor, type, text FROM partner_activity WHERE partner_id = $1 ORDER BY at DESC, id DESC LIMIT 300', [partner.id])).rows;
  const referrals = await listReferrals({ partner_id: partner.id }, actor);
  return { partner, activity, referrals };
}

async function addActivityRow(partnerId, type, text, actor) {
  await db.query('INSERT INTO partner_activity (partner_id, actor, type, text) VALUES ($1,$2,$3,$4)', [partnerId, actor, type, text || null]);
}

async function createPartner(body, actor) {
  const p = parsePartner(body, false);
  // New partners always start as a prospect; signing goes through setStatus so its checks and log entry apply.
  const r = await db.one(
    `INSERT INTO partners (kind, name, contact_name, contact_email, contact_phone, website, bar_number, counties, case_types, languages, agreement_doc_ref, monthly_cap, notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [p.kind, p.name, p.contact_name ?? null, p.contact_email ?? null, p.contact_phone ?? null, p.website ?? null, p.bar_number ?? null,
      p.counties || [], p.case_types || [], p.languages || [], p.agreement_doc_ref ?? null, p.monthly_cap ?? null, p.notes ?? null]);
  await addActivityRow(r.id, 'note', 'Partner record created', actor);
  await store.audit(actor, 'partner_created', null, { partner_id: r.id, kind: p.kind });
  return getPartnerRow(r.id);
}

async function updatePartner(id, body, actor) {
  const cur = await getPartnerRow(id);
  if (!cur) fail(404, 'partner_not_found', 'Partner not found.');
  if (body && 'agreement_status' in body && body.agreement_status !== cur.agreement_status) {
    fail(400, 'use_status_action', 'Change the agreement status with the status control so it is logged.');
  }
  const p = parsePartner(body, true);
  const keys = Object.keys(p);
  if (!keys.length) return cur;
  const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
  await db.query(`UPDATE partners SET ${sets}, updated_at = now() WHERE id = $1`, [cur.id, ...keys.map((k) => p[k])]);
  await store.audit(actor, 'partner_updated', null, { partner_id: cur.id, fields: keys });
  return getPartnerRow(cur.id);
}

async function addActivity(id, type, text, actor) {
  const cur = await getPartnerRow(id);
  if (!cur) fail(404, 'partner_not_found', 'Partner not found.');
  if (!MANUAL_ACTIVITY.includes(type)) fail(400, 'bad_activity_type', 'Pick note, call, email or meeting.');
  const t = clean(text, 2000);
  if (!t) fail(400, 'empty_activity', 'Write what happened.');
  await addActivityRow(cur.id, type, t, actor);
  await store.audit(actor, 'partner_activity', null, { partner_id: cur.id, type });
  return { ok: true };
}

async function setStatus(id, body, actor) {
  const cur = await getPartnerRow(id);
  if (!cur) fail(404, 'partner_not_found', 'Partner not found.');
  const status = body?.status;
  if (!STATUSES.includes(status)) fail(400, 'bad_status', 'Unknown agreement status.');
  const docRef = clean(body.agreement_doc_ref, 300) || cur.agreement_doc_ref;
  let signedAt = null;
  if (status === 'signed') {
    // A signed agreement must be on file and findable; a law firm must be identified by its State Bar number.
    if (!docRef) fail(400, 'doc_ref_required', 'Say where the signed agreement is filed before marking it signed.');
    if (cur.kind === 'law_firm' && !cur.bar_number) fail(400, 'bar_number_required', 'Add the State Bar of Texas number before marking a law firm signed.');
    signedAt = body.agreement_signed_at ? new Date(body.agreement_signed_at) : new Date();
    if (isNaN(signedAt) || signedAt > new Date(Date.now() + 864e5)) fail(400, 'bad_signed_at', 'Bad signing date.');
  }
  await db.query(
    `UPDATE partners SET agreement_status = $2, agreement_doc_ref = $3,
       agreement_signed_at = CASE WHEN $2::text = 'signed' THEN $4::timestamptz ELSE agreement_signed_at END, updated_at = now()
     WHERE id = $1`, [cur.id, status, docRef || null, signedAt]);
  const note = clean(body.note, 500);
  await addActivityRow(cur.id, 'status_change', `${cur.agreement_status} → ${status}${note ? ' · ' + note : ''}`, actor);
  await store.audit(actor, 'partner_status', null, { partner_id: cur.id, from: cur.agreement_status, to: status });
  return getPartnerRow(cur.id);
}

// ---------- Referrals ----------

// Lead fields are deliberately minimal in referral lists: no name, phone, email or crash description.
// Staff open the lead itself (audited separately as viewed_lead) for anything more.
async function listReferrals({ lead_id, partner_id }, actor) {
  let where, param;
  if (lead_id) { where = 'r.lead_id = $1'; param = clean(lead_id, 40); }
  else if (partner_id) { where = 'r.partner_id = $1'; param = Number(partner_id) || 0; }
  else fail(400, 'filter_required', 'Pick a lead or a partner.');
  const r = await db.query(
    `SELECT r.id, r.lead_id, r.partner_id, r.status, r.consent_verified, r.created_at, r.updated_at, r.sent_at, r.actor, r.notes,
       p.name AS partner_name, p.kind AS partner_kind, p.agreement_status AS partner_agreement_status,
       l.lead_status, l.crash_county
     FROM referrals r JOIN partners p ON p.id = r.partner_id LEFT JOIN leads l ON l.lead_id = r.lead_id
     WHERE ${where} ORDER BY r.created_at DESC, r.id DESC LIMIT 300`, [param]);
  await store.audit(actor, 'viewed_referrals', lead_id ? param : null, lead_id ? { count: r.rows.length } : { partner_id: param, count: r.rows.length });
  return r.rows;
}

function consentSnapshot(lead) {
  return `contact_consent=yes at ${lead.consent_at ? new Date(lead.consent_at).toISOString() : 'unknown'}; `
    + `partner_share_consent=yes at ${lead.partner_share_consent_at ? new Date(lead.partner_share_consent_at).toISOString() : 'unknown'} `
    + `recorded by ${lead.partner_share_consent_by || 'unknown'}: ${lead.partner_share_consent_text || ''}`.slice(0, 1000);
}

// Throws a GateError (4xx) unless every referral gate passes. Returns { lead, partner }.
async function checkGates(leadId, partnerId) {
  if (!referralsEnabled()) fail(403, 'referrals_disabled', 'Referrals are switched off (REFERRALS_ENABLED is not true). Nothing was recorded.');
  const lead = await db.one('SELECT lead_id, duplicate_of, sms_opt_out, contact_consent, consent_at, partner_share_consent, partner_share_consent_at, partner_share_consent_text, partner_share_consent_by FROM leads WHERE lead_id = $1', [clean(leadId, 40)]);
  if (!lead) fail(404, 'lead_not_found', 'Lead not found.');
  const partner = await getPartnerRow(partnerId);
  if (!partner) fail(404, 'partner_not_found', 'Partner not found.');
  if (lead.duplicate_of) fail(409, 'duplicate_lead', `This is a repeat submission. Refer the original lead ${lead.duplicate_of} instead.`);
  if (partner.agreement_status !== 'signed') fail(409, 'partner_not_signed', `${partner.name} has no signed agreement (status: ${partner.agreement_status}). Referrals go only to partners with a signed agreement.`);
  if (lead.sms_opt_out) fail(409, 'contact_opt_out', 'Contact opt-out on file. Referral blocked.');
  if (!lead.contact_consent) fail(409, 'no_contact_consent', 'This lead has not given contact consent.');
  if (lead.partner_share_consent !== true) fail(409, 'no_share_consent', 'This lead has not agreed to have their details shared with a partner. Record their share consent first.');
  return { lead, partner };
}

async function blocked(actor, leadId, partnerId, e) {
  if (e instanceof GateError) await store.audit(actor, 'referral_blocked', clean(leadId, 40) || null, { partner_id: Number(partnerId) || null, code: e.code });
  throw e;
}

async function createReferral(body, actor) {
  const b = body || {};
  const status = b.status === undefined || b.status === '' ? 'proposed' : b.status;
  try {
    if (!['proposed', 'sent'].includes(status)) fail(400, 'bad_status', 'A new referral starts as proposed or sent.');
    const { lead, partner } = await checkGates(b.lead_id, b.partner_id);
    const open = await db.one('SELECT id FROM referrals WHERE lead_id = $1 AND partner_id = $2 AND status = ANY($3) LIMIT 1', [lead.lead_id, partner.id, OPEN_REFERRAL]);
    if (open) fail(409, 'referral_exists', `There is already an open referral (#${open.id}) for this lead and partner.`);
    if (partner.monthly_cap !== null && partner.monthly_cap !== undefined) {
      const c = await db.one(`SELECT count(*)::int AS n FROM referrals WHERE partner_id = $1 AND status <> 'declined' AND created_at >= ${MONTH_START}`, [partner.id]);
      if (c.n >= partner.monthly_cap) fail(409, 'monthly_cap_reached', `${partner.name} has reached its monthly cap of ${partner.monthly_cap} referrals.`);
    }
    const notes = clean(b.notes, 1000) || null;
    const r = await db.one(
      `INSERT INTO referrals (lead_id, partner_id, status, consent_verified, consent_snapshot, actor, notes, sent_at)
       VALUES ($1,$2,$3,true,$4,$5,$6, CASE WHEN $3::text = 'sent' THEN now() END) RETURNING id, status, sent_at, created_at`,
      [lead.lead_id, partner.id, status, consentSnapshot(lead), actor, notes]);
    await addActivityRow(partner.id, 'referral', `Referral #${r.id} · lead ${lead.lead_id} · ${status}${status === 'sent' ? ' (shared manually by staff)' : ''}`, actor);
    await store.event(lead.lead_id, 'partner_referral', { referral_id: r.id, partner_id: partner.id, partner: partner.name, status }, actor);
    await store.audit(actor, 'referral_created', lead.lead_id, { referral_id: r.id, partner_id: partner.id, status });
    return { id: r.id, status: r.status, sent_at: r.sent_at, created_at: r.created_at, lead_id: lead.lead_id, partner_id: partner.id };
  } catch (e) { return blocked(actor, b.lead_id, b.partner_id, e); }
}

async function setReferralStatus(body, actor) {
  const b = body || {};
  const ref = await db.one('SELECT * FROM referrals WHERE id = $1', [Number(b.id) || 0]);
  if (!ref) fail(404, 'referral_not_found', 'Referral not found.');
  try {
    if (!REFERRAL_STATUSES.includes(b.status)) fail(400, 'bad_status', 'Unknown referral status.');
    // Marking 'sent' records a manual share, so every gate is checked again at that moment.
    if (b.status === 'sent') await checkGates(ref.lead_id, ref.partner_id);
    const note = clean(b.notes, 1000);
    await db.query(
      `UPDATE referrals SET status = $2, updated_at = now(),
         sent_at = CASE WHEN $2::text = 'sent' THEN COALESCE(sent_at, now()) ELSE sent_at END,
         notes = CASE WHEN $3::text = '' THEN notes ELSE trim(coalesce(notes || E'\\n', '') || $3::text) END
       WHERE id = $1`, [ref.id, b.status, note ? `${b.status}: ${note}` : '']);
    await addActivityRow(ref.partner_id, 'referral', `Referral #${ref.id} · lead ${ref.lead_id} · ${ref.status} → ${b.status}${note ? ' · ' + note : ''}`, actor);
    await store.event(ref.lead_id, 'partner_referral', { referral_id: ref.id, partner_id: ref.partner_id, from: ref.status, status: b.status }, actor);
    await store.audit(actor, 'referral_status', ref.lead_id, { referral_id: ref.id, from: ref.status, to: b.status });
    return { ok: true };
  } catch (e) { return blocked(actor, ref.lead_id, ref.partner_id, e); }
}

// Records (or revokes) a lead's consent to share their details with a partner. The text must say what the person
// agreed to, how and when (e.g. "Verbal on call 12/4 3:10pm: OK to share name, phone and crash details with <firm>").
async function setShareConsent(body, actor) {
  const b = body || {};
  const lead = await db.one('SELECT lead_id, contact_consent, partner_share_consent FROM leads WHERE lead_id = $1', [clean(b.lead_id, 40)]);
  if (!lead) fail(404, 'lead_not_found', 'Lead not found.');
  const text = clean(b.text, 600);
  const consent = b.consent === true;
  if (consent) {
    if (lead.sms_opt_out) fail(409, 'contact_opt_out', 'Contact opt-out on file. Referral blocked.');
  if (!lead.contact_consent) fail(409, 'no_contact_consent', 'This lead has not given contact consent, so share consent cannot be recorded.');
    if (text.length < 15) fail(400, 'consent_text_required', 'Write what the person agreed to, how and when (at least a sentence).');
  }
  await db.query(
    `UPDATE leads SET partner_share_consent = $2, partner_share_consent_at = now(), partner_share_consent_text = $3,
       partner_share_consent_by = $4, updated_at = now() WHERE lead_id = $1`,
    [lead.lead_id, consent, consent ? text : (text ? `Revoked: ${text}` : 'Revoked'), actor]);
  await store.event(lead.lead_id, consent ? 'share_consent_recorded' : 'share_consent_revoked', { text: consent ? text : text || null }, actor);
  await store.audit(actor, consent ? 'share_consent_recorded' : 'share_consent_revoked', lead.lead_id, {});
  return { ok: true, partner_share_consent: consent };
}

module.exports = {
  KINDS, STATUSES, ACTIVITY_TYPES, REFERRAL_STATUSES, GateError, referralsEnabled,
  listPartners, partnerDetail, createPartner, updatePartner, addActivity, setStatus,
  listReferrals, checkGates, createReferral, setReferralStatus, setShareConsent,
};
