const api = globalThis.browser ?? chrome;

const PLATFORM = location.host === "kick.com" ? "kick" : "twitch";
const DIRECTORY_PATH = {
  twitch: /^\/directory\/category\//,
  kick: /^\/category\/[^/]+\/drops\/?$/,
};
const CHANNEL_HREF = /^\/[A-Za-z0-9_-]+$/;
const RESERVED_PATHS = new Set(["/browse", "/drops", "/following", "/events", "/categories", "/search", "/directory"]);
const CLAIM_LABEL = /^(claim|réclamer)/i;
const MATURE_LABEL = /start watching|commencer à regarder|\+ de 18 ans|i am 18|j'ai 18/i;
const DROPS_TAG = /drops/i;
const FIRST_CHECK_MS = 45000;
const CHECK_INTERVAL_MS = 30000;
const CLAIM_SCAN_MS = 4000;
const PROGRESS_DELAY_MS = 9000;
const POINTS_SCAN_MS = 10000;
const CLAIM_PAGE_LIFETIME_MS = 20000;
const DIRECTORY_WAIT_MS = 8000;
const NO_STREAM_RELOAD_MS = 60000;
const CATALOG_POLL_MS = 500;
const CATALOG_TIMEOUT_MS = 30000;
const LINK_WAIT_MS = 1500;
const LINK_POLL_MS = 100;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const lines = (element) => element.innerText.split("\n").map((line) => line.trim()).filter(Boolean);

function clickMatching(label) {
  for (const button of document.querySelectorAll("button")) {
    if (label.test(button.textContent.trim())) button.click();
  }
}

function channelFromPath() {
  return location.pathname.split("/")[1]?.toLowerCase() ?? "";
}

function twitchCandidates() {
  const hrefs = [];
  for (const card of document.querySelectorAll('[data-a-target="preview-card-image-link"]')) {
    const article = card.closest("article");
    const hasDrops = [...(article?.querySelectorAll("button") ?? [])].some((b) => DROPS_TAG.test(b.textContent));
    if (hasDrops) hrefs.push(card.getAttribute("href"));
  }
  return hrefs;
}

function kickCandidates() {
  return [...document.querySelectorAll('main a[href^="/"]')]
    .filter((link) => link.querySelector("img"))
    .map((link) => link.getAttribute("href"))
    .filter((href) => CHANNEL_HREF.test(href) && !RESERVED_PATHS.has(href));
}

const CANDIDATES = { twitch: twitchCandidates, kick: kickCandidates };

function pickFromDirectory(skipped, preferred) {
  setTimeout(() => {
    const allowed = CANDIDATES[PLATFORM]().filter((candidate) => !skipped.includes(candidate.slice(1).toLowerCase()));
    const favorite = allowed.find((candidate) => preferred.includes(candidate.slice(1).toLowerCase()));
    const href = favorite ?? allowed[0];
    if (href) {
      location.href = href;
      return;
    }
    api.runtime.sendMessage({ type: "nostream" });
    setTimeout(() => location.reload(), NO_STREAM_RELOAD_MS);
  }, DIRECTORY_WAIT_MS);
}

function gameMatches(expected) {
  const link = document.querySelector('[data-a-target="stream-game-link"]');
  if (!link || !expected) return true;
  return decodeURIComponent(link.getAttribute("href").split("/").pop()).toLowerCase() === expected.toLowerCase();
}

const BONUS_LABEL = /bonus|claim|réclamer/i;

function claimPoints() {
  const chest = document.querySelector(".claimable-bonus__icon");
  const button = chest?.closest("button");
  if (!button || !BONUS_LABEL.test(button.getAttribute("aria-label") ?? button.textContent)) return;
  button.click();
  api.runtime.sendMessage({ type: "claimed", text: "Points de chaîne", kind: "points" });
}

const QUALITY_APPLY_MS = 15000;
const MATURE_SCAN_MS = 4000;
const MENU_STEP_MS = 400;

function pickQualityRadio(radios, wanted) {
  const options = radios.filter((radio) => !/^(auto|automatique)/i.test(radio.label));
  if (options.length === 0) return null;
  if (wanted === "lowest") return options.at(-1);
  const limit = Number(wanted);
  return options.find((radio) => parseInt(radio.label, 10) <= limit) ?? options.at(-1);
}

async function applyQuality(wanted) {
  if (wanted === "auto" || PLATFORM !== "twitch") return;
  const gear = document.querySelector('[data-a-target="player-settings-button"]');
  if (!gear) return;
  gear.click();
  await sleep(MENU_STEP_MS);
  document.querySelector('[data-a-target="player-settings-menu-item-quality"]')?.click();
  await sleep(MENU_STEP_MS);
  const radios = [...document.querySelectorAll('[data-a-target="player-settings-menu"] input[type="radio"]')].map((input) => ({
    input,
    label: (input.closest("label") ?? input.parentElement).textContent.trim(),
  }));
  const choice = pickQualityRadio(radios, wanted);
  if (choice && !choice.input.checked) choice.input.click();
  await sleep(MENU_STEP_MS);
  if (document.querySelector('[data-a-target="player-settings-menu"]')) gear.click();
}

