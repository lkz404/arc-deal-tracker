import { buildFeed, categoryTiles, groupCards, newsEvents, usableItems } from "./feed.js";
import { activeCount, cleanFilters, matchesSearch, readFilters, toQuery } from "./filters.js";
import { availableSizes, describeSize, isSizeKey, parseSize } from "./sizes.js";

const DEAL_PCT = 20;
const PAGE = 40;
const FEED_PREVIEW = 12;
const POLL_MS = 60_000;
const PREFS_KEY = "deal-tracker:sizes";
const FILTERS_KEY = "deal-tracker:filters";
const SUMMARY_SIZES = 8;
const STORES = { outlet: "Outlet", resale: "ReBird" };
const TITLE = document.title;

const $ = (id) => document.getElementById(id);
const filters = $("filters");
const sizesPanel = $("sizes-panel");

let items = [];
let status = null;
let loaded = false; // true after the first successful response
let connected = true;
let loadedAt = 0;
let clockSkew = 0; // server time minus browser time
let shown = PAGE;
let seenEvents = null;
const pending = new Set(); // keys of listings with news the visitor hasn't dismissed
const expanded = new Set(); // feed sections showing everything
const prefs = loadPrefs();

const now = () => Date.now() + clockSkew;
const clock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const whole = new Intl.NumberFormat("en-US");
const unique = (values) => [...new Set(values.filter(Boolean))];
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function loadPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");
    return {
      gender: ["men", "women"].includes(saved.gender) ? saved.gender : "both",
      sizes: new Set(Array.isArray(saved.sizes) ? saved.sizes.filter(isSizeKey) : []),
    };
  } catch {
    return { gender: "both", sizes: new Set() };
  }
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ gender: prefs.gender, sizes: [...prefs.sizes] }));
  } catch {
    $("announce").textContent = "This browser won't save your sizes. They'll last until you close the page.";
  }
}

