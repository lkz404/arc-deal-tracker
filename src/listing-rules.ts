// Which listings the page shows. The tracker stores everything it sees but is not a copy of the
// stores: only recent listings with a real discount are served.
import type { StoredItem } from "./db.ts";

export const MIN_DISCOUNT_PCT = 20; // shown only when more than this far below the original price
export const MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000; // about two months

type Listing = Pick<StoredItem, "source" | "discountPct" | "listedAt" | "firstSeenAt">;

export function isShown(item: Listing, now: number): boolean {
  // The outlet publishes no listing dates, so the day the tracker first saw an item stands in.
  // ReBird dates every listing; one without a date can't be shown to be recent.
  const listed = item.listedAt ?? (item.source === "outlet" ? item.firstSeenAt : null);
  return item.discountPct > MIN_DISCOUNT_PCT && listed !== null && now - listed <= MAX_AGE_MS;
}
