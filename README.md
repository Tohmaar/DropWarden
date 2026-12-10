# DropWarden

Guardian of your drops. A cross-browser extension (Chrome, Edge, Brave, Opera, Firefox) that farms Twitch and Kick drops for you.

## Features
- Pick a game from the full list of games with drops (or type to filter), per platform.
- Finds a live stream with drops enabled, watches it muted in the background.
- Real-time drop progress, estimated time left, per-game and per-session counters.
- Auto-claims drops and Twitch channel points, accepts mature-content gates (optional).
- Queue with "up next", auto mode, automatic rotation when a campaign is finished.
- Stream quality, schedule, blocked and preferred channels, Discord webhook.
- Optional Pro (monthly, yearly or lifetime, paid through Stripe): accent colors, new-game alerts, CSV export. Core farming stays free. The license server lives in `server/` (Cloudflare Worker).
- 14 languages, English by default.

## Install from source
1. Chrome / Edge / Brave: open `chrome://extensions`, enable Developer mode, "Load unpacked", choose this folder.
2. Firefox: `about:debugging` > This Firefox > Load Temporary Add-on > `manifest.json`.

## Build store packages
`python build.py` writes `dist/dropwarden-chrome.zip` and `dist/dropwarden-firefox.zip`.

## Notes
Sign in to Twitch and/or Kick in the same browser. Automating third-party sites may be restricted by their terms: use at your own risk.

MIT licence, by Tohmaar. Not affiliated with Twitch or Kick.
