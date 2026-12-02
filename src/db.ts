import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Detail, DetailCache } from "./scrapers/outlet.ts";
import { DAY_MS, dayOf, HISTORY_DAYS, modelOf, searchText, searchTokens } from "./models.ts";
import { discountPct, type Item, type Source } from "./scrapers/types.ts";

// Runs an item may be absent before it is hidden. Outlet listings vary a little between requests.
const MISS_LIMIT: Record<Source, number> = { outlet: 3, resale: 1 };

// How long cleanup keeps things that are no longer current.
export const KEEP_GONE_ITEMS_MS = 30 * 24 * 60 * 60 * 1000; // a listing restocked within this isn't "new" again
export const KEEP_RUNS_MS = 7 * 24 * 60 * 60 * 1000;

export interface StoredItem extends Item {
  discountPct: number;
  firstSeenAt: number;
  isBaseline: boolean;
  prevPrice: number | null;
  priceChangedAt: number | null;
}

export interface Run {
  source: Source;
  startedAt: number;
  finishedAt: number;
  ok: boolean;
  itemCount: number;
  error: string | null;
}

export function openDb(path = process.env.DB_PATH ?? "data/tracker.db") {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS items (
      key TEXT PRIMARY KEY, source TEXT NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL, image TEXT,
      gender TEXT NOT NULL, category TEXT NOT NULL, color TEXT, sizes TEXT NOT NULL, condition TEXT,
      price REAL NOT NULL, original_price REAL NOT NULL, discount_pct REAL NOT NULL,
      price_confirmed INTEGER NOT NULL, available INTEGER NOT NULL, baseline INTEGER NOT NULL, misses INTEGER NOT NULL DEFAULT 0,
      first_seen_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL,
      prev_price REAL, price_changed_at INTEGER, listed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS items_source ON items (source, available);
    CREATE TABLE IF NOT EXISTS runs (
      id INTEGER PRIMARY KEY, source TEXT NOT NULL, started_at INTEGER NOT NULL,
      finished_at INTEGER NOT NULL, ok INTEGER NOT NULL, item_count INTEGER NOT NULL, error TEXT
    );
    CREATE TABLE IF NOT EXISTS outlet_details (product_id TEXT PRIMARY KEY, data TEXT NOT NULL);
    -- One row per model, store and day: the lowest price seen that day. Archived rows come from the
    -- Wayback Machine and never overwrite a price this tracker saw itself.
    CREATE TABLE IF NOT EXISTS models (
      key TEXT PRIMARY KEY, name TEXT NOT NULL, gender TEXT NOT NULL, search TEXT NOT NULL,
      category TEXT, image TEXT
    );
    CREATE TABLE IF NOT EXISTS price_points (
      model TEXT NOT NULL, source TEXT NOT NULL, day INTEGER NOT NULL,
      price REAL NOT NULL, retail REAL, archived INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (model, source, day)
    );
    CREATE TABLE IF NOT EXISTS backfilled (snapshot TEXT PRIMARY KEY);
  `);

  // Databases made before listing dates were kept need the column added.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('items') WHERE name = 'listed_at'").get()) {
    db.exec("ALTER TABLE items ADD COLUMN listed_at INTEGER");
  }

  // In the SET clause, bare column names are the old row and excluded.* is the incoming one.
  const upsert = db.prepare(`
    INSERT INTO items (key, source, name, url, image, gender, category, color, sizes, condition,
      price, original_price, discount_pct, price_confirmed, available, baseline, first_seen_at, last_seen_at, listed_at)
    VALUES (:key, :source, :name, :url, :image, :gender, :category, :color, :sizes, :condition,
      :price, :originalPrice, :discountPct, :priceConfirmed, 1, :baseline, :now, :now, :listedAt)
    ON CONFLICT (key) DO UPDATE SET
      prev_price = CASE
        WHEN excluded.price = price THEN prev_price
        WHEN excluded.price < price AND price_confirmed AND excluded.price_confirmed THEN price
      END,
      price_changed_at = CASE WHEN excluded.price <> price THEN excluded.last_seen_at
                              ELSE price_changed_at END,
      price_confirmed = excluded.price_confirmed,
      listed_at = excluded.listed_at,
      name = excluded.name, url = excluded.url, image = excluded.image, gender = excluded.gender,
      category = excluded.category, color = excluded.color, sizes = excluded.sizes,
      condition = excluded.condition, price = excluded.price,
      original_price = excluded.original_price, discount_pct = excluded.discount_pct,
      available = 1, misses = 0, last_seen_at = excluded.last_seen_at
  `);
  const upsertModel = db.prepare(`
    INSERT INTO models (key, name, gender, search, category, image)
    VALUES (:key, :name, :gender, :search, :category, :image)
    ON CONFLICT (key) DO UPDATE SET
      name = excluded.name, category = COALESCE(excluded.category, category), image = COALESCE(excluded.image, image)
  `);
  // A price this tracker saw replaces an archived one; on the same day it keeps the lower price.
  const upsertLive = db.prepare(`
    INSERT INTO price_points (model, source, day, price, retail, archived)
    VALUES (:model, :source, :day, :price, :retail, 0)
    ON CONFLICT (model, source, day) DO UPDATE SET
      price = CASE WHEN archived = 1 THEN excluded.price ELSE MIN(price, excluded.price) END,
      retail = CASE WHEN archived = 1 THEN excluded.retail
                    ELSE NULLIF(MAX(COALESCE(retail, 0), COALESCE(excluded.retail, 0)), 0) END,
      archived = 0
  `);
  const upsertArchived = db.prepare(`
    INSERT INTO price_points (model, source, day, price, retail, archived)
    VALUES (:model, :source, :day, :price, :retail, 1)
    ON CONFLICT (model, source, day) DO UPDATE SET
      price = MIN(price, excluded.price), retail = COALESCE(retail, excluded.retail)
    WHERE archived = 1
  `);
  const insertRun = db.prepare(
    "INSERT INTO runs (source, started_at, finished_at, ok, item_count, error) VALUES (?, ?, ?, ?, ?, ?)",
  );

  const details: DetailCache = {
    get(id) {
      const row = db.prepare("SELECT data FROM outlet_details WHERE product_id = ?").get(id);
      return row ? (JSON.parse(row.data as string) as Detail) : undefined;
    },
    set(id, detail) {
      db.prepare("INSERT OR REPLACE INTO outlet_details VALUES (?, ?)").run(id, JSON.stringify(detail));
    },
  };

  /** Today's lowest price for each model in one store's scrape. Approximate outlet prices are skipped. */
  function recordPrices(source: Source, items: Item[], now: number) {
    const best = new Map<string, { id: ReturnType<typeof modelOf>; item: Item; price: number; retail: number }>();
    for (const item of items) {
      if (!item.priceConfirmed || !(item.price > 0)) continue;
      const id = modelOf(item.name, item.gender);
      const cur = best.get(id.key);
      if (!cur) best.set(id.key, { id, item, price: item.price, retail: item.originalPrice });
      else {
        cur.price = Math.min(cur.price, item.price);
        cur.retail = Math.max(cur.retail, item.originalPrice);
        if (!cur.item.image && item.image) cur.item = item;
      }
    }
    for (const { id, item, price, retail } of best.values()) {
      upsertModel.run({
        key: id.key, name: id.name, gender: id.gender, search: searchText(id),
        category: item.category === "Other" ? null : item.category, image: item.image ?? null,
      });
      upsertLive.run({ model: id.key, source, day: dayOf(now), price, retail: retail > price ? retail : null });
    }
  }

  const currentPrices = () => {
    const current = new Map<string, Partial<Record<Source, { price: number; retail: number | null }>>>();
    for (const i of api.availableItems()) {
      if (!i.priceConfirmed || !(i.price > 0)) continue;
      const key = modelOf(i.name, i.gender).key;
      const entry = (current.get(key) ?? current.set(key, {}).get(key))!;
      const old = entry[i.source];
      entry[i.source] = {
        price: Math.min(old?.price ?? Infinity, i.price),
        retail: Math.max(old?.retail ?? 0, i.originalPrice) || null,
      };
    }
    return current;
  };

  const api = {
    details,

    /** Adds prices read from old web snapshots. Nothing the tracker saw itself is replaced. */
    saveArchived(
      points: { name: string; gender: string; source: Source; at: number; price: number; retail: number | null; image?: string | null; category?: string | null }[],
      now = Date.now(),
    ) {
      const oldest = dayOf(now) - HISTORY_DAYS;
      db.exec("BEGIN");
      try {
        for (const p of points) {
          const day = dayOf(p.at);
          if (day < oldest || day > dayOf(now) || !(p.price > 0)) continue;
          const id = modelOf(p.name, p.gender);
          upsertModel.run({
            key: id.key, name: id.name, gender: id.gender, search: searchText(id),
            category: p.category && p.category !== "Other" ? p.category : null, image: p.image ?? null,
          });
          upsertArchived.run({
            model: id.key, source: p.source, day, price: p.price,
            retail: p.retail && p.retail > p.price ? p.retail : null,
          });
        }
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },

    wasBackfilled: (snapshot: string) => db.prepare("SELECT 1 FROM backfilled WHERE snapshot = ?").get(snapshot) !== undefined,
    markBackfilled: (snapshot: string) => void db.prepare("INSERT OR IGNORE INTO backfilled VALUES (?)").run(snapshot),

    /** Models matching every word of the search, those on sale now first. */
    searchModels(q: string, limit = 48, offset = 0, now = Date.now()) {
      const tokens = searchTokens(q);
      const where = tokens.map(() => "search LIKE ?").join(" AND ") || "1";
      const rows = db
        .prepare(`SELECT * FROM models WHERE ${where}`)
        .all(...tokens.map((t) => `% ${t}%`)) as any[];
      const current = currentPrices();
      const since = dayOf(now) - HISTORY_DAYS;
      const stats = db.prepare(
        "SELECT MIN(price) AS low, MAX(price) AS high, COUNT(*) AS points FROM price_points WHERE model = ? AND day >= ?",
      );
      const listed = rows
        .map((r) => ({ r, c: current.get(r.key) }))
        .sort((a, b) => Number(!!b.c) - Number(!!a.c) || a.r.name.localeCompare(b.r.name));
      return {
        total: listed.length,
        models: listed.slice(offset, offset + limit).map(({ r, c }) => {
          const s = stats.get(r.key, since) as any;
          return {
            key: r.key as string, name: r.name as string, gender: r.gender as string,
            category: r.category as string | null, image: r.image as string | null,
            outlet: c?.outlet ?? null, resale: c?.resale ?? null,
            low: s.low as number | null, high: s.high as number | null, points: s.points as number,
          };
        }),
      };
    },

    /** Every stored price point for one model in the last year, oldest first. */
    modelHistory(key: string, now = Date.now()) {
      const m = db.prepare("SELECT * FROM models WHERE key = ?").get(key) as any;
      if (!m) return null;
      const points = db
        .prepare("SELECT source, day, price, retail, archived FROM price_points WHERE model = ? AND day >= ? ORDER BY day")
        .all(key, dayOf(now) - HISTORY_DAYS)
        .map((p: any) => ({
          source: p.source as Source, at: p.day * DAY_MS, price: p.price as number,
          retail: p.retail as number | null, archived: p.archived === 1,
        }));
      const c = currentPrices().get(key);
      return {
        key, name: m.name as string, gender: m.gender as string, category: m.category as string | null,
        image: m.image as string | null, outlet: c?.outlet ?? null, resale: c?.resale ?? null, points,
      };
    },

    /** Stores a complete scrape of one source. The source's first scrape is the baseline: not "new". */
    saveScrape(source: Source, items: Item[], startedAt: number, now = Date.now()) {
      const baseline = !db.prepare("SELECT 1 FROM runs WHERE source = ? AND ok = 1").get(source);
      db.exec("BEGIN");
      try {
        db.prepare("UPDATE items SET misses = misses + 1 WHERE source = ?").run(source);
        for (const { sizes, priceConfirmed, ...item } of items) {
          upsert.run({
            ...item,
            sizes: JSON.stringify(sizes),
            priceConfirmed: priceConfirmed ? 1 : 0,
            discountPct: discountPct(item.price, item.originalPrice),
            baseline: baseline ? 1 : 0,
            listedAt: item.listedAt ?? null,
            now,
          });
        }
        db.prepare("UPDATE items SET available = 0 WHERE source = ? AND misses >= ?").run(
          source,
          MISS_LIMIT[source],
        );
        recordPrices(source, items, now);
        insertRun.run(source, startedAt, now, 1, items.length, null);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },

    saveFailure(source: Source, error: string, startedAt: number, now = Date.now()) {
      insertRun.run(source, startedAt, now, 0, 0, error);
    },

    availableItems(): StoredItem[] {
      return db
        .prepare("SELECT * FROM items WHERE available = 1")
        .all()
        .map((r: any) => ({
          key: r.key,
          source: r.source,
          name: r.name,
          url: r.url,
          image: r.image,
          gender: r.gender,
          category: r.category,
          color: r.color,
          sizes: JSON.parse(r.sizes),
          condition: r.condition,
          price: r.price,
          originalPrice: r.original_price,
          discountPct: r.discount_pct,
          priceConfirmed: r.price_confirmed === 1,
          firstSeenAt: r.first_seen_at,
          isBaseline: r.baseline === 1,
          prevPrice: r.prev_price,
          priceChangedAt: r.price_changed_at,
          listedAt: r.listed_at,
        }));
    },

    /** The latest run of each source, plus when it last succeeded. */
    status(): (Run & { lastSuccessAt: number | null })[] {
      return db
        .prepare(
          `SELECT r.*, (SELECT MAX(finished_at) FROM runs s WHERE s.source = r.source AND s.ok = 1) AS last_ok
           FROM runs r WHERE r.id IN (SELECT MAX(id) FROM runs GROUP BY source) ORDER BY source`,
        )
        .all()
        .map((r: any) => ({
          source: r.source,
          startedAt: r.started_at,
          finishedAt: r.finished_at,
          ok: r.ok === 1,
          itemCount: r.item_count,
          error: r.error,
          lastSuccessAt: r.last_ok,
        }));
    },

    /**
     * Deletes old data and gives the disk space back. Listings still on sale are never removed,
     * nor is each source's latest run and latest success (the baseline and status rely on them).
     */
    cleanup(now = Date.now()) {
      const goneBefore = now - KEEP_GONE_ITEMS_MS;
      const removed = {
        items: Number(
          db.prepare("DELETE FROM items WHERE available = 0 AND last_seen_at < ?").run(goneBefore).changes,
        ),
        runs: Number(
          db
            .prepare(
              `DELETE FROM runs WHERE finished_at < ?
                 AND id NOT IN (SELECT MAX(id) FROM runs GROUP BY source)
                 AND id NOT IN (SELECT MAX(id) FROM runs WHERE ok = 1 GROUP BY source)`,
            )
            .run(now - KEEP_RUNS_MS).changes,
        ),
        // Product pages for listings that left the outlet long ago. Current ones are refetched often.
        details: Number(
          db.prepare("DELETE FROM outlet_details WHERE json_extract(data, '$.fetchedAt') < ?").run(goneBefore).changes,
        ),
      };
      // Price history is kept for a year, then dropped; models with no history left go too.
      db.prepare("DELETE FROM price_points WHERE day < ?").run(dayOf(now) - HISTORY_DAYS);
      db.exec("DELETE FROM models WHERE key NOT IN (SELECT model FROM price_points)");
      // Rewriting the file is only worth it once a good share of it is empty.
      const pragma = (name: string) => Number(Object.values(db.prepare(`PRAGMA ${name}`).get()!)[0]);
      if (pragma("freelist_count") > pragma("page_count") / 4) db.exec("VACUUM");
      // The write-ahead log otherwise stays at several MB, larger than the data itself.
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      return removed;
    },

    close: () => db.close(),
  };
  return api;
}

export type Db = ReturnType<typeof openDb>;
