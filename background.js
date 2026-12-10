const api = globalThis.browser ?? chrome;

if (typeof importScripts === "function") importScripts("i18n.js", "config.js");

const PLATFORMS = ["twitch", "kick"];
const HOSTS = { "www.twitch.tv": "twitch", "kick.com": "kick" };
const SITE_PATTERN = { twitch: "https://www.twitch.tv/*", kick: "https://kick.com/*" };
const TARGET_URL = {
  twitch: (slug) => `https://www.twitch.tv/directory/category/${slug}?filter=drops`,
  kick: (slug) => `https://kick.com/category/${slug}/drops`,
};
const CLAIM_URL = {
  twitch: "https://www.twitch.tv/drops/inventory",
  kick: "https://kick.com/drops/campaigns",
};
const CATALOG_URL = {
  twitch: "https://www.twitch.tv/drops/campaigns",
  kick: "https://kick.com/drops/campaigns",
};
const CATALOG_TTL_MS = 6 * 60 * 60 * 1000;
const CATALOG_RETRY_MS = 60 * 60 * 1000;
const CATALOG_TIMEOUT_MS = 180 * 1000;
const WATCH_PING_MINUTES = 0.5;
const HISTORY_LIMIT = 50;
const SAMPLE_LIMIT = 6;
const LICENSE_RECHECK_MS = 24 * 60 * 60 * 1000;
const WEBHOOK_PATTERN = /^https:\/\/(discord|discordapp)\.com\/api\/webhooks\//;

const emptyCatalog = () => ({ updated: 0, failedAt: 0, games: [] });
const perPlatform = (make) => Object.fromEntries(PLATFORMS.map((platform) => [platform, make()]));

const freshState = () => ({
  tabs: {},
  reused: {},
  index: {},
  targets: {},
  skipped: perPlatform(() => []),
  inventoryTabs: {},
  catalogTabs: {},
  catalogStarted: {},
  status: {},
  lastClaim: 0,
});

const freshSession = () => ({ startedAt: Date.now(), claims: 0, points: 0, minutes: 0 });

const defaults = () => ({
  active: perPlatform(() => false),
  language: DEFAULT_LANGUAGE,
  claimDrops: true,
  mature: true,
  quality: "auto",
  points: true,
  twitch: [],
  kick: [],
  auto: perPlatform(() => false),
  notify: true,
  claimMinutes: 15,
  catalog: perPlatform(emptyCatalog),
  stats: { claims: 0, points: 0, minutes: 0 },
  session: freshSession(),
  gameStats: {},
  progress: perPlatform(() => ({ updated: 0, game: "", drops: [] })),
  samples: {},
  webhook: "",
  schedule: { enabled: false, from: 22, to: 8 },
  blocked: [],
  preferred: [],
  history: [],
  license: { key: "", valid: false, plan: "", checkedAt: 0 },
  theme: DEFAULT_THEME,
  newGameAlerts: false,
  state: freshState(),
});

let queue = Promise.resolve();

function serial(task) {
  const run = queue.then(task);
  queue = run.catch(() => {});
  return run;
}

async function load() {
  const stored = await api.storage.local.get(defaults());
  return { ...stored, state: { ...freshState(), ...stored.state } };
}

async function saveState(settings) {
  await api.storage.local.set({ state: settings.state });
}

async function getTab(tabId) {
  if (tabId === undefined || tabId === null) return null;
  try {
    return await api.tabs.get(tabId);
  } catch {
    return null;
  }
}

function insideSchedule(schedule, hour = new Date().getHours()) {
  if (!schedule.enabled || schedule.from === schedule.to) return true;
  return schedule.from < schedule.to ? hour >= schedule.from && hour < schedule.to : hour >= schedule.from || hour < schedule.to;
}

function targetsFor(settings, platform) {
  if (settings[platform].length > 0) return settings[platform];
  if (settings.auto[platform]) return settings.catalog[platform].games.map((game) => game.slug);
  return [];
}

function currentTarget(settings, platform) {
  const targets = targetsFor(settings, platform);
  if (targets.length === 0) return null;
  return targets[(settings.state.index[platform] ?? 0) % targets.length];
}

