// Dumps raw outlet HTML into data/discover/ and reports which embedded data it contains.
import { mkdirSync, writeFileSync } from "node:fs";
import * as cheerio from "cheerio";
import { getText } from "./scrapers/http.ts";

const urls = process.argv.slice(2);
if (urls.length === 0) {
  urls.push(
    "https://outlet.arcteryx.com/us/en/c/mens",
    "https://outlet.arcteryx.com/us/en/shop/mens/creston-ar-pant-0583",
  );
}

mkdirSync("data/discover", { recursive: true });
for (const url of urls) {
  const html = await getText(url);
  const file = `data/discover/${url.split("/").filter(Boolean).pop()}.html`;
  writeFileSync(file, html);
  const $ = cheerio.load(html);
  console.log(`\n${url}\n  saved ${file} (${html.length} chars)`);
  $("script").each((_, el) => {
    const body = $(el).text();
    const label = $(el).attr("id") || $(el).attr("type") || "inline";
    if (body.length > 500) console.log(`  script ${label}: ${body.length} chars: ${body.slice(0, 120).replace(/\s+/g, " ")}`);
  });
}
