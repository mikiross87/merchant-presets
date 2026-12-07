/**
 * Stocking from Configure Sources (#251): which shop an item from another compendium belongs to,
 * and what stays out. Kept free of Foundry so it can be tested with plain Node
 * (tools/sources.test.mjs); the runtime hands it dnd5e's index entries and pack list.
 *
 * Routing reads only dnd5e's own item data (type, subtype, properties), so it works on any pack.
 */

/** The tiers' rarity ceiling (#33): common everywhere, uncommon in towns, rare in cities. */
const RARITY_ORDER = ["", "common", "uncommon", "rare"];
const TIER_CEILING = { Village: "common", Town: "uncommon", City: "rare" };

/**
 * What a GM can raise a shop's magic shelf to, above its tier's ceiling (live demo, 2026-12-06):
 * each very rare good then turns up 1 restock in 20, each legendary one 1 in 50, in any tier.
 * Artifacts never do. A higher choice takes in the lower one.
 */
const RAISED_ODDS = { veryRare: 20, legendary: 50 };
const RAISED_ORDER = ["veryRare", "legendary"];

/** The rarity a shop of this tier sells without being raised: `common`, `uncommon` or `rare`. */
export function tierRarity(tier) {
  const rarity = TIER_CEILING[tier];
  if (!rarity) throw new Error(`Unknown shop tier: ${tier}`);
  return rarity;
}

/** Whether a raised ceiling (`veryRare`, `legendary`, anything else is none) takes in this rarity. */
const raisedTo = (raised, rarity) => RAISED_ORDER.includes(raised) && RAISED_ORDER.indexOf(rarity) >= 0
  && RAISED_ORDER.indexOf(rarity) <= RAISED_ORDER.indexOf(raised);

/** The packages whose packs are never scanned: ours, and all of the system's (SRD 5.1 included). */
const OWN_PACKAGES = new Set(["merchant-presets", "dnd5e"]);

/** Shop names as the stock tables spell them, to the shop ids of the shipped merchants. */
const SHOP_KINDS = {
  "Adventurers' Store": "adventurers-store",
  "Alchemists & Apothecaries": "alchemist-apothecary",
  "Arcane Store": "arcane-store",
  "Armourer & Blacksmiths": "armourer-blacksmith",
  "Criminal & Illicit Store": "criminal-illicit",
  "Dock": "dock",
  "Druidic Store": "druidic-store",
  "Fletcher & Woodworker": "fletcher-woodworker",
  "General Store": "general-store",
  "Inn & Tavern": "inn-tavern",
  "Jeweler": "jeweler",
  "Leatherworker": "leatherworker",
  "Musical Store": "musical-store",
  "Stable": "stable",
  "Tailor & Textile Store": "tailor-textile",
  "Temple & Faith Store": "temple-faith",
  "Tinkering Store": "tinkering-store",
};

/**
 * An item's properties as a list, whatever shape its pack keeps them in: an array or a set as
 * dnd5e 3.0 and later index them, an object of flags (`{mgc: true}`) before that; anything else is none.
 */
export function propertiesOf(entry) {
  const properties = entry.system?.properties;
  if (Array.isArray(properties) || properties instanceof Set) return [...properties];
  if (properties && typeof properties === "object") return Object.keys(properties).filter(key => properties[key]);
  return [];
}

export const isMagic = entry => propertiesOf(entry).includes("mgc");

/**
 * The shop that sells an item, from its index entry, or null when no row of #251's table matches.
 * The first rows are the ones the table began with; the rest (`routeMore`) take only what those leave.
 *
 * @param {{type: string, system?: object}} entry
 * @returns {string|null}
 */
export function routeOf(entry) {
  return routeFirst(entry) ?? routeMore(entry);
}

function routeFirst(entry) {
  const sub = entry.system?.type?.value ?? "";
  switch (entry.type) {
    case "weapon":
      if (sub.endsWith("M")) return "armourer-blacksmith";
      return sub.endsWith("R") ? "fletcher-woodworker" : null;
    case "tool":
      return sub === "music" ? "musical-store" : null;
    case "container":
      return "general-store";
    case "loot":
      if (sub === "gem") return "jeweler";
      return sub === "gear" || sub === "" ? (isMagic(entry) ? null : "general-store") : null;
    case "consumable":
    case "equipment":
      return routeStuff(entry, sub);
    default:
      return null;
  }
}

