import assert from "node:assert/strict";
import { test } from "node:test";
import { openDb } from "../src/db.ts";
import { isShown, MAX_AGE_MS } from "../src/listing-rules.ts";
import { parseResaleProduct } from "../src/scrapers/resale.ts";
import type { Item } from "../src/scrapers/types.ts";

const now = 10 * MAX_AGE_MS;
const listing = { source: "resale" as const, discountPct: 30, listedAt: now - 1000, firstSeenAt: now };

test("only discounts over 20% are shown", () => {
  assert.equal(isShown({ ...listing, discountPct: 20 }, now), false);
  assert.equal(isShown({ ...listing, discountPct: 20.1 }, now), true);
});

test("only listings from the last 60 days are shown, by the store's date", () => {
  assert.equal(isShown({ ...listing, listedAt: now - MAX_AGE_MS }, now), true);
  assert.equal(isShown({ ...listing, listedAt: now - MAX_AGE_MS - 1 }, now), false);
});

test("an outlet item counts from when it was first seen; an undated resale item is left out", () => {
  const outlet = { ...listing, source: "outlet" as const, listedAt: null };
  assert.equal(isShown(outlet, now), true);
  assert.equal(isShown({ ...outlet, firstSeenAt: now - MAX_AGE_MS - 1 }, now), false);
  assert.equal(isShown({ ...listing, listedAt: null }, now), false);
});

test("the resale listing date is read and stored", () => {
  const variant = { id: 1, option1: "L", option2: "Great", sku: null, available: true, price: "50", compare_at_price: "100" };
  const product = { title: "Jacket", handle: "j", product_type: "X", images: [], tags: [] };
  const [dated] = parseResaleProduct({ ...product, variants: [{ ...variant, created_at: "2026-11-11T11:59:25-07:00" }] });
  assert.equal(dated.listedAt, Date.parse("2026-11-11T18:59:25Z"));
  assert.equal(parseResaleProduct({ ...product, variants: [variant] })[0].listedAt, null);

  const db = openDb(":memory:");
  db.saveScrape("resale", [dated, { ...dated, key: "undated", listedAt: undefined } as Item], 0, 1);
  assert.deepEqual(db.availableItems().map((i) => i.listedAt).sort(), [dated.listedAt, null].sort());
  db.close();
});

test("a database from before listing dates is upgraded in place", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "tracker-"));
  const path = join(dir, "t.db");
  try {
    openDb(path).close();
    const raw = new DatabaseSync(path);
    raw.exec("ALTER TABLE items DROP COLUMN listed_at");
    raw.close();
    const db = openDb(path);
    db.saveScrape("resale", [{ key: "a", source: "resale", name: "a", url: "https://example.com", image: null, gender: "men", category: "Pants", color: null, sizes: [], condition: null, price: 1, originalPrice: 2, priceConfirmed: true, listedAt: 5 }], 0, 1);
    assert.equal(db.availableItems()[0].listedAt, 5);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
