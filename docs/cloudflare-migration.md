# QuickPOS Cloudflare cutover

| Host | Worker | Wrangler config |
| --- | --- | --- |
| `quickpos.com.ng` | `quickpos-site` | `packages/website/wrangler.toml` |
| `www.quickpos.com.ng` | `quickpos-www` | `packages/website/wrangler.www.toml` |
| `app.quickpos.com.ng` | `quickpos-app` | `packages/client/wrangler.toml` |
| QP Control (see its Wrangler custom domain) | `quickpos-console` | `packages/console/wrangler.toml` |
| `api.quickpos.com.ng` | `quickpos-api` | `packages/server/wrangler.toml` |
| `downloads.quickpos.com.ng` | `quickpos-update-feed` | `infra/update-feed/wrangler.toml` |

## Prepare

- Use Workers Paid. The API keeps the existing password hashing and uses more CPU than Workers Free provides.
- Build from a clean revision with `npm ci`, `npm run lint`, `npm test`, and `npm run build`. Production frontends and new installers use `https://api.quickpos.com.ng/api/v1`.
- Bind the same production Postgres database. Use a TLS `DATABASE_URL` secret or a Hyperdrive binding named `HYPERDRIVE` with query caching disabled. Preserve the production `JWT_SECRET`; it also protects existing cashier checkout codes.
- Set the Paystack and Flutterwave keys, plan IDs, currency settings, Flutterwave webhook signing secret, Resend sending key, email sender settings, and a private `CRON_SECRET` on the API Worker. Enter credential values through Worker secrets.
- Provision `quickpos-activation-reminders` and its dead-letter queue. Set the production queue retention above 24 hours so the 24-hour delay leaves time for retries.
- Deploy the Workers to their staging URLs in the table's configs. Set `QUICKPOS_STAGE_ONLY=true` for a staging deployment that needs database and billing catalog checks only. Set `QUICKPOS_SCHEDULED_JOBS_ENABLED=false` for staging or while another deployment runs the same jobs.

## Cut over

1. Record the current DNS records and origins for the public site and app. Set `QUICKPOS_STAGE_ONLY` to false after confirming the production secrets are set. Attach `api.quickpos.com.ng` first and verify HTTPS, CORS, database health, sign-in, refresh, paid POS actions, and PDF and XLSX exports. Verify both payment providers and Resend using test customers or the providers' test modes.
2. Verify that the shared Paystack and Flutterwave webhook routing delivers QuickPOS events to the branded API without interrupting other projects on the merchant account. Preserve the signed body and headers. Activate the Cloudflare cron with `QUICKPOS_SCHEDULED_JOBS_ENABLED=true` and do not run duplicates.
3. Attach the remaining branded hosts after the API checks. Compare response codes and canonical URLs for the homepage, guides, account, sitemap, robots file, ads authorization, and Zoho verification file. Check installed PWA entry, checkout cancellation, policy enforcement, and the admin console.
4. Release updated native installers and verify the download feed. If an older install still uses a retired API address, update it via the official download page.
5. Keep Worker development and preview URLs disabled in production. If a release fails, restore the previously verified Worker version.

The Postgres data stays in the same database during deployment and rollback.

## Admin console hostname

Keep the console out of public navigation and search indexes. Use its dedicated HTTPS hostname and keep `workers.dev` and preview URLs disabled. When changing the hostname, verify the new certificate and login page before changing the API's console CORS origin. Confirm sign-in preflight on the new origin, then remove the old custom domain without redirecting it. The hostname is not a substitute for the platform admin role check.

## Checkout returns during the cutover

The API sends new checkout returns to `https://quickpos.com.ng/account#billing`. The website Worker also serves `portal.quickpos.com.ng` for checkout links issued during the outage. Search indexing is disabled for that hostname.