function ago(t) {
  const min = Math.max(0, Math.floor((now() - t) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hours = Math.floor(min / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.floor(hours / 24)} days ago`;
}

// Store data is untrusted, so everything goes in as text, never as HTML.
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const httpsOnly = (url) => (typeof url === "string" && url.startsWith("https://") ? url : "");

// ---------- Cards ----------

function buildCard(c, heading) {
  const node = el("a", c.discountPct > DEAL_PCT ? "card deal" : "card");
  node.href = httpsOnly(c.url);
  node.target = "_blank";
  node.rel = "noopener noreferrer";

  const media = el("div", "media");
  if (httpsOnly(c.image)) {
    const img = el("img");
    img.src = c.image;
    img.alt = "";
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    img.addEventListener("error", () => img.replaceWith(el("span", "no-photo", "Photo unavailable")));
    media.append(img);
  } else {
    media.append(el("span", "no-photo", "Photo unavailable"));
  }
  // Rounded down, so a discount is never overstated.
  const off = c.discountPct >= 1 ? `${Math.floor(c.discountPct)}%` : "";
  if (off) media.append(el("span", "off", `${off} off`));

  const news = [
    c.newAt !== null && `NEW · ${ago(c.newAt)}`,
    c.dropFrom !== null && `Price drop · was ${money.format(c.dropFrom)}`,
  ].filter(Boolean);

  const body = el("div", "body");
  if (c.newAt !== null) body.append(el("p", "eyebrow", `New · ${ago(c.newAt)}`));
  if (c.dropFrom !== null) body.append(el("p", "eyebrow", news.at(-1)));

  // "Other" is this tracker's stand-in for listings a store hasn't categorised.
  const category = c.category === "Other" ? "" : c.category;

  const price = el("p", "price");
  if (c.originalPrice > c.price) price.append(el("s", "", money.format(c.originalPrice)));
  price.append(el("strong", "", money.format(c.price)));

  const sizes = el("ul", "sizes");
  for (const size of c.sizes) {
    const chip = el("li", "", size);
    if (c.mine.has(size)) chip.classList.add("mine");
    if (c.newSizes.has(size)) chip.classList.add("fresh");
    sizes.append(chip);
  }

  const spokenSizes = c.sizes.map((s) =>
    [s, c.mine.has(s) && "your size", c.newSizes.has(s) && "newly added"].filter(Boolean).join(", "),
  );
  node.setAttribute(
    "aria-label",
    [
      c.name,
      category,
      c.color,
      `${money.format(c.price)}${c.originalPrice > c.price ? `, was ${money.format(c.originalPrice)}, ${off} off` : ""}`,
      ...news,
      `${STORES[c.source]}${c.condition ? `, ${c.condition} condition` : ""}`,
      spokenSizes.length ? `Sizes: ${spokenSizes.join("; ")}` : null,
      "Opens the store in a new tab",
    ].filter(Boolean).join(". "),
  );

  body.append(
    el(heading, "title", c.name),
    el("p", "color", [category, c.color].filter(Boolean).join(" · ")),
    price,
    sizes,
    el("p", "store", [STORES[c.source], c.condition].filter(Boolean).join(" · ")),
  );
  node.append(media, body);
  return node;
}

// Unchanged cards keep their element, so images don't reload on every refresh.
let cardCache = new Map();
let nextCache = new Map();

function cardNode(c, area, heading) {
  const id = `${area}|${c.id}`;
  const signature = JSON.stringify([
    c.name, c.category, c.color, c.image, c.originalPrice, c.discountPct, c.sizes, [...c.mine], [...c.newSizes],
    c.newAt === null ? null : ago(c.newAt), c.dropFrom,
  ]);
  const old = cardCache.get(id);
  const node = old?.signature === signature ? old.node : buildCard(c, heading);
  node.dataset.focusId = id;
  nextCache.set(id, { node, signature });
  return node;
}

function grid(cards, area, heading) {
  const node = el("div", "grid");
  node.append(...cards.map((c) => cardNode(c, area, heading)));
  return node;
}

/** Whether a store check has succeeded, so an empty list means there really are no deals. */
const checked = () => Boolean(status?.sources.some((s) => s.lastSuccessAt));

// ---------- 24-hour feed ----------

function feedSection(name, title, cards, emptyText) {
  const section = el("div", "feed-section");
  if (title) {
    const h = el("h3", "", title);
    h.append(" ", el("span", "count", String(cards.length)));
    section.append(h);
  }
  if (!cards.length) {
    section.append(el("p", "empty", emptyText));
    return section;
  }
  const open = expanded.has(name);
  section.append(grid(open ? cards : cards.slice(0, FEED_PREVIEW), name, title ? "h4" : "h3"));
  if (cards.length > FEED_PREVIEW) {
    const toggle = el("button", "more", open ? "Show fewer" : `Show all ${cards.length}`);
    toggle.type = "button";
    toggle.dataset.focusId = `toggle|${name}`;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.addEventListener("click", () => {
      if (open) expanded.delete(name);
      else expanded.add(name);
      render();
      if (open) $("feed").scrollIntoView();
    });
    section.append(toggle);
  }
  return section;
}

function renderFeed(cards) {
  const { mine, others } = buildFeed(cards);
  const total = mine.length + others.length;
  const hasSizes = activePicks().length > 0;
  const note = $("feed-note");
  note.hidden = true;
  $("feed-key").hidden = !total;

  if (!loaded) {
    return [el("p", "empty", connected ? "Loading deals…" : "Deals haven't loaded yet.")];
  }
  if (!items.length) {
    const text = checked()
      ? "No recent listings right now."
      : "Waiting for the first store check to finish. This takes about a minute.";
    return [el("p", "empty", text)];
  }
  if (!total) {
    const last = Math.max(0, ...items.filter((i) => !i.isBaseline).map((i) => i.firstSeenAt));
    return [el("p", "empty", `Nothing new or reduced in the last 24 hours.${last ? ` Last new item: ${ago(last)}.` : ""}`)];
  }
  if (!hasSizes) {
    note.textContent = "Choose your sizes above to see your matches first.";
    note.hidden = false;
    return [feedSection("all-news", "", others, "")];
  }
  return [
    feedSection("mine", "In your sizes", mine, "Nothing new or reduced in your sizes right now."),
    ...(others.length ? [feedSection("others", "Also new or reduced", others, "")] : []),
  ];
}

// ---------- All listings ----------

const filterValues = () => cleanFilters(Object.fromEntries(new FormData(filters)));

/** Adds a saved choice to a list the store data hasn't filled yet (or no longer contains). */
function ensureOption(select, value) {
  if (value && ![...select.options].some((o) => o.value === value)) {
    select.add(new Option(isSizeKey(value) ? describeSize(value) : value, value));
  }
}

function applyFilters(values) {
  for (const [name, value] of Object.entries(values)) {
    const control = filters.elements[name];
    if (control.type === "checkbox") control.checked = true;
    else {
      if (control.options) ensureOption(control, value);
      control.value = value;
    }
  }
}

const addressFor = (values) => location.pathname + toQuery(values) + location.hash;

function rememberFilters() {
  const values = filterValues();
  history.replaceState(null, "", addressFor(values));
  try {
    localStorage.setItem(FILTERS_KEY, JSON.stringify(values));
  } catch {
    // The address bar still holds them, so a reload keeps the choices.
  }
}

function savedFilters() {
  try {
    return localStorage.getItem(FILTERS_KEY);
  } catch {
    return null;
  }
}

function filtersChanged() {
  shown = PAGE;
  rememberFilters();
  render();
}

/** Resets everything that narrows the list; the chosen sort order stays. */
function clearFilters() {
  const sort = filters.elements.sort.value;
  filters.reset();
  filters.elements.sort.value = sort;
  filtersChanged();
  filters.elements.source.focus();
}

const sorters = {
  discount: (a, b) => b.discountPct - a.discountPct || b.firstSeenAt - a.firstSeenAt,
  newest: (a, b) => b.firstSeenAt - a.firstSeenAt || b.discountPct - a.discountPct,
  price: (a, b) => a.price - b.price,
};

function matchesFilters() {
  const f = Object.fromEntries(new FormData(filters));
  return (c) =>
    (!f.source || c.source === f.source) &&
    (!f.gender || c.gender === f.gender || c.gender === "unisex") &&
    (!f.category || c.category === f.category) &&
    (!f.size || c.sizes.some((raw) => parseSize(raw, c).includes(f.size))) &&
    (!f.condition || c.condition === f.condition) &&
    (!f.deals || c.discountPct > DEAL_PCT) &&
    matchesSearch(c, f.q);
}

// ---------- Category tiles and header shortcuts ----------

let tileSignature = "";
function renderTiles() {
  const tiles = categoryTiles(items);
  const signature = JSON.stringify(tiles);
  if (signature !== tileSignature) {
    tileSignature = signature;
    $("tiles").replaceChildren(
      ...tiles.map(({ category, image }) => {
        const button = el("button", "tile");
        button.type = "button";
        button.dataset.filter = "category";
        button.dataset.value = category;
        button.dataset.focusId = `tile|${category}`;
        const photo = el("span", "tile-photo");
        if (httpsOnly(image)) {
          const img = el("img");
          img.src = image;
          img.alt = "";
          img.loading = "lazy";
          img.referrerPolicy = "no-referrer";
          img.addEventListener("error", () => img.remove());
          photo.append(img);
        }
        button.append(photo, el("span", "tile-name", category));
        return button;
      }),
    );
  }
  for (const button of document.querySelectorAll("button[data-filter]")) {
    const on = filters.elements[button.dataset.filter].value === button.dataset.value;
    button.setAttribute("aria-pressed", String(on));
  }
}

/** A tile or header shortcut sets its filter; pressing it again takes the filter off. */
function pickShortcut(button) {
  const { filter, value } = button.dataset;
  const control = filters.elements[filter];
  const on = control.value !== value;
  if (on) ensureOption(control, value);
  control.value = on ? value : "";
  filtersChanged();
}

function renderAll(cards) {
  const all = cards.filter(matchesFilters()).sort(sorters[filters.elements.sort.value]);
  $("all-count").textContent = items.length ? `${whole.format(all.length)} ${all.length === 1 ? "listing" : "listings"}` : "";
  $("more").hidden = all.length <= shown;
  const on = activeCount(filterValues());
  $("clear-filters").hidden = !on;
  $("clear-filters").textContent = `Clear ${plural(on, "filter")}`;
  if (all.length) return all.slice(0, shown).map((c) => cardNode(c, "all", "h3"));
  if (loaded && items.length) {
    const box = el("div", "empty");
    const clear = el("button", "", "Clear filters");
    clear.type = "button";
    clear.addEventListener("click", clearFilters);
    box.append(el("p", "", "No listings match these filters."), clear);
    return [box];
  }
  const text = !loaded
    ? connected ? "Loading listings…" : "Listings haven't loaded yet."
    : checked() ? "No recent listings right now." : "No listings yet.";
  return [el("p", "empty", text)];
}

function render() {
  const focusId = document.activeElement?.dataset?.focusId;
  const cards = groupCards(items, prefs, now());
  nextCache = new Map();
  $("feed-body").replaceChildren(...renderFeed(cards));
  $("all").replaceChildren(...renderAll(cards));
  renderTiles();
  cardCache = nextCache;
  // Replacing the lists drops keyboard focus, so put it back where it was.
  if (focusId) document.querySelector(`[data-focus-id="${CSS.escape(focusId)}"]`)?.focus({ preventScroll: true });
  renderToast(cards);
}

// ---------- My sizes ----------

/** Saved sizes that apply to who you shop for, in picker order. */
function activePicks() {
  const order = availableSizes(items).flatMap((g) => g.values.map((v) => `${g.prefix}:${v}`));
  const hidden = { men: "fw:", women: "fm:" }[prefs.gender];
  return [...prefs.sizes]
    .filter((key) => !hidden || !key.startsWith(hidden))
    .sort((a, b) => order.indexOf(a) - order.indexOf(b));
}

function renderSummary() {
  const picks = activePicks();
  const who = { men: "Men's", women: "Women's", both: "Men's and women's" }[prefs.gender];
  $("sizes-summary").textContent = picks.length
    ? `My sizes: ${picks.slice(0, SUMMARY_SIZES).map(describeSize).join(", ")}${
        picks.length > SUMMARY_SIZES ? ` and ${picks.length - SUMMARY_SIZES} more` : ""
      } (${who})`
    : "No sizes saved yet";
  const open = !sizesPanel.hidden;
  $("sizes-toggle").textContent = open ? "Close" : picks.length ? "Edit my sizes" : "Choose my sizes";
  $("sizes-toggle").setAttribute("aria-expanded", String(open));
}

let panelSignature = "";
function renderSizeOptions() {
  const groups = availableSizes(items);
  const signature = JSON.stringify([prefs.gender, groups.map((g) => g.values)]);
  fillSizeFilter(groups);
  if (signature === panelSignature) return;
  panelSignature = signature;
  const focused = document.activeElement?.value;
  const hadFocus = $("size-groups").contains(document.activeElement);
  $("size-groups").replaceChildren(
    ...groups
      .filter((g) => !g.gender || prefs.gender === "both" || prefs.gender === g.gender)
      .map((group) => {
        const set = el("fieldset");
        const chips = el("div", "chips");
        for (const value of group.values) {
          const label = el("label");
          const input = el("input");
          input.type = "checkbox";
          input.name = "size";
          input.value = `${group.prefix}:${value}`;
          input.checked = prefs.sizes.has(input.value);
          label.append(input, el("span", "", value));
          chips.append(label);
        }
        set.append(el("legend", "", group.label), chips);
        return set;
      }),
  );
  if (hadFocus) sizesPanel.querySelector(`input[value="${CSS.escape(focused)}"]`)?.focus();
}

function fillSizeFilter(groups) {
  const select = filters.elements.size;
  const signature = JSON.stringify(groups.map((g) => g.values));
  if (select.dataset.signature === signature) return;
  select.dataset.signature = signature;
  const current = select.value;
  select.replaceChildren(
    select.options[0] ?? new Option("All", ""),
    ...groups.map((group) => {
      const options = el("optgroup");
      options.label = group.label;
      // The closed control shows the option text alone, so footwear says which kind it is.
      options.append(...group.values.map((v) => new Option(`${group.short}${v}`, `${group.prefix}:${v}`)));
      return options;
    }),
  );
  ensureOption(select, current);
  select.value = current;
}

function setPanel(open) {
  sizesPanel.hidden = !open;
  renderSummary();
}

sizesPanel.addEventListener("change", (e) => {
  const input = e.target;
  if (input.name === "gender") prefs.gender = input.value;
  else if (input.checked) prefs.sizes.add(input.value);
  else prefs.sizes.delete(input.value);
  savePrefs();
  renderSizeOptions();
  renderSummary();
  render();
});
sizesPanel.addEventListener("submit", (e) => e.preventDefault());
$("sizes-toggle").addEventListener("click", () => setPanel(sizesPanel.hidden));
$("sizes-done").addEventListener("click", () => {
  setPanel(false);
  $("sizes-toggle").focus();
});
$("sizes-clear").addEventListener("click", () => {
  prefs.sizes.clear();
  savePrefs();
  for (const input of sizesPanel.querySelectorAll('input[type="checkbox"]')) input.checked = false;
  renderSummary();
  render();
});
sizesPanel.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  setPanel(false);
  $("sizes-toggle").focus();
});

// ---------- Popup for news that arrives while the page is open ----------

function renderToast(cards) {
  const { mine, others } = buildFeed(cards.filter((c) => c.keys.some((k) => pending.has(k))));
  const count = mine.length + others.length;
  $("toast").hidden = !count;
  document.body.classList.toggle("has-toast", count > 0);
  document.title = count ? `(${count}) ${TITLE}` : TITLE;
  if (!count) return;
  const inSizes = activePicks().length ? `, ${mine.length} in your sizes` : "";
  const text = `${plural(count, "new update")}${inSizes}. View`;
  if ($("toast-view").textContent !== text) {
    $("toast-view").textContent = text;
    $("announce").textContent = text.replace(". View", "");
  }
}

function dismissToast() {
  pending.clear();
  $("toast").hidden = true;
  document.body.classList.remove("has-toast");
  $("toast-view").textContent = "";
  document.title = TITLE;
}

$("toast-view").addEventListener("click", () => {
  dismissToast();
  $("feed").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  $("feed").focus({ preventScroll: true });
});
$("toast-close").addEventListener("click", dismissToast);

// ---------- Status and loading ----------

function renderStatus() {
  const offline = $("offline");
  offline.hidden = connected;
  if (!connected) {
    const text = loaded
      ? `Can't reach the tracker. Showing what loaded ${ago(loadedAt)}; it may be out of date.`
      : "Can't reach the tracker, so no deals have loaded. Check that it's running; this page keeps trying.";
    if ($("offline-text").textContent !== text) $("offline-text").textContent = text;
    $("next").textContent = "Not connected";
  }
  if (!status) return;
  $("sources").replaceChildren(
    ...Object.entries(STORES).map(([source, label]) => {
      const run = status.sources.find((s) => s.source === source);
      const state = !connected ? "wait" : run ? (run.ok ? "ok" : "bad") : "wait";
      let text = `${label}: first check running`;
      const until = status.cooldowns?.[source];
      if (until > now()) {
        // The store told the tracker to slow down, so it isn't asked again until then.
        text = `${label}: rate limited, next try ${clock.format(until)}` +
          (run?.lastSuccessAt ? `, data from ${ago(run.lastSuccessAt)}` : "");
      } else if (run?.ok) text = `${label}: updated ${ago(run.finishedAt)}`;
      else if (run) {
        text = `${label}: last check failed` + (run.lastSuccessAt ? `, data from ${ago(run.lastSuccessAt)}` : "");
      }
      const li = el("li", state, text);
      if (run && !run.ok) li.title = run.error ?? "";
      return li;
    }),
  );
  if (!connected) return;
  // A fixed clock time, not a countdown: it only changes when a check finishes.
  $("next").textContent =
    !status.nextRunAt || status.running
      ? "Checking stores now…"
      : `Next check at ${clock.format(status.nextRunAt)}`;
}

async function getJson(url) {
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function fillOptions(name, values) {
  const select = filters.elements[name];
  const current = select.value;
  if (current && !values.includes(current)) values = [current, ...values];
  if ([...select.options].slice(1).map((o) => o.value).join("\n") === values.join("\n")) return;
  select.replaceChildren(select.options[0], ...values.map((v) => new Option(v, v)));
  select.value = current;
}

let loading = false;
async function refresh() {
  if (loading) return;
  loading = true;
  $("retry").setAttribute("aria-disabled", "true");
  $("retry").textContent = "Trying…";
  try {
    const [nextStatus, nextItems] = await Promise.all([getJson("/api/status"), getJson("/api/items")]);
    const usable = usableItems(nextItems);
    if (!Array.isArray(nextStatus?.sources)) throw new Error("unexpected reply: no status");
    status = nextStatus;
    clockSkew = Number.isFinite(status.now) ? status.now - Date.now() : 0;
    items = usable;
    connected = true;

    const events = newsEvents(items, now());
    // News already there on the first non-empty load is in the feed; only later news pops up.
    if (seenEvents) for (const e of events) if (!seenEvents.has(e.id)) pending.add(e.key);
    if (items.length) seenEvents = new Set([...(seenEvents ?? []), ...events.map((e) => e.id)]);

    loaded = true;
    loadedAt = now();
    fillOptions("category", unique(items.map((i) => i.category)).sort());
    fillOptions("condition", unique(items.map((i) => i.condition)).sort());
    renderSizeOptions();
    renderSummary();
  } catch (err) {
    console.warn("refresh failed", err);
    connected = false;
  } finally {
    loading = false;
    $("retry").removeAttribute("aria-disabled");
    $("retry").textContent = "Try again";
    renderStatus();
    render();
  }
}

let typing;
filters.addEventListener("input", (e) => {
  clearTimeout(typing);
  // Wait for a pause in typing before redrawing thousands of listings.
  if (e.target.name === "q") typing = setTimeout(filtersChanged, 180);
  else filtersChanged();
});
filters.addEventListener("submit", (e) => e.preventDefault());
$("clear-filters").addEventListener("click", clearFilters);
$("more").addEventListener("click", () => {
  shown += PAGE;
  render();
});
$("retry").addEventListener("click", () => void refresh());
$("tiles").addEventListener("click", (e) => {
  const tile = e.target.closest("button[data-filter]");
  if (tile) pickShortcut(tile);
});
for (const button of document.querySelectorAll(".shortcuts button")) {
  button.addEventListener("click", () => {
    pickShortcut(button);
    $("shop").scrollIntoView();
  });
}

// Another tab changed the saved sizes.
window.addEventListener("storage", (e) => {
  if (e.key !== PREFS_KEY && e.key !== null) return;
  Object.assign(prefs, loadPrefs());
  sizesPanel.elements.gender.value = prefs.gender;
  for (const input of sizesPanel.querySelectorAll('input[type="checkbox"]')) input.checked = prefs.sizes.has(input.value);
  renderSizeOptions();
  renderSummary();
  render();
});

sizesPanel.elements.gender.value = prefs.gender;
renderSizeOptions();
renderSummary();
applyFilters(readFilters(location.search, savedFilters()));
history.replaceState(null, "", addressFor(filterValues()));
render();

// Poll faster until both stores have reported once (or while disconnected), then every minute.
let lastPoll = 0;
setInterval(() => {
  renderStatus();
  const settled = connected && status?.sources.length === 2;
  if (Date.now() - lastPoll >= (settled ? POLL_MS : 5_000)) {
    lastPoll = Date.now();
    void refresh();
  }
}, 1000);
function refreshNow() {
  lastPoll = Date.now();
  void refresh();
}
// Phones pause background tabs, so check as soon as the page is looked at or back online.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && Date.now() - lastPoll > 15_000) refreshNow();
});
window.addEventListener("online", refreshNow);
refreshNow();
