// Turns a product's label serving size into a starting value for the Dose
// field, for example "2 Capsule(s)" -> "2 capsules". Only the size of one
// serving is ever used: nothing here works out how often to take it or
// recommends an amount. Anything missing, ambiguous or of uncertain origin
// gives null, and the field stays blank.

function trimString(value) {
  return typeof value === "string" ? value.trim() : "";
}

// Records whose serving size was read from the label itself. The status alone
// isn't enough: "verified" is the column's default, and catalogue imports
// (name_source "ai" or "raw") carry it with a serving size a model extracted
// from Open Food Facts text. Retailer listings are "..._unverified".
const LABEL_SOURCES = new Map([
  ["dsld_verified", "dsld"], // the NIH's copy of the label
  ["photo_verified", "photo_rescue_ai"], // a member's photo of the label
]);

export function hasLabelServingSize(row) {
  const labelSource = LABEL_SOURCES.get(trimString(row?.verification_status));
  return Boolean(labelSource) && trimString(row?.name_source) === labelSource;
}

// [singular, plural, other spellings]. Strengths ("500 mg") aren't servings.
const UNITS = [
  ["capsule", "capsules", "cap", "caps"],
  ["tablet", "tablets", "tab", "tabs"],
  ["softgel", "softgels", "soft gel", "soft gels", "softgel capsule", "softgel capsules"],
  ["caplet", "caplets"],
  ["chewable", "chewables"],
  ["gummy", "gummies", "gummie"],
  ["lozenge", "lozenges"],
  ["wafer", "wafers"],
  ["piece", "pieces"],
  ["scoop", "scoops", "scoopful", "scoopfuls"],
  ["sachet", "sachets"],
  ["packet", "packets"],
  ["stick pack", "stick packs", "stick", "sticks"],
  ["ampoule", "ampoules"],
  ["vial", "vials"],
  ["patch", "patches"],
  ["spray", "sprays"],
  ["pump", "pumps"],
  ["dropperful", "dropperfuls", "dropper", "droppers"],
  ["drop", "drops"],
  ["teaspoon", "teaspoons", "tsp"],
  ["tablespoon", "tablespoons", "tbsp"],
  ["g", "g", "gram", "grams"],
  ["ml", "ml", "milliliter", "milliliters", "millilitre", "millilitres"],
];
const UNIT_BY_WORD = new Map(
  UNITS.flatMap(([singular, plural, ...others]) =>
    [singular, plural, ...others].map((word) => [word, { singular, plural }]),
  ),
);
const DESCRIPTORS =
  /^(?:(?:vegetarian|vegetable|veggie|veg|vegan|chewable|effervescent|hard|level|heaped|rounded)\s+)+/u;

// More than this in one serving reads like a pack size ("60 tablets").
const LARGEST_SERVING = { drop: 60, g: 250, ml: 250 };
const LARGEST_SERVING_DEFAULT = 20;

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const FRACTION_SIGNS = { "½": "1/2", "¼": "1/4", "¾": "3/4", "⅓": "1/3", "⅔": "2/3" };
const QUANTITY = `(?:\\d+\\s+)?\\d+\\/\\d+|\\d+(?:[.,]\\d{1,2})?|${NUMBER_WORDS.slice(1).join("|")}`;
const SERVING = new RegExp(
  `^(${QUANTITY})(?:\\s*\\((${QUANTITY})\\))?\\s*([a-z][a-z ]*)$`,
  "u",
);

function readQuantity(text) {
  const word = NUMBER_WORDS.indexOf(text);
  if (word > 0) return { value: word, text: String(word) };
  const fraction = text.match(/^(?:(\d+)\s+)?(\d+)\/(\d+)$/u);
  if (fraction) {
    const [, whole, top, bottom] = fraction;
    return {
      value: Number(whole ?? 0) + Number(top) / Number(bottom),
      text: `${whole ? `${whole} ` : ""}${top}/${bottom}`,
    };
  }
  const value = Number(text.replace(",", "."));
  return { value, text: String(value) };
}

// The whole text must be one plain serving. Ranges ("1-2 capsules"),
// alternatives, directions ("2 capsules daily") and unknown wording are all
// refused rather than guessed at.
export function formatServingSizeAsDose(servingSizeText) {
  const text = trimString(servingSizeText)
    .toLowerCase()
    .replace(/\s*\|\s*servings per container:.*$/u, "")
    .replace(/^serving size\s*:?\s*/u, "")
    .replace(/(\d?)\s*([½¼¾⅓⅔])/gu, (_, whole, sign) => `${whole ? `${whole} ` : ""}${FRACTION_SIGNS[sign]}`)
    .replace(/\((?:s|es|ies)\)/gu, "")
    // The weight of the same serving: "1 scoop (about 5 g)".
    .replace(/\s*\((?:approx\.?\s*|approximately\s*|about\s*|~\s*)?\d+(?:[.,]\d+)?\s*(?:mg|g|grams?|ml)\)$/u, "")
    .replace(/\s+per serving$/u, "")
    .replace(/\s+/gu, " ")
    .replace(/\.$/u, "")
    .trim();

  const match = text.match(SERVING);
  if (!match) return null;
  const quantity = readQuantity(match[1]);
  // "one (1) capsule" must agree with itself.
  if (match[2] && readQuantity(match[2]).value !== quantity.value) return null;

  const words = match[3].trim();
  const descriptor = UNIT_BY_WORD.has(words) ? "" : words.match(DESCRIPTORS)?.[0] ?? "";
  const unit = UNIT_BY_WORD.get(words.slice(descriptor.length));
  if (!unit) return null;
  const largest = LARGEST_SERVING[unit.singular] ?? LARGEST_SERVING_DEFAULT;
  if (!Number.isFinite(quantity.value) || quantity.value <= 0 || quantity.value > largest) {
    return null;
  }

  return `${quantity.text} ${descriptor}${quantity.value > 1 ? unit.plural : unit.singular}`;
}

export function getLabelServingDose(row) {
  return hasLabelServingSize(row) ? formatServingSizeAsDose(row.serving_size_text) : null;
}
