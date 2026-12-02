// A "model" is one product regardless of colour, size, condition or store: "Beta LT Jacket Men's".
// Both stores name products the same way, so the name is the identity. Colours never split it.

const GENDER_SUFFIX = /\s*\b(men|women)['’‘`]?s?\s*$/i;

export interface ModelId {
  key: string;
  name: string; // display name, as the store writes it
  gender: string; // "men" | "women" | "unisex"
}

const clean = (s: string) => s.replace(/[’‘`]/g, "'").replace(/\s+/g, " ").trim();

/** The model a listing belongs to. A gender in the name wins; otherwise the listing's own gender. */
export function modelOf(rawName: string, gender: string): ModelId {
  const name = clean(rawName).replace(/^used\s+/i, "");
  const suffix = name.match(GENDER_SUFFIX)?.[1]?.toLowerCase();
  const g = suffix ?? (gender === "men" || gender === "women" ? gender : "unisex");
  const base = name.replace(GENDER_SUFFIX, "");
  const slug = base.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return { key: `${slug}|${g}`, name, gender: g };
}

/** Lower-case text that searches match against: no punctuation, gender spelled out. */
export function searchText(id: ModelId): string {
  const plain = id.name.toLowerCase().replace(/'/g, "").replace(/[^a-z0-9]+/g, " ");
  return ` ${plain} ${id.gender} `;
}

export function searchTokens(q: string): string[] {
  return q.toLowerCase().replace(/'/g, "").split(/[^a-z0-9]+/).filter(Boolean).slice(0, 8);
}

export const DAY_MS = 24 * 60 * 60 * 1000;
export const HISTORY_DAYS = 365;
export const dayOf = (t: number) => Math.floor(t / DAY_MS);
