// Price history tab: search for a model (all colours together) and see what it has cost.
// Store data is untrusted, so everything goes in as text, never as HTML.
const $ = (id) => document.getElementById(id);
const DAY = 86_400_000;
const STORES = { outlet: "Outlet", resale: "ReBird" };
const RANGES = [["3M", 91], ["6M", 182], ["1Y", 365]];
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const monthName = new Intl.DateTimeFormat("en-US", { month: "short" });
const SVG = "http://www.w3.org/2000/svg";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function svg(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}
const httpsOnly = (url) => (typeof url === "string" && url.startsWith("https://") ? url : "");
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// ---------- Search and cards ----------

const PAGE = 48;
const form = $("model-search");
let list = [];
let total = 0;
let request = 0;
let loadError = false;

async function load(append) {
  const mine = ++request;
  const q = form.elements.q.value.trim();
  try {
    const res = await fetch(`/api/models?q=${encodeURIComponent(q)}&offset=${append ? list.length : 0}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (mine !== request) return; // a newer search has replaced this one
    if (!Array.isArray(data?.models)) throw new Error("unexpected reply");
    list = append ? [...list, ...data.models] : data.models;
    total = Number(data.total) || 0;
    loadError = false;
  } catch (err) {
    if (mine !== request) return;
    console.warn("models failed", err);
    loadError = true;
  }
  renderList(q);
}

function modelCard(m) {
  const node = el("button", "card model-card");
  node.type = "button";
  node.dataset.key = m.key;

  const media = el("div", "media");
  if (httpsOnly(m.image)) {
    const img = el("img");
    img.src = m.image;
    img.alt = "";
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    img.addEventListener("error", () => img.replaceWith(el("span", "no-photo", "Photo unavailable")));
    media.append(img);
  } else {
    media.append(el("span", "no-photo", "Photo unavailable"));
  }

  const nowPrices = [m.outlet?.price, m.resale?.price].filter(Number.isFinite);
  const now = nowPrices.length ? Math.min(...nowPrices) : null;
  const atLow = now !== null && m.low !== null && m.points > 1 && now <= m.low;

  const body = el("div", "body");
  if (atLow) body.append(el("p", "eyebrow", "At its 1-year low"));
  body.append(el("h3", "title", m.name));
  if (m.category) body.append(el("p", "color", m.category));

  const price = el("p", "price");
  if (now === null) price.append(el("span", "color", "Not listed right now"));
  else {
    const retail = Math.max(m.outlet?.retail ?? 0, m.resale?.retail ?? 0);
    if (retail > now) price.append(el("s", "", money.format(retail)));
    price.append(el("strong", "", money.format(now)));
  }
  body.append(price);

  const stores = Object.entries(STORES)
    .filter(([source]) => m[source])
    .map(([source, label]) => `${label} ${money.format(m[source].price)}`);
  if (stores.length) body.append(el("p", "store", stores.join(" · ")));
  body.append(
    el("p", "store", m.points > 0 && m.low !== null
      ? `1-year range ${money.format(m.low)} to ${money.format(m.high)}`
      : "No price history yet"),
  );

  node.append(media, body);
  node.setAttribute(
    "aria-label",
    [m.name, now === null ? "Not listed right now" : `Now ${money.format(now)}`, atLow && "At its 1-year low", "Opens price history"]
      .filter(Boolean).join(". "),
  );
  return node;
}

function renderList(q) {
  $("models-count").textContent = loadError && !list.length ? "" : `${total.toLocaleString("en-US")} ${total === 1 ? "model" : "models"}`;
  $("models-more").hidden = list.length >= total;
  const grid = $("models-grid");
  if (loadError && !list.length) {
    grid.replaceChildren(el("p", "empty", "Can't reach the tracker, so models haven't loaded."));
  } else if (!list.length) {
    grid.replaceChildren(el("p", "empty", q ? `No model matches "${q}". Try fewer words.` : "No models yet. They appear after the first store check."));
  } else {
    grid.replaceChildren(...list.map(modelCard));
  }
}

let typing;
form.addEventListener("input", () => {
  clearTimeout(typing);
  typing = setTimeout(() => void load(false), 200);
});
form.addEventListener("submit", (e) => {
  e.preventDefault();
  clearTimeout(typing);
  void load(false);
});
$("models-more").addEventListener("click", () => void load(true));
$("models-grid").addEventListener("click", (e) => {
  const card = e.target.closest(".model-card");
  if (card) void openModel(card.dataset.key, card);
});

// ---------- Detail dialog with chart ----------

const dialog = $("model-dialog");
let detail = null;
let rangeDays = 365;
let opener = null;

async function openModel(key, from) {
  opener = from;
  detail = null;
  $("model-title").textContent = "Loading…";
  $("model-stats").replaceChildren();
  $("model-chart").replaceChildren();
  $("model-readout").textContent = "";
  $("model-table").replaceChildren();
  if (!dialog.open) dialog.showModal();
  try {
    const res = await fetch(`/api/models/${encodeURIComponent(key)}`, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    detail = await res.json();
    if (!Array.isArray(detail?.points)) throw new Error("unexpected reply");
  } catch (err) {
    console.warn("model failed", err);
    $("model-title").textContent = "Couldn't load this model";
    return;
  }
  $("model-title").textContent = detail.name;
  renderDetail();
}

$("model-close").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (e) => {
  if (e.target === dialog) dialog.close(); // a click on the backdrop
});
dialog.addEventListener("close", () => opener?.focus({ preventScroll: true }));

const rangeBar = $("model-ranges");
for (const [label, days] of RANGES) {
  const b = el("button", "", label);
  b.type = "button";
  b.dataset.days = String(days);
  b.addEventListener("click", () => {
    rangeDays = days;
    if (detail) renderDetail();
  });
  rangeBar.append(b);
}

function stat(label, value, sub) {
  const box = el("div", "stat");
  box.append(el("span", "stat-label", label), el("strong", "", value));
  if (sub) box.append(el("span", "stat-sub", sub));
  return box;
}

function renderDetail() {
  for (const b of rangeBar.children) b.setAttribute("aria-pressed", String(Number(b.dataset.days) === rangeDays));
  const end = Date.now();
  const start = end - rangeDays * DAY;
  const points = detail.points.filter((p) => p.at >= start - DAY / 2);

  const nowPrices = ["outlet", "resale"].map((s) => detail[s]?.price).filter(Number.isFinite);
  const now = nowPrices.length ? Math.min(...nowPrices) : null;
  const retail = Math.max(0, ...["outlet", "resale"].map((s) => detail[s]?.retail ?? 0), ...points.map((p) => p.retail ?? 0));
  const low = points.length ? points.reduce((a, p) => (p.price < a.price ? p : a)) : null;
  const high = points.length ? points.reduce((a, p) => (p.price > a.price ? p : a)) : null;

  $("model-stats").replaceChildren(
    stat("Lowest now", now === null ? "Not listed" : money.format(now)),
    stat("Original price", retail ? money.format(retail) : "Unknown"),
    stat("Low", low ? money.format(low.price) : "-", low && `${STORES[low.source]}, ${day.format(low.at)}`),
    stat("High", high ? money.format(high.price) : "-", high && `${STORES[high.source]}, ${day.format(high.at)}`),
  );

  drawChart(points, retail, start, end);
  renderTable(points);
  const live = points.filter((p) => !p.archived).length;
  const oldest = detail.points[0];
  $("model-note").textContent = points.length
    ? `${plural(points.length, "price point")} in this range. Hollow markers are older prices read from saved copies of the store pages (Internet Archive), which are patchy. Solid markers are checks by this tracker, ${live ? "lowest price each day" : "none yet in this range"}.${oldest ? ` History starts ${day.format(oldest.at)}.` : ""}`
    : "No prices recorded in this range yet. This tracker adds a point every time it checks the stores.";
}

function niceTicks(min, max, count = 4) {
  const span = max - min || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * mag).find((s) => s >= raw) ?? mag * 10;
  const first = Math.floor(min / step) * step;
  const ticks = [];
  for (let t = first; t < max + step; t += step) ticks.push(Math.round(t * 100) / 100);
  return ticks;
}

function drawChart(points, retail, start, end) {
  const W = 720, H = 320, L = 52, R = 16, T = 16, B = 34;
  const chart = $("model-chart");
  chart.replaceChildren();
  if (!points.length) {
    chart.setAttribute("viewBox", `0 0 ${W} 80`);
    chart.append(svg("text", { x: W / 2, y: 44, "text-anchor": "middle", class: "ax" }, "Nothing to plot yet"));
    return;
  }
  const values = [...points.map((p) => p.price), ...(retail ? [retail] : [])];
  const ticks = niceTicks(Math.min(...values) * 0.95, Math.max(...values), 4);
  const lo = ticks[0], hi = ticks.at(-1);
  const x = (t) => L + ((t - start) / (end - start)) * (W - L - R);
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  chart.setAttribute("viewBox", `0 0 ${W} ${H}`);

  for (const t of ticks) {
    chart.append(svg("line", { x1: L, x2: W - R, y1: y(t), y2: y(t), class: "grid-line" }));
    chart.append(svg("text", { x: L - 8, y: y(t) + 4, "text-anchor": "end", class: "ax" }, money.format(t)));
  }
  // One label per month (every second month on a long range).
  const months = rangeDays > 200 ? 2 : 1;
  const cursor = new Date(start);
  cursor.setUTCDate(1);
  cursor.setUTCHours(0, 0, 0, 0);
  for (let i = 0; cursor.getTime() <= end; cursor.setUTCMonth(cursor.getUTCMonth() + 1), i++) {
    if (cursor.getTime() < start || i % months) continue;
    chart.append(svg("text", { x: x(cursor.getTime()), y: H - 10, "text-anchor": "middle", class: "ax" }, monthName.format(cursor)));
  }
  if (retail) {
    chart.append(svg("line", { x1: L, x2: W - R, y1: y(retail), y2: y(retail), class: "retail-line" }));
    chart.append(svg("text", { x: W - R, y: y(retail) - 6, "text-anchor": "end", class: "ax" }, `Original ${money.format(retail)}`));
  }

  for (const source of ["outlet", "resale"]) {
    const mine = points.filter((p) => p.source === source);
    if (!mine.length) continue;
    const d = mine.map((p, i) => `${i ? "L" : "M"}${x(p.at).toFixed(1)},${y(p.price).toFixed(1)}`).join("");
    chart.append(svg("path", { d, class: `line ${source}` }));
    for (const p of mine) {
      const mark = source === "outlet" ? svg("circle", { cx: x(p.at), cy: y(p.price), r: 4 }) : svg("rect", { x: x(p.at) - 4, y: y(p.price) - 4, width: 8, height: 8 });
      mark.setAttribute("class", `dot ${source}${p.archived ? " archived" : ""}`);
      chart.append(mark);
    }
  }

  // Pointer or keyboard: the nearest point is read out below the chart.
  const guide = svg("line", { y1: T, y2: H - B, class: "guide", visibility: "hidden" });
  chart.append(guide);
  const show = (clientX) => {
    const box = chart.getBoundingClientRect();
    const t = start + ((((clientX - box.left) / box.width) * W - L) / (W - L - R)) * (end - start);
    const p = points.reduce((a, q) => (Math.abs(q.at - t) < Math.abs(a.at - t) ? q : a));
    guide.setAttribute("x1", x(p.at));
    guide.setAttribute("x2", x(p.at));
    guide.setAttribute("visibility", "visible");
    $("model-readout").textContent = `${day.format(p.at)} · ${STORES[p.source]} ${money.format(p.price)}${p.archived ? " (from a saved copy of the page)" : ""}`;
  };
  chart.onpointermove = (e) => show(e.clientX);
  chart.onpointerleave = () => guide.setAttribute("visibility", "hidden");
  $("model-readout").textContent = "Hover over the chart for exact prices.";
}

function renderTable(points) {
  const table = $("model-table");
  const head = el("tr");
  for (const h of ["Date", "Store", "Lowest price", "Source"]) head.append(el("th", "", h));
  table.replaceChildren(
    el("caption", "visually-hidden", "Price points"),
    el("thead"),
    el("tbody"),
  );
  table.tHead.append(head);
  for (const p of [...points].reverse()) {
    const row = el("tr");
    row.append(
      el("td", "", day.format(p.at)),
      el("td", "", STORES[p.source]),
      el("td", "", money.format(p.price)),
      el("td", "", p.archived ? "Saved page" : "Tracker"),
    );
    table.tBodies[0].append(row);
  }
}

void load(false);
// Prices change as checks run, so keep the list current while the tab is open.
setInterval(() => {
  if (!document.hidden && !dialog.open && !form.elements.q.value) void load(false);
}, 5 * 60_000);

// A link like #model=beta-lt-jacket|men opens that model's chart.
const linked = decodeURIComponent(location.hash.match(/^#model=(.+)$/)?.[1] ?? "");
if (linked) void openModel(linked, null);
