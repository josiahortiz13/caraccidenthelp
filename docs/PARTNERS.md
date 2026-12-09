# Partners tab: attorney and business-partner CRM

Not legal advice. Everything about referrals below is waiting on the firm's attorney (see "Legal notes").

## What it does

The **Partners** tab in the dashboard (`/admin`) keeps track of the businesses CrashHelp TX works with or talks to:
law firms, medical providers, body shops, towing companies and others.

- **Partner records**: type, name, contact, website, State Bar number (law firms), counties served, case types, languages,
  agreement status, signing date, where the signed agreement is filed (text only, no file upload), monthly cap (a count of
  referrals, not money) and notes.
- **Agreement status**: `prospect → in_talks → agreement_sent → signed`, plus `paused` and `ended`. Every change is written
  to the partner's activity timeline as `status_change`. Marking `signed` requires the "agreement filed at" reference, and
  for a law firm, its State Bar number.
- **Activity timeline**: notes, calls, emails and meetings logged by staff; status changes and referral events added automatically.
- **Referral records**: which lead was (or will be) shared with which partner, and what happened: `proposed`, `sent`,
  `accepted`, `declined`, `retained`, `closed`. Visible per partner (partner page) and per lead (lead page, "Partner referrals").
- **Search and filters**: type, agreement status, county, free text (name, contact, email, website, bar number, notes,
  counties, case types). Signed partners are listed first.

Code: `lib/partners.js` (logic and gates), `api/admin.js` (actions), `admin.html` (UI), tables in `lib/schema.sql`
(`partners`, `partner_activity`, `referrals`, and the `partner_share_consent*` columns on `leads`). Tests: `test/partners.test.js`.

## Who can do what

| Action | Owner | Staff |
| --- | --- | --- |
| See partners, partner pages, referral lists | yes | yes |
| Log a note / call / email / meeting | yes | yes |
| Add or edit a partner, change agreement status | yes | no |
| Record or revoke a lead's consent to share | yes | no |
| Create a referral or change its status | yes | no |

Every write is in the audit log (`partner_created`, `partner_updated`, `partner_activity`, `partner_status`,
`share_consent_recorded` / `share_consent_revoked`, `referral_created`, `referral_status`, and `referral_blocked` with the
reason when a gate stops one). Every view of a referral list is logged as `viewed_referrals`.

Referral lists show only the lead ID, its status and county. No name, phone, email or crash description. Open the lead
itself for those (that view is logged as `viewed_lead`, as before).

## The referral gates

A referral can only be created when **all** of these are true. Each failure returns a clear error and records nothing
except a `referral_blocked` audit entry.

| # | Gate | Error |
| --- | --- | --- |
| 1 | `REFERRALS_ENABLED=true` in the environment. **Default: off.** Any other value (unset, `false`, `yes`, `1`) is off. | 403 `referrals_disabled` |
| 2 | The partner's `agreement_status` is `signed`. | 409 `partner_not_signed` |
| 3a | The lead has `contact_consent` (the existing TCPA consent from the form / SMS YES flow). | 409 `no_contact_consent` |
| 3b | The lead has `partner_share_consent = true`. Missing or false means **not allowed**. | 409 `no_share_consent` |

Also refused: repeat submissions (`duplicate_lead`: refer the original), a second open referral for the same lead and
partner (`referral_exists`), and going over the partner's monthly cap (`monthly_cap_reached`).

Marking a referral **`sent`** checks gates 1–3 again at that moment, so switching the flag off, pausing the agreement or
revoking consent stops it. Moving a referral to `declined` or `closed` is always allowed, for clean-up.

### Share consent (`partner_share_consent`)

The existing `contact_consent` only covers CrashHelp TX calling or texting the person. It does not cover handing their
details to a law firm or anyone else, so a separate field was added:

- `partner_share_consent` (boolean, default false), `partner_share_consent_at`, `partner_share_consent_text`, `partner_share_consent_by`.
- The owner records it on the lead page ("Record share consent") with what the person agreed to, how and when, e.g.
  *"Verbal on recorded call 12/4 3:10pm: OK to share my name, phone and crash details with Example Law"*. Needs contact consent first.
