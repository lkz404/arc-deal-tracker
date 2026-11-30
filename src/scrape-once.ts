// Runs one scrape of both stores and prints a summary.
import { openDb } from "./db.ts";
import { runOnce } from "./scheduler.ts";

const db = openDb();
await runOnce(db);
const items = db.availableItems();
for (const source of ["outlet", "resale"]) {
  const mine = items.filter((i) => i.source === source);
  console.log(`\n${source}: ${mine.length} available, ${mine.filter((i) => i.discountPct > 20).length} more than 20% off`);
  console.table(
    [...mine]
      .sort(() => Math.random() - 0.5)
      .slice(0, 5)
      .map((i) => ({
        name: i.name,
        color: i.color,
        category: i.category,
        sizes: i.sizes.join(" "),
        price: i.price,
        original: i.originalPrice,
        off: `${i.discountPct}%`,
        url: i.url,
      })),
  );
}
db.close();