/**
 * The rows added once the demo books showed 452 goods with no shop (#251, 2026-12-07), for what
 * `routeFirst` leaves: kinds the SRD has no word for (Grim Hollow's `advancedMelee`), items with no
 * kind at all, and magic ones no shelf of ours has a row for, which go to the Arcane Store.
 */
function routeMore(entry) {
  const sub = entry.system?.type?.value ?? "";
  const kind = sub.toLowerCase();
  const magic = isMagic(entry);
  switch (entry.type) {
    case "weapon":
      if (kind.endsWith("melee")) return "armourer-blacksmith";
      if (kind.endsWith("ranged")) return "fletcher-woodworker";
      if (!magic) return null;
      return sub === "" ? "armourer-blacksmith" : sub === "improv" ? "arcane-store" : null;
    case "tool":
      return magic ? "arcane-store" : sub === "art" ? "tinkering-store" : "general-store";
    case "loot":
      if (sub === "material") return "arcane-store";
      if (sub === "art" || sub === "treasure") return magic ? "arcane-store" : "jeweler";
      if (sub === "trade") return "general-store";
      return magic && sub !== "resource" ? "arcane-store" : null;
    case "consumable":
      return sub === "" ? "alchemist-apothecary" : magic ? "arcane-store" : null;
    case "equipment":
      return sub === "" ? (magic ? "arcane-store" : "general-store") : null;
    default:
      return null;
  }
}

/** Wands, rods and trinkets sit under either type in dnd5e; the rest belong to one. */
function routeStuff(entry, sub) {
  const consumable = entry.type === "consumable";
  switch (sub) {
    case "wand": case "rod": return "arcane-store";
    case "trinket": return "general-store";
    case "ammo": return consumable ? "fletcher-woodworker" : null;
    case "potion": return consumable ? "alchemist-apothecary" : null;
    case "poison": return consumable ? "criminal-illicit" : null;
    case "scroll": return consumable ? "arcane-store" : null;
    case "food": return consumable ? "inn-tavern" : null;
    case "light": return consumable ? null : "leatherworker";
    case "medium": case "heavy": case "shield": return consumable ? null : "armourer-blacksmith";
    case "ring": return consumable ? null : "jeweler";
    case "clothing": return consumable ? null : "tailor-textile";
    case "wondrous": return !consumable && isMagic(entry) ? "arcane-store" : null;
    default: return null;
  }
}

/**
 * The shops `routeOf` can send an item to. The rest (Dock, Stable, Temple & Faith, Druidic,
 * Adventurers' Store) have no row in #251's table, so a restock of theirs draws nothing from the sources.
 */
export const ROUTED_KINDS = new Set([
  "alchemist-apothecary", "arcane-store", "armourer-blacksmith", "criminal-illicit", "fletcher-woodworker", "general-store",
  "inn-tavern", "jeweler", "leatherworker", "musical-store", "tailor-textile", "tinkering-store"
]);

/**
 * Why an item stays off the shelves, or null: `"srd"` (a copy of an SRD item, matched by
 * `system.identifier`), `"unpriced"` (price 0 or missing), `"rarity"` (above what the tier sells, or
 * what the GM raised the shop to: `rarity` is `veryRare` or `legendary`, else the tier's own).
 *
 * @param {{system?: object}} entry
 * @param {{srdIdentifiers: Set<string>, tier: "Village"|"Town"|"City", rarity?: string|null}} ctx
 * @returns {"srd"|"unpriced"|"rarity"|null}
 */
export function excluded(entry, { srdIdentifiers, tier, rarity: raised }) {
  const system = entry.system ?? {};
  if (system.identifier && srdIdentifiers.has(system.identifier)) return "srd";
  if (!(system.price?.value > 0)) return "unpriced";
  if (raisedTo(raised, system.rarity)) return null;
  const at = RARITY_ORDER.indexOf(system.rarity ?? "");
  if (at < 0 || at > RARITY_ORDER.indexOf(TIER_CEILING[tier])) return "rarity";
  return null;
}

/**
 * The collections of the Item packs Configure Sources leaves ticked, never ours or the system's.
 * A pack is unticked only when its value is exactly `false`; a missing key means ticked.
 *
 * @param {{collection: string, packageName: string, documentName: string}[]} packs
 * @param {Record<string, boolean>} config  dnd5e's `packSourceConfiguration`
 * @returns {string[]}
 */