function watchChannel(game, points, mature, quality) {
  if (mature) setInterval(() => clickMatching(MATURE_LABEL), MATURE_SCAN_MS);
  setTimeout(() => applyQuality(quality), QUALITY_APPLY_MS);
  const check = () => {
    const video = document.querySelector("video");
    const wrongGame = PLATFORM === "twitch" && !gameMatches(game);
    if (!video || video.readyState < 2 || wrongGame) {
      api.runtime.sendMessage({ type: "offline", channel: channelFromPath() });
      return;
    }
    if (video.paused) video.play().catch(() => {});
    api.runtime.sendMessage({ type: "watching", channel: channelFromPath() });
  };
  if (points && PLATFORM === "twitch") setInterval(claimPoints, POINTS_SCAN_MS);
  setTimeout(() => {
    check();
    setInterval(check, CHECK_INTERVAL_MS);
  }, FIRST_CHECK_MS);
}

function rewardName(button) {
  const container = button.parentElement?.parentElement?.parentElement;
  return (container ? lines(container).find((line) => !CLAIM_LABEL.test(line)) : null) ?? "Drop";
}

function scrapeProgress() {
  const drops = [];
  for (const bar of document.querySelectorAll('[role="progressbar"]')) {
    let unit = bar;
    for (let depth = 0; depth < 5 && unit.parentElement; depth++) unit = unit.parentElement;
    const name = unit.querySelector("a")?.textContent.trim();
    const icon = unit.querySelector('img[src*="/REWARD/"]')?.src ?? "";
    const percent = Number(bar.getAttribute("aria-valuenow"));
    if (name && !Number.isNaN(percent) && !drops.some((drop) => drop.name === name)) drops.push({ name, icon, percent });
  }
  return drops;
}

function claimDrops() {
  const scan = () => {
    for (const button of document.querySelectorAll("button")) {
      if (!CLAIM_LABEL.test(button.textContent.trim()) || button.dataset.dropwardenClaimed) continue;
      button.dataset.dropwardenClaimed = "1";
      const text = rewardName(button);
      button.click();
      api.runtime.sendMessage({ type: "claimed", text });
    }
  };
  setInterval(scan, CLAIM_SCAN_MS);
  if (PLATFORM === "twitch") setTimeout(() => {
      if (document.querySelector("h4")) api.runtime.sendMessage({ type: "progress", drops: scrapeProgress() });
    }, PROGRESS_DELAY_MS);
  setTimeout(() => api.runtime.sendMessage({ type: "inventoryDone" }), CLAIM_PAGE_LIFETIME_MS);
}

function twitchRows() {
  const headings = [...document.querySelectorAll("h4")];
  if (headings.length === 0) return [];
  const start = headings.length >= 2 ? headings.at(-2) : headings[0];
  const end = headings.length >= 2 ? headings.at(-1) : null;
  return [...document.querySelectorAll("[aria-expanded]")].filter(
    (row) =>
      start.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING &&
      (!end || end.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_PRECEDING) &&
      lines(row).length >= 3,
  );
}

async function waitForGameLink(row) {
  for (let waited = 0; waited < LINK_WAIT_MS; waited += LINK_POLL_MS) {
    const link = row.parentElement.parentElement.querySelector('a[href^="/directory/category/"]');
    if (link) return link;
    await sleep(LINK_POLL_MS);
  }
  return null;
}

async function scrapeTwitch() {
  const games = new Map();
  const seenNames = new Set();
  for (const row of twitchRows()) {
    const [name, publisher, period] = lines(row);
    if (seenNames.has(name)) continue;
    seenNames.add(name);
    if (row.getAttribute("aria-expanded") === "false") row.click();
    const link = await waitForGameLink(row);
    const slug = link?.getAttribute("href").split("?")[0].split("/").pop();
    if (slug && !games.has(slug)) games.set(slug, { slug, name, publisher, period });
  }
  return [...games.values()];
}

function nameAbove(link) {
  let node = link.parentElement;
  for (let depth = 0; depth < 6 && node; depth++, node = node.parentElement) {
    const first = lines(node)[0];
    if (first && first !== link.innerText.trim()) return first;
  }
  return null;
}

async function scrapeKick() {
  const games = new Map();
  for (const link of document.querySelectorAll('main a[href^="/category/"][href$="/drops"]')) {
    const slug = link.getAttribute("href").split("/")[2];
    if (slug && !games.has(slug)) games.set(slug, { slug, name: nameAbove(link) ?? slug, publisher: "", period: "" });
  }
  return [...games.values()];
}

const SCRAPERS = { twitch: scrapeTwitch, kick: scrapeKick };

async function collectCatalog() {
  const deadline = Date.now() + CATALOG_TIMEOUT_MS;
  let games = [];
  while (games.length === 0 && Date.now() < deadline) {
    await sleep(CATALOG_POLL_MS);
    games = await SCRAPERS[PLATFORM]();
  }
  api.runtime.sendMessage({ type: "catalog", games });
}

api.runtime.sendMessage({ type: "role" }).then((answer) => {
  if (answer?.role === "catalog") collectCatalog();
  if (answer?.role === "inventory") claimDrops();
  if (answer?.role !== "watcher") return;
  if (DIRECTORY_PATH[PLATFORM].test(location.pathname)) pickFromDirectory(answer.skipped, answer.preferred ?? []);
  else watchChannel(answer.game, answer.points, answer.mature, answer.quality);
});
