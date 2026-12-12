# Meta conversion measurement

Only the server sends a Lead event. Public pages do not load Meta Pixel, send page views, or track phone taps with Meta. The API accepts only explicit JSON boolean true for both contact_consent and meta_consent. Tips and updates permission is unrelated. Partner signups are excluded. The separate optional checkbox appears on the embedded bilingual form, standalone quiz and Express Connect.

The lead is saved first. The timeline records meta_consent version 1 before delivery, then meta_capi_sent or meta_capi_failed for attempted delivery. Failure to record permission skips delivery. A network error or timeout does not undo intake. The browser generates an event ID for retry deduplication.

## Version 1 disclosure

> Optional: Share hashed contact details, IP address, browser and click identifiers with Meta to measure ads.

> Opcional: Compartir datos de contacto cifrados mediante hash, dirección IP e identificadores del navegador y de clics con Meta para medir anuncios.

Matching uses SHA-256 hashes of normalized names, phone and email, plus IP, user agent and eligible Meta cookies or click ID. Hashes can be matched to people. Only fixed landing paths are allowed in custom data. Never add medical answers, campaign values, accident details or free text.

## Testing

Run npm test with the fake transport. Never use customer details for verification. Without META_PIXEL_ID and META_CAPI_TOKEN delivery is disabled. Vercel preview and Twilio test mode (default) also require a nonblank META_TEST_EVENT_CODE. A test code still sends data to Meta if real credentials are configured. Keep tokens out of source control.

For a separately authorized integration check use synthetic inputs in Test Events. Expect one server event with both boxes checked and none with either unchecked. Keep production changes subject to approval.
