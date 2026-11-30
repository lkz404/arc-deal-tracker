import assert from "node:assert/strict";
import { test } from "node:test";
import { buildFeed, categoryTiles, DAY, groupCards, newsEvents } from "../public/feed.js";
import { mySizes, parseSize } from "../public/sizes.js";

const clothing = { category: "Pants", gender: "men" };
const shoe = (gender: string) => ({ category: "Footwear", gender });

test("letter sizes ignore length suffixes and spelling", () => {
  for (const code of ["M", "MR", "M-R", "M-A", "MT"]) assert.deepEqual(parseSize(code, clothing), ["c:M"], code);
  for (const code of ["2X", "2XR", "XXL"]) assert.deepEqual(parseSize(code, clothing), ["c:XXL"], code);
  assert.deepEqual(parseSize("XLS", clothing), ["c:XL"]);
  assert.deepEqual(parseSize("XL-R", clothing), ["c:XL"]);
  assert.deepEqual(parseSize("XXSR", clothing), ["c:XXS"]);
  assert.deepEqual(parseSize("SS", clothing), ["c:S"]);
});

test("combined letter sizes match both", () => {
  assert.deepEqual(parseSize("SM", clothing), ["c:S", "c:M"]);
  assert.deepEqual(parseSize("S-M", clothing), ["c:S", "c:M"]);
  assert.deepEqual(parseSize("LXL", clothing), ["c:L", "c:XL"]);
});

test("numeric sizes use the first number", () => {
  for (const [code, want] of [["32", "32"], ["32-R", "32"], ["00-R", "00"], ["6-31", "6"], ["4 - 31", "4"], ["36-35", "36"], ["0-32", "0"]]) {
    assert.deepEqual(parseSize(code, clothing), [`n:${want}`], code);
  }
});

test("footwear is split by gender", () => {
  assert.deepEqual(parseSize("9", shoe("men")), ["fm:9"]);
  assert.deepEqual(parseSize("8.5", shoe("women")), ["fw:8.5"]);
  assert.deepEqual(parseSize("9M/10W", shoe("unisex")), ["fm:9", "fw:10"]);
  assert.deepEqual(parseSize("7", shoe("unisex")), ["fm:7", "fw:7"]);
});

test("one-size and unknown codes match no pick", () => {
  for (const code of ["NA", "REG", "TALL", "One Size", "??"]) assert.deepEqual(parseSize(code, clothing), [], code);
});

test("my sizes respect who I shop for", () => {
  const item = { category: "Pants", gender: "women", sizes: ["M-R", "L"] };
  const sizes = new Set(["c:M"]);
  assert.deepEqual(mySizes(item, { gender: "both", sizes }), ["M-R"]);
  assert.deepEqual(mySizes(item, { gender: "men", sizes }), []);
  const boot = { category: "Footwear", gender: "unisex", sizes: ["9M/10W"] };
  assert.deepEqual(mySizes(boot, { gender: "men", sizes: new Set(["fw:10"]) }), []);
  assert.deepEqual(mySizes(boot, { gender: "women", sizes: new Set(["fw:10"]) }), ["9M/10W"]);
});

const NOW = 10 * DAY;
const listing = (key: string, over: object = {}) => ({
  key, source: "resale", url: "https://x/p", name: "Pant", color: "Black", condition: "Great", gender: "men",
  category: "Pants", sizes: ["L"], price: 80, originalPrice: 100, discountPct: 20, image: null,
  isBaseline: true, firstSeenAt: NOW - 3 * DAY, prevPrice: null, priceChangedAt: null, ...over,
});
const prefs = { gender: "both", sizes: new Set(["c:M"]) };

test("a card stays NEW when an older size comes first, and remembers which size is new", () => {
  const items = [listing("old"), listing("new", { sizes: ["M"], isBaseline: false, firstSeenAt: NOW - 1000 })];
  const [card, ...rest] = groupCards(items, prefs, NOW);
  assert.equal(rest.length, 0);
  assert.equal(card.newAt, NOW - 1000);
  assert.deepEqual(card.sizes, ["M", "L"]);
  assert.deepEqual([...card.newSizes], ["M"]);
  assert.deepEqual([...card.mine], ["M"]);
});

test("a card whose sizes are all new marks none of them", () => {
  const [card] = groupCards([listing("a", { isBaseline: false, firstSeenAt: NOW - 1 })], prefs, NOW);
  assert.equal(card.newAt, NOW - 1);
  assert.equal(card.newSizes.size, 0);
});

test("outlet cards are NEW without marking sizes", () => {
  const [card] = groupCards([listing("o", { source: "outlet", isBaseline: false, firstSeenAt: NOW - 1 })], prefs, NOW);
  assert.equal(card.newAt, NOW - 1);
  assert.equal(card.newSizes.size, 0);
});

test("the feed holds new items and drops from 24 hours, mine apart, newest first", () => {
  const items = [
    listing("stale", { url: "https://x/a", isBaseline: false, firstSeenAt: NOW - 2 * DAY }),
    listing("drop", { url: "https://x/b", prevPrice: 90, priceChangedAt: NOW - 500 }),
    listing("older", { url: "https://x/c", isBaseline: false, firstSeenAt: NOW - 900 }),
    listing("mine", { url: "https://x/d", sizes: ["M"], isBaseline: false, firstSeenAt: NOW - 700 }),
  ];
  const feed = buildFeed(groupCards(items, prefs, NOW));
  assert.deepEqual(feed.mine.map((c: any) => c.keys[0]), ["mine"]);
  assert.deepEqual(feed.others.map((c: any) => c.keys[0]), ["drop", "older"]);
  assert.equal(feed.others[0].dropFrom, 90);
  assert.equal(newsEvents(items, NOW).length, 3);
});

test("category tiles keep store order, skip Other, and favour a matching, bigger-discount photo", () => {
  const p = (key: string, category: string, name: string, discountPct: number, image: string | null = key) => ({ key, category, name, discountPct, image });
  const tiles = categoryTiles([
    p("a", "Pants", "Gamma Pant", 10), p("b", "Pants", "Gamma Pant", 30), p("v", "Shell Jackets", "Beta Vest", 90),
    p("j", "Shell Jackets", "Beta Jacket", 5), p("o", "Other", "Thing", 50), p("n", "Fleece", "Fleece Hoody", 50, null),
  ]);
  assert.deepEqual(tiles, [{ category: "Shell Jackets", image: "j" }, { category: "Pants", image: "b" }]);
});
