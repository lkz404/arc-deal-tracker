// Seeds price history from the Internet Archive's Wayback Machine: one saved copy of each product
// page per month, going back a year. Gaps are normal, since the Archive only saved some pages.
//
//   npm run backfill
//
// Safe to stop and rerun: finished snapshots are remembered. Prices this tracker saw itself are
// never replaced.
import { openDb } from "./db.ts";
import { HISTORY_DAYS } from "./models.ts";
import { pageProps } from "./scrapers/outlet.ts";
import { getText } from "./scrapers/http.ts";
import type { Source } from "./scrapers/types.ts";

interface Point {
  name: string;
  gender: string;
  source: Source;
  at: number;
  price: number;
  retail: number | null;
  image: string | null;
  category: string | null;
}

const stamp = (ts: string) =>
  Date.UTC(+ts.slice(0, 4), +ts.slice(4, 6) - 1, +ts.slice(6, 8), +ts.slice(8, 10), +ts.slice(10, 12), +ts.slice(12, 14));

const WAYBACK = "https://web.archive.org";

/** Saved copies of pages under a path, newest first, at most one per page per month. */
async function snapshots(pattern: string, from: string): Promise<{ url: string; ts: string }[]> {
  const query = `${WAYBACK}/cdx/search/cdx?url=${pattern}&output=json&from=${from}&filter=statuscode:200&collapse=timestamp:6&fl=original,timestamp&limit=5000`;
  const rows = (JSON.parse(await getText(query)) as string[][]).slice(1);
  return rows
    .map(([url, ts]) => ({ url: url.replace(/^http:/, "https:"), ts }))
    .sort((a, b) => b.ts.localeCompare(a.ts));
}

export function parseOutletSnapshot(html: string, at: number): Point | null {
  const props = pageProps(html);
  const product = typeof props.product === "string" ? JSON.parse(props.product) : props.product;
  if (!product?.name) return null;
  const stocked = (product.variants ?? []).filter((v: any) => v.stockStatus !== "OutOfStock");
  const prices = stocked.map((v: any) => v.discountPrice || v.price).filter((n: number) => n > 0);
  if (!prices.length) return null;
  return {
    name: product.name,
    gender: product.gender === "mens" || product.gender === "men" ? "men" : product.gender === "womens" || product.gender === "women" ? "women" : "unisex",
    source: "outlet",
    at,
    price: Math.min(...prices),
    retail: Math.max(...stocked.map((v: any) => v.price || 0)) || null,
    image: product.mainImage?.url ?? null,
    category: product.categoryEnglish ?? null,
  };
}

export function parseResaleSnapshot(html: string, at: number): Point | null {
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    let data: any;
    try {
      data = JSON.parse(m[1]);
    } catch {
      continue;
    }
    if (data?.["@type"] !== "Product") continue;
    const offers = [data.offers].flat().filter(Boolean);
    const prices = offers
      .filter((o: any) => !o.availability || /InStock/.test(o.availability))
      .map((o: any) => Number(o.price))
      .filter((n: number) => n > 0);
    if (!data.name || !prices.length) return null;
    const image = [data.image].flat()[0];
    return {
      name: String(data.name),
      gender: "unisex",
      source: "resale",
      at,
      price: Math.min(...prices),
      retail: null,
      image: typeof image === "string" ? image.split("?")[0] + "?width=500" : null,
      category: null,
    };
  }
  return null;
}

async function main() {
  const db = openDb();
  const d = new Date(Date.now() - HISTORY_DAYS * 86_400_000);
  const from = d.toISOString().slice(0, 10).replace(/-/g, "");

  const jobs: { url: string; ts: string; parse: (html: string, at: number) => Point | null }[] = [];
  console.log("Listing saved pages…");
  for (const [pattern, parse] of [
    ["outlet.arcteryx.com/us/en/shop/*", parseOutletSnapshot],
    ["resale.arcteryx.com/products/*", parseResaleSnapshot],
  ] as const) {
    try {
      const found = (await snapshots(pattern, from)).filter(({ url }) => /\/(shop|products)\/[^?]+/.test(url));
      console.log(`  ${pattern}: ${found.length} saved pages`);
      jobs.push(...found.map((f) => ({ ...f, parse })));
    } catch (err) {
      console.warn(`  ${pattern}: couldn't list saved pages (${(err as Error).message}); rerun to retry`);
    }
  }

  let done = 0, added = 0, failed = 0;
  for (const job of jobs) {
    const id = `${job.ts}|${job.url}`;
    if (db.wasBackfilled(id)) {
      done++;
      continue;
    }
    try {
      const html = await getText(`${WAYBACK}/web/${job.ts}id_/${job.url}`);
      const point = job.parse(html, stamp(job.ts));
      if (point) {
        db.saveArchived([point]);
        added++;
      }
      db.markBackfilled(id);
    } catch (err) {
      failed++;
      console.warn(`  skipped ${job.url} (${job.ts}): ${(err as Error).message}`);
    }
    if (++done % 25 === 0) console.log(`  ${done}/${jobs.length} pages read, ${added} prices added`);
  }
  console.log(`Done. ${added} prices added, ${failed} pages skipped. Rerun to retry skipped ones.`);
  db.close();
}

if (process.argv[1]?.endsWith("backfill.ts")) await main();
