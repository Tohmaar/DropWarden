const api = globalThis.browser ?? chrome;

const PLATFORMS = ["twitch", "kick"];
const LABEL = { twitch: "Twitch", kick: "Kick" };
const ACTIVE_WINDOW_MS = 3 * 60 * 1000;
const MAX_OPTIONS = 60;
const PAGE_SIZE = { queue: 3, history: 4 };
const MAX_PROGRESS_CARDS = 3;
const MAX_GAME_STATS = 4;

const $ = (id) => document.getElementById(id);
const normalize = (text) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

let data = null;
let language = DEFAULT_LANGUAGE;
const t = (key, values) => translate(language, key, values);
let platform = "twitch";
let matches = [];
let cursor = 0;
const pages = { queue: 0, history: 0 };
let group = "pro";

const read = () => api.storage.local.get(null);
const write = (patch) => api.storage.local.set(patch);

function gamesOf(target = platform) {
  return data.catalog?.[target]?.games ?? [];
}

const formatDate = (time) => new Date(time).toLocaleString(language, { dateStyle: "short", timeStyle: "short" });

function describeStatus(target) {
  if (!data.active?.[target]) return t("statusOff");
  const status = data.state?.status?.[target];
  if (status && Date.now() - status.at < ACTIVE_WINDOW_MS) return t("statusWatching", { channel: status.channel, game: gameName(target, status.target) });
  if (!data.state?.tabs?.[target]) return t("statusNoGame");
  return t("statusSearching");
}

function gameName(target, slug) {
  return gamesOf(target).find((game) => game.slug === slug)?.name ?? slug ?? "";
}

function renderTabs() {
  for (const tab of document.querySelectorAll(".tab")) {
    const target = tab.dataset.platform;
    tab.classList.toggle("active", target === platform);
    const dot = tab.querySelector(".dot");
    const status = data.state?.status?.[target];
    const live = data.active?.[target] && status && Date.now() - status.at < ACTIVE_WINDOW_MS;
    dot.className = `dot${live ? " live" : data.active?.[target] ? " search" : ""}`;
  }
}

function renderPanel() {
  $("panelTitle").textContent = t("farmTitle", { platform: LABEL[platform] });
  $("panelStatus").textContent = describeStatus(platform);
  $("platformOn").checked = Boolean(data.active?.[platform]);
  $("auto").checked = Boolean(data.auto?.[platform]);
  $("search").placeholder = t("searchPlaceholder", { platform: LABEL[platform] });
  const catalog = data.catalog?.[platform];
  const count = catalog?.games.length ?? 0;
  const loading = data.state?.catalogTabs?.[platform] !== undefined;
  if (loading) $("catalogInfo").textContent = t("catalogLoading");
  else if (count === 0) $("catalogInfo").textContent = catalog?.failedAt ? t("catalogFailed", { platform: LABEL[platform] }) : t("catalogNone");
  else $("catalogInfo").textContent = t("catalogCount", { count, date: formatDate(catalog.updated) });
  $("refresh").disabled = loading;
}

function formatDuration(minutes) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours > 0 ? `${hours} h ${String(rest).padStart(2, "0")}` : `${rest} min`;
}

function minutesLeft(target, drop) {
  const trail = data.samples?.[`${target}:${drop.name}`] ?? [];
  if (trail.length < 2) return null;
  const gain = trail.at(-1).percent - trail[0].percent;
  const watched = trail.at(-1).minutes - trail[0].minutes;
  if (gain <= 0 || watched <= 0) return null;
  return Math.max(1, Math.ceil(((100 - drop.percent) * watched) / gain));
}

function dropCard(target, drop) {
  const left = minutesLeft(target, drop);
  const detail = `${drop.percent}% · ${left === null ? t("timeUnknown") : t("timeLeft", { time: formatDuration(left) })}`;
  const icon = drop.icon ? el("img", { src: drop.icon, alt: "", onerror: (event) => event.target.replaceWith(el("div", { className: "ph" })) }) : el("div", { className: "ph" });
  return el(
    "div",
    { className: "dropcard" },
    icon,
    el("div", { className: "info" }, el("div", { className: "title", textContent: drop.name, title: drop.name }), el("div", { className: "bar" }, el("i", { style: `width:${Math.min(100, drop.percent)}%` })), el("small", { textContent: detail })),
  );
}

