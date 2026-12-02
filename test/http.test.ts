import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import zlib from "node:zlib";
import { get, HttpError, nextGap, parseRetryAfter, retryDelay } from "../src/scrapers/http.ts";

/** Serves one handler on a free local port for the length of `use`. */
async function withServer(
  handler: http.RequestListener,
  use: (base: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    await use(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
}

test("requests don't look like Node's fetch(), which ReBird answers with 429", async () => {
  let seen: http.IncomingHttpHeaders = {};
  await withServer(
    (req, res) => {
      seen = req.headers;
      res.end("ok");
    },
    async (base) => {
      assert.equal(await get(`${base}/products.json`), "ok");
    },
  );
  assert.equal(seen["sec-fetch-mode"], undefined);
  assert.equal(seen.accept, undefined);
  assert.match(String(seen["user-agent"]), /^arc-deal-tracker\//);
});

test("redirects are followed", async () => {
  await withServer(
    (req, res) => {
      if (req.url === "/old") res.writeHead(302, { location: "/new" }).end();
      else res.end(`at ${req.url}`);
    },
    async (base) => assert.equal(await get(`${base}/old`), "at /new"),
  );
});

test("gzip responses are decoded", async () => {
  await withServer(
    (_req, res) => res.writeHead(200, { "content-encoding": "gzip" }).end(zlib.gzipSync('{"products":[]}')),
    async (base) => assert.equal(await get(base), '{"products":[]}'),
  );
});

test("a 429 becomes an HttpError carrying the store's Retry-After", async () => {
  await withServer(
    (_req, res) => res.writeHead(429, { "retry-after": "5" }).end("local_rate_limited"),
    async (base) => {
      const err = await get(base).catch((e) => e);
      assert.ok(err instanceof HttpError);
      assert.equal(err.status, 429);
      assert.equal(err.retryAfterMs, 5_000);
    },
  );
});

test("a refused run doubles the gap up to a cap; clean runs ease it back to the base", () => {
  assert.equal(nextGap(4_000, 4_000, true), 8_000);
  assert.equal(nextGap(8_000, 4_000, true), 16_000);
  assert.equal(nextGap(16_000, 4_000, true), 20_000);
  assert.equal(nextGap(20_000, 4_000, false), 16_000);
  assert.equal(nextGap(4_400, 4_000, false), 4_300);
  assert.equal(nextGap(4_000, 4_000, false), 4_000);
});

test("Retry-After is read in seconds or as a date", () => {
  assert.equal(parseRetryAfter("60"), 60_000);
  assert.equal(parseRetryAfter(null), null);
  assert.equal(parseRetryAfter("soon"), null);
  assert.equal(parseRetryAfter(new Date(5_000).toUTCString(), 2_000), 3_000);
});

test("a rate limit waits at least as long as the store asks, up to a cap", () => {
  assert.equal(retryDelay(429, 60_000, 0), 60_000);
  assert.equal(retryDelay(429, null, 0), 10_000);
  assert.equal(retryDelay(429, 3_600_000, 0), 120_000);
  assert.equal(retryDelay(429, 60_000, 3), null);
});

test("server errors retry briefly; other errors do not", () => {
  assert.equal(retryDelay(503, null, 0), 1_500);
  assert.equal(retryDelay(0, null, 2), null);
  assert.equal(retryDelay(404, null, 0), null);
});

import { COOLDOWN_BASE_MS, COOLDOWN_MAX_MS, cooldownFor } from "../src/scheduler.ts";

test("a rate-limited store is left alone for longer each time, up to a cap", () => {
  assert.equal(cooldownFor(0, 60_000), COOLDOWN_BASE_MS);
  assert.equal(cooldownFor(1, null), COOLDOWN_BASE_MS * 2);
  assert.equal(cooldownFor(5, null), COOLDOWN_MAX_MS);
  assert.equal(cooldownFor(0, 3 * 60 * 60_000), COOLDOWN_MAX_MS);
});
