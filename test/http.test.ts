import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRetryAfter, retryDelay } from "../src/scrapers/http.ts";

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