function advanceTarget(settings, platform) {
  const total = targetsFor(settings, platform).length;
  settings.state.index[platform] = ((settings.state.index[platform] ?? 0) + 1) % total;
  settings.state.skipped[platform] = [];
}

async function navigate(settings, platform, tabId) {
  const target = currentTarget(settings, platform);
  if (!target) return;
  settings.state.targets[platform] = target;
  await saveState(settings);
  await api.tabs.update(tabId, { url: TARGET_URL[platform](target) });
}

function busyTabIds(state) {
  return new Set([
    ...Object.values(state.tabs),
    ...Object.values(state.inventoryTabs),
    ...Object.values(state.catalogTabs),
  ]);
}

async function openWatcher(settings, platform, url) {
  const busy = busyTabIds(settings.state);
  const existing = (await api.tabs.query({ url: SITE_PATTERN[platform] })).find((tab) => !busy.has(tab.id));
  if (existing) {
    await api.tabs.update(existing.id, existing.url === url ? { muted: true } : { url, muted: true });
    return { tab: existing, reused: true };
  }
  const created = await api.tabs.create({ url, active: false });
  await api.tabs.update(created.id, { muted: true });
  return { tab: created, reused: false };
}

async function ensureWatcher(settings, platform) {
  const target = currentTarget(settings, platform);
  if (!target) return;
  const tab = await getTab(settings.state.tabs[platform]);
  if (tab) {
    if (settings.state.targets[platform] !== target) {
      settings.state.skipped[platform] = [];
      await navigate(settings, platform, tab.id);
    }
    return;
  }
  const { tab: opened, reused } = await openWatcher(settings, platform, TARGET_URL[platform](target));
  settings.state.tabs[platform] = opened.id;
  settings.state.reused[platform] = reused;
  settings.state.targets[platform] = target;
  await saveState(settings);
}

async function claimRound(settings, active) {
  if (!settings.claimDrops) return;
  if (Date.now() - settings.state.lastClaim < settings.claimMinutes * 60 * 1000) return;
  settings.state.lastClaim = Date.now();
  for (const platform of active) {
    if (targetsFor(settings, platform).length === 0) continue;
    const tab = await api.tabs.create({ url: CLAIM_URL[platform], active: false });
    settings.state.inventoryTabs[platform] = tab.id;
  }
  await saveState(settings);
}

async function startCatalogRefresh(settings, platform) {
  const running = await getTab(settings.state.catalogTabs[platform]);
  if (running) return;
  const tab = await api.tabs.create({ url: CATALOG_URL[platform], active: false });
  settings.state.catalogTabs[platform] = tab.id;
  settings.state.catalogStarted[platform] = Date.now();
  await saveState(settings);
}

async function finishCatalog(settings, platform, tabId, games) {
  if (settings.state.catalogTabs[platform] !== tabId) return;
  const previous = settings.catalog[platform];
  settings.catalog[platform] =
    games.length > 0
      ? { updated: Date.now(), failedAt: 0, games }
      : { ...previous, failedAt: Date.now() };
  delete settings.state.catalogTabs[platform];
  await api.storage.local.set({ catalog: settings.catalog, state: settings.state });
  await api.tabs.remove(tabId);
  await alertNewGames(settings, platform, previous.games, games);
}

async function alertNewGames(settings, platform, before, after) {
  if (!isPro(settings.license) || !settings.newGameAlerts || !settings.notify || before.length === 0) return;
  const known = new Set(before.map((game) => game.slug));
  const added = after.filter((game) => !known.has(game.slug));
  if (added.length === 0) return;
  const names = added.slice(0, 3).map((game) => game.name).join(", ");
  api.notifications.create({
    type: "basic",
    iconUrl: api.runtime.getURL("icons/128.png"),
    title: "DropWarden",
    message: translate(settings.language, "newGamesMessage", { platform: platform === "twitch" ? "Twitch" : "Kick", names, count: added.length }),
  });
}

async function deviceId() {
  const stored = (await api.storage.local.get(DEVICE_STORAGE_KEY))[DEVICE_STORAGE_KEY];
  if (stored) return stored;
  const created = crypto.randomUUID();
  await api.storage.local.set({ [DEVICE_STORAGE_KEY]: created });
  return created;
}

