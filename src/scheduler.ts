import type { Db } from "./db.ts";
import { BASE as OUTLET_BASE, scrapeOutlet } from "./scrapers/outlet.ts";
import { finishRun, HttpError, type HostStats } from "./scrapers/http.ts";
import { BASE as RESALE_BASE, scrapeResale } from "./scrapers/resale.ts";
import type { Item, Source } from "./scrapers/types.ts";

// Both stores every 15 minutes: ReBird's feed is about 14 pages a pull, and the stores are only asked
// as often as the listings plausibly change.
const INTERVAL_MS = Number(process.env.INTERVAL_MS) || 15 * 60 * 1000;
const HOSTS: Record<Source, string> = { outlet: new URL(OUTLET_BASE).host, resale: new URL(RESALE_BASE).host };
const JITTER_MS = Math.min(20_000, INTERVAL_MS / 10);

// A store that answers 429 is left alone for a while. Each refusal in a row doubles the wait, so the
// tracker's own retries don't keep the limit in force.
export const COOLDOWN_BASE_MS = 30 * 60_000;
export const COOLDOWN_MAX_MS = 2 * 60 * 60_000;
export type Cooldowns = Map<Source, { until: number; strikes: number }>;

export function cooldownFor(strikes: number, retryAfterMs: number | null): number {
  return Math.min(COOLDOWN_MAX_MS, Math.max(retryAfterMs ?? 0, COOLDOWN_BASE_MS * 2 ** strikes));
}

export type RunStats = Map<Source, HostStats & { at: number }>;

export async function runOnce(db: Db, cooldowns: Cooldowns = new Map(), stats: RunStats = new Map()): Promise<void> {
  const sources: Record<Source, () => Promise<Item[]>> = {
    outlet: () => scrapeOutlet(db.details),
    resale: scrapeResale,
  };
  await Promise.all(
    (Object.keys(sources) as Source[]).map(async (source) => {
      const startedAt = Date.now();
      const wait = cooldowns.get(source);
      if (wait && wait.until > startedAt) {
        console.log(`${source}: rate limited, skipping until ${new Date(wait.until).toLocaleTimeString()}`);
        return;
      }
      // Whatever the outcome, close the run's request counts and let the host's pacing adjust.
      const cost = () => {
        const s = finishRun(HOSTS[source]);
        stats.set(source, { ...s, at: Date.now() });
        return `${s.requests} requests, ${s.rateLimited} rate-limit waits`;
      };
      try {
        const items = await sources[source]();
        if (items.length === 0) throw new Error("scrape returned no items");
        db.saveScrape(source, items, startedAt);
        cooldowns.delete(source);
        console.log(`${source}: ${items.length} items in ${Math.round((Date.now() - startedAt) / 1000)}s (${cost()})`);
      } catch (err) {
        console.error(`${source}: run cost ${cost()}`);
        const e = err as Error & { cause?: Error };
        const message = e.cause ? `${e.message}: ${e.cause.message}` : e.message;
        db.saveFailure(source, message, startedAt);
        if (err instanceof HttpError && err.status === 429) {
          const strikes = cooldowns.get(source)?.strikes ?? 0;
          const ms = cooldownFor(strikes, err.retryAfterMs);
          cooldowns.set(source, { until: Date.now() + ms, strikes: strikes + 1 });
          console.error(`${source}: backing off for ${Math.round(ms / 60_000)} min`);
        }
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
  const cooldowns: Cooldowns = new Map();
  // After a restart, a store that was refusing us a moment ago is still refusing.
  for (const run of db.status()) {
    if (!run.ok && run.error?.startsWith("HTTP 429") && run.finishedAt + COOLDOWN_BASE_MS > Date.now()) {
      cooldowns.set(run.source, { until: run.finishedAt + COOLDOWN_BASE_MS, strikes: 1 });
    }
  }
  const stats: RunStats = new Map();
  const state = { running: false, nextRunAt: null as number | null, cooldowns, stats };
  const tick = async () => {
    const started = Date.now();
    state.running = true;
    state.nextRunAt = null;
    try {
      await runOnce(db, cooldowns, stats);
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
