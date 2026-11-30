// The All listings filters, kept in the address bar and this browser. Both can hold anything, so
// every value is checked before use.
import { isSizeKey } from "./sizes.js";

const oneOf = (...allowed) => (v) => allowed.includes(v);
const label = (v) => v.length <= 40;
const RULES = {
  source: oneOf("outlet", "resale"),
  gender: oneOf("men", "women"),
  category: label,
  size: isSizeKey,
  condition: label,
  sort: oneOf("newest", "price"), // "discount" is the default, so it is never stored
  q: (v) => v.length <= 100,
  deals: oneOf("on"),
};

export function cleanFilters(values) {
  const clean = {};
  for (const [name, valid] of Object.entries(RULES)) {
    const value = values?.[name];
    if (typeof value === "string" && value.trim() && valid(value)) clean[name] = value;
  }
  return clean;
}

/** A link with filters in it wins over what this browser saved. */
export function readFilters(search, saved) {
  const linked = cleanFilters(Object.fromEntries(new URLSearchParams(search)));
  if (Object.keys(linked).length) return linked;
  try {
    return cleanFilters(JSON.parse(saved ?? "{}"));
  } catch {
    return {};
  }
}

export function toQuery(filters) {
  const query = new URLSearchParams(cleanFilters(filters)).toString();
  return query ? `?${query}` : "";
}

/**
 * Every typed word must appear in the item's name, colour or store category, so "shell jacket"
 * finds everything the stores file under Shell Jackets.
 */
export function matchesSearch({ name, color, category }, query) {
  const text = `${name} ${color ?? ""} ${category ?? ""}`.toLowerCase();
  return (query ?? "").toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

/** How many filters narrow the list. Sorting doesn't. */
export const activeCount = (filters) => Object.keys(cleanFilters(filters)).filter((n) => n !== "sort").length;