async function releaseLicense(key) {
  if (!proAvailable() || !LICENSE_KEY_PATTERN.test(key)) return;
  try {
    await fetch(`${PRO.apiUrl}/release`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, device: await deviceId() }),
      signal: AbortSignal.timeout(LICENSE_REQUEST_TIMEOUT_MS),
    });
  } catch {
    return;
  }
}

async function checkLicense(key) {
  if (!LICENSE_KEY_PATTERN.test(key)) return { valid: false, plan: "", used: false };
  const response = await fetch(`${PRO.apiUrl}/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key, device: await deviceId() }),
    signal: AbortSignal.timeout(LICENSE_REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`license check failed: ${response.status}`);
  const body = await response.json();
  return { valid: body.valid === true, plan: body.plan ?? "", used: body.reason === "used" };
}

async function activateLicense(key) {
  const trimmed = String(key ?? "").trim().toUpperCase();
  if (!proAvailable()) return { ok: false, reason: "unavailable" };
  if (trimmed === "") return { ok: false, reason: "invalid" };
  try {
    const { valid, plan, used } = await checkLicense(trimmed);
    if (valid) await api.storage.local.set({ license: { key: trimmed, valid, plan, checkedAt: Date.now() } });
    return { ok: true, valid, used };
  } catch {
    return { ok: false, reason: "network" };
  }
}

async function revalidateLicense(settings) {
  const { key, valid, checkedAt } = settings.license;
  if (!proAvailable() || key === "" || Date.now() - checkedAt < LICENSE_RECHECK_MS) return;
  let next;
  try {
    const { valid: nowValid, plan } = await checkLicense(key);
    next = { key, valid: nowValid, plan: nowValid ? plan : settings.license.plan, checkedAt: Date.now() };
  } catch {
    if (!valid || Date.now() - checkedAt <= LICENSE_OFFLINE_LIMIT_MS) return;
    next = { ...settings.license, valid: false };
  }
  const { license: current } = await api.storage.local.get("license");
  if (current?.key === key) await api.storage.local.set({ license: next });
}

async function dropStuckCatalogTabs(settings) {
  for (const platform of PLATFORMS) {
    const tabId = settings.state.catalogTabs[platform];
    if (tabId === undefined) continue;
    const expired = Date.now() - (settings.state.catalogStarted[platform] ?? 0) > CATALOG_TIMEOUT_MS;
    if (!expired) continue;
    if (await getTab(tabId)) await api.tabs.remove(tabId);
    delete settings.state.catalogTabs[platform];
    settings.catalog[platform].failedAt = Date.now();
    await api.storage.local.set({ catalog: settings.catalog, state: settings.state });
  }
}

async function refreshStaleCatalogs(settings) {
  for (const platform of PLATFORMS) {
    const { updated, failedAt } = settings.catalog[platform];
    const stale = Date.now() - updated > CATALOG_TTL_MS;
    const retryable = Date.now() - failedAt > CATALOG_RETRY_MS;
    if (stale && retryable) await startCatalogRefresh(settings, platform);
  }
}

const activePlatforms = (settings) =>
  insideSchedule(settings.schedule) ? PLATFORMS.filter((platform) => settings.active[platform]) : [];

async function updateBadge(settings) {
  const count = activePlatforms(settings).length;
  await api.action.setBadgeText({ text: count > 0 ? "ON" : "" });
  await api.action.setBadgeBackgroundColor({ color: "#1fc46a" });
}

async function tick() {
  const settings = await load();
  await updateBadge(settings);
  await dropStuckCatalogTabs(settings);
  await revalidateLicense(settings);
  const active = activePlatforms(settings);
  for (const platform of PLATFORMS) {
    if (!active.includes(platform) && settings.state.tabs[platform] !== undefined) await stopPlatform(settings, platform);
  }
  if (active.length === 0) return;
  await refreshStaleCatalogs(settings);
  for (const platform of active) await ensureWatcher(settings, platform);
  await claimRound(settings, active);
}

async function stopPlatform(settings, platform) {
  const tabId = settings.state.tabs[platform];
  if (await getTab(tabId)) {
    if (settings.state.reused[platform]) await api.tabs.update(tabId, { muted: false });
    else await api.tabs.remove(tabId);
  }
  const inventoryId = settings.state.inventoryTabs[platform];
  if (await getTab(inventoryId)) await api.tabs.remove(inventoryId);
  for (const key of ["tabs", "reused", "targets", "inventoryTabs", "status"]) delete settings.state[key][platform];
  settings.state.skipped[platform] = [];
  await saveState(settings);
}

async function stopInactive() {
  const settings = await load();
  const running = new Set(activePlatforms(settings));
  for (const platform of PLATFORMS) {
    if (!running.has(platform)) await stopPlatform(settings, platform);
  }
}

async function skipCurrent(settings) {
  for (const platform of PLATFORMS) {
    const tabId = settings.state.tabs[platform];
    if (!(await getTab(tabId)) || targetsFor(settings, platform).length === 0) continue;
    advanceTarget(settings, platform);
    await navigate(settings, platform, tabId);
  }
}

async function sendWebhook(settings, platform, text) {
  if (!WEBHOOK_PATTERN.test(settings.webhook)) return;
  try {
    await fetch(settings.webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "DropWarden",
        content: translate(settings.language, "notifyMessage", { platform, text: String(text).replace(/[@`*_~|>\\]/g, "").slice(0, 200) }),
        allowed_mentions: { parse: [] },
      }),
    });
  } catch {
    return;
  }
}

