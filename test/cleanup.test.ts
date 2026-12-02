import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { KEEP_GONE_ITEMS_MS, KEEP_RUNS_MS, openDb } from "../src/db.ts";
import { DAY_MS, HISTORY_DAYS } from "../src/models.ts";
import type { Item } from "../src/scrapers/types.ts";

const item = (key: string): Item => ({
  key, source: "resale", name: key, url: "https://example.com", image: null, gender: "men",
  category: "Pants", color: null, sizes: ["M"], condition: null, price: 80, originalPrice: 100, priceConfirmed: true,
});
const keys = (db: ReturnType<typeof openDb>) => db.availableItems().map((i) => i.key).sort();

test("cleanup removes listings only once they've been gone for the keep period", () => {
  const db = openDb(":memory:");
  db.saveScrape("resale", [item("stays"), item("goes")], 0, 1000);
  db.saveScrape("resale", [item("stays")], 0, 2000);
  assert.equal(db.cleanup(1000 + KEEP_GONE_ITEMS_MS).items, 0);
  assert.equal(db.cleanup(1001 + KEEP_GONE_ITEMS_MS).items, 1);
  assert.deepEqual(keys(db), ["stays"]);
  db.saveScrape("resale", [item("stays"), item("goes")], 0, 5000);
  assert.equal(db.availableItems().find((i) => i.key === "goes")?.firstSeenAt, 5000);
  db.close();
});

test("cleanup never removes listings still on sale, however old", () => {
  const db = openDb(":memory:");
  db.saveScrape("resale", [item("a")], 0, 1000);
  assert.equal(db.cleanup(1000 + 100 * KEEP_GONE_ITEMS_MS).items, 0);
  assert.deepEqual(keys(db), ["a"]);
  db.close();
});

test("cleanup keeps the latest run and latest success, so nothing becomes baseline again", () => {
  const db = openDb(":memory:");
  db.saveScrape("resale", [item("a")], 0, 1);
  db.saveScrape("resale", [item("a")], 0, 2);
  db.saveFailure("resale", "offline", 0, 3);
  db.saveFailure("resale", "offline", 0, 4);
  assert.equal(db.cleanup(10 + KEEP_RUNS_MS).runs, 2);
  assert.deepEqual([db.status()[0].ok, db.status()[0].lastSuccessAt], [false, 2]);
  db.saveScrape("resale", [item("a"), item("b")], 0, 5);
  assert.equal(db.availableItems().find((i) => i.key === "b")?.isBaseline, false);
  db.close();
});

test("cleanup drops long-unrefreshed product pages", () => {
  const db = openDb(":memory:");
  const detail = { listingPrice: 1, category: null, colours: {} };
  db.details.set("old", { ...detail, fetchedAt: 1 });
  db.details.set("recent", { ...detail, fetchedAt: 1000 });
  assert.equal(db.cleanup(500 + KEEP_GONE_ITEMS_MS).details, 1);
  assert.equal(db.details.get("old"), undefined);
  assert.ok(db.details.get("recent"));
  db.close();
});

test("cleanup gives disk space back", () => {
  const dir = mkdtempSync(join(tmpdir(), "tracker-"));
  const path = join(dir, "t.db");
  const db = openDb(path);
  try {
    const many = Array.from({ length: 3000 }, (_, i) => item(`k${i}`));
    db.saveScrape("resale", many, 0, 1000);
    db.saveScrape("resale", [many[0]], 0, 2000);
    db.cleanup(3000); // empties the log without deleting anything yet
    const before = statSync(path).size;
    db.cleanup(2000 + (HISTORY_DAYS + 1) * DAY_MS); // past the year of price history too
    assert.ok(statSync(path).size < before / 4, `${statSync(path).size} of ${before}`);
    assert.equal(statSync(`${path}-wal`).size, 0);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
