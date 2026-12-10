# DropWarden – store listing

## Name
DropWarden

## Short description (max 132 chars)
EN: Farms Twitch and Kick drops for you: finds streams, tracks progress, claims drops and channel points automatically.
FR: Farme vos drops Twitch et Kick : trouve les streams, suit la progression, réclame drops et points de chaîne.

## Detailed description (EN)
DropWarden is the guardian of your drops. Choose a game, and it takes care of the rest.

• Full list of games with drops for Twitch and Kick, with instant search
• Finds a live stream with drops enabled and watches it muted in the background
• Real-time progress bars, estimated time left, per-game and per-session counters
• Auto-claims drops and Twitch channel points
• Optional automatic acceptance of mature-content gates
• Queue with "up next", auto mode, automatic switch when a campaign ends
• Stream quality, schedule, blocked and preferred channels, Discord webhook
• 14 languages (English by default)
• No account, no tracking: everything stays in your browser
• Optional DropWarden Pro (accent themes, new-game alerts, CSV export): monthly, yearly or lifetime license, one device

Sign in to Twitch and/or Kick in the same browser. DropWarden is an independent project, not affiliated with Twitch or Kick.

## Description détaillée (FR)
DropWarden est le gardien de vos drops. Choisissez un jeu, il s'occupe du reste.

• Liste complète des jeux avec drops (Twitch et Kick), avec recherche instantanée
• Trouve un stream en direct avec drops activés et le regarde en sourdine, en arrière-plan
• Barres de progression en temps réel, temps restant estimé, compteurs par jeu et par session
• Réclame automatiquement les drops et les points de chaîne Twitch
• Acceptation automatique (optionnelle) des contenus matures
• File d'attente avec « ensuite », mode auto, passage automatique à la fin d'une campagne
• Qualité du stream, horaires, chaînes bloquées ou préférées, webhook Discord
• 14 langues (anglais par défaut)
• Aucun compte, aucun suivi : tout reste dans votre navigateur
• DropWarden Pro optionnel (thèmes, alertes nouveaux jeux, export CSV) : licence mensuelle, annuelle ou à vie, un appareil

Connectez-vous à Twitch et/ou Kick dans le même navigateur. Projet indépendant, non affilié à Twitch ni à Kick.

## Category
Chrome: Entertainment (or Productivity). Firefox: Other / Games & Entertainment.

## Single purpose (Chrome review)
Automatically watch Twitch and Kick streams that offer drops, and claim those drops and channel points.

## Permission justifications
- tabs: open, reuse, mute and close the tabs used to watch streams and read the drops inventory.
- storage: store settings, queue, progress and statistics locally.
- alarms: wake the background worker every minute to keep the farm running.
- notifications: optional notification when a drop is claimed.
- Host permissions (https://www.twitch.tv/*, https://kick.com/*): content script that selects streams, reads drop progress and clicks claim buttons.
- Remote code: none. No browsing data is collected. Outgoing requests: the optional Discord webhook configured by the user, and, only with a Pro license key, the license check on https://dropwarden-license.thomasdonline.workers.dev (key and anonymous device id).

## Privacy policy URL
Privacy policy URL: https://tohmaar.github.io/DropWarden/PRIVACY.html

## Assets
- Icon 128x128: icons/128.png
- Screenshots 1280x800: store/screenshots/*.png
- Packages: dist/dropwarden-chrome.zip (Chrome, Edge, Opera addons), dist/dropwarden-firefox.zip (addons.mozilla.org)

## Submission steps
1. Chrome Web Store: https://chrome.google.com/webstore/devconsole (one-time 5 USD fee) > New item > upload dist/dropwarden-chrome.zip.
2. Microsoft Edge: https://partner.microsoft.com/dashboard/microsoftedge (free) > upload the same Chrome zip.
3. Firefox: https://addons.mozilla.org/developers/ (free) > Submit a new add-on > upload dist/dropwarden-firefox.zip.
4. Opera: https://addons.opera.com/developer/ (free) > upload the Chrome zip. Brave and Vivaldi install from the Chrome Web Store.
5. Safari: requires a Mac, Xcode and an Apple Developer account (99 USD/year); skipped for now.

## Risk to know before submitting
Twitch and Kick terms may restrict automated viewing. A store may reject or later remove the extension.