- "Revoke share consent" sets it back to false and keeps a note. Both go on the lead's timeline.
- The public forms do **not** ask for share consent yet. Adding a checkbox needs counsel to approve the wording first.

## Delivery: nothing is sent automatically

The app never sends lead details to a partner. There is no email, SMS, webhook, CRM push or export to partners anywhere in
this feature (the tests check that the Twilio, email and CRM fakes stay empty). Marking a referral `sent` only records
that a staff member shared it by hand, and the dashboard asks how it was shared.

**Future delivery channel (not built):** if the firm later wants details delivered from the system (a secure intake
link, an email to a named intake address, a HighLevel sub-account), it needs: counsel's written approval of the channel
and of exactly which fields go; the consent wording to name that recipient; a per-partner delivery setting that defaults
off; the same three gates at the moment of sending; and an audit entry per delivery. Until then, keep it manual.

## No price-per-lead fields

There is deliberately no price-per-lead, per-case, fee, payout or revenue-share field on partners or referrals (there is a
comment in `lib/schema.sql` and `lib/partners.js` saying so). Texas restricts paying for, or being paid for, referring
legal work: Tex. Disciplinary Rules of Professional Conduct 7.03 (prohibited solicitation and payments) and 5.04 (fee
sharing with non-lawyers), Tex. Occ. Code ch. 952 (lawyer referral services need certification), and Penal Code §38.12
(barratry, a felony). The old `partners.html` payout offer ($100 per lead / $200 per case) is offline for this reason
(LEGAL_REVIEW.md, "Flags for the firm's lawyer" item 1). `monthly_cap` is a count of referrals the partner agreed to take,
not money. Do not add money fields here without counsel's written answer to LEGAL_REVIEW.md item 11.

## Legal notes (questions for counsel, in LEGAL_REVIEW.md)

- **Item 10, lead transfer to the firm**: the consent must cover sharing with a named firm, what is shared and how. This
  is why share consent is a separate field with free-text proof, and why delivery is manual.
- **Item 11, compensation**: no paid referrals, per-lead/per-case fees, revenue share or fee sharing are assumed. No
  money fields exist.
- **Item 14, lawyer referral service status**: if CrashHelp TX refers to more than one firm, or is paid for referrals,
  Tex. Occ. Code ch. 952 certification may apply. LEGAL_REVIEW says *not to search for or add other attorney partners
  until counsel answers this*. The tab can hold several law firms, but whether it should is counsel's call.
- **Item 12 and the barratry note at the top of LEGAL_REVIEW.md**: tow drivers, body shops and clinics are listed here as
  business contacts only. Never ask a partner to approach crash victims or hand out cards at a scene (Penal Code §38.12),
  and never pay them for leads.
- **Items 2 and 3 of "Flags for the firm's lawyer"**: referral-service status and the attorney relationship claims on the site.

`REFERRALS_ENABLED` should stay off until counsel has answered items 10, 11 and 14 in writing.

## Env flag

| Name | Default | Effect |
| --- | --- | --- |
| `REFERRALS_ENABLED` | unset (off) | Only the exact value `true` allows creating referrals or marking them sent. Partners and activity work either way. |

No other configuration. This change did not set it anywhere.

## Trying it out (demo)

Nothing is seeded automatically. To get some example rows in a **local or preview** database:

```sh
DATABASE_URL=postgres://... node scripts/seed-demo-partners.js --demo
```

It inserts four partners named `DEMO – ...` (fictional, example.com / 555 numbers), none signed. It refuses to run without
`--demo` or when `VERCEL_ENV=production`, and skips rows that already exist. Remove them with
`DELETE FROM partners WHERE name LIKE 'DEMO – %';`.

Walk-through on a local test server (`npm run dev` uses an in-memory database and fake Twilio/email):

1. Sign in as the owner, open **Partners**, click **+ Add partner** and add a law firm with a bar number.
2. On its page, set status to `signed` with an "Agreement filed at" reference.
3. Open a lead that has contact consent, then **Record share consent** under "Partner referrals".
4. With `REFERRALS_ENABLED=true` set for that local server, pick the partner and **Record referral**. Without it, you get
   "Referrals are switched off".
5. On the partner page, change the referral to `sent` and say how you shared it. Check the audit log under Reports.
