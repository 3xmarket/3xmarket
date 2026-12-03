# Admin dashboard deployment setup

The admin API is fail-closed. It will not return or modify admin data until Cloudflare Access is configured and the required bindings/secrets are set for the Pages project.

## Protect the dashboard

In Cloudflare Zero Trust, create a self-hosted Access application for `3xmarket.shop` and allow only your own identity. Cover both paths:

- `/admin.html` (and `/admin.css` and `/admin.js` if you want to prevent unauthenticated downloads of the admin UI)
- `/api/admin/*`

Do not protect `/api/products` or the public shop pages. Create the Access application/policy before testing the admin API; Cloudflare Access injects the `Cf-Access-Jwt-Assertion` header that the admin functions verify.

Set these Pages environment variables in both production and preview environments:

- `CF_ACCESS_TEAM_DOMAIN`: your HTTPS Cloudflare Access team domain, for example `https://your-team.cloudflareaccess.com`
- `CF_ACCESS_AUD`: the Access application's Audience (AUD) tag

## Cloudflare analytics credentials

Create a separate, read-only Cloudflare API token and store it as a Pages secret named `CLOUDFLARE_API_TOKEN`. Do not put it in browser JavaScript, `wrangler.toml`, or this repository. Grant only the account/zone analytics and Pages read permissions needed for the displayed metrics.

Set the following Pages variables:

- `CLOUDFLARE_ACCOUNT_ID`: account ID that owns the Pages project and R2 bucket
- `CLOUDFLARE_ZONE_ID`: zone ID for `3xmarket.shop`
- `CLOUDFLARE_PAGES_PROJECT_NAME`: Pages project name (defaults to `3x-market`)
- `CLOUDFLARE_WORKER_SCRIPT_NAME`: the script name used by the Pages Functions deployment

R2 usage is reported account-wide against the Standard-storage free allowance; storage is a current snapshot, not the final month-average GB-month billing calculation, and the free tier does not cover Infrequent Access storage. R2 operation counts are compared with the monthly Class A and Class B free allowances. Workers usage shows the selected month's requests and the peak daily requests against the Workers Free daily request limit. Pages deployments are counted, but Cloudflare's deployment list is not an exact measure of failed/retried builds, so the dashboard does not present it as a precise build-quota percentage.

## Payment reporting

Sales analytics stay unavailable unless `PAYMENT_DATA_READY` is set to `true`. Do not enable it until a payment integration has a verified payment notification flow writing paid orders and their item quantities to D1. Estimated profit is 18 DKK per paid item; revenue comes from the stored paid-order totals.