export function scannablePacks(packs, config) {
  return packs
    .filter(p => p.documentName === "Item" && !OWN_PACKAGES.has(p.packageName) && config[p.collection] !== false)
    .map(p => p.collection);
}

/**
 * The shop id a stock table belongs to, from its name ("<Shop> (<Tier>)" or "<Shop> · Magic
 * (<Tier>)"), or null for any other name.
 *
 * @param {string} name
 * @returns {string|null}
 */
export function shopKindOfTable(name) {
  const match = /^(.+?)(?: · Magic)? \((?:Village|Town|City)\)$/.exec(name);
  return (match && SHOP_KINDS[match[1]]) || null;
}

const TIERS = ["Village", "Town", "City"];

/** Stock formulas by price band, as `[upTo, [village, town, city]]` (build_srd.py's STOCK_BANDS). */
const STOCK_BANDS = [
  [1, ["2d6+4", "3d6+8", "4d10+20"]], [10, ["1d6+2", "2d6+4", "3d8+8"]],
  [50, ["1d4+1", "1d6+2", "2d6+4"]], [250, ["1d2", "1d3+1", "1d4+2"]],
  [1000, ["1d2-1", "1d2", "1d3"]], [Infinity, ["1d3-2", "1d2-1", "1d2-1"]],
];

/** Gold pieces per denomination (build_srd.py's COIN). */
const COIN = { pp: 10, gp: 1, ep: 0.5, sp: 0.1, cp: 0.01 };

/** 1 restock in N finds a magic item, by rarity as `[village, town, city]` (MAGIC_ODDS). */
const MAGIC_ODDS = { common: [4, 3, 2], uncommon: [null, 6, 4], rare: [null, null, 10] };

/** What a shop's default count multiplies the square root of its pool by, as `[village, town, city]`, on either clock. */
const ROOTS = [0.3, 0.6, 1];

/** The count a shop of `tier` draws from a pool of `pool` goods unless it sets its own, before a fraction is rounded by chance. */
export function defaultCount(tier, pool) {
  return ROOTS[tierIndex(tier)] * Math.sqrt(pool);
}

/**
 * What a GM typed (or an op carries) for the count: `{value: null}` for blank, the default count;
 * `{value: n}` for a whole number, a fixed count; `{value: "N%"}` for a percentage 0 to 100, decimals
 * allowed, normalised ("2.50%" is "2.5%"). Null when it is none of these ("5 %" and "1.5" included).
 */
export function parseCount(typed) {
  if (typed === null || typed === undefined) return { value: null };
  if (typeof typed === "number") return Number.isInteger(typed) && typed >= 0 ? { value: typed } : null;
  if (typeof typed !== "string") return null;
  const text = typed.trim();
  if (text === "") return { value: null };
  if (/^[0-9]+$/.test(text)) return { value: Number(text) };
  const share = /^([0-9]+(?:\.[0-9]+)?)%$/.exec(text);
  const percent = share && Number(share[1]);
  return share && percent <= 100 ? { value: `${percent}%` } : null;
}

/**
 * How many goods one restock may draw from a pool of `pool` candidates: a fixed `count` as it is,
 * a share of the pool for the shop's "N%", else the default (`defaultCount`, which grows with the
 * square root of the pool). A fraction of a good is rounded by chance, `rand()` against its
 * fractional part: 0.4 is a 40% chance of 1.
 *
 * @param {number|string|null} count  a whole number, a "N%" share, or null for the default
 * @param {{tier: "Village"|"Town"|"City", pool: number, rand: () => number}} opts
 */
export function drawCount(count, { tier, pool, rand }) {
  if (typeof count === "number") return count;
  const wanted = count == null ? defaultCount(tier, pool) : pool * parseFloat(count) / 100;
  // Rounded to 9 places so 2.5% of 40 is 1 and not 0.9999999999999999 plus a chance.
  const share = Math.round(wanted * 1e9) / 1e9;
  const whole = Math.floor(share);
  return whole + (share > whole && rand() < share - whole ? 1 : 0);
}

function tierIndex(tier) {
  const at = TIERS.indexOf(tier);
  if (at < 0) throw new Error(`Unknown shop tier: ${tier}`);
  return at;
}

