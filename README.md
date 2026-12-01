# Fairshare

Fairshare is a local ledger for shared expenses and repayments. It stores accounts, groups, receipts and their history in PostgreSQL.

## Run locally

Use Node.js 24 on Linux or macOS as a regular user.

```sh
npm ci
npm start
```

`npm start` builds Fairshare, starts its local PostgreSQL database, applies pending migrations and serves the app.

Open [http://127.0.0.1:43911](http://127.0.0.1:43911). [Health](http://127.0.0.1:43911/healthz) checks the database connection and migrations. Its `commit` field and `X-Fairshare-Commit` header identify the commit used to build the app.

Press Ctrl+C to stop the app and its PostgreSQL process. Run `npm start` again to reopen the same data. Keep the `.fairshare/` directory across restarts. It holds the PostgreSQL files and a private generated database credential. The app uses ports 43911 and 43912 by default. Set `PORT`, `FAIRSHARE_DB_PORT` and `FAIRSHARE_DATA_DIR` to run a separate instance.

If the app runs inside a VM, use the VM's local port forwarding to reach port 43911 from the host.

### Docker Compose

Compose runs the same app with a separate PostgreSQL service and named volume. From a fresh checkout, create a local `.env` file once.

```sh
umask 077
printf 'FAIRSHARE_DB_PASSWORD=%s\n' "$(openssl rand -hex 24)" > .env
docker compose up --build -d --wait
```

The browser URL is the same. Stop the Node-hosted instance before starting Compose. Use `docker compose down` to stop the services and retain the database volume. Use `docker compose up -d --wait` to start them again with the same `.env`.

### Migrations

The app applies pending numbered SQL files from `migrations/` on startup. PostgreSQL records each applied file in `schema_migrations`. Add a new numbered file for a schema change. Keep previously applied files intact.

For a separately managed PostgreSQL database, set `FAIRSHARE_DATABASE_URL` to its connection URL and run `npm run migrate` after building. Use `npm start` to run against that database. With Compose, `docker compose exec fairshare-app node dist/db.js` runs the same migration command.

## Try a group

1. Create a group and send an invite link to your friends. Links expire after seven days and admins can revoke them.
2. Add an expense. Choose a currency, enter what each payer paid and pick a split. Choose **Items** to assign individual purchases and apportion taxes, tips and discounts.
3. Open an expense’s **Details** to see its split, receipt, comments and history. Mention someone to notify them. Only the person who recorded the expense can edit or delete it.
4. Open **Settle up** to record a repayment made outside Fairshare. Repayments change balances and leave spending unchanged.
5. Open **Totals** to see group spending and your share. Use **Filters** for a person, category, date range, or expense name. Open **Breakdowns** to compare what people paid with what they owed. Use **More actions** to export matching expenses or preview a CSV before importing it.

Admins can rename a group, change its default currency, save an expense’s split as the default, and manage memberships and roles. Removing a member stops future recurring entries involving them. The ledger retains their recorded expenses and balances. Choose **Add due recurring expenses** to bring weekly or monthly expenses up to date. Edit the original expense and choose **Does not repeat** to stop future entries.

Use the [facilitator walkthrough and tally sheet](docs/walkthrough.md) to observe split choices and spending lookups at phone width.

### Pay a friend with UPI

New accounts require a UPI ID such as `name@provider`. A phone number is optional. In **Account**, you can add or edit either payment detail. Clear a field and save to remove it. Fairshare checks the UPI ID format and shows saved payment details to current group members who request instructions to pay you.

For an INR suggestion you're paying yourself, open **Settle up → Pay with UPI**, adjust the amount if needed, and select **Show payment instructions**. Try the saved phone number in your UPI app if it’s linked to UPI. Select **Use UPI ID instead** if the number isn’t found and the recipient has saved an ID. If there’s no saved phone number, Fairshare shows the saved UPI ID first. You can copy the selected detail and the amount. Check the recipient in your UPI app before paying. Return to Fairshare and select **I've paid** after paying. That records a manual repayment. Fairshare cannot check the payment with your bank. **Record payment** is available for cash, other currencies and payments made on someone else's behalf.

With a saved UPI ID selected, use the options for your device.

| Where | Handoff |
| --- | --- |
| Android | Use **Any UPI app** or try Google Pay, PhonePe, CRED or BHIM. App links depend on the browser and the installed app. [Chrome intents](https://developer.chrome.com/docs/android/intents), [Razorpay's Android package list](https://razorpay.com/docs/payments/payment-methods/upi/supported-apps) |
| iPhone or iPad | Try the documented Google Pay link, which includes a Fairshare handoff reference. For other apps, or if the link fails, copy the UPI ID and amount into the app on the same device. [Google Pay web link](https://developers.google.com/pay/india/api/web/pay-ui) |
| Desktop | Scan the locally generated QR with a UPI app on a phone, or copy the payment details. [BHIM's UPI ID and QR guidance](https://www.bhimupi.org.in/what-we-do) |

Automated tests use fictional UPI IDs and intercept every app link. Physical-device app launches and bank payments are untested.

### Receipts and currencies

Scan a PNG or JPEG receipt in the expense form. OCR uses the English recognition model bundled with the app and runs on your Fairshare server. Review the extracted values and assign each item before saving. Enter the items by hand if the image is unreadable.

Balances use separate ledgers for each currency. An admin can convert current entries using a confirmed rate, source and date. Open the converted entry’s details to see its original value. New entries keep the currency selected when recording them.

Live rates are optional. Set `FAIRSHARE_RATE_URL` to an endpoint you operate or trust that accepts `base` and `symbols` query parameters and returns the quote date and rates, for example `{"date":"2026-11-30","rates":{"EUR":0.85}}`. Fairshare contacts it when someone selects **Get live rate** and sends only the currency codes. If it is unavailable, enter the rate, source and date by hand.

### CSV columns

Start with an expense export to see the format. The columns are `date,title,total,currency,category,payers,shares`. Use dates in `YYYY-MM-DD` format and amounts in the currency shown. Payers and shares contain lists of people and amounts such as `[{"person":"Sam","amount":"12.50"}]`. The preview identifies rows to fix before anything is written.

### Share with friends over HTTPS

Run these commands inside the Linux VM. On ARM64 Debian or Ubuntu, install the official package if `cloudflared` is missing. [Cloudflare downloads](https://developers.cloudflare.com/tunnel/downloads/)

```sh
curl -fL https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64.deb -o /tmp/cloudflared-linux-arm64.deb
sudo apt-get install /tmp/cloudflared-linux-arm64.deb
```

1. **Start Fairshare.** Use `PORT=34449 FAIRSHARE_HOST=127.0.0.1 FAIRSHARE_TRUST_LOCAL_PROXY=1 npm start` in the existing app checkout with its usual data settings. If it is already running, restart it with those settings. Local sign-in still works at `http://127.0.0.1:34449`.
2. **Start sharing.** Run `npm run share` in a second terminal. It forwards only to `http://127.0.0.1:34449`. Keep the Mac and VM awake and online and leave both terminals running.
3. **Check status.** Wait for cloudflared to report a registered tunnel connection, then open the printed `https://…trycloudflare.com` address and check that Fairshare loads. Startup errors appear in the sharing terminal.
4. **Invite friends.** Sign in at the public HTTPS address, open your group, and choose **Create invite link**. Send that link to your friends so they can create accounts and join the group. The sign-in page is public, and group membership controls who can open the ledger and receipts.
5. **Stop sharing.** Press Ctrl+C in the sharing terminal. The temporary address and links using it stop working. Fairshare keeps running locally. Starting a new tunnel gives you a new address. Open it and create fresh invitation links to share again.

Quick Tunnels are free temporary links and require no Cloudflare account. [Cloudflare Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)

### Optional private HTTPS sharing

Keep Fairshare and its database on loopback. If friends can reach the host over a private network, run a trusted HTTPS proxy on that host and bind its listener to the private interface. Give friends the private HTTPS address and use Fairshare accounts and group invitations for access.

For example, start Fairshare with `FAIRSHARE_TRUST_LOCAL_PROXY=1 npm start`. In this Caddy configuration, replace the example address and hostname with the host’s private interface and DNS name. Have each device trust the private Caddy certificate authority. [Caddy listener configuration](https://caddyserver.com/docs/caddyfile/directives/bind) · [Caddy TLS configuration](https://caddyserver.com/docs/caddyfile/directives/tls) · [Caddy reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)

```caddyfile
{
    auto_https disable_redirects
}

https://fairshare.home.arpa:8443 {
    bind 10.23.0.10
    tls internal
    respond /healthz 404
    reverse_proxy 127.0.0.1:43911
}
```

## Verify

```sh
npm run build
npm run typecheck
npm run test:affected -- tests/ledger.test.ts tests/currency.test.ts tests/app.test.ts tests/quickstart.test.ts
```

The integration proofs start the real app with isolated PostgreSQL storage. CI runs the full unit and integration suite.

Install Chromium with `npx playwright install chromium --only-shell`. Run the browser cases against the locally served commit.

```sh
for case in app accounts-groups shared-ledger expense settlement debt mobile roles collaboration receipt currency reporting mobile-complete complete; do
  node e2e/browser.mjs "$case" || exit 1
done
```

Set `TARGET_URL` for another local app address. The mobile restart case starts and stops its own isolated instance. Mainworks serves the committed app and exercises the cases and feature map in `graphyard.json`.

### Backup and restore

Stop the local app before making a backup. The archive contains private group data, phone numbers, saved UPI IDs and password hashes. Keep it somewhere only you can read.

```sh
npm run start:local -- backup ./fairshare-backup.json
FAIRSHARE_DATA_DIR=.fairshare-restored npm run start:local -- restore ./fairshare-backup.json
FAIRSHARE_DATA_DIR=.fairshare-restored npm run start:local
```

Restore into an empty data directory using the same Fairshare version. This version can also restore backups from before phone numbers or UPI IDs were added to Account. Sign in again after restoring.

### Receipt correction benchmark

The [receipt correction benchmark](e2e/fixtures/receipts/README.md) contains
anonymized fixtures, verified labels and a scoring protocol for receipt extraction.

### ChatGPT Sites

The Worker build, isolated parity checks, and personal publication and data migration instructions are in [Fairshare on ChatGPT Sites](docs/sites.md).
