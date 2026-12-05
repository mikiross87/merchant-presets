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

const isMagic = entry => (entry.system?.properties ?? []).includes("mgc");

/**
 * The shop that sells an item, from its index entry, or null when no row of #251's table matches.
 *
 * @param {{type: string, system?: object}} entry
 * @returns {string|null}
 */
export function routeOf(entry) {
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
 * Why an item stays off the shelves, or null: `"srd"` (a copy of an SRD item, matched by
 * `system.identifier`), `"unpriced"` (price 0 or missing), `"rarity"` (above what the tier sells).
 *
 * @param {{system?: object}} entry
 * @param {{srdIdentifiers: Set<string>, tier: "Village"|"Town"|"City"}} ctx
 * @returns {"srd"|"unpriced"|"rarity"|null}
 */
export function excluded(entry, { srdIdentifiers, tier }) {
  const system = entry.system ?? {};
  if (system.identifier && srdIdentifiers.has(system.identifier)) return "srd";
  if (!(system.price?.value > 0)) return "unpriced";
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