function renderNow() {
  const target = data.state?.targets?.[platform];
  const running = data.active?.[platform] && target;
  $("nowGame").textContent = running ? gameName(platform, target) : "—";
  const progress = data.progress?.[platform];
  const drops = running && progress?.game === target ? progress.drops : [];
  $("nowDrops").replaceChildren(...drops.slice(0, 2).map((drop) => dropCard(platform, drop)));
  $("nowEmpty").textContent = !running ? t("nothingFarming") : platform === "kick" ? t("kickProgress") : drops.length === 0 ? t("noProgress") : "";
  $("nowEmpty").hidden = $("nowEmpty").textContent === "";
  const claimed = data.gameStats?.[`${platform}:${target}`] ?? 0;
  $("earned").textContent = running ? t("earnedSession", { n: claimed }) : "";
  const queue = data[platform] ?? [];
  const next = queue.filter((slug) => slug !== target).map((slug) => gameName(platform, slug));
  $("upNext").textContent = `${t("upNext")}: ${next.length > 0 ? next.slice(0, 3).join(", ") : t("nothingQueued")}`;
}

function renderDrops() {
  const blocks = [];
  let room = MAX_PROGRESS_CARDS;
  for (const target of PLATFORMS) {
    const progress = data.progress?.[target];
    if (!progress || progress.drops.length === 0 || room === 0) continue;
    const shown = progress.drops.slice(0, room);
    room -= shown.length;
    blocks.push(el("div", { className: "platform-tag", textContent: LABEL[target] }), ...shown.map((drop) => dropCard(target, drop)));
  }
  $("progressList").replaceChildren(...blocks);
  $("progressEmpty").hidden = blocks.length > 0;
  const rows = Object.entries(data.gameStats ?? {}).sort((a, b) => b[1] - a[1]).slice(0, MAX_GAME_STATS).map(([key, count]) => {
    const [target, slug] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    return el("li", {}, el("span", { textContent: `${LABEL[target] ?? target} · ${gameName(target, slug)}` }), el("b", { textContent: String(count) }));
  });
  $("gameStats").replaceChildren(...rows);
}

function paged(key, items, bar) {
  const last = Math.max(0, Math.ceil(items.length / PAGE_SIZE[key]) - 1);
  pages[key] = Math.min(pages[key], last);
  const shift = (delta) => {
    pages[key] += delta;
    render();
  };
  bar.replaceChildren();
  bar.hidden = last === 0;
  if (last > 0) {
    bar.append(
      el("button", { className: "ghost small", textContent: "‹", disabled: pages[key] === 0, onclick: () => shift(-1) }),
      el("span", { textContent: `${pages[key] + 1} / ${last + 1}` }),
      el("button", { className: "ghost small", textContent: "›", disabled: pages[key] === last, onclick: () => shift(1) }),
    );
  }
  const start = pages[key] * PAGE_SIZE[key];
  return { start, rows: items.slice(start, start + PAGE_SIZE[key]) };
}

function renderQueue() {
  const queue = data[platform] ?? [];
  const list = $("queue");
  list.replaceChildren();
  const known = new Set(gamesOf().map((game) => game.slug));
  const view = paged("queue", queue, $("queuePager"));
  view.rows.forEach((slug, offset) => {
    const index = view.start + offset;
    const current = (data.state?.targets?.[platform] ?? queue[0]) === slug && data.active?.[platform];
    const missing = known.size > 0 && !known.has(slug);
    const name = el("div", { className: "name" }, el("span", { textContent: gameName(platform, slug) }));
    if (missing) name.append(el("small", { className: "warn", textContent: t("missingGame") }));
    const actions = [
      el("button", { className: "icon", textContent: "↑", title: t("moveUp"), disabled: index === 0, onclick: () => move(index, -1) }),
      el("button", { className: "icon", textContent: "↓", title: t("moveDown"), disabled: index === queue.length - 1, onclick: () => move(index, 1) }),
      el("button", { className: "icon", textContent: "✕", title: t("remove"), onclick: () => remove(index) }),
    ];
    list.append(el("li", {}, el("span", { className: "rank", textContent: String(index + 1) }), name, ...(current ? [el("span", { className: "badge", textContent: t("current") })] : []), ...actions));
  });
  $("queueEmpty").textContent = queue.length === 0 ? t("queueEmpty") : "";
  $("queueEmpty").hidden = queue.length > 0 ? true : false;
  $("skip").disabled = queue.length < 2 && !data.auto?.[platform];
}

