# DropWarden license server

Cloudflare Worker that sells and checks DropWarden Pro licenses through Stripe.

## Setup

1. In Stripe, activate Managed Payments (Settings, Managed Payments): Stripe then acts as merchant of record and handles VAT and sales tax. Create one product (tax code eligible for Managed Payments, e.g. software/SaaS) with three prices: monthly (recurring), yearly (recurring), lifetime (one-time). Copy the three `price_…` ids into `wrangler.toml`.
2. `npx wrangler kv namespace create LICENSES`, then paste the id into `wrangler.toml`.
3. `npx wrangler secret put STRIPE_SECRET_KEY` (a restricted key with Checkout Sessions, Subscriptions and Billing Portal write access). Also `npx wrangler secret put KEY_SECRET` with a long random string (keys are derived from it: never change or lose it).
4. `npx wrangler deploy`, then copy the Worker URL.
5. In Stripe, add a webhook endpoint `<worker url>/webhook` listening to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `invoice.paid`, `customer.subscription.deleted`, `charge.refunded` and `charge.dispute.created`. Then `npx wrangler secret put STRIPE_WEBHOOK_SECRET` with its signing secret.
6. In Stripe, enable the customer portal (Settings, Billing, Customer portal).
7. Put the Worker URL in `apiUrl` in `config.js`, run `python build.py`, and publish the new zips.
8. Only if you leave Managed Payments: set `MANAGED_PAYMENTS = "false"`, and optionally enable Stripe Tax with `AUTOMATIC_TAX = "true"`.

## Notes

- Secrets: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `KEY_SECRET` (at least 32 characters). Everything else is in `wrangler.toml` (fill `PRICE_*` and the KV `id` before `wrangler deploy`).
- The Worker answers 503 until the KV binding, the `LIMITER` rate-limit binding and the three secrets are present.
- A key is bound to the first device that verifies it. Removing the license in the popup frees it. If a user lost the device, delete the KV entry `bind:<key>` to free it.
- Managed Payments needs Stripe API version 2025-03-31.basil or later. The billing portal may not work for Managed Payments customers (Stripe points them to Link): not verified.

## Test

`node worker.test.mjs`
