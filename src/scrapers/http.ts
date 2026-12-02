// Polite fetch: one request at a time per host, a gap between requests, retries with backoff.
// Requests go through node:https rather than fetch(): ReBird's Shopify edge answers every request
// shaped like Node's fetch (it adds sec-fetch-mode: cors and accept: */*) with an instant 429
// "local_rate_limited", even the first one of the day, while plain HTTPS clients get the feed.
import https from "node:https";
import zlib from "node:zlib";

const USER_AGENT = "arc-deal-tracker/0.1 (personal price tracker)";
const GAP_MS = 500;
// ReBird rate-limits quickly (429 "local_rate_limited", retry-after 60), so it gets a longer gap.
const HOST_GAP_MS: Record<string, number> = { "www.resale.arcteryx.com": 2_000 };
const TIMEOUT_MS = 20_000;
const RETRIES = 2;
const RATE_LIMIT_RETRIES = 3;
const MAX_RETRY_AFTER_MS = 120_000;

const queues = new Map<string, Promise<unknown>>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class HttpError extends Error {
  status: number;
  retryAfterMs: number | null;
  constructor(status: number, url: string, retryAfterMs: number | null = null) {
    super(`HTTP ${status} for ${url}`);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** A Retry-After header in seconds or as a date, in milliseconds; null if absent or unusable. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | null {
  if (!value) return null;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

/** How long to wait before retrying, or null to give up. A rate limit waits as long as the store asks. */
export function retryDelay(status: number, retryAfterMs: number | null, attempt: number): number | null {
  if (status === 429) {
    if (attempt >= RATE_LIMIT_RETRIES) return null;
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(retryAfterMs ?? 0, 10_000 * (attempt + 1)));
  }
  if (status === 0 || status >= 500) return attempt >= RETRIES ? null : 1_500 * (attempt + 1);
  return null;
}

const MAX_REDIRECTS = 5;

function decode(body: Buffer, encoding: string | undefined): string {
  switch (encoding?.trim().toLowerCase()) {
    case "gzip":
    case "x-gzip":
      return zlib.gunzipSync(body).toString("utf8");
    case "deflate":
      return zlib.inflateSync(body).toString("utf8");
    case "br":
      return zlib.brotliDecompressSync(body).toString("utf8");
    default:
      return body.toString("utf8");
  }
}

/** One GET, following redirects. Throws HttpError for a non-2xx answer, a plain Error for network trouble. */
function get(url: string, redirects = 0): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          "user-agent": USER_AGENT,
          "accept-language": "en-US,en;q=0.9",
          "accept-encoding": "gzip, deflate, br",
        },
        timeout: TIMEOUT_MS,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = res.headers.location;
        if (status >= 300 && status < 400 && location) {
          res.resume();
          if (redirects >= MAX_REDIRECTS) return reject(new HttpError(status, url));
          return resolve(get(new URL(location, url).href, redirects + 1));
        }
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("error", reject);
        res.on("end", () => {
          if (status < 200 || status >= 300) {
            const retryAfter = res.headers["retry-after"];
            return reject(new HttpError(status, url, parseRetryAfter(typeof retryAfter === "string" ? retryAfter : null)));
          }
          try {
            resolve(decode(Buffer.concat(chunks), res.headers["content-encoding"]));
          } catch (err) {
            reject(err);
          }
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error(`timed out after ${TIMEOUT_MS / 1000}s`)));
    req.on("error", reject);
  });
}

async function attempt(url: string): Promise<string> {
  for (let i = 0; ; i++) {
    try {
      return await get(url);
    } catch (err) {
      const delay = retryDelay(
        err instanceof HttpError ? err.status : 0,
        err instanceof HttpError ? err.retryAfterMs : null,
        i,
      );
      if (delay === null) throw err;
      await sleep(delay);
    }
  }
}

export function getText(url: string): Promise<string> {
  const host = new URL(url).host;
  const prev = queues.get(host) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(() => attempt(url));
  queues.set(host, next.catch(() => {}).then(() => sleep(HOST_GAP_MS[host] ?? GAP_MS)));
  return next;
}
