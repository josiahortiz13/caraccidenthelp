// Tells the owner's Telegram command center about a new lead right away (the bot's POST /alerts/ingest).
// Optional: with BOT_ALERT_URL and BOT_ALERT_SECRET unset this does nothing. Never throws, never blocks the lead:
// the lead is already saved before this runs. The lead_id is the dedupe key, so a retry never texts twice.
const log = require('./log');

function payload(data, result) {
  return {
    kind: /generator/i.test(data.source || '') ? 'generator' : 'lead',
    id: result.lead_id,
    name: [data.first_name, data.last_name].filter(Boolean).join(' '),
    phone: data.phone, email: data.email, city: data.crash_city,
    summary: [data.injury_status && `Injured: ${data.injury_status}`, data.description].filter(Boolean).join(' · ').slice(0, 400),
    source: [data.utm_source, data.utm_campaign].filter(Boolean).join(' / ') || data.source,
  };
}

async function notifyBot(data, result, { fetchImpl = fetch, env = process.env } = {}) {
  const url = env.BOT_ALERT_URL, secret = env.BOT_ALERT_SECRET;
  if (!url || !secret || !result || !result.lead_id || result.duplicate) return { sent: false };
  if (/^partner/i.test(data.source || '')) return { sent: false };
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 4000);
    const r = await fetchImpl(url, { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify(payload(data, result)), signal: ctl.signal });
    clearTimeout(t);
    return { sent: r.ok };
  } catch (e) { log.error('bot alert failed', e, { lead_id: result.lead_id }); return { sent: false }; }
}

module.exports = { notifyBot, payload };
