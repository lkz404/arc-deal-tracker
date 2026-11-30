export type Source = "outlet" | "resale";

export interface Item {
  key: string;
  source: Source;
  name: string;
  url: string;
  image: string | null;
  gender: string; // "men" | "women" | "unisex"
  category: string;
  color: string | null;
  sizes: string[];
  condition: string | null;
  price: number;
  originalPrice: number;
  priceConfirmed: boolean; // false while only an approximate listing price is known
  listedAt?: number | null; // when the store listed it, if the store says
}

export function discountPct(price: number, originalPrice: number): number {
  if (!(originalPrice > 0) || price >= originalPrice) return 0;
  return Math.round((1 - price / originalPrice) * 1000) / 10;
}
