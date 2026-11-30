import assert from "node:assert/strict";
import { test } from "node:test";
import { usableItems } from "../public/feed.js";
import { activeCount, cleanFilters, matchesSearch, readFilters, toQuery } from "../public/filters.js";
import { availableSizes, isSizeKey } from "../public/sizes.js";

test("filters survive a trip through the address bar", () => {
  const chosen = { source: "resale", category: "Jackets & Vests", size: "fm:9.5", q: "beta é 100%", condition: "Great", deals: "on", sort: "price" };
  assert.deepEqual(readFilters(toQuery(chosen), null), chosen);
});

test("unknown names and bad values are ignored", () => {
  const junk = { source: "ebay", gender: "<b>", size: "huge", sort: "discount", q: "x".repeat(101), category: "  ", evil: "1", deals: "yes" };
  assert.deepEqual(cleanFilters(junk), {});
  assert.equal(toQuery(junk), "");
});

test("a link's filters win over saved ones; otherwise saved ones apply", () => {
  const saved = JSON.stringify({ source: "outlet" });
  assert.deepEqual(readFilters("?gender=women", saved), { gender: "women" });
  assert.deepEqual(readFilters("?utm_source=chat", saved), { source: "outlet" });
});

test("damaged saved filters fall back to none", () => {
  for (const saved of ["{", "null", "[]", "7", '"x"', null]) assert.deepEqual(readFilters("", saved), {}, String(saved));
});

test("sorting is not counted as a filter", () => {
  assert.equal(activeCount({ sort: "price" }), 0);
  assert.equal(activeCount({ sort: "price", source: "outlet", q: "hat" }), 2);
});

test("every pickable size is a valid saved key", () => {
  for (const group of availableSizes([])) for (const v of group.values) assert.ok(isSizeKey(`${group.prefix}:${v}`), `${group.prefix}:${v}`);
  for (const bad of ["", "c:", "c:HUGE", "zz:9", 9, null]) assert.equal(isSizeKey(bad), false, String(bad));
});

const good = { key: "a", name: "Hat", url: "https://example.com", sizes: ["M", null, ""], category: null, price: 1, originalPrice: 2, discountPct: 50, firstSeenAt: 0 };

test("damaged listings are dropped and gaps filled", () => {
  const out = usableItems([good, null, { ...good, price: "1" }, { ...good, sizes: "M" }, { ...good, name: "" }]);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].sizes, ["M"]);
  assert.equal(out[0].category, "Other");
});

test("an empty list is fine, a wrong reply is an error", () => {
  assert.deepEqual(usableItems([]), []);
  assert.throws(() => usableItems({ error: "x" }));
  assert.throws(() => usableItems([{}, {}]));
});

test("search matches name, colour and store category", () => {
  const shell = { name: "Beta AR Men's", color: "Black", category: "Shell Jackets" };
  for (const q of ["shell jacket", "Shell Jackets", "beta black", "  jacket  beta ", "", undefined]) assert.ok(matchesSearch(shell, q), String(q));
  for (const q of ["insulated jacket", "beta fleece"]) assert.equal(matchesSearch(shell, q), false, q);
  assert.ok(matchesSearch({ name: "Cap", color: null, category: "Accessories" }, "accessories"));
});