/** The stock formula for an item worth `gp`, as the shipped shops price their lines. */
export function bandFormula(gp, tier) {
  const at = tierIndex(tier);
  return STOCK_BANDS.find(([under]) => gp < under)[1][at];
}

/**
 * N for a magic find of this rarity at this tier, or null where no shop of that size stocks it.
 * `raised` is what the GM raised the shop's highest rarity to, which opens very rare and legendary.
 */
export function rareOdds(rarity, tier, raised = null) {
  const at = tierIndex(tier);
  if (raisedTo(raised, rarity)) return RAISED_ODDS[rarity];
  return MAGIC_ODDS[rarity]?.[at] ?? null;
}

/** A dnd5e price in gold pieces, or null when the value is not a non-negative number or the coin is unknown. */
export function priceGp(price) {
  const value = price?.value;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  const denomination = price.denomination;
  return Object.hasOwn(COIN, denomination) ? value * COIN[denomination] : null;
}

/** mulberry32 seeded from a string hash (FNV-1a), so a seed always draws the same lines. */
function seeded(seed) {
  let h = 2166136261;
  for (const c of String(seed)) h = Math.imul(h ^ c.codePointAt(0), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The candidates `sampleSources` could ever draw on this clock: on the magic one a rarity the tier
 * (or the raised ceiling) has odds for, on the everyday one a price that reads. The pool a count
 * grows with, and the one Settings reports, holds only these.
 *
 * @param {{rarity: string, price: object}[]} candidates
 * @param {{tier: "Village"|"Town"|"City", clock: "restock"|"magic", rarity?: string|null}} opts
 */
export function drawable(candidates, { tier, clock, rarity = null }) {
  return candidates.filter(c => clock === "magic" ? rareOdds(c.rarity, tier, rarity) != null : priceGp(c.price) !== null);
}

/**
 * A seeded, capped draw from a shop's candidates. `restock` takes the first `cap` of a shuffle,
 * each priced by `formula` or its Village band (a book's goods come in a few at a time, whatever the shop's size); `magic` rolls each shuffled candidate 1 in its rarity's odds
 * and stops at the cap, a find being one copy. The cap is `drawCount`: grown with the candidates
 * (unless the shop sets a `count` of its own, a number or a "N%"); `rarity` is what
 * the shop's highest rarity was raised to.
 *
 * @param {{uuid: string, price: {value: number, denomination: string}, rarity: string}[]} candidates
 * @param {{tier: "Village"|"Town"|"City", clock: "restock"|"magic", seed: string, formula: string|null, count?: number|string|null, rarity?: string|null}} opts
 * @returns {{uuid: string, formula: string}[]}
 */
export function sampleSources(candidates, { tier, clock, seed, formula, count = null, rarity = null }) {
  const rand = seeded(seed);
  const order = drawable(candidates, { tier, clock, rarity });
  const cap = drawCount(count, { tier, pool: order.length, rand });
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const lines = [];
  for (const c of order) {
    if (lines.length >= cap) break;
    if (clock === "magic") {
      const odds = rareOdds(c.rarity, tier, rarity);
      if (!odds || Math.floor(rand() * odds) !== 0) continue;
      lines.push({ uuid: c.uuid, formula: "1" });
    } else {
      const gp = priceGp(c.price);
      if (gp === null) continue;
      lines.push({ uuid: c.uuid, formula: formula ?? bandFormula(gp, "Village") });
    }
  }
  return lines;
}

/**
 * The DMG's identifier for each SRD item it names differently, the SRD having dropped the names
 * (#251): the last thing `resolveLine` tries to find a book's copy by.
 */
export const BOOK_IDENTIFIERS = Object.freeze({
  "instant-fortress": "daerns-instant-fortress",
  "handy-haversack": "hewards-handy-haversack",
  "iron-bands": "iron-bands-of-bilarro",
  "marvelous-pigments": "nolzurs-marvelous-pigments",
  "crawler-mucus": "carrion-crawler-mucus",
  "regeneration-ioun-stone": "regneration-ioun-stone",
  "apparatus-of-the-crab": "apparatus-of-kwalish",
  "mysterious-deck": "deck-of-many-things",
  "spiders-sting": "lolths-sting",
  "dragon-orb": "orb-of-dragonkind",
  "efficient-quiver": "quiver-of-ehlonna",
  "feather-token": "quaals-feather-token",
  "anchor-feather-token": "anchor-quaals-feather-token",
  "bird-feather-token": "bird-quaals-feather-token",
  "fan-feather-token": "fan-quaals-feather-token",
  "swan-boat-feather-token": "swan-boat-quaals-feather-token",
  "tree-feather-token": "tree-quaals-feather-token",
  "whip-feather-token": "whip-quaals-feather-token"
});

/**
 * What one line of a shop's curated stock table becomes under Configure Sources: a ticked book's
 * copy of the item when one exists, whether or not the line's own pack is ticked (the same document
 * id and type, then the same identifier and type, then the book's identifier from `BOOK_IDENTIFIERS`;
 * first pack by collection id), else kept when its pack is ticked (or is not a compendium at all),
 * else dropped. Only the system's lines are swapped for a copy: a line of ours (or another module's)
 * is kept or dropped with its pack, though many of our goods carry an SRD identifier (a
 * Breastplate +1 is a breastplate). A line whose document is missing from a ticked pack is left
 * `as-is` for the runtime.
 *
 * @param {string} uuid  the line's `documentUuid`
 * @param {{type: string, identifier: string}} original  the line's own item, read from its document
 * @param {{ticked: (collection: string) => boolean, indexes: Map<string, {id: string, type: string, identifier: string, uuid: string}[]>}} sources
 *   `indexes` covers the ticked packs only
 * @returns {{status: "as-is"|"reprint"|"dropped", uuid?: string, pack?: string}}
 */
export function resolveLine(uuid, { type, identifier }, { ticked, indexes }) {
  const match = /^Compendium\.(.+)\.Item\.([^.]+)$/.exec(uuid);
  if (!match) return { status: "as-is", uuid };
  const [, pack, id] = match;
  const kept = ticked(pack);
  if (!pack.startsWith("dnd5e.")) return kept ? { status: "as-is", uuid } : { status: "dropped", pack };
  // A ticked SRD pack's own items are the line, not its copies: only a book's pack reprints it.
  const others = [...indexes].filter(([collection]) => collection !== pack && !(kept && collection.startsWith("dnd5e.")))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const find = test => {
    for (const [, entries] of others) {
      const hit = entries.find(e => e.type === type && test(e));
      if (hit) return { status: "reprint", uuid: hit.uuid };
    }
    return null;
  };
  const book = BOOK_IDENTIFIERS[identifier];
  return find(e => e.id === id) ?? (identifier ? find(e => e.identifier === identifier) : null)
    ?? (book ? find(e => e.identifier === book) : null) ?? (kept ? { status: "as-is", uuid } : { status: "dropped", pack });
}

/**
 * The setting's value to write on this world's first load with it (#251): off where shops are
 * already trading, so an upgrade doesn't start adding other packs' items unasked; null leaves the
 * default (on), or a value the GM already chose.
 *
 * @param {boolean} stored     Whether the world's settings storage already holds one.
 * @param {boolean} hasShops   Whether the world already holds a shop.
 * @returns {false|null}
 */
export function planSourcesDefault(stored, hasShops) {
  return !stored && hasShops ? false : null;
}

/**
 * The name of the book a pack belongs to, as the GM knows it (live demo, 2026-12-06): a module's
 * title, a world pack's own label, the system's `sourceBook` ("SRD 5.2", what dnd5e's Configure
 * Sources tags the pack with) and our own packs' labels ("Merchant Goods", the box that
 * turns our goods off). Where a title or book is missing, the pack's label.
 *
 * @param {{packageType: string, packageName: string, label: string, packageTitle?: string, sourceBook?: string}} pack
 * @returns {string}
 */
export function bookName({ packageType, packageName, label, packageTitle, sourceBook }) {
  const text = value => (typeof value === "string" && value.trim() ? value.trim() : null);
  if (packageType === "system") return text(sourceBook) ?? label;
  if (packageType === "world" || packageName === "merchant-presets") return label;
  return text(packageTitle) ?? label;
}

/**
 * Whether a pack's index holds classes or subclasses, so it is a book's class pack and not read
 * for goods: Grim Hollow's class features include "Decoction" consumables that an Alchemist
 * would stock.
 *
 * @param {{type?: string}[]} entries
 * @returns {boolean}
 */
export const holdsClasses = entries => entries.some(e => e.type === "class" || e.type === "subclass");
