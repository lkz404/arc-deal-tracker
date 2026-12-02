import { fileURLToPath } from "node:url";
import fastifyCompress from "@fastify/compress";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { openDb, type StoredItem } from "./db.ts";
import { isShown } from "./listing-rules.ts";
import { startScheduler } from "./scheduler.ts";

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST ?? "127.0.0.1";

interface Query {
  source?: string;
  gender?: string;
  category?: string;
  size?: string;
  minDiscount?: string;
  sort?: "discount" | "newest" | "price";
}

const sorters = {
  discount: (a: StoredItem, b: StoredItem) => b.discountPct - a.discountPct,
  newest: (a: StoredItem, b: StoredItem) => b.firstSeenAt - a.firstSeenAt,
  price: (a: StoredItem, b: StoredItem) => a.price - b.price,
};

const db = openDb();
const app = Fastify();
// The item list is large and phones fetch it every minute.
await app.register(fastifyCompress);
await app.register(fastifyStatic, { root: fileURLToPath(new URL("../public", import.meta.url)) });

app.get<{ Querystring: Query }>("/api/items", async (req) => {
  const q = req.query;
  const min = Number(q.minDiscount) || 0;
  const now = Date.now();
  return db
    .availableItems()
    .filter(
      (i) =>
        isShown(i, now) &&
        (!q.source || i.source === q.source) &&
        (!q.gender || i.gender === q.gender || i.gender === "unisex") &&
        (!q.category || i.category === q.category) &&
        (!q.size || i.sizes.includes(q.size)) &&
        i.discountPct >= min,
    )
    .sort(sorters[q.sort ?? "discount"] ?? sorters.discount);
});

// Models: one entry per product, whatever its colour. Search matches every word typed.
app.get<{ Querystring: { q?: string; offset?: string } }>("/api/models", async (req) =>
  db.searchModels(String(req.query.q ?? "").slice(0, 100), 48, Math.max(0, Number(req.query.offset) || 0)),
);

app.get<{ Params: { key: string } }>("/api/models/:key", async (req, reply) => {
  const history = db.modelHistory(req.params.key);
  return history ?? reply.code(404).send({ error: "unknown model" });
});

const state = { scheduler: null as ReturnType<typeof startScheduler> | null };

app.get("/api/status", async () => ({
  now: Date.now(),
  running: state.scheduler?.running ?? false,
  nextRunAt: state.scheduler?.nextRunAt ?? null,
  cooldowns: Object.fromEntries([...(state.scheduler?.cooldowns ?? [])].map(([s, c]) => [s, c.until])),
  // What each store's last run cost: requests sent, 429s received, and the gap the next run will use.
  requestStats: Object.fromEntries(state.scheduler?.stats ?? []),
  sources: db.status(),
}));

// Listen first: if the port is taken we exit before starting a second scraper.
await app.listen({ port: PORT, host: HOST });
state.scheduler = startScheduler(db);
console.log(`Arc'teryx deal tracker: http://localhost:${PORT}`);
