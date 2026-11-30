// Polite fetch: one request at a time per host, a gap between requests, retries with backoff.
const USER_AGENT = "arc-deal-tracker/0.1 (personal price tracker)";
const GAP_MS = 500;
const TIMEOUT_MS = 20_000;
const RETRIES = 2;

const queues = new Map<string, Promise<unknown>>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class HttpError extends Error {
  status: number;
  constructor(status: number, url: string) {
    super(`HTTP ${status} for ${url}`);
    this.status = status;
  }
}

async function attempt(url: string): Promise<string> {
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(url, {
        headers: { "user-agent": USER_AGENT, "accept-language": "en-US,en;q=0.9" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) throw new HttpError(res.status, url);
      return await res.text();
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 0;
      const retryable = status === 0 || status === 429 || status >= 500;
      if (!retryable || i >= RETRIES) throw err;
      await sleep((status === 429 ? 10_000 : 1_500) * (i + 1));
    }
  }
}

export function getText(url: string): Promise<string> {
  const host = new URL(url).host;
  const prev = queues.get(host) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(() => attempt(url));
  queues.set(host, next.catch(() => {}).then(() => sleep(GAP_MS)));
  return next;
}
