import type { Db } from "./db.ts";
import { scrapeOutlet } from "./scrapers/outlet.ts";
import { scrapeResale } from "./scrapers/resale.ts";
import type { Item, Source } from "./scrapers/types.ts";

const INTERVAL_MS = Number(process.env.INTERVAL_MS) || 10 * 60 * 1000;
const JITTER_MS = Math.min(20_000, INTERVAL_MS / 10);

export async function runOnce(db: Db): Promise<void> {
  const sources: Record<Source, () => Promise<Item[]>> = {
    outlet: () => scrapeOutlet(db.details),
    resale: scrapeResale,
  };
  await Promise.all(
    (Object.keys(sources) as Source[]).map(async (source) => {
      const startedAt = Date.now();
      try {
        const items = await sources[source]();
        if (items.length === 0) throw new Error("scrape returned no items");
        db.saveScrape(source, items, startedAt);
        console.log(`${source}: ${items.length} items in ${Math.round((Date.now() - startedAt) / 1000)}s`);
      } catch (err) {
        const e = err as Error & { cause?: Error };
        const message = e.cause ? `${e.message}: ${e.cause.message}` : e.message;
        db.saveFailure(source, message, startedAt);
        console.error(`${source} failed: ${message}`);
      }
    }),
  );
  try {
    const { items, runs, details } = db.cleanup();
    if (items || runs || details) {
      console.log(`cleanup: removed ${items} old listings, ${runs} run records, ${details} product pages`);
    }
  } catch (err) {
    console.error("cleanup failed", err); // the scrape is already saved; try again next run
  }
}

/** Runs now, then every interval. The next run is only queued once the current one finishes. */
export function startScheduler(db: Db) {
  const state = { running: false, nextRunAt: null as number | null };
  const tick = async () => {
    const started = Date.now();
    state.running = true;
    state.nextRunAt = null;
    try {
      await runOnce(db);
    } catch (err) {
      console.error("scheduled run failed", err);
    }
    state.running = false;
    const jitter = (Math.random() * 2 - 1) * JITTER_MS;
    const delay = Math.max(30_000, started + INTERVAL_MS + jitter - Date.now());
    state.nextRunAt = Date.now() + delay;
    setTimeout(tick, delay);
  };
  void tick();
  return state;
}
