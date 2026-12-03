// Houston crash intelligence — AGGREGATE ONLY.
// Takes crash rows (from a public dataset the owner supplies, e.g. a TxDOT CRIS export) and returns counts by
// county, ZIP, corridor and time of day. Nothing individual leaves this module: only whitelisted fields are read,
// the output holds numbers keyed by area, and small cells are suppressed so a count can't point at one crash.
// By design this module has NO link to leads, messaging, Twilio or email, and it never triggers contact with anyone.
// (Texas barratry: crash data must never be used to reach crash victims.)

const MIN_CELL = 5; // counts below this are folded into "suppressed" instead of being shown
const BUCKETS = [
  ['overnight', 0, 5], ['morning_rush', 6, 9], ['midday', 10, 15], ['evening_rush', 16, 19], ['night', 20, 23],
];

function bucketOf(hour) {
  for (const [name, lo, hi] of BUCKETS) if (hour >= lo && hour <= hi) return name;
  return null;
}
const text = (v, max = 80) => String(v ?? '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);

// rows: [{ county, zip, corridor, hour }] — hour is 0-23, or pass `time` as an ISO string / Date.
function aggregate(rows, { minCell = MIN_CELL } = {}) {
  const tally = { county: {}, zip: {}, corridor: {}, time_of_day: {} };
  let total = 0, skipped = 0;
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || typeof r !== 'object') { skipped++; continue; }
    total++;
    const county = text(r.county).toLowerCase();
    const zip = (String(r.zip ?? '').match(/^\d{5}/) || [''])[0];
    const corridor = text(r.corridor).toUpperCase();
    let hour = Number.isInteger(r.hour) ? r.hour : null;
    if (hour === null && r.time) { const d = new Date(r.time); if (!isNaN(d)) hour = d.getHours(); }
    const b = hour !== null && hour >= 0 && hour <= 23 ? bucketOf(hour) : null;
    if (county) tally.county[county] = (tally.county[county] || 0) + 1;
    if (zip) tally.zip[zip] = (tally.zip[zip] || 0) + 1;
    if (corridor) tally.corridor[corridor] = (tally.corridor[corridor] || 0) + 1;
    if (b) tally.time_of_day[b] = (tally.time_of_day[b] || 0) + 1;
  }
  const out = { total, skipped, min_cell: minCell, suppressed: {} };
  for (const dim of Object.keys(tally)) {
    const shown = {}; let hidden = 0;
    for (const [k, n] of Object.entries(tally[dim])) { if (n >= minCell) shown[k] = n; else hidden += n; }
    out[dim] = Object.fromEntries(Object.entries(shown).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
    out.suppressed[dim] = hidden;
  }
  return out;
}

module.exports = { aggregate, bucketOf, MIN_CELL, BUCKETS };
