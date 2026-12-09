#!/usr/bin/env node
// Optional demo data for the Partners tab. Never runs automatically (not called by migrations, tests or deploys).
//
//   DATABASE_URL=postgres://... node scripts/seed-demo-partners.js --demo
//
// Inserts a few partners whose names start with "DEMO – " so they are obvious in the dashboard. Fictional businesses,
// example.com addresses and 555 numbers only. None is marked signed, so no referral can go to a demo partner unless
// someone deliberately signs one. Safe to re-run: existing DEMO rows with the same name are skipped.
// Remove them with:  DELETE FROM partners WHERE name LIKE 'DEMO – %';   (after deleting their referrals, if any)
const db = require('../lib/db');

const DEMO = [
  { kind: 'law_firm', name: 'DEMO – Example Injury Law PLLC', contact_name: 'Pat Example', contact_email: 'pat@example.com', contact_phone: '+17135550100',
    website: 'https://example.com', bar_number: '00000000', counties: ['Harris', 'Fort Bend'], case_types: ['auto', 'truck'], languages: ['English', 'Spanish'],
    agreement_status: 'in_talks', notes: 'Demo row. Not a real firm.' },
  { kind: 'medical', name: 'DEMO – Example Family Clinic', contact_name: 'Dr. Example', contact_email: 'clinic@example.com', contact_phone: '+12145550101',
    counties: ['Dallas'], case_types: ['auto'], languages: ['English'], agreement_status: 'prospect', notes: 'Demo row. Not a real clinic.' },
  { kind: 'body_shop', name: 'DEMO – Example Collision Center', contact_name: 'Sam Example', contact_phone: '+12105550102',
    counties: ['Bexar'], case_types: ['property damage'], languages: ['English', 'Spanish'], agreement_status: 'prospect', notes: 'Demo row. Not a real shop.' },
  { kind: 'towing', name: 'DEMO – Example Towing', contact_name: 'Lee Example', contact_phone: '+15125550103',
    counties: ['Travis', 'Williamson'], languages: ['English'], agreement_status: 'ended', notes: 'Demo row. Not a real company.' },
];

async function main() {
  if (!process.argv.includes('--demo')) {
    console.log('Refusing to run without --demo. This script only inserts rows named "DEMO – ..." for trying out the Partners tab.');
    process.exit(1);
  }
  if (process.env.VERCEL_ENV === 'production') { console.log('Refusing to seed demo rows in production.'); process.exit(1); }
  if (!db.configured()) { console.log('DATABASE_URL is not set.'); process.exit(1); }
  let added = 0;
  for (const p of DEMO) {
    if (await db.one('SELECT id FROM partners WHERE name = $1', [p.name])) { console.log('exists, skipped:', p.name); continue; }
    const r = await db.one(
      `INSERT INTO partners (kind, name, contact_name, contact_email, contact_phone, website, bar_number, counties, case_types, languages, agreement_status, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [p.kind, p.name, p.contact_name || null, p.contact_email || null, p.contact_phone || null, p.website || null, p.bar_number || null,
        p.counties || [], p.case_types || [], p.languages || [], p.agreement_status, p.notes]);
    await db.query(`INSERT INTO partner_activity (partner_id, actor, type, text) VALUES ($1, 'seed-demo', 'note', 'Demo partner inserted by scripts/seed-demo-partners.js')`, [r.id]);
    added++; console.log('added:', p.name);
  }
  console.log(`Done. ${added} demo partner(s) added.`);
  process.exit(0);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
