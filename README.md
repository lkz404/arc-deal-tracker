# Arcteryx Sale Tracker

A local web page that watches Arc'teryx Outlet (new) and ReBird resale (used). It checks both every
15 minutes and lists newly added items at the top.
Unofficial; not affiliated with Arc'teryx. No API keys or paid services.

## Run

Needs Node 24 or newer.

    npm install
    npm start          # then open http://localhost:3000

Leave it running: it only tracks while the process is alive.

| Command               | What it does                                   |
| --------------------- | ---------------------------------------------- |
| `npm run scrape:once` | One check of both stores, with a printed sample |
| `npm test`            | Unit tests                                     |
| `npm run typecheck`   | Type check                                     |
| `npm run backfill`   | Seed price history from Wayback Machine copies of store pages (resumable) |
| `npm run discover`    | Save raw outlet pages, for when parsing breaks  |

Settings (environment variables): `PORT` (3000), `HOST` (127.0.0.1, this computer only),
`INTERVAL_MS` (900000), `DB_PATH` (data/tracker.db).

## My sizes and the 24-hour feed

- **My sizes** are saved in the browser, per device. Lengths fold into the base size (`M-R` counts as
  M, `6-31` as 6), and footwear is split into men's and women's. One-size and unrecognised codes stay
  visible but are never marked as yours. The rules are in `public/sizes.js`.
- The **feed** shows new items and price drops from the last 24 hours, those in your sizes first.
- Listings with the same product, colour, condition and price share a card. It stays NEW if any size
  is new, and on ReBird cards with older sizes too, the new ones get a dashed outline.

## Look

The page follows the visual style of the Arc'teryx store pages without using their logo, fonts or
site code. Marcellus and Inter Tight (SIL Open Font License, in `public/fonts`) stand in for their
typefaces. Category tiles and the header shortcuts set the same filters as the menus.

## What's shown

Not everything the stores sell. A listing appears only if it was **listed in the last 60 days**,
whatever its discount; tick **Over 20% off** to narrow to the bigger ones (shown in red). ReBird dates
each listing. The outlet publishes no dates, so an outlet item counts
from when this tracker first saw it: on a new install every current outlet item qualifies, and each
drops off 60 days later. Everything is still stored, to spot new listings and price drops. The limits
are in `src/listing-rules.ts`.

## Categories

Items use the stores' own Arc'teryx categories (Shell Jackets, Insulated Jackets, Fleece, Base Layer
and so on). Pick one from **Category**, or type it in **Search**, which matches name, colour and
category. Vests are filed where the store files them, usually Insulated Jackets; search "vest" to find
them. An item the store lists under two categories appears under one.

## Filters

The All listings filters are remembered in the browser and shown in the address bar, so a link can share
them. Filters in a link override the saved ones. My sizes are saved separately and aren't in links.

## Data cleanup

After every check the tracker tidies `data/`:

- listings that have been off the stores for more than 30 days are deleted (if one comes back after
  that, it shows as new);
- check records older than 7 days are deleted, except each store's latest check and latest success;
- cached outlet product pages not refreshed for 30 days are deleted;
- freed space is returned to the disk and SQLite's write-ahead log is emptied.

Listings still on sale are never removed. The periods are set at the top of `src/db.ts`.

## How it behaves

- **First check is the baseline.** Nothing is "new" until something appears after it.
- **New** means a store variant (ReBird) or product colour (Outlet) not seen before, for 24 hours.
  A sold-out item that returns within 30 days is not marked new again.
- **Outlet sizes fill in gradually**, 60 product pages per check, so allow about 30 minutes after the
  first start. Until then prices are the listing price, which may differ by colour. Sizes and stock
  are rechecked every 6 hours, sooner if the listing price changes.
- **Outlet coverage** is the first 48 products of the men's and women's pages and of each of their
  subcategories. A few products in large categories can be missed.
- Delete `data/` to start over.

## Polling courtesy

Requests to each store go one at a time with a 500 ms gap and an honest user agent. The tracker only
reads public pages and the ReBird product feed; it never touches carts, checkout or accounts.
Don't shorten the interval much. If a store starts refusing requests, stop rather than work around it,
and check its terms before hosting this for other people.

## Price history

The **Price history** tab lists one card per model: colours, sizes and conditions are combined, and
the same model from the Outlet and ReBird shares a card. Search matches every word you type.
Opening a card charts the lowest price per store per day for up to a year, with the original price
as a dotted line.

- Every check records today's lowest price for each model. Points older than a year are deleted.
- `npm run backfill` fills earlier months from the Internet Archive's saved copies of store product
  pages (about one per page per month, so it is patchy). Those points are drawn hollow and never
  replace a price this tracker saw. Rerun it any time; finished pages are remembered.
- A link like `/#model=beta-lt-jacket|men` opens a model's chart directly.
- The header shows the clock time of the next check, not a countdown.
