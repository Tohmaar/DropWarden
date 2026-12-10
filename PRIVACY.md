# DropWarden – Privacy Policy

_Last updated: 2026-12-10_

DropWarden does not collect, transmit or sell any personal data. It has no analytics, no tracking and no ads, and it needs no account. The only server involved is the optional Pro license server described below.

## What is stored
Everything stays on your device, in the browser's extension storage (`storage.local`): your settings, game queue, cached game lists, drop progress, statistics and claim history. Uninstalling the extension deletes it.

## What the extension reads
- Pages on `twitch.tv` and `kick.com`, only to find live streams with drops, read drop progress, and click claim buttons that you would otherwise click yourself.
- It never reads, stores or sends your passwords, cookies, tokens or messages.

## Optional network request
If you paste a Discord webhook URL in the settings, DropWarden sends a short text message (platform and drop name) to that URL each time a drop is claimed. This request is off by default, and the URL stays on your device.

If you buy DropWarden Pro, the extension sends your license key to the DropWarden license server to check that it is valid, and opens Stripe-hosted pages for payment and subscription management. Payments are processed by Stripe; DropWarden never sees your card details. The server stores the license key, the plan, the Stripe customer and subscription identifiers, the expiry date and a random identifier of the device the key is bound to (a license key works on one device at a time). Without a license key, no request is made to the license server.

## Permissions
- `tabs`: open, reuse, mute and close the tabs used for farming.
- `storage`: keep your settings and statistics locally.
- `alarms`: run a check every minute to keep the farm going.
- `notifications`: optionally tell you when a drop is claimed.
- Host access to `twitch.tv` and `kick.com`: required to automate those two sites.

## Contact
Tohmaar – https://github.com/Tohmaar/DropWarden/issues

DropWarden is an independent project, not affiliated with or endorsed by Twitch or Kick.
