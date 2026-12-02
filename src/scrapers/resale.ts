// ReBird resale is a Shopify store, so its public products.json feed lists everything.
import { getText } from "./http.ts";
import type { Item } from "./types.ts";

export const BASE = "https://www.resale.arcteryx.com";
const PAGE_SIZE = 250;
const MAX_PAGES = 80;

export interface ShopifyProduct {
  title: string;
  handle: string;
  product_type: string;
  tags: string[];
  images: { src: string }[];
  variants: {
    id: number;
    option1: string | null;
    option2: string | null;
    sku: string | null;
    available: boolean;
    price: string;
    compare_at_price: string | null;
    created_at?: string;
  }[];
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const GENDERS: Record<string, string> = { "men's": "men", "women's": "women", unisex: "unisex" };

// Tags mix colours, campaign labels and categories, so categories are matched against a list.
const CATEGORIES = [
  "Shell Jackets", "Insulated Jackets", "Fleece", "Vests", "Shirts and Tops", "Base Layer", "Pants",
  "Shorts", "Dresses and Skirts", "Footwear", "Packs", "Accessories", "Climbing Gear",
];

export function parseResaleProduct(p: ShopifyProduct): Item[] {
  const genders = p.tags.map((t) => GENDERS[t.toLowerCase()]).filter(Boolean);
  const gender = genders.length === 1 ? genders[0] : "unisex";
  const image = p.images[0]?.src ?? null;

  return p.variants
    .filter((v) => v.available && Number(v.price) > 0)
    .map((v) => {
      // SKUs look like X000010606_fluidity_L_Excellent; the second part is the colour.
      const skuColor = v.sku?.split("_")[1] ?? "";
      const colorTag = p.tags.find((t) => slug(t) === slug(skuColor));
      const category = CATEGORIES.find((c) => p.tags.some((t) => slug(t) === slug(c)));
      const price = Number(v.price);
      return {
        key: `resale:${v.id}`,
        source: "resale" as const,
        name: p.title,
        url: `${BASE}/products/${encodeURIComponent(p.handle)}`,
        image: image && `${image}${image.includes("?") ? "&" : "?"}width=500`,
        gender,
        category: category ?? "Other",
        color: colorTag ?? (skuColor || null),
        sizes: v.option1 ? [v.option1] : [],
        condition: v.option2,
        price,
        originalPrice: Number(v.compare_at_price) || price,
        priceConfirmed: true,
        listedAt: Date.parse(v.created_at ?? "") || null,
      };
    });
}

export async function scrapeResale(): Promise<Item[]> {
  const items = new Map<string, Item>();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const body = await getText(`${BASE}/products.json?limit=${PAGE_SIZE}&page=${page}`);
    const { products } = JSON.parse(body) as { products: ShopifyProduct[] };
    if (!Array.isArray(products)) throw new Error("products.json returned an unexpected shape");
    for (const p of products) for (const item of parseResaleProduct(p)) items.set(item.key, item);
    if (products.length < PAGE_SIZE) return [...items.values()];
  }
  throw new Error(`products.json still had results after ${MAX_PAGES} pages`);
}
