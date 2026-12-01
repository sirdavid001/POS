# QuickPOS Cloudflare cutover

| Host | Worker | Wrangler config |
| --- | --- | --- |
| `quickpos.com.ng` | `quickpos-site` | `packages/website/wrangler.toml` |
| `www.quickpos.com.ng` | `quickpos-www` | `packages/website/wrangler.www.toml` |
| `app.quickpos.com.ng` | `quickpos-app` | `packages/client/wrangler.toml` |
| `admin.quickpos.com.ng` | `quickpos-console` | `packages/console/wrangler.toml` |
| `api.quickpos.com.ng` | `quickpos-api` | `packages/server/wrangler.toml` |
| `downloads.quickpos.com.ng` | `quickpos-update-feed` | `infra/update-feed/wrangler.toml` |

## Prepare

- Use Workers Paid. The API keeps the existing password hashing and uses more CPU than Workers Free provides.
- Build from a clean revision with `npm ci`, `npm run lint`, `npm test`, and `npm run build`. Production frontends and new installers use `https://api.quickpos.com.ng/api/v1`. Keep the site, API and existing installers usable on Vercel during staging.
- Bind the same production Postgres database. Use a TLS `DATABASE_URL` secret or a Hyperdrive binding named `HYPERDRIVE` with query caching disabled. Preserve the production `JWT_SECRET`; it also protects existing cashier checkout codes.
- Set the Paystack and Flutterwave keys, plan IDs, currency settings, Flutterwave webhook signing secret, Resend sending key, email sender settings, and a private `CRON_SECRET` on the API Worker. Enter credential values through Worker secrets.
- Provision `quickpos-activation-reminders` and its dead-letter queue. Set the production queue retention above 24 hours so the 24-hour delay leaves time for retries.
- Deploy the Workers to their staging URLs in the table's configs. Set `QUICKPOS_STAGE_ONLY=true` for a staging deployment that needs database and billing catalog checks only. Set `QUICKPOS_SCHEDULED_JOBS_ENABLED=false` for staging or while another deployment runs the same jobs.

## Cut over

1. Record the current DNS records and origins for the public site and app. Set `QUICKPOS_STAGE_ONLY` to false after confirming the production secrets are set. Attach `api.quickpos.com.ng` first and verify HTTPS, CORS, database health, sign-in, refresh, paid POS actions, and PDF and XLSX exports. Verify both payment providers and Resend using test customers or the providers' test modes.
2. Route Paystack and Flutterwave callbacks to their existing paths under the new API hostname. Keep the legacy Vercel webhook paths available for retries during transition. Avoid activating two cron schedulers at once. Drain the old reminder queue, then activate the Cloudflare cron with `QUICKPOS_SCHEDULED_JOBS_ENABLED=true`.
3. Attach the remaining branded hosts after the API checks. Compare response codes and canonical URLs for the homepage, guides, account, sitemap, robots file, ads authorization, and Zoho verification file. Check installed PWA entry, checkout cancellation, policy enforcement, and the admin console.
4. Release updated native installers and verify the existing download feed. Older installers already have the Vercel API address embedded. Retain that compatibility endpoint until those installs have updated or use a method-preserving forwarder to the new API. Keep originals of the signed webhook bodies intact.
5. Disable Worker development URLs and remove Vercel host bindings only after the branded routes, scheduled jobs, and provider callbacks are verified. If a route fails, restore its recorded DNS or remove the Worker route and recheck the original service.

The Postgres data stays in the same database during deployment and rollback.

## Temporary portal during the Vercel outage

The website Worker currently serves `portal.quickpos.com.ng`. The API allows that origin and returns checkout traffic to its billing page. Search indexing is disabled for the temporary hostname.

After restoring the apex and app hosts, switch the API's `BILLING_RETURN_URL` back to `https://quickpos.com.ng/account#billing` and confirm cancelled checkouts return to Billing. Keep the temporary portal serving in-flight checkout returns until they have cleared.