function renderActivity() {
  const stats = data.stats ?? { claims: 0, points: 0, minutes: 0 };
  const hours = Math.floor(stats.minutes / 60);
  const minutes = Math.floor(stats.minutes % 60);
  const cells = [
    [stats.claims, t("statClaims")],
    [stats.points ?? 0, t("statPoints")],
    [`${hours} h ${String(minutes).padStart(2, "0")}`, t("statTime")],
    [PLATFORMS.reduce((sum, target) => sum + gamesOf(target).length, 0), t("statGames")],
  ];
  const session = data.session ?? { claims: 0, points: 0, minutes: 0 };
  const sessionCells = [
    [session.claims, t("statClaims")],
    [session.points, t("statPoints")],
    [formatDuration(Math.floor(session.minutes)), t("statTime")],
  ];
  $("sessionStats").replaceChildren(...sessionCells.map(([value, label]) => el("div", { className: "stat" }, el("b", { textContent: String(value) }), el("span", { textContent: label }))));
  $("stats").replaceChildren(...cells.map(([value, label]) => el("div", { className: "stat" }, el("b", { textContent: String(value) }), el("span", { textContent: label }))));
  const history = data.history ?? [];
  const historyView = paged("history", history, $("historyPager"));
  $("history").replaceChildren(
    ...historyView.rows.map((entry) =>
      el(
        "li",
        {},
        el("span", { textContent: `${LABEL[entry.platform] ?? entry.platform} · ${entry.kind === "points" ? t("pointsEntry") : entry.text}` }),
        el("span", { className: "when", textContent: formatDate(entry.time) }),
      ),
    ),
  );
  $("historyEmpty").hidden = history.length > 0;
}

function renderSettings() {
  $("claimDrops").checked = data.claimDrops !== false;
  $("points").checked = data.points !== false;
  $("notify").checked = data.notify !== false;
  for (const option of $("claimMinutes").options) option.textContent = t("minutes", { n: option.value });
  $("claimMinutes").value = String(data.claimMinutes ?? 15);
  $("mature").checked = data.mature !== false;
  $("quality").value = data.quality ?? "auto";
  $("quality").querySelector('[value="auto"]').textContent = t("qualityAuto");
  $("quality").querySelector('[value="lowest"]').textContent = t("qualityLowest");
  const schedule = data.schedule ?? { enabled: false, from: 22, to: 8 };
  $("scheduleOn").checked = schedule.enabled;
  $("scheduleFrom").value = String(schedule.from);
  $("scheduleTo").value = String(schedule.to);
  for (const [id, value] of [["webhook", data.webhook ?? ""], ["blocked", (data.blocked ?? []).join(", ")], ["preferred", (data.preferred ?? []).join(", ")]]) {
    if (document.activeElement !== $(id)) $(id).value = value;
  }
  $("language").value = language;
}

function fillHours() {
  for (const id of ["scheduleFrom", "scheduleTo"]) {
    $(id).replaceChildren(...Array.from({ length: 24 }, (_, hour) => el("option", { value: String(hour), textContent: `${String(hour).padStart(2, "0")}:00` })));
  }
}

const parseChannels = (text) => [...new Set(text.split(",").map((name) => name.trim().toLowerCase().replace(/^@/, "")).filter(Boolean))];

function translateStatic() {
  document.documentElement.lang = language;
  for (const node of document.querySelectorAll("[data-i18n]")) node.textContent = t(node.dataset.i18n);
  for (const node of document.querySelectorAll("[data-i18n-title]")) node.title = t(node.dataset.i18nTitle);
  for (const node of document.querySelectorAll("[data-i18n-placeholder]")) node.placeholder = t(node.dataset.i18nPlaceholder);
}

const proActive = () => isPro(data.license);

function applyTheme() {
  const [accent, strong] = THEMES[proActive() ? data.theme : DEFAULT_THEME] ?? THEMES[DEFAULT_THEME];
  document.documentElement.style.setProperty("--accent", accent);
  document.documentElement.style.setProperty("--accent-strong", strong);
}

function showLicenseMessage(key) {
  $("licenseMessage").textContent = key ? t(key) : "";
  $("licenseMessage").hidden = !key;
}

