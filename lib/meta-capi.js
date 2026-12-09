// Meta Conversions API (server-side events). See docs/META-CAPI.md.
// Rules:
//  - Off unless META_CAPI_TOKEN and META_PIXEL_ID are both set.
//  - Only for leads that gave contact consent. No consent, no event.
//  - Never blocks or fails a lead: short timeout, never throws, logs carry no personal data.
//  - Personal data goes to Meta only as SHA-256 hashes (email, phone, first/last name), plus the
//    browser identifiers Meta needs for matching (fbp/fbc cookies, IP, user agent).
//  - custom_data is an allowlist of lead-source/landing fields. Injury, accident, medical, insurance
//    and free-text fields are never sent.
const crypto = require('crypto');
const log = require('./log');
const { baseUrl } = require('./util');

const GRAPH_API_VERSION = 'v27.0'; // latest Graph API version as of Nov 2026; the CAPI payload is unchanged across versions
const config = { timeoutMs: 3000 }; // tests shorten this

// Keys allowed in custom_data. Anything else is dropped, whatever the caller passes.
const CUSTOM_DATA_KEYS = ['lead_source', 'content_name', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'landing_page'];

function enabled() {
  return !!(process.env.META_CAPI_TOKEN && process.env.META_PIXEL_ID);
}

// Same ID the browser Pixel uses for the Lead event. Short, URL-safe; anything else is refused.
function eventIdFrom(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  return /^[A-Za-z0-9_.:-]{8,64}$/.test(s) ? s : '';
}

const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

function normEmail(v) { return String(v || '').trim().toLowerCase(); }
function normPhone(v) {
  const d = String(v || '').replace(/\D/g, '');
  return d.length === 10 ? '1' + d : d; // US numbers get country code 1
}
function normName(v) { return String(v || '').trim().toLowerCase().replace(/[^\p{L}]/gu, ''); }

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function fbcValue(cookies, fbclid, now = Date.now()) {
  if (/^fb\.\d\.\d+\.\S+$/.test(cookies._fbc || '')) return cookies._fbc.slice(0, 500);
  const id = String(fbclid || '').trim();
  return id ? `fb.1.${now}.${id}`.slice(0, 500) : '';
}

function pathOnly(p) {
  const s = String(p || '');
  return s.split(/[?#]/)[0].slice(0, 200);
}

// Builds the event. `data` is the parsed lead (lib/leads.parseForm + consent proof from api/lead.js).
function buildLeadEvent({ data, req, ip, eventId, now = Date.now() }) {
  const cookies = parseCookies(req && req.headers && req.headers.cookie);
  const user = {};
  const em = normEmail(data.email); if (em) user.em = [sha256(em)];
  const ph = normPhone(data.phone); if (ph) user.ph = [sha256(ph)];
  const fn = normName(data.first_name); if (fn) user.fn = [sha256(fn)];
  const ln = normName(data.last_name); if (ln) user.ln = [sha256(ln)];
  if (/^fb\.\d\.\d+\.\S+$/.test(cookies._fbp || '')) user.fbp = cookies._fbp.slice(0, 200);
  const fbc = fbcValue(cookies, data.fbclid, now); if (fbc) user.fbc = fbc;
  if (ip && ip !== 'unknown') user.client_ip_address = String(ip).slice(0, 64);
  const ua = req && req.headers && req.headers['user-agent']; if (ua) user.client_user_agent = String(ua).slice(0, 500);

  const source = {
    lead_source: data.source, content_name: data.source,
    utm_source: data.utm_source, utm_medium: data.utm_medium, utm_campaign: data.utm_campaign,
    utm_content: data.utm_content, utm_term: data.utm_term, landing_page: pathOnly(data.landing_page),
  };
  const custom = {};
  for (const k of CUSTOM_DATA_KEYS) if (source[k]) custom[k] = String(source[k]).slice(0, 150);

  const pageUrl = /^https?:\/\//.test(data.consent_page_url || '') ? data.consent_page_url : baseUrl() + (pathOnly(data.landing_page) || '/');
  return {
    event_name: 'Lead',
    event_time: Math.floor(now / 1000),
    event_id: eventId,
    action_source: 'website',
    event_source_url: pathOnly(pageUrl) || baseUrl(), // no query string: it can carry click IDs or form values
    user_data: user,
    custom_data: custom,
  };
}

function skipReason(data) {
  if (!enabled()) return 'not_configured';
  if (!data || !data.contact_consent) return 'no_consent';
  if (/^partner/i.test(data.source || '')) return 'partner_signup';
  return '';
}

// Sends the Lead event. Resolves to { attempted, sent, status?, reason?, event_id }. Never throws.
async function sendLead({ data, req, ip, eventId, leadId = null, fetchImpl } = {}) {
  const reason = skipReason(data);
  if (reason) return { sent: false, reason, event_id: eventId };
  const event = buildLeadEvent({ data, req, ip, eventId });
  const body = { data: [event], access_token: process.env.META_CAPI_TOKEN };
  if (process.env.META_TEST_EVENT_CODE) body.test_event_code = process.env.META_TEST_EVENT_CODE;
  const url = `https://graph.facebook.com/${GRAPH_API_VERSION}/${encodeURIComponent(process.env.META_PIXEL_ID)}/events`;
  const doFetch = fetchImpl || global.__crashhelpMetaFetch || fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), config.timeoutMs);
  let out;
  try {
    const res = await doFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
    out = res.ok ? { attempted: true, sent: true, status: res.status, event_id: eventId } : { attempted: true, sent: false, reason: 'http_error', status: res.status, event_id: eventId };
  } catch (e) {
    out = { attempted: true, sent: false, reason: ctrl.signal.aborted ? 'timeout' : 'network_error', event_id: eventId };
  } finally {
    clearTimeout(timer);
  }
  log.info(out.sent ? 'meta capi Lead sent' : 'meta capi Lead failed', { lead_id: leadId, kind: out.reason || 'ok', status: out.status });
  return out;
}

module.exports = { GRAPH_API_VERSION, CUSTOM_DATA_KEYS, config, enabled, eventIdFrom, buildLeadEvent, sendLead, sha256, normPhone, normEmail, normName, fbcValue };
