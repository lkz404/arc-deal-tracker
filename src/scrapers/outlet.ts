// The outlet is a Next.js store: listing and product pages embed their data in __NEXT_DATA__.
//
// A category page only renders its first 48 products, so we read each root category and then every
// subcategory it advertises. Listing data has prices and colours; sizes and per-colour stock come
// from product pages, which are fetched a few at a time and cached.
import * as cheerio from "cheerio";
import { getText, HttpError } from "./http.ts";
import type { Item } from "./types.ts";

export const BASE = "https://outlet.arcteryx.com/us/en";
const ROOTS = ["mens", "womens"];
const DETAILS_PER_RUN = 60;
const DETAIL_TTL_MS = 6 * 60 * 60 * 1000;

export interface ListingProduct {
  id: string;
  slug: string;
  name: string;
  price: number;
  discountPrice: number | null;
  minDiscountPrice?: number | null;
  gender: string;
  colourOptions?: { options: { label: string; image?: { url: string } }[] };
  mainImage?: { url: string };
}

export interface ColourDetail {
  sizes: string[];
  price: number;
  originalPrice: number;
}

export interface Detail {
  fetchedAt: number;
  listingPrice: number; // listing price when fetched; a change means the cache is out of date
  category: string | null;
  colours: Record<string, ColourDetail>; // only colours with stock
}

export interface DetailCache {
  get(productId: string): Detail | undefined;
  set(productId: string, detail: Detail): void;
}

export function pageProps(html: string): any {
  const json = cheerio.load(html)("#__NEXT_DATA__").text();
  if (!json) throw new Error("outlet page has no __NEXT_DATA__ (blocked or layout changed)");
  return JSON.parse(json).props.pageProps;
}

const categorySlug = (label: string) => label.toLowerCase().trim().replace(/\s+/g, "-");
const listingPrice = (p: ListingProduct) => p.minDiscountPrice || p.discountPrice || p.price;

export function parseProductPage(product: any, listing: number, now: number): Detail {
  const sizeLabels = new Map<string, string>(
    (product.sizeOptions?.options ?? []).map((o: any) => [String(o.value), String(o.label)]),
  );
  const colourLabels = new Map<string, string>(
    (product.colourOptions ?? []).map((c: any) => [String(c.id), String(c.label)]),
  );
  const colours: Detail["colours"] = {};
  for (const v of product.variants ?? []) {
    const label = colourLabels.get(String(v.colourId));
    if (!label || v.stockStatus === "OutOfStock") continue;
    const price = v.discountPrice || v.price;
    const entry = (colours[label] ??= { sizes: [], price, originalPrice: v.price });
    if (price < entry.price) Object.assign(entry, { price, originalPrice: v.price });
    const size = sizeLabels.get(String(v.sizeId));
    if (size && !entry.sizes.includes(size)) entry.sizes.push(size);
  }
  return { fetchedAt: now, listingPrice: listing, category: product.categoryEnglish ?? null, colours };
}

export function toItems(p: ListingProduct, gender: string, category: string, detail?: Detail): Item[] {
  const current = detail && detail.listingPrice === listingPrice(p) ? detail : undefined;
  const options = p.colourOptions?.options ?? [];
  return options.flatMap((colour) => {
    const stock = current?.colours[colour.label];
    if (current && !stock) return []; // sold out in this colour
    // While a refresh is pending, keep showing the last known sizes.
    const sizes = stock?.sizes ?? detail?.colours[colour.label]?.sizes ?? [];
    return [
      {
        key: `outlet:${p.id}:${colour.label}`,
        source: "outlet" as const,
        name: p.name,
        url: `${BASE}/shop/${p.slug}`,
        image: colour.image?.url ?? p.mainImage?.url ?? null,
        gender,
        category,
        color: colour.label,
        sizes,
        condition: null,
        price: stock?.price ?? listingPrice(p),
        originalPrice: stock?.originalPrice ?? p.price,
        priceConfirmed: stock !== undefined,
      },
    ];
  });
}

interface Found {
  product: ListingProduct;
  genders: Set<string>;
  category: string | null;
}

async function scrapeListings(): Promise<Map<string, Found>> {
  const found = new Map<string, Found>();
  const add = (products: ListingProduct[], gender: string, category: string | null) => {
    for (const product of products) {
      const entry = found.get(product.id) ?? { product, genders: new Set<string>(), category: null };
      entry.genders.add(gender);
      entry.category ??= category;
      found.set(product.id, entry);
    }
  };

  for (const root of ROOTS) {
    const gender = root === "mens" ? "men" : "women";
    const props = pageProps(await getText(`${BASE}/c/${root}`));
    if (!props.initialProductList?.length) throw new Error(`outlet /c/${root} listed no products`);
    add(props.initialProductList, gender, null);

    const facet = props.initialFilterFacets?.filterCategories
      ?.flatMap((c: any) => c.items ?? [])
      .find((i: any) => i.id === "categories");
    for (const { id } of facet?.items ?? []) {
      try {
        const sub = pageProps(await getText(`${BASE}/c/${root}/${categorySlug(id)}`));
        add(sub.initialProductList ?? [], gender, id);
      } catch (err) {
        if (!(err instanceof HttpError && err.status === 404)) throw err;
      }
    }
  }
  return found;
}

export async function scrapeOutlet(cache: DetailCache, now = Date.now()): Promise<Item[]> {
  const found = await scrapeListings();

  // Never-fetched products first, then changed prices, then the oldest cache entries.
  const due = [...found.values()]
    .map((f) => {
      const d = cache.get(f.product.id);
      const priority = !d ? 0 : d.listingPrice !== listingPrice(f.product) ? 1 : 2;
      return { f, priority, fetchedAt: d?.fetchedAt ?? 0 };
    })
    .filter((x) => x.priority < 2 || now - x.fetchedAt > DETAIL_TTL_MS)
    .sort((a, b) => a.priority - b.priority || a.fetchedAt - b.fetchedAt)
    .slice(0, DETAILS_PER_RUN);

  for (const { f } of due) {
    try {
      const props = pageProps(await getText(`${BASE}/shop/${f.product.slug}`));
      const product = typeof props.product === "string" ? JSON.parse(props.product) : props.product;
      cache.set(f.product.id, parseProductPage(product, listingPrice(f.product), now));
    } catch (err) {
      // One bad product page shouldn't fail the run; the listing data still works.
      console.warn(`outlet detail ${f.product.slug}: ${(err as Error).message}`);
    }
  }

  return [...found.values()].flatMap(({ product, genders, category }) => {
    const detail = cache.get(product.id);
    const gender = genders.size > 1 ? "unisex" : [...genders][0];
    return toItems(product, gender, category ?? detail?.category ?? "Other", detail);
  });
}