function renderPro() {
  const pro = proActive();
  $("licenseForm").hidden = pro;
  $("licenseActive").hidden = !pro;
  $("licenseKey").disabled = !proAvailable();
  $("licenseActivate").disabled = !proAvailable();
  $("plans").hidden = pro || !proAvailable();
  $("licenseManage").hidden = data.license?.plan !== "subscription";
  $("proFeatures").classList.toggle("locked", !pro);
  $("proFeatures").inert = !pro;
  $("proFeatures").title = pro ? "" : t("proLocked");
  if (!proAvailable() && !pro) showLicenseMessage("proUnavailable");
  $("theme").replaceChildren(...Object.keys(THEMES).map((name) => el("option", { value: name, textContent: t(`theme${name[0].toUpperCase()}${name.slice(1)}`) })));
  $("theme").value = data.theme in THEMES ? data.theme : DEFAULT_THEME;
  $("newGameAlerts").checked = Boolean(data.newGameAlerts);
}

const csvCell = (value) => {
  const text = String(value ?? "");
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
};

function exportCsv() {
  if (!proActive()) return;
  const rows = [["type", "platform", "name", "value", "time"]];
  for (const entry of data.history ?? []) rows.push(["claim", entry.platform, entry.text, entry.kind, new Date(entry.time).toISOString()]);
  for (const [key, count] of Object.entries(data.gameStats ?? {})) {
    const split = key.indexOf(":");
    rows.push(["game", key.slice(0, split), gameName(key.slice(0, split), key.slice(split + 1)), count, ""]);
  }
  const blob = new Blob([rows.map((row) => row.map(csvCell).join(",")).join("\r\n")], { type: "text/csv" });
  const link = el("a", { href: URL.createObjectURL(blob), download: "dropwarden.csv" });
  link.click();
  URL.revokeObjectURL(link.href);
}

async function openBillingPortal() {
  const button = $("licenseManage");
  button.disabled = true;
  try {
    const response = await fetch(`${PRO.apiUrl}/portal`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: data.license.key }), signal: AbortSignal.timeout(LICENSE_REQUEST_TIMEOUT_MS) });
    if (response.status === 404) return showLicenseMessage("proInvalid");
    const body = await response.json();
    if (!response.ok || new URL(body.url).origin !== BILLING_PORTAL_ORIGIN) throw new Error("portal");
    api.tabs.create({ url: body.url });
  } catch {
    showLicenseMessage("proNetwork");
  } finally {
    button.disabled = false;
  }
}

async function activate() {
  $("licenseActivate").disabled = true;
  showLicenseMessage(null);
  const result = await api.runtime.sendMessage({ type: "activateLicense", key: $("licenseKey").value });
  $("licenseActivate").disabled = !proAvailable();
  if (!result?.ok) showLicenseMessage(result?.reason === "network" ? "proNetwork" : result?.reason === "unavailable" ? "proUnavailable" : "proInvalid");
  else if (!result.valid) showLicenseMessage(result.used ? "proUsed" : "proInvalid");
  else $("licenseKey").value = "";
}

function renderGroups() {
  for (const tab of document.querySelectorAll(".subtab")) tab.classList.toggle("active", tab.dataset.group === group);
  for (const card of document.querySelectorAll("#view-settings [data-group]:not(.subtab)")) card.hidden = card.dataset.group !== group;
}

function render() {
  language = LANGUAGES[data.language] ? data.language : DEFAULT_LANGUAGE;
  translateStatic();
  renderTabs();
  renderPanel();
  renderNow();
  renderQueue();
  renderDrops();
  renderActivity();
  renderSettings();
  renderPro();
  renderGroups();
  applyTheme();
}

async function refresh() {
  data = await read();
  render();
}

async function move(index, delta) {
  const queue = [...data[platform]];
  [queue[index], queue[index + delta]] = [queue[index + delta], queue[index]];
  await write({ [platform]: queue });
}

async function remove(index) {
  await write({ [platform]: data[platform].filter((_, position) => position !== index) });
}

async function add(slug) {
  if (!(data[platform] ?? []).includes(slug)) await write({ [platform]: [...(data[platform] ?? []), slug] });
  $("search").value = "";
  closeOptions();
}

function closeOptions() {
  $("options").hidden = true;
  matches = [];
}

function renderOptions() {
  const query = normalize($("search").value.trim());
  const list = $("options");
  const queued = new Set(data[platform] ?? []);
  matches = gamesOf().filter((game) => !queued.has(game.slug) && normalize(game.name).includes(query));
  cursor = 0;
  list.replaceChildren();
  if (matches.length === 0) {
    list.append(el("li", { className: "none", textContent: gamesOf().length === 0 ? t("listEmpty") : t("noMatch") }));
  }
  matches.slice(0, MAX_OPTIONS).forEach((game, index) => {
    const item = el("li", { className: index === cursor ? "active" : "", onmousedown: (event) => { event.preventDefault(); add(game.slug); } }, game.name);
    if (game.publisher) item.append(el("small", { textContent: game.publisher }));
    list.append(item);
  });
  list.hidden = false;
}