async function recordClaim(settings, platform, text, kind = "drop") {
  const game = settings.state.targets[platform] ?? "";
  settings.history = [{ time: Date.now(), platform, text, kind, game }, ...settings.history].slice(0, HISTORY_LIMIT);
  const counter = kind === "points" ? "points" : "claims";
  settings.stats[counter] += 1;
  settings.session[counter] += 1;
  if (kind === "drop" && game) {
    const key = `${platform}:${game}`;
    settings.gameStats[key] = (settings.gameStats[key] ?? 0) + 1;
  }
  await api.storage.local.set({ history: settings.history, stats: settings.stats, session: settings.session, gameStats: settings.gameStats });
  if (kind === "points") return;
  await sendWebhook(settings, platform, text);
  if (!settings.notify) return;
  api.notifications.create({
    type: "basic",
    iconUrl: api.runtime.getURL("icons/128.png"),
    title: "DropWarden",
    message: translate(settings.language, "notifyMessage", { platform, text }),
  });
}

async function recordWatching(settings, platform, channel) {
  settings.state.status[platform] = { channel, target: settings.state.targets[platform], at: Date.now() };
  settings.stats.minutes += WATCH_PING_MINUTES;
  settings.session.minutes += WATCH_PING_MINUTES;
  await api.storage.local.set({ state: settings.state, stats: settings.stats, session: settings.session });
}

async function handleOffline(settings, platform, tabId, channel) {
  if (settings.state.tabs[platform] !== tabId || targetsFor(settings, platform).length === 0) return;
  if (channel) {
    settings.state.skipped[platform] = [...new Set([...settings.state.skipped[platform], channel])];
  }
  await navigate(settings, platform, tabId);
}

async function handleNoStream(settings, platform, tabId) {
  if (settings.state.tabs[platform] !== tabId || targetsFor(settings, platform).length < 2) return;
  advanceTarget(settings, platform);
  await navigate(settings, platform, tabId);
}

async function recordProgress(settings, platform, drops) {
  const game = settings.state.targets[platform] ?? "";
  const previous = settings.progress[platform];
  const minutes = settings.stats.minutes;
  const known = new Set(drops.map((drop) => drop.name));
  for (const drop of drops) {
    const trail = settings.samples[`${platform}:${drop.name}`] ?? [];
    const last = trail.at(-1);
    if (!last || last.percent !== drop.percent) trail.push({ percent: drop.percent, minutes });
    settings.samples[`${platform}:${drop.name}`] = trail.slice(-SAMPLE_LIMIT);
  }
  for (const key of Object.keys(settings.samples)) {
    if (key.startsWith(`${platform}:`) && !known.has(key.slice(platform.length + 1))) delete settings.samples[key];
  }
  settings.progress[platform] = { updated: Date.now(), game, drops };
  await api.storage.local.set({ progress: settings.progress, samples: settings.samples });
  const finished = previous.game === game && previous.drops.length > 0 && drops.length === 0;
  const tabId = settings.state.tabs[platform];
  if (finished && tabId !== undefined && targetsFor(settings, platform).length > 1) {
    advanceTarget(settings, platform);
    await navigate(settings, platform, tabId);
  }
}

