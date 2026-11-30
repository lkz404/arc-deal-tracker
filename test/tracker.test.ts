import assert from "node:assert/strict";
import { test } from "node:test";
import { openDb } from "../src/db.ts";
import { parseProductPage, toItems } from "../src/scrapers/outlet.ts";
import { parseResaleProduct } from "../src/scrapers/resale.ts";
import { discountPct, type Item } from "../src/scrapers/types.ts";

const item = (key: string, over: Partial<Item> = {}): Item => ({
  key, source: "resale", name: key, url: "https://example.com", image: null, gender: "men",
  category: "Pants", color: null, sizes: ["M"], condition: null, price: 80, originalPrice: 100, priceConfirmed: true, ...over,
});

test("discount is relative to the original price", () => {
  assert.equal(discountPct(80, 100), 20);
  assert.equal(discountPct(75, 100), 25);
  assert.equal(discountPct(120, 100), 0);
  assert.equal(discountPct(10, 0), 0);
});

test("first scrape is baseline; later keys are new; price drops are recorded", () => {
  const db = openDb(":memory:");
  db.saveScrape("resale", [item("a")], 0, 1000);
  db.saveScrape("resale", [item("a", { price: 60 }), item("b")], 0, 2000);
  const byKey = Object.fromEntries(db.availableItems().map((i) => [i.key, i]));
  assert.equal(byKey.a.isBaseline, true);
  assert.equal(byKey.a.firstSeenAt, 1000);
  assert.equal(byKey.a.prevPrice, 80);
  assert.equal(byKey.a.priceChangedAt, 2000);
  assert.equal(byKey.a.discountPct, 40);
  assert.equal(byKey.b.isBaseline, false);
  assert.equal(byKey.b.firstSeenAt, 2000);
  db.close();
});

test("correcting an approximate price is not a price drop", () => {
  const db = openDb(":memory:");
  db.saveScrape("outlet", [item("a", { source: "outlet", priceConfirmed: false })], 0, 1);
  db.saveScrape("outlet", [item("a", { source: "outlet", price: 70 })], 0, 2);
  assert.equal(db.availableItems()[0].prevPrice, null);
  db.saveScrape("outlet", [item("a", { source: "outlet", price: 60 })], 0, 3);
  assert.equal(db.availableItems()[0].prevPrice, 70);
  db.close();
});

test("a failed first run does not consume the baseline", () => {
  const db = openDb(":memory:");
  db.saveFailure("resale", "offline", 0, 500);
  db.saveScrape("resale", [item("a")], 0, 1000);
  assert.equal(db.availableItems()[0].isBaseline, true);
  assert.equal(db.status()[0].ok, true);
  db.close();
});

test("missing items are hidden (outlet after 3 runs) and keep first-seen time on restock", () => {
  const db = openDb(":memory:");
  const o = item("o", { source: "outlet" });
  const other = item("p", { source: "outlet" });
  db.saveScrape("outlet", [o, other], 0, 1);
  db.saveScrape("outlet", [other], 0, 2);
  db.saveScrape("outlet", [other], 0, 3);
  assert.equal(db.availableItems().length, 2);
  db.saveScrape("outlet", [other], 0, 4);
  assert.equal(db.availableItems().length, 1);
  db.saveScrape("outlet", [o, other], 0, 5);
  assert.equal(db.availableItems().find((i) => i.key === "o")?.firstSeenAt, 1);
  db.close();
});

test("resale feed maps tags and drops unavailable variants", () => {
  const variant = { id: 1, option1: "L", option2: "Great", sku: "X1_black-sapphire_L_Great", available: true, price: "75.00", compare_at_price: "100.00" };
  const items = parseResaleProduct({
    title: "Jacket", handle: "jacket", product_type: "X1", images: [],
    tags: ["Black Sapphire", "Blue", "Men's", "SM:BlackFriday", "Shell Jackets"],
    variants: [variant, { ...variant, id: 2, available: false }],
  });
  assert.equal(items.length, 1);
  assert.deepEqual(
    [items[0].gender, items[0].category, items[0].color, items[0].price, items[0].originalPrice],
    ["men", "Shell Jackets", "Black Sapphire", 75, 100],
  );
});

test("outlet product page limits colours and sizes to what is in stock", () => {
  const listing = {
    id: "X1", slug: "mens/pant-1", name: "Pant", price: 220, discountPrice: 110, gender: "men",
    colourOptions: { options: [{ label: "Black" }, { label: "Red" }] },
  };
  assert.equal(toItems(listing, "men", "Pants").length, 2);
  const variant = { price: 220, discountPrice: 110, colourId: "1", stockStatus: "InStock" };
  const detail = parseProductPage(
    {
      sizeOptions: { options: [{ value: "10", label: "32" }, { value: "11", label: "34" }] },
      colourOptions: [{ id: "1", label: "Black" }, { id: "2", label: "Red" }],
      variants: [
        { ...variant, sizeId: "10" },
        { ...variant, sizeId: "11", stockStatus: "OutOfStock" },
        { ...variant, colourId: "2", sizeId: "10", stockStatus: "OutOfStock" },
      ],
    },
    110,
    0,
  );
  const items = toItems(listing, "men", "Pants", detail);
  assert.deepEqual(items.map((i) => [i.color, i.sizes, i.price]), [["Black", ["32"], 110]]);
});
