# Meta Conversions API (server-side Lead events)

Live Pixel / dataset ID: **916414724736743**. (861917090286441 is an old Pixel; do not use it.)

When someone submits a lead form and checks the consent box, `api/lead.js` sends a `Lead` event to Meta from the server
(`lib/meta-capi.js`), in addition to the browser Pixel. Browser and server events share one `event_id`, so Meta counts the lead once.
Server events still arrive when the browser Pixel is blocked (ad blockers, iOS privacy, the redirect to /thank-you firing too early).

## Env vars (Vercel → Project → Settings → Environment Variables)

| Name | Required | Notes |
| --- | --- | --- |
| `META_CAPI_TOKEN` | yes | Conversions API access token (secret). |
| `META_PIXEL_ID` | yes | `916414724736743` |
| `META_TEST_EVENT_CODE` | no | Only while testing. Remove it afterwards, or every event stays a test event. |

Without both required variables the feature is off and nothing is sent. Nothing else changes.

## Creating the token

1. Meta Events Manager → Data sources → pick the Pixel **916414724736743**.
2. Settings tab → Conversions API → "Generate access token" (under "Set up manually").
3. Copy the token into `META_CAPI_TOKEN` in Vercel (Production, plus Preview if you want to test there). Never commit it.
4. Redeploy so the function picks up the new variables.

## Verifying with META_TEST_EVENT_CODE

1. Events Manager → the Pixel → **Test events** tab → copy the test code (looks like `TEST12345`).
2. Set `META_TEST_EVENT_CODE` to it in Vercel and redeploy (a Preview deployment is fine).
3. Submit a form on the site with the consent box checked. Within a minute the Test events tab shows a `Lead` event
   received from **Server** and one from **Browser**, with the same event ID, marked "Deduplicated".
4. Check the lead's timeline in the dashboard: it has `meta_capi_sent` (or `meta_capi_failed` with the HTTP status / `timeout`).
5. Delete `META_TEST_EVENT_CODE` and redeploy. Test events are not used for ad optimization or reporting.

## Dedupe design

- `attribution.js` adds an `event_id` (a random UUID) to every `POST /api/lead`. A queued retry resends the same body, so it reuses the ID.
- The server accepts it only if it is 8–64 characters of `A-Z a-z 0-9 _ . : -`. Otherwise (or when an old cached page sends none)
  it uses the lead ID, which is what older pages passed to the Pixel; a random UUID if there is no lead ID (database-down fallback).
- The server uses that ID for the Conversions API event and returns it in the response as `event_id`.
- Every page fires the Pixel `Lead` with `eventID: r.event_id || r.lead_id`, so the browser and server events always match.

## Consent rule

- An event is sent only when the lead checked the contact consent box (`contact_consent`, the same field that gates texts).
  No consent, no event. Partner (tow/body shop) signups are never sent.
- `user_data`: SHA-256 hashes of email (trimmed, lowercase), phone (digits only, `1` added to 10-digit US numbers), first and last name
  (lowercase letters only); plus the `_fbp` / `_fbc` cookies (`fbc` is built as `fb.1.<ms>.<fbclid>` when the cookie is missing),
  IP address and user agent. `event_source_url` is the page URL without its query string.
- `custom_data` is an allowlist: `lead_source`, `content_name`, `utm_*`, `landing_page` (path only). Injury, accident, medical,
  insurance and free-text fields are never sent. Tests (`test/meta-capi.test.js`) enforce this.

## Failure handling

- The call has a 3-second timeout and never throws. A Meta error or timeout never fails or delays the lead past that.
- Logs carry the lead ID and outcome only (`[crashhelp] meta capi Lead sent {"lead_id":...,"kind":"ok","status":"200"}`).
- The outcome is recorded on the lead's timeline (`events` table): `meta_capi_sent` / `meta_capi_failed` with the event ID and status.

## Not covered

- **Click-to-call (`Contact`)** is tracked in the browser only (`attribution.js` fires Pixel `Contact` on `tel:` taps). There is no
  server endpoint for call clicks, so no server-side `Contact` event is sent. Inbound calls reach Twilio, but they carry no consent
  or browser identifiers to match on.
- API version: `GRAPH_API_VERSION` in `lib/meta-capi.js` (currently `v27.0`). Bump it when Meta retires the version (about two years after release).
