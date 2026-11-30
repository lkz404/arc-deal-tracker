// Turns the stores' many size codes into a few pickable sizes.
// Keys: "c:M" clothing letter, "n:32" waist or numeric, "fm:9" men's footwear, "fw:10" women's footwear.

export const LETTERS = ["XXXS", "XXS", "XS", "S", "M", "L", "XL", "XXL", "XXXL"];
const NUMERIC = ["00", "0", "2", "4", "6", "8", "10", "12", "14", "16", "28", "29", "30", "31", "32", "33", "34", "36", "38"];
const range = (from, to) => Array.from({ length: (to - from) * 2 + 1 }, (_, i) => String(from + i / 2));

export const SIZE_GROUPS = [
  { prefix: "c", label: "Clothing", short: "", values: LETTERS.slice(1) },
  { prefix: "n", label: "Waist and numeric", short: "", values: NUMERIC },
  { prefix: "fm", label: "Men's footwear (US)", short: "Men's shoe ", values: range(7, 13), gender: "men" },
  { prefix: "fw", label: "Women's footwear (US)", short: "Women's shoe ", values: range(5, 12), gender: "women" },
];

const ALIASES = { "2X": "XXL", "2XL": "XXL", "3X": "XXXL", "3XL": "XXXL" };
const LETTER = "XXXS|XXS|XS|XXXL|XXL|XL|2XL|3XL|2X|3X|S|M|L";
const COMBINED = /^(?:(S)[-/]?(M)|(M)[-/]?(L)|(L)[-/]?(XL))$/; // "SM" and "LXL" fit either size
const WITH_LENGTH = new RegExp(`^(${LETTER})(?:\\s*-?\\s*(?:R|S|T|A))?$`);
// "32", "32-R", and size-inseam forms such as "6-31" or "4 - 31".
const NUMBER = /^(\d{1,2})(?:\s*-?\s*(?:R|S|T)|\s*-\s*\d{2})?$/;
const DUAL_SHOE = /^(\d{1,2}(?:\.5)?)M\s*\/\s*(\d{1,2}(?:\.5)?)W$/;
const SHOE = /^(\d{1,2}(?:\.5)?)([MW])?$/;

export const isSizeKey = (key) =>
  typeof key === "string" && /^(?:c:X{0,3}[SML]|n:\d{1,2}|f[mw]:\d{1,2}(?:\.5)?)$/.test(key);

/** The pickable sizes a store's size code counts as. Empty for one-size and unrecognised codes. */
export function parseSize(raw, { category, gender }) {
  const code = String(raw).trim().toUpperCase();

  if (category === "Footwear") {
    const dual = code.match(DUAL_SHOE);
    if (dual) return [`fm:${dual[1]}`, `fw:${dual[2]}`];
    const shoe = code.match(SHOE);
    if (shoe) {
      const [, size, marked] = shoe;
      if (marked) return [`${marked === "M" ? "fm" : "fw"}:${size}`];
      if (gender === "men") return [`fm:${size}`];
      if (gender === "women") return [`fw:${size}`];
      return [`fm:${size}`, `fw:${size}`];
    }
  }

  const combined = code.match(COMBINED);
  if (combined) return combined.slice(1).filter(Boolean).map((s) => `c:${s}`);
  const letter = code.match(WITH_LENGTH);
  if (letter) return [`c:${ALIASES[letter[1]] ?? letter[1]}`];
  const number = code.match(NUMBER);
  return number ? [`n:${number[1]}`] : [];
}

/** The size codes on an item that match the saved sizes. prefs: { gender, sizes: Set of keys }. */
export function mySizes(item, prefs) {
  const { gender, sizes } = prefs;
  if (gender !== "both" && item.gender !== gender && item.gender !== "unisex") return [];
  return item.sizes.filter((raw) =>
    parseSize(raw, item).some((key) => {
      if (!sizes.has(key)) return false;
      // Footwear picks for the gender you don't shop for are ignored.
      if (gender === "men" && key.startsWith("fw:")) return false;
      if (gender === "women" && key.startsWith("fm:")) return false;
      return true;
    }),
  );
}

/** Each group's pickable values: the usual ones plus any others present in the store data. */
export function availableSizes(items) {
  const seen = new Set(items.flatMap((i) => i.sizes.flatMap((raw) => parseSize(raw, i))));
  return SIZE_GROUPS.map((group) => {
    const values = new Set(group.values);
    for (const key of seen) {
      const [prefix, value] = key.split(":");
      if (prefix === group.prefix) values.add(value);
    }
    const sorted = [...values].sort((a, b) =>
      group.prefix === "c"
        ? LETTERS.indexOf(a) - LETTERS.indexOf(b)
        : Number(a) - Number(b) || b.length - a.length, // "00" comes before "0"
    );
    return { ...group, values: sorted };
  });
}

export function compareSizes(a, b, item) {
  const rank = (raw) => {
    const key = parseSize(raw, item)[0];
    if (!key) return [3, 0];
    const [prefix, value] = key.split(":");
    return prefix === "c" ? [0, LETTERS.indexOf(value)] : [prefix === "n" ? 1 : 2, Number(value)];
  };
  const [ga, va] = rank(a);
  const [gb, vb] = rank(b);
  return ga - gb || va - vb || a.localeCompare(b, undefined, { numeric: true });
}

export function describeSize(key) {
  const [prefix, value] = key.split(":");
  return `${SIZE_GROUPS.find((g) => g.prefix === prefix)?.short ?? ""}${value}`;
}
