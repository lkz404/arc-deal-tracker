import assert from "node:assert/strict";
import { test } from "node:test";
import { parseOutletSnapshot, parseResaleSnapshot } from "../src/backfill.ts";
import { openDb } from "../src/db.ts";
import { DAY_MS, HISTORY_DAYS, modelOf } from "../src/models.ts";
import type { Item } from "../src/scrapers/types.ts";

const item = (key: string, over: Partial<Item> = {}): Item => ({
  key, source: "resale", name: "Beta LT Jacket Men's", url: "https://example.com", image: null, gender: "men",
  category: "Shell Jackets", color: "Black", sizes: ["M"], condition: null, price: 300, originalPrice: 400, priceConfirmed: true, ...over,
});

const T = 400 * DAY_MS;

test("a model is the same across colours, stores and apostrophes", () => {
  assert.equal(modelOf("Beta LT Jacket Men's", "men").key, modelOf("Beta LT Jacket Men’s", "unisex").key);
  assert.equal(modelOf("Aerios Cap", "unisex").gender, "unisex");
  assert.notEqual(modelOf("Beta LT Jacket Men's", "men").key, modelOf("Beta LT Jacket Women's", "women").key);
  assert.equal(modelOf("Used Abbott Pant Men’s", "men").name, "Abbott Pant Men's");
});

test("colours share one model and the day keeps the lowest price", () => {
  const db = openDb(":memory:");
  db.saveScrape("resale", [item("a"), item("b", { color: "Red", price: 250 })], 0, T);
  db.saveScrape("resale", [item("a", { price: 280 })], 0, T + 1000);
  const { total, models } = db.searchModels("beta jacket", 48, 0, T);
  assert.equal(total, 1);
  assert.equal(models[0].resale?.price, 280);
  const h = db.modelHistory(models[0].key, T)!;
  assert.deepEqual(h.points.map((p) => [p.source, p.price]), [["resale", 250]]);
  db.close();
});

test("search needs every word and ignores punctuation", () => {
  const db = openDb(":memory:");
  db.saveScrape("outlet", [item("a", { source: "outlet", name: "Kopec GTX Shoe Women's", gender: "women" })], 0, T);
  assert.equal(db.searchModels("kopec women", 48, 0, T).total, 1);
  assert.equal(db.searchModels("womens kopec", 48, 0, T).total, 1);
  assert.equal(db.searchModels("kopec men", 48, 0, T).total, 0);
  assert.equal(db.searchModels("", 48, 0, T).total, 1);
  db.close();
});

test("archived prices fill gaps but never replace prices the tracker saw", () => {
  const db = openDb(":memory:");
  const base = { name: "Beta LT Jacket Men's", gender: "men", source: "resale" as const, retail: null };
  db.saveArchived([{ ...base, at: T - 100 * DAY_MS, price: 350 }, { ...base, at: T - 100 * DAY_MS, price: 330 }], T);
  db.saveArchived([{ ...base, at: T - (HISTORY_DAYS + 5) * DAY_MS, price: 1 }], T); // too old
  db.saveScrape("resale", [item("a", { price: 300 })], 0, T);
  db.saveArchived([{ ...base, at: T, price: 5 }], T); // same day as a live price
  const h = db.modelHistory(modelOf(base.name, "men").key, T)!;
  assert.deepEqual(h.points.map((p) => [p.price, p.archived]), [[330, true], [300, false]]);
  db.close();
});

test("history older than a year is cleaned up", () => {
  const db = openDb(":memory:");
  db.saveScrape("resale", [item("a")], 0, T);
  db.cleanup(T + (HISTORY_DAYS + 2) * DAY_MS);
  assert.equal(db.searchModels("", 48, 0, T).total, 0);
  db.close();
});

test("archived pages are read for price and name", () => {
  const ld = JSON.stringify({ "@type": "Product", name: "Abbott Pant Men’s", image: ["https://x/y.jpg?v=1&width=1920"], offers: [{ price: 97.0, availability: "http://schema.org/InStock" }, { price: 50, availability: "http://schema.org/OutOfStock" }] });
  const p = parseResaleSnapshot(`<script type="application/ld+json">${ld}</script>`, 5)!;
  assert.deepEqual([p.name, p.price, p.image], ["Abbott Pant Men’s", 97, "https://x/y.jpg?width=500"]);

  const product = { name: "Aerios Cap", gender: "unisex", categoryEnglish: "Accessories", variants: [{ price: 75, discountPrice: 33, stockStatus: "InStock" }, { price: 75, discountPrice: 20, stockStatus: "OutOfStock" }] };
  const next = JSON.stringify({ props: { pageProps: { product: JSON.stringify(product) } } });
  const o = parseOutletSnapshot(`<script id="__NEXT_DATA__" type="application/json">${next}</script>`, 5)!;
  assert.deepEqual([o.price, o.retail, o.category], [33, 75, "Accessories"]);
});