function moveCursor(delta) {
  const items = [...$("options").querySelectorAll("li:not(.none)")];
  if (items.length === 0) return;
  items[cursor]?.classList.remove("active");
  cursor = (cursor + delta + items.length) % items.length;
  items[cursor].classList.add("active");
  items[cursor].scrollIntoView({ block: "nearest" });
}

function fillLanguages() {
  $("language").replaceChildren(...Object.entries(LANGUAGES).map(([code, name]) => el("option", { value: code, textContent: name })));
}

function bind() {
  for (const tab of document.querySelectorAll(".tab")) {
    tab.onclick = () => {
      platform = tab.dataset.platform;
      closeOptions();
      render();
    };
  }
  for (const item of document.querySelectorAll(".nav-item")) {
    item.onclick = () => {
      for (const other of document.querySelectorAll(".nav-item")) other.classList.toggle("active", other === item);
      for (const view of document.querySelectorAll(".view")) view.hidden = view.id !== `view-${item.dataset.view}`;
    };
  }
  for (const tab of document.querySelectorAll(".subtab")) {
    tab.onclick = () => {
      group = tab.dataset.group;
      renderGroups();
    };
  }
  $("platformOn").onchange = (event) => write({ active: { ...data.active, [platform]: event.target.checked } });
  $("auto").onchange = (event) => write({ auto: { ...data.auto, [platform]: event.target.checked } });
  $("refresh").onclick = () => api.runtime.sendMessage({ type: "refreshCatalog", platform });
  $("skip").onclick = () => api.runtime.sendMessage({ type: "skip" });
  $("clearHistory").onclick = () => write({ history: [] });
  $("claimDrops").onchange = (event) => write({ claimDrops: event.target.checked });
  $("points").onchange = (event) => write({ points: event.target.checked });
  $("mature").onchange = (event) => write({ mature: event.target.checked });
  $("quality").onchange = (event) => write({ quality: event.target.value });
  $("webhook").onchange = (event) => write({ webhook: event.target.value.trim() });
  $("blocked").onchange = (event) => write({ blocked: parseChannels(event.target.value) });
  $("preferred").onchange = (event) => write({ preferred: parseChannels(event.target.value) });
  const saveSchedule = () => write({ schedule: { enabled: $("scheduleOn").checked, from: Number($("scheduleFrom").value), to: Number($("scheduleTo").value) } });
  for (const id of ["scheduleOn", "scheduleFrom", "scheduleTo"]) $(id).onchange = saveSchedule;
  $("refreshProgress").onclick = () => api.runtime.sendMessage({ type: "refreshProgress" });
  $("language").onchange = (event) => write({ language: event.target.value });
  $("licenseActivate").onclick = activate;
  $("licenseKey").onkeydown = (event) => { if (event.key === "Enter") activate(); };
  $("licenseRemove").onclick = () => api.runtime.sendMessage({ type: "removeLicense" });
  for (const button of document.querySelectorAll(".plan")) button.onclick = () => api.tabs.create({ url: `${PRO.apiUrl}/checkout?plan=${button.dataset.plan}` });
  $("licenseManage").onclick = openBillingPortal;
  $("theme").onchange = (event) => write({ theme: event.target.value });
  $("newGameAlerts").onchange = (event) => write({ newGameAlerts: event.target.checked });
  $("exportCsv").onclick = exportCsv;
  $("notify").onchange = (event) => write({ notify: event.target.checked });
  $("claimMinutes").onchange = (event) => write({ claimMinutes: Number(event.target.value) });
  const search = $("search");
  search.onfocus = renderOptions;
  search.oninput = renderOptions;
  search.onblur = closeOptions;
  search.onkeydown = (event) => {
    if (event.key === "ArrowDown") moveCursor(1);
    else if (event.key === "ArrowUp") moveCursor(-1);
    else if (event.key === "Enter" && matches[cursor]) add(matches[cursor].slug);
    else if (event.key === "Escape") closeOptions();
    else return;
    event.preventDefault();
  };
}

api.storage.onChanged.addListener(() => {
  refresh();
});

fillLanguages();
fillHours();
bind();
refresh();
