# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

The owner and a small group of friends who hunt for deals on Arc'teryx clothing. They open the tracker a few times a day, mostly on a phone, to see what is new and click through to buy quickly. Each person has their own sizes.

## Product Purpose

Shows items from Arc'teryx Outlet and ReBird resale, with newly added items first. It shows only listings from the last 60 days, and says so on the page, so it isn't a copy of the stores. Discounts over 20% are highlighted and can be filtered to. Success means a user spots a good deal in their size soon after it appears.

## Positioning

One view across the new outlet and used resale stores, checked about every 15 minutes, that remembers what is newly added.

## Operating Context

- Runs locally as a Node server with a SQLite file; tracking happens only while it is running.
- Purchases happen on the store sites; the tracker links out and never touches carts or accounts.

## Capabilities and Constraints

- Data: ReBird product feed and outlet web pages, requested politely, one at a time.
- An item is "new" for 24 hours after first being seen; the first check is a baseline.
- ReBird lists each size and condition separately. Outlet sizes fill in over the first few checks.
- Size codes differ by store and category: letters, footwear numbers, waist and numeric sizes, length suffixes, one-size.
- No email or accounts (email features were removed at the owner's request).
- Open: how friends reach the tracker from their own devices (it currently serves this computer only).

## Evidence on Hand

- Live store data: product names, photos, prices, original prices, sizes, condition.
- No testimonials, usage figures or brand assets; do not invent them. Unofficial, not affiliated with Arc'teryx.

## Product Principles

1. New and relevant to my size comes before the full catalogue.
2. Never silently hide a matching item.
3. A quick check on a phone should answer "anything for me?" immediately.
4. Be honest about freshness and failures.