async function handleExtensionMessage(message) {
  const settings = await load();
  if (message.type === "refreshCatalog" && PLATFORMS.includes(message.platform)) {
    await startCatalogRefresh(settings, message.platform);
  }
  if (message.type === "activateLicense") return activateLicense(message.key);
  if (message.type === "removeLicense") {
    const { license } = await api.storage.local.get("license");
    await releaseLicense(license?.key ?? "");
    await api.storage.local.set({ license: { key: "", valid: false, plan: "", checkedAt: 0 } });
  }
  if (message.type === "skip") await skipCurrent(settings);
  if (message.type === "refreshProgress") {
    settings.state.lastClaim = 0;
    await saveState(settings);
    await tick();
  }
  return null;
}

function roleFor(settings, platform, tabId) {
  if (settings.state.catalogTabs[platform] === tabId) return { role: "catalog" };
  if (!settings.active[platform]) return { role: "none" };
  if (settings.state.tabs[platform] === tabId) {
    return {
      role: "watcher",
      game: settings.state.targets[platform],
      skipped: [...settings.state.skipped[platform], ...settings.blocked],
      preferred: settings.preferred,
      points: settings.points,
      claimDrops: settings.claimDrops,
      mature: settings.mature,
      quality: settings.quality,
    };
  }
  if (settings.state.inventoryTabs[platform] === tabId) return { role: "inventory" };
  return { role: "none" };
}

async function handleTabMessage(message, sender) {
  const tabId = sender.tab.id;
  const platform = HOSTS[new URL(sender.tab.url ?? "https://x.invalid").host];
  if (!platform) return null;
  const settings = await load();
  if (message.type === "role") return roleFor(settings, platform, tabId);
  if (message.type === "catalog") await finishCatalog(settings, platform, tabId, message.games ?? []);
  if (!settings.active[platform]) return null;
  if (message.type === "offline") await handleOffline(settings, platform, tabId, message.channel);
  if (message.type === "nostream") await handleNoStream(settings, platform, tabId);
  if (message.type === "watching" && settings.state.tabs[platform] === tabId) {
    await recordWatching(settings, platform, message.channel);
  }
  if (message.type === "progress" && settings.state.inventoryTabs[platform] === tabId) {
    await recordProgress(settings, platform, message.drops ?? []);
  }
  if (message.type === "claimed") await recordClaim(settings, platform, message.text, message.kind);
  if (message.type === "inventoryDone" && settings.state.inventoryTabs[platform] === tabId) {
    delete settings.state.inventoryTabs[platform];
    await saveState(settings);
    await api.tabs.remove(tabId);
  }
  return null;
}

function isExtensionPage(sender) {
  return sender.url?.startsWith(api.runtime.getURL("")) ?? false;
}

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handle = () => (isExtensionPage(sender) ? handleExtensionMessage(message) : handleTabMessage(message, sender));
  serial(handle).then(sendResponse, () => sendResponse(null));
  return true;
});

const WATCHED_KEYS = ["active", "twitch", "kick", "auto", "claimDrops", "schedule"];

const anyActive = (active) => PLATFORMS.some((platform) => active?.[platform]);

api.storage.onChanged.addListener((changes) => {
  if (!WATCHED_KEYS.some((key) => changes[key])) return;
  serial(async () => {
    if (changes.active && !anyActive(changes.active.oldValue) && anyActive(changes.active.newValue)) {
      await api.storage.local.set({ session: freshSession() });
    }
    await stopInactive();
    await tick();
  });
});

api.alarms.create("tick", { periodInMinutes: 1 });
api.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "tick") serial(tick);
});
api.runtime.onStartup.addListener(() =>
  serial(async () => {
    await api.storage.local.set({ session: freshSession() });
    await tick();
  }),
);
