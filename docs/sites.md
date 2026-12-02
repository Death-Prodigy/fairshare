# Fairshare on ChatGPT Sites

## Build and verify

Run the following from a clean checkout with Node 22.18 or newer and the repository's Chromium test browser installed.

```sh
npm ci
npm run build
npm run test:affected -- tests/fairshare-sites-runtime.test.ts e2e/fairshare-sites-parity.test.mjs e2e/fairshare-mobile-redesign.test.mjs
```

The tests start the built `dist/server/index.js` in workerd with fresh D1 and R2 storage. They use signed test identities and exercise the browser at phone and desktop widths. `npm start` still runs the local rollback app. A clean publication checkout can use `npm run build:sites` to build just the Worker artifact and its commit stamp.

The two Mainworks browser cases target the `fairshare-sites` application and check its `/healthz` commit against the checkout. The parity case runs twice against the same Worker data and checks the commit again after each Worker restart. Each run uses distinct mock Google accounts and counts receipts only for the group it created. The single-target serve pass starts a companion Worker from the same build alongside the local app.

## Personal Sites publication

The owning ChatGPT session handles publishing. Check that Sites is connected to the Personal workspace for `shiv04539@gmail.com` before creating a project, writing its source or deploying. Use the confirmed personal source destination. Start with an owner-private Site and confirm that the account supports public link access for signed-out visitors.

After Sites returns the real project ID, persist it in `.openai/hosting.json`. Set `d1` to `DB` and `r2` to `RECEIPTS`. Omit `static`. Package the built Worker, manifest and `drizzle/` migrations with the Sites source helper. The Worker uses the Node compatibility available in the Sites Worker runtime. Keep `.graphyard`, AGENTS files, credentials, test storage, logs, database backups and live receipts outside the publication checkout and archive.

Create a **Web application** OAuth client in the owner's personal Google Cloud project. Set the consent audience to External for friends outside the owner's account. Add only the actual HTTPS Site callback URL, ending in `/api/auth/google/callback`, under authorized redirect URIs. Set these values through the Site's runtime configuration.

| Runtime key | Value |
| --- | --- |
| `FAIRSHARE_ORIGIN` | The exact HTTPS Site origin, with no trailing slash |
| `GOOGLE_CLIENT_ID` | The personal Google OAuth web client ID |
| `GOOGLE_CLIENT_SECRET` | The matching secret |
| `FAIRSHARE_RATE_URL` | Optional live quote provider URL. Manual conversions work without it. |

Google OIDC uses authorization code exchange, state, nonce, PKCE and an RS256 signature checked against Google's JWKS. The verified Google subject is the account key. Profile completion requires a UPI ID and accepts an optional phone number. Group data remains behind the Fairshare session and group membership, including each receipt. Test the real Google callback with two explicitly authorized test users before sharing with friends. Use a signed-out browser to verify that the public entry opens and offers Google sign-in without a ChatGPT prompt. Real Google login, account selection, Sites deployment and public access have not been verified by the isolated tests.

D1 runs each financial write batch atomically, including idempotency and history. A database revision guards the reads used to plan a batch. A concurrent change makes that batch retry from fresh reads. A failed statement rolls back the whole batch.

## Hosted API writes

Authenticated hosted API writes, including expense, repayment, import and receipt writes, require an `Origin` header matching the exact HTTPS Site origin. For example, send `Origin: https://fairshare.example` when calling that origin. The local API accepts writes without this header.

## Receipts

The local and hosted upload APIs accept up to 7,000,000 base64 characters, which can carry 5,250,000 image bytes. The browser file picker keeps its existing 5,000,000-byte limit.

Fairshare scans PNG and JPEG receipts with the same English Tesseract model and field parser in both runtimes. The hosted expense editor runs OCR in the browser with assets served by Fairshare. The Worker stores the image privately in R2 and returns its attachment ID. The hosted upload response has null OCR fields. The local upload API continues to return fields from its server-side scan.

The browser parity case compares the populated title, date, total, tax, tip, discount and line items with the local OCR baseline. Members can correct the fields or enter them manually when a scan cannot read the receipt.

## Legacy accounts and storage

Keep the Mac app and its backup available until the personal deployment and recovery steps are verified. Take a local backup with the app stopped and keep it in owner-controlled private storage. The PostgreSQL archive includes password hashes and other private material. Never place it in Git, the source archive or the Site build.

Before import, record an explicit one-to-one mapping of legacy account UUID to verified Google subject. Obtain proof of control of the old account and a fresh Google OIDC sign-in, then record authorization for that exact pair. Resolve collisions before writing any data. Names, phone numbers, UPI IDs and matching email addresses do not establish account ownership. The hosted app signs in by subject and rejects new profile creation when the email belongs to an existing account.

Use empty D1 and R2 storage with the schema applied. Preserve legacy UUIDs, membership roles, inactive-member history, minor units, currencies, revisions and references. Leave `google_sub` unset for accounts without an approved mapping. A mapped account needs its required UPI ID before enabling Google sign-in. Carry optional phone numbers forward. Convert PostgreSQL arrays and JSON values to SQLite JSON text, and timestamps to UTC ISO strings. Exclude passwords, old sessions and old invite digests. Issue new invites after cutover.

Copy receipt bytes to private R2 at `<group UUID>/<receipt UUID>`. Match each object to its D1 receipt row by size and checksum. Import parent records before dependent records. In the empty destination, replace the initial audit row produced by each expense insert with the matching original revision and restore the rest of its audit history. Count every table and balance against the source. Check one active member, one restored inactive membership and one unlinked identity before enabling writes.

A hosted backup needs a consistent D1 snapshot plus every R2 object referenced by that snapshot. Save both in owner-controlled private storage along with the D1 schema version and receipt checksums. Restore into empty separate storage, verify before switching traffic, and require a new sign-in. CSV export is useful for individual groups and covers expense data only. Confirm the owning Sites session has an approved private path for D1 and R2 transfer before attempting live migration or claiming hosted backup and restore. The application exposes no bulk backup or import endpoint for hosted financial data.

References are available in the [ChatGPT Sites storage and identity documentation](https://learn.chatgpt.com/docs/sites/data-and-connections) and [Google OpenID Connect documentation](https://developers.google.com/identity/openid-connect/openid-connect).
