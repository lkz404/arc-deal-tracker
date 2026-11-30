// Which listings the page shows. The tracker stores everything it sees but is not a copy of the
// stores: only recent listings are served. Discount is a filter on the page, not a rule here.
import type { StoredItem } from "./db.ts";

export const MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000; // about two months

type Listing = Pick<StoredItem, "source" | "listedAt" | "firstSeenAt">;

export function isShown(item: Listing, now: number): boolean {
  // The outlet publishes no listing dates, so the day the tracker first saw an item stands in.
  // ReBird dates every listing; one without a date can't be shown to be recent.
  const listed = item.listedAt ?? (item.source === "outlet" ? item.firstSeenAt : null);
  return listed !== null && now - listed <= MAX_AGE_MS;
}
