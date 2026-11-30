// Card grouping and the rules for what counts as news.
import { compareSizes, mySizes } from "./sizes.js";

export const DAY = 24 * 60 * 60 * 1000;

export const isNew = (item, now) => !item.isBaseline && now - item.firstSeenAt < DAY;
export const isDrop = (item, now) =>
  item.prevPrice !== null && item.prevPrice > item.price && now - item.priceChangedAt < DAY;

const isText = (v) => typeof v === "string" && v.length > 0;

/**
 * Checks the tracker's reply. One damaged listing is dropped rather than breaking the page;
 * a reply that is wrong altogether counts as a failed load.
 */
export function usableItems(data) {
  if (!Array.isArray(data)) throw new Error("unexpected reply: not a list");
  const items = data
    .filter(
      (i) =>
        i && isText(i.key) && isText(i.name) && isText(i.url) && Array.isArray(i.sizes) &&
        [i.price, i.originalPrice, i.discountPct, i.firstSeenAt].every(Number.isFinite),
    )
    .map((i) => ({ ...i, sizes: i.sizes.filter(isText), category: i.category || "Other" }));
  if (data.length && !items.length) throw new Error("unexpected reply: no usable listings");
  return items;
}

/**
 * ReBird lists every size separately, so listings that otherwise look identical share a card.
 * News belongs to the listings: a card stays NEW if any of them is new, and remembers which sizes.
 */
export function groupCards(items, prefs, now) {
  const groups = new Map();
  for (const item of items) {
    const id = [item.url, item.color, item.condition, item.price].join("|");
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(item);
  }

  return [...groups].map(([id, members]) => {
    const first = members[0];
    const fresh = members.filter((m) => isNew(m, now));
    const drops = members.filter((m) => isDrop(m, now)).sort((a, b) => b.priceChangedAt - a.priceChangedAt);
    const sizes = [...new Set(members.flatMap((m) => m.sizes))].sort((a, b) => compareSizes(a, b, first));
    const newAt = fresh.length ? Math.max(...fresh.map((m) => m.firstSeenAt)) : null;
    const dropAt = drops[0]?.priceChangedAt ?? null;
    const freshSizes = new Set(fresh.flatMap((m) => m.sizes));
    // Mark sizes only where it tells them apart from older ones; if all are new, the NEW tag says so.
    // Only ReBird tracks each size on its own; an outlet listing covers a whole colour.
    const mixed = first.source === "resale" && sizes.some((s) => !freshSizes.has(s));
    return {
      ...first,
      id,
      keys: members.map((m) => m.key),
      sizes,
      newSizes: mixed ? freshSizes : new Set(),
      mine: new Set(mySizes({ ...first, sizes }, prefs)),
      firstSeenAt: Math.max(...members.map((m) => m.firstSeenAt)),
      newAt,
      dropFrom: drops[0]?.prevPrice ?? null,
      newsAt: newAt === null && dropAt === null ? null : Math.max(newAt ?? 0, dropAt ?? 0),
    };
  });
}

/** The 24-hour feed, newest first, split by whether a card comes in one of your sizes. */
export function buildFeed(cards) {
  const news = cards.filter((c) => c.newsAt !== null).sort((a, b) => b.newsAt - a.newsAt);
  return { mine: news.filter((c) => c.mine.size), others: news.filter((c) => !c.mine.size) };
}

// The stores' own categories, in the order they're offered.
const CATEGORY_ORDER = [
  "Shell Jackets", "Insulated Jackets", "Fleece", "Base Layer", "Shirts and Tops", "Pants", "Shorts",
  "Dresses and Skirts", "Footwear", "Packs", "Accessories", "Climbing Gear",
];

/**
 * One photo per category in stock. It favours a product named like the category (a jacket for
 * jackets), then the biggest discount, so the choice stays put between checks.
 */
export function categoryTiles(items) {
  return CATEGORY_ORDER.flatMap((category) => {
    const noun = category.split(" ").at(-1).replace(/s$/, "").toLowerCase();
    const named = (i) => Number(i.name.toLowerCase().includes(noun));
    const [best] = items
      .filter((i) => i.category === category && i.image)
      .sort((a, b) => named(b) - named(a) || b.discountPct - a.discountPct || a.key.localeCompare(b.key));
    return best ? [{ category, image: best.image }] : [];
  });
}

/** Identifies each piece of news, so the popup announces it only once. */
export function newsEvents(items, now) {
  return items.flatMap((item) => [
    ...(isNew(item, now) ? [{ id: `new|${item.key}`, key: item.key }] : []),
    ...(isDrop(item, now) ? [{ id: `drop|${item.key}|${item.priceChangedAt}`, key: item.key }] : []),
  ]);
}
