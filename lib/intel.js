// Crash intelligence — AGGREGATE ONLY, built from the Crash Radar's stored TranStar rows.
// Returns counts by corridor and time of day (Houston local time). Nothing individual leaves this module:
// the SQL selects only a corridor label and an hour bucket and groups them, so incident ids, titles, cross
// streets, feed text and exact times are never read. Cells under MIN_CELL are folded into "suppressed" so a
// count cannot point at one crash.
// County and ZIP are NOT reported: the TranStar feed has road + cross-street text only (no county, ZIP or
// coordinates) and we do not guess. They come back as unavailable until a real aggregate source is added.
// By design this module has no link to leads, Twilio, email or any contact path (Texas Penal Code §38.12).
const db = require('./db');
const radar = require('./radar');

const MIN_CELL = 5;
const BUCKETS = [
  ['overnight', 0, 5], ['morning_rush', 6, 9], ['midday', 10, 15], ['evening_rush', 16, 19], ['night', 20, 23],
];
const bucketOf = (h) => { for (const [n, lo, hi] of BUCKETS) if (h >= lo && h <= hi) return n; return null; };

// "SH-288 Northbound" -> "SH-288"; keeps the road, drops direction.
const corridorOf = (road) => String(road || '').replace(/\b(North|South|East|West|In|Out)bound\b/ig, '').replace(/\s+/g, ' ').trim().toUpperCase().slice(0, 40);

function suppress(tally, minCell) {
  let hidden = 0; const shown = {};
  for (const [k, n] of Object.entries(tally)) { if (n >= minCell) shown[k] = n; else hidden += n; }
  return { counts: Object.fromEntries(Object.entries(shown).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))), suppressed: hidden };
}

// rows: [{ road, hour, n }] — already grouped; pure so it can be tested without a database.
function aggregate(rows, { minCell = MIN_CELL } = {}) {
  const corridor = {}, tod = {}; let total = 0;
  for (const r of Array.isArray(rows) ? rows : []) {
    const n = Number(r && r.n) || 0; if (n <= 0) continue;
    total += n;
    const c = corridorOf(r.road); if (c) corridor[c] = (corridor[c] || 0) + n;
    const b = Number.isInteger(r.hour) && r.hour >= 0 && r.hour <= 23 ? bucketOf(r.hour) : null;
    if (b) tod[b] = (tod[b] || 0) + n;
  }
  const c = suppress(corridor, minCell), t = suppress(tod, minCell);
  return {
    area: 'Houston (TranStar feed)', total, min_cell: minCell,
    corridor: c.counts, time_of_day: t.counts, suppressed: { corridor: c.suppressed, time_of_day: t.suppressed },
    county: null, zip: null, unavailable: 'County and ZIP are not in the TranStar feed (road text only); not guessed.',
  };
}

async function summary({ days = 30 } = {}) {
  const d = Math.min(Math.max(Number(days) || 30, 1), 365);
  const r = await db.query(
    `SELECT road, extract(hour FROM first_seen AT TIME ZONE 'America/Chicago')::int AS hour, count(*)::int AS n
       FROM radar_incidents WHERE NOT baseline AND first_seen > now() - make_interval(days => $1::int) GROUP BY 1, 2`, [d]);
  return { ...aggregate(r.rows), days: d, enabled: radar.enabled() };
}

module.exports = { aggregate, summary, corridorOf, bucketOf, MIN_CELL };
