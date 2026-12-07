/**
 * The GM's Settings tab (#110), kept free of Foundry so it can be tested with plain Node
 * (tools/shop-settings.test.mjs). Each edit the tab makes is one `change` applied to the shop's
 * #98 config: `applyChange` returns the whole new config, checked by `validateShop`, or refuses
 * it, and the window writes nothing. Rates are edited as percentages, the way the tab shows them,
 * and stored as the factors schema.mjs holds.
 */

import { endsAfterDays } from "./deals.mjs";
import { clockOf, isOpen, nextCloseAt } from "./schedule.mjs";
import { effectiveRates } from "./pricing.mjs";
import { shopFrom, validateShop } from "./schema.mjs";
import { TIERS } from "./shop.mjs";
import { ROUTED_KINDS, defaultCount, parseCount, shopKindOfTable, tierRarity } from "./sources.mjs";

/** The item types a shop can refuse to buy: the physical ones, which are all a player can sell. */
export const WONT_BUY_TYPES = ["weapon", "equipment", "consumable", "tool", "loot", "container"];

/**
 * The goods kinds a shop can refuse (tools/build_srd.py `GOODS_KINDS`), less "gear": the
 * shopkeeper's own kit is never bought whatever the shop says. "magic" is any magic item,
 * whatever its kind (#184).
 */
export const WONT_BUY_KINDS = ["vehicle", "mount", "tack", "food-drink", "meal", "lodging", "service",
  "spellcasting", "component", "travel", "magic"];

/** The restock schedules offered as chips, in days; anything else is a dice formula. */
export const EVERY_CHOICES = [1, 3, 7, 14];

/** A rate as the percentage the tab shows: 0.57 is 57, rounded to a hundredth to drop float noise. */
export const percentOf = rate => Math.round(rate * 10_000) / 100;

/** A percentage as a rate, the same rounding: 57 is 0.57, not 0.5700000000000001. */
const rateOf = percent => (typeof percent === "number" ? Math.round(percent * 100) / 10_000 : percent);

/** A till field's text as a count of coins (#147): a whole number, 0 or more, or null for anything else. */
export function wholeCoins(text) {
  const match = /^\d+$/.exec(typeof text === "string" ? text.trim() : "");
  return match ? Number(match[0]) : null;
}

/** `{hour, minute}` as a time input's value, "07:05". */
export const timeText = time => `${String(time.hour).padStart(2, "0")}:${String(time.minute).padStart(2, "0")}`;

/** A time input's "HH:MM" as `{hour, minute}`, or null if it isn't a time of day. */
export function parseTime(text) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(typeof text === "string" ? text.trim() : "");
  if (!match) return null;
  const hour = Number(match[1]), minute = Number(match[2]);
  return hour < 24 && minute < 60 ? { hour, minute } : null;
}

const ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", mdash: "—", ndash: "–", hellip: "…"
};
/** Named and numeric (`&#8217;`, `&#x27;`) entities as their characters; any other, or an impossible code point, stays as written. */
const decode = text => text.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z]+));/g, (entity, decimal, hex, name) => {
  if (name) return ENTITIES[name] ?? entity;
  const point = decimal ? Number(decimal) : parseInt(hex, 16);
  return point > 0 && point <= 0x10FFFF && !(point >= 0xD800 && point <= 0xDFFF) ? String.fromCodePoint(point) : entity;
});
const escapeText = text => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * A stored description's text paragraphs (#283): each `<p>` holding text as `{html, text}`, a `<br>`
 * read as a line break; text with no `<p>` is one. `rest` is the stored HTML without those
 * paragraphs (a list, a heading, a picture, a `<p>` with only an image): kept on save, but not
 * editable as text.
 */
function paragraphs(html) {
  const source = String(html ?? "");
  const found = [...source.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map(m => m[0]);
  const parts = found.length ? found : [source];
  // Tags go until none is left, so a nested one (`<scr<b>ipt>`) can't leave a tag behind.
  const strip = markup => { for (let last = null; last !== markup;) { last = markup; markup = markup.replace(/<[^>]*>/g, ""); } return markup; };
  const textOf = part => decode(strip(part.replace(/\s+/g, " ").replace(/<br\b[^>]*>/gi, "\n")))
    .split("\n").map(line => line.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
  const list = parts.map(part => ({ html: part, text: textOf(part) })).filter(p => p.text);
  const rest = found.length ? list.reduce((left, p) => left.replace(p.html, ""), source).trim() : "";
  return Object.assign(list, { rest });
}

/** A description as the Settings tab's textarea shows it: its paragraphs' text, a blank line between. */
export const descriptionText = html => paragraphs(html).map(p => p.text).join("\n\n");

/**
 * Which schedule chip `restock` reads as: "1", "3", "7" or "14" days, "never" (never, or restocking
 * switched off), or "dice" with the formula (or an unlisted number of days) in `formula`.
 *
 * @param {{every: number|string, onOpen: boolean}} restock
 * @returns {{chip: string, formula: string}}
 */
export function everyChoice(restock) {
  if (!restock.onOpen || restock.every === "never") return { chip: "never", formula: "" };
  if (EVERY_CHOICES.includes(restock.every)) return { chip: String(restock.every), formula: "" };
  return { chip: "dice", formula: String(restock.every) };
}

/** A schedule as the tab sends it: "7" or 7 is seven days, "never" is never, anything else a formula. */
const everyOf = every => (typeof every === "string" && /^\d+$/.test(every.trim()) ? Number(every) : every);

/** A deal side as the tab sends it, a percentage, as the factor schema.mjs holds; 0% is no change. */
const adjustmentOf = percent => (percent === 0 || percent === null ? null : rateOf(percent));

/** A deal from the tab's form: its sides as percentages (-10 is 10% off). */
const dealOf = ({ actor, name, buy, sell, note, ends }) =>
  ({ actor, name, buy: adjustmentOf(buy), sell: adjustmentOf(sell), note, ends });

/** The edits, each on a fresh copy of the config; an error message refuses the change outright. */
const CHANGES = {
  // The busy-day table other customers' days roll on (#226); null goes back to the shipped one for the shop's size.
  customersTable(shop, { uuid }) { shop.customers = { ...shop.customers, table: uuid ?? null }; },
  rate(shop, { side, percent }) {
    if (side !== "sellsAt" && side !== "buysAt") return "no such rate";
    shop.terms[side] = percent === null ? null : rateOf(percent);
  },
  addRule(shop, { category, world }) {
    if (typeof category !== "string" || !category) return "a rule needs a category";
    if (shop.terms.categories.some(c => c.category === category)) return `${category} already has a rule`;
    // It starts at what the shop charges now, so adding one changes no price until it's edited.
    const { sellsAt, buysAt } = effectiveRates(world, shop.terms);
    shop.terms.categories.push({ category, sellsAt: sellsAt.rate, buysAt: buysAt.rate });
  },
  // A rule is named by its category, never its place in the list: edits queue, and a remove
  // ahead of this one would shift every place after it (#140 review).
  ruleRate(shop, { category, side, percent }) {
    const rule = shop.terms.categories.find(c => c.category === category);
    if (!rule || (side !== "sellsAt" && side !== "buysAt")) return "no such rule";
    // null hands that side back to the shop's own rate.
    rule[side] = percent === null ? null : rateOf(percent);
  },
  removeRule(shop, { category }) {
    // Already gone (a double click): nothing to do.
    shop.terms.categories = shop.terms.categories.filter(c => c.category !== category);
  },
  wontBuy(shop, { list, value, on }) {
    if (list !== "types" && list !== "kinds") return "no such list";
    const values = shop.wontBuy[list].filter(v => v !== value);
    shop.wontBuy[list] = on ? [...values, value] : values;
  },
  keepHours(shop, { on, fallback }) {
    if (!on) shop.hours = null;
    else shop.hours ??= structuredClone(fallback);
  },
  hour(shop, { end, time }) {
    if (!shop.hours) return "the shop keeps no hours";
    if (end !== "open" && end !== "close") return "no such time";
    const parsed = parseTime(time);
    if (!parsed) return "not a time of day";
    shop.hours[end] = parsed;
  },
  every(restock, { every }) {
    restock.every = everyOf(every);
    // Picking a schedule is picking to restock: a shop that had restocking off starts again.
    if (restock.every !== "never") restock.onOpen = true;
  },
  mode(restock, { mode }) {
    restock.mode = mode;
  },
  // A table line's formula (#190), named by its result id. Blank puts back the preset's formula
  // for that line, or, for a line the preset never had, leaves it to New lines.
  quantity(restock, { id, formula, preset, clock }) {
    if (typeof id !== "string" || !id) return "no such line";
    const typed = String(formula ?? "").trim();
    const fallback = preset?.[clock]?.quantities?.[id];
    if (typed) restock.quantities[id] = typed;
    else if (fallback !== undefined) restock.quantities[id] = fallback;
    else delete restock.quantities[id];
  },
  defaultQuantity(restock, { formula }) {
    restock.default = String(formula ?? "").trim() || null;
  },
  // The one formula every good drawn from the ticked sources rolls (#251); blank rolls each good's
  // own price band again.
  sourcesQuantity(restock, { formula }) {
    restock.sources = String(formula ?? "").trim() || null;
  },
  // How many goods at most a restock draws from the sources (live demo, 2026-12-06): a whole
  // number, or a share of the books like "5%"; blank goes back to the count that grows with the books.
  sourcesCount(restock, { count }) {
    const parsed = parseCount(count);
    if (!parsed) return "a count is a whole number, 0 or more, or a share like 5%";
    restock.sourcesCount = parsed.value;
  },
  // How far up the rarities the magic shelf reaches into the sources: blank is the shop size's own.
  sourcesRarity(restock, { rarity, clock }) {
    if (clock !== "magic") return "only the magic shelf has a highest rarity";
    if (rarity === "" || rarity === null || rarity === undefined) restock.sourcesRarity = null;
    else if (rarity === "veryRare" || rarity === "legendary") restock.sourcesRarity = rarity;
    else return "no such rarity";
  },
  // Another stock table: the formulas of the lines it shares with the old one stay, by result id
  // (an imported or duplicated table keeps its results' ids).
  table(restock, { uuid, resultIds }) {
    if (typeof uuid !== "string" || !uuid) return "no such table";
    if (!Array.isArray(resultIds)) return "the table's lines are unknown";
    const keep = new Set(resultIds);
    restock.table = uuid;
    restock.quantities = Object.fromEntries(Object.entries(restock.quantities).filter(([id]) => keep.has(id)));
  },
  resetTable(restock, { preset, clock }) {
    const theirs = preset?.[clock] ? clockOf(shopFrom(preset), clock) : null;
    if (!theirs) return "no preset to reset to";
    Object.assign(restock, { table: theirs.table, quantities: structuredClone(theirs.quantities), default: null });
  },
  // Deals are named by their character, as rules are by category (see `ruleRate`).
  addDeal(shop, change) {
    if (shop.deals.some(d => d.actor === change.actor)) return `${change.name} already has a deal here`;
    shop.deals.push(dealOf(change));
  },
  editDeal(shop, change) {
    const at = shop.deals.findIndex(d => d.actor === change.actor);
    if (at < 0) return "no such deal";
    shop.deals[at] = dealOf(change);
  },
  removeDeal(shop, { actor }) {
    // Already gone (a double click): nothing to do.
    shop.deals = shop.deals.filter(d => d.actor !== actor);
  },
  // The shop's own size (#284), which the header chip reads; the name's suffix decides nothing.
  tier(shop, { tier }) {
    if (!TIERS.includes(tier)) return "a shop is a Village, Town or City";
    shop.tier = tier;
  },
  // The shop's description (#283), written as paragraphs of what's typed.
  description(shop, { text }) {
    if (typeof text !== "string") return "a description is text";
    const stored = paragraphs(shop.description);
    // A blank line starts a paragraph, a single Enter is a line break inside it.
    const typed = text.split(/(?:\r?\n[ \t]*){2,}/)
      .map(t => t.split(/\r?\n/).map(line => line.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n")).filter(Boolean);
    // Text left as it was leaves the description as it was, blocks between its paragraphs in place.
    if (typed.join("\n\n") === stored.map(p => p.text).join("\n\n")) return;
    // A paragraph left as it was keeps its own markup (a preset's italic caster note, #283); what
    // isn't a text paragraph follows the typed ones.
    shop.description = typed.map(t => stored.find(p => p.text === t)?.html ?? `<p>${escapeText(t).replace(/\n/g, "<br>")}</p>`).join("") + stored.rest;
  },
  reset(shop, { preset }) {
    const result = resetToPreset(shop, preset);
    if (!result.ok) return result.errors.join("; ");
    for (const key of Object.keys(shop)) delete shop[key];
    Object.assign(shop, result.shop);
  }
};

/** The edits to one of a shop's restock clocks (#234): each takes that clock's config, not the shop's. */
export const CLOCK_EDITS = new Set(["every", "mode", "quantity", "defaultQuantity", "sourcesQuantity", "sourcesCount", "sourcesRarity", "table", "resetTable"]);

/**
 * One Settings-tab edit applied to `shop`, a full config (`shopFrom`'s), which is left as it was.
 *
 * @param {object} shop
 * @param {{op: string}} change  `{op: "rate", side, percent|null}`, `{op: "addRule", category,
 *   world}`, `{op: "ruleRate", category, side, percent}`, `{op: "removeRule", category}`, `{op:
 *   "wontBuy", list, value, on}`, `{op: "keepHours", on, fallback}`, `{op: "hour", end, time}`,
 *   `{op: "every", every}`, `{op: "mode", mode}`, `{op: "quantity", id, formula, preset}`, `{op:
 *   "defaultQuantity", formula}`, `{op: "sourcesQuantity", formula}`, `{op: "sourcesCount", count}`, `{op: "sourcesRarity", rarity}` (#251), `{op: "table", uuid, resultIds}`, `{op: "resetTable", preset}`, `{op: "customersTable", uuid}` (#226), `{op: "tier", tier}` (#284), `{op: "description", text}` (#283)
 *   (#190; `preset` the preset merchant's shop config; each of these restock edits may name its
 *   `clock`, "restock" by default or "magic", #234), `{op: "addDeal"|"editDeal", actor, name, buy, sell,
 *   note, ends}` (sides as percentages), `{op: "removeDeal", actor}` or `{op: "reset", preset}`
 *   (`resetToPreset`)
 * @returns {{ok: true, shop: object} | {ok: false, errors: string[]}}
 */
export function applyChange(shop, change) {
  const edit = Object.hasOwn(CHANGES, change?.op) ? CHANGES[change.op] : null;
  if (!edit) return { ok: false, errors: [`unknown change ${change?.op}`] };
  const next = structuredClone(shop);
  let target = next;
  if (CLOCK_EDITS.has(change.op)) {
    // A restock edit names its clock, the everyday one unless it says magic.
    const clock = change.clock ?? "restock";
    if (clock !== "restock" && clock !== "magic") return { ok: false, errors: [`no such clock ${clock}`] };
    if (!next[clock]) return { ok: false, errors: ["the shop has no magic clock"] };
    target = next[clock];
    change = { ...change, clock };
  }
  const refusal = edit(target, change);
  if (refusal) return { ok: false, errors: [refusal] };
  const { ok, errors } = validateShop(next);
  return ok ? { ok, shop: next } : { ok, errors };
}

/** A form field as a percentage: blank is no change (null), anything else a number, NaN if it isn't one. */
/** A typed percent, blank as null; a true minus (U+2212, as the window writes them) reads as one. */
const percentField = v => (v === null || v === undefined || String(v).trim() === "" ? null : Number(String(v).trim().replace("\u2212", "-")));

/**
 * What a deal side typed into the form comes to, in words (design Q6UvA): `key` names the reading
 * (Deals.Form.Reading.<key>) and `percent` its size. Blank, zero or unreadable is the shop's price.
 *
 * @param {"buy"|"sell"} side  buy: what the character pays; sell: what the shop pays them
 * @param {unknown} value  the field as typed
 * @returns {{key: string, percent: number|null}}
 */
export function dealReading(side, value) {
  const n = percentField(value);
  if (!Number.isFinite(n) || n === 0) return { key: "ShopPrice", percent: null };
  return { key: `${side === "buy" ? "Buy" : "Sell"}${n < 0 ? "Less" : "More"}`, percent: Math.abs(n) };
}

/**
 * The deal form's answer (#111) as the fields of an `addDeal`/`editDeal` change, or `{error}` for
 * an end that can't be kept. Sides stay percentages, checked by `applyChange` like any other edit.
 *
 * @param {{actor: string, buy: unknown, sell: unknown, ends: "never"|"close"|"days"|"keep", days:
 *   unknown, note: unknown}} form  `ends`: no end, the shop's next closing, `days` whole days from
 *   now, or (editing) the end the deal already has
 * @param {{name: string, worldTime: number, hours: object|null, calendar: object, previous:
 *   object|null, clock?: boolean}} context  `hours` the shop's own (null: it never closes);
 *   `previous` the deal being edited; `clock` false where shops don't follow the world clock
 *   (#149), where nothing would ever carry a deal to its end days from now
 * @returns {{actor: string, name: string, buy: number|null, sell: number|null, note: string,
 *   ends: object|null} | {error: string}}
 */
export function dealFields(form, { name, worldTime, hours, calendar, previous, clock = true }) {
  let ends = null;
  if (form.ends === "close") {
    const at = nextCloseAt(hours, worldTime, calendar);
    if (at === null) return { error: "this shop never closes" };
    ends = { at, when: "close" };
  } else if (form.ends === "days") {
    if (!clock) return { error: "shops don't follow the world clock, so no day would ever come" };
    const days = percentField(form.days);
    if (!Number.isInteger(days) || days < 1) return { error: "a deal lasts a whole number of days, 1 or more" };
    ends = { at: endsAfterDays(days, worldTime, calendar), when: "date" };
  } else if (form.ends === "keep") {
    if (!previous?.ends) return { error: "there's no end to keep" };
    ends = previous.ends;
  } else if (form.ends !== "never") return { error: "no such end" };
  return {
    actor: form.actor, name, buy: percentField(form.buy), sell: percentField(form.sell),
    note: String(form.note ?? "").trim(), ends
  };
}

/**
 * The config the shop was imported with: its preset's own (`sourceShop`, the merchant in the
 * pack), keeping the shop's own `source`, which names that preset, and its deals (#111).
 *
 * @param {object} shop
 * @param {unknown} sourceShop  the preset merchant's `flags.merchant-presets.shop`
 * @returns {{ok: true, shop: object} | {ok: false, errors: string[]}}
 */
export function resetToPreset(shop, sourceShop) {
  const { ok, errors } = validateShop(sourceShop);
  if (!ok) return { ok, errors };
  // Deals are with a character, not part of the preset: a reset keeps them.
  return { ok, shop: { ...shopFrom(sourceShop), source: shop.source, deals: shop.deals } };
}

/**
 * Whether a shop's stock table, its formulas and New lines are still its preset's, so the table
 * card offers no Reset (design aaJcp vs PfjAq). With no preset there is nothing to reset to.
 *
 * @param {{table: string|null, quantities: Record<string, string>, default?: string|null}} restock
 * @param {object|null} presetRestock  the preset merchant's `restock`
 * @returns {boolean}
 */
export function tableIsPreset(restock, presetRestock) {
  if (!presetRestock) return true;
  const own = Object.entries(restock.quantities ?? {});
  const theirs = presetRestock.quantities ?? {};
  return restock.table === presetRestock.table && (restock.default ?? null) === null
    && own.length === Object.keys(theirs).length && own.every(([id, f]) => theirs[id] === f);
}

/**
 * Whether a clock still rolls its preset's stock table (#251), which is what has its restocks take
 * from the GM's sources: only the table counts, so an edited formula or New lines keeps it, and a
 * table of the GM's own is theirs to curate. With no preset to compare, a table from our stock pack
 * is the preset's.
 *
 * @param {{table: string|null}} config  the clock's config
 * @param {object|null} preset  the preset merchant's shop config, null when none is findable
 * @param {"restock"|"magic"} clock
 * @returns {boolean}
 */
export function onPresetTable(config, preset, clock) {
  if (!preset) return !!config.table?.startsWith("Compendium.merchant-presets.stock.");
  return !!config.table && config.table === clockOf(preset, clock)?.table;
}

/**
 * The shop kind a restock of this clock stocks from the sources (#251), or null when it draws
 * nothing: the clock rerolls, its table is still the preset's (`onPresetTable`), and that table names
 * a shop kind with a route in the sources table (`ROUTED_KINDS`). The restock and the Settings
 * rows both ask this, so the rows show only where something is drawn.
 *
 * @param {{mode: string, table: string|null}} config  the clock's config
 * @param {object|null} preset  as for `onPresetTable`
 * @param {"restock"|"magic"} clock
 * @param {string} tableName  the clock's stock table's name
 * @returns {string|null}
 */
export function sourcesKind(config, preset, clock, tableName) {
  if (config.mode !== "reroll") return null;
  const kind = shopKindOfTable(tableName ?? "");
  return kind && ROUTED_KINDS.has(kind) && onPresetTable(config, preset, clock) ? kind : null;
}

/**
 * The quantity list's rows (design HKGIx): each stock table line with its own formula, blank if
 * it has none, and the New lines formula it then rolls as the placeholder.
 *
 * @param {{id: string, name: string}[]} lines  The table's item lines, in table order.
 * @param {{quantities: Record<string, string>, default?: string|null}} restock
 * @param {Map<string, string>} [dropped]  Result ids the last restock dropped (#251), each with the
 *   name of the book that is unticked; their rows say so.
 * @returns {{id: string, name: string, value: string, placeholder: string, dropped?: true, book?: string}[]}
 */
export function quantityRows(lines, restock, dropped = new Map()) {
  const placeholder = restock.default ?? "1";
  return lines.map(({ id, name }) => ({
    id, name, value: restock.quantities?.[id] ?? "", placeholder,
    ...(dropped.has(id) && { dropped: true, book: dropped.get(id) })
  }));
}

/**
 * The goods the last restock drew from the sources that are still on the shelf (design XxxBG), each
 * with its book and what is left: the record's order, a good sold out or gone left off.
 *
 * @param {{name: string, book: string}[]|undefined} goods  `flags.merchant-presets.sourced.<clock>.goods`
 * @param {{name: string, quantity: number}[]} shelf  The shop's goods this clock drew.
 * @returns {{name: string, book: string, quantity: number}[]}
 */
export function drawnRows(goods, shelf) {
  return (goods ?? []).flatMap(({ name, book }) => {
    const quantity = shelf.find(item => item.name === name)?.quantity ?? 0;
    return quantity > 0 ? [{ name, book, quantity }] : [];
  });
}

/** Whether each of `drawn` rows then `lines` rows is a striped one: every other row, by place across both. */
export const stripes = (drawn, lines) => Array.from({ length: drawn + lines }, (_, i) => i % 2 === 1);

/**
 * The Restock section's From your sources rows (#251, design band 24): how many goods at most a
 * restock draws, the one formula each rolls (the magic clock's finds are one copy, so no `field`),
 * the magic clock's highest rarity, and what the last restock drew from which books. Null when the
 * world doesn't stock from sources or the shop's table is its own (a GM's table is theirs to curate).
 *
 * @param {{restock: {sources?: string|null, sourcesCount?: number|string|null, sourcesRarity?: string|null}, sourced?: {count: number, pool?: number, books: string[]}, settingOn: boolean, preset: boolean, clock?: "restock"|"magic", tier: "Village"|"Town"|"City"}} args
 *   `sourced` is what the last restock wrote, undefined before the first one.
 * @returns {{value: string, field: boolean, countValue: string, expected: number|null, count: number, books: string[], rarity: {value: string, tier: string}|null}|null}
 *   `expected` is what a blank count came to at the last restock, from the pool it recorded (null before one, or
 *   with no goods in the books), for the field's placeholder; `rarity.tier` the
 *   rarity the shop size sells, the select's default.
 */
export function sourcesRow({ restock, sourced, settingOn, preset, clock = "restock", tier }) {
  if (!settingOn || !preset) return null;
  return {
    value: restock.sources ?? "", field: clock !== "magic",
    countValue: restock.sourcesCount == null ? "" : String(restock.sourcesCount), expected: sourced?.pool > 0 ? Math.round(defaultCount(tier, sourced.pool)) : null,
    count: sourced?.count ?? 0, books: sourced?.books ?? [],
    rarity: clock === "magic" ? { value: restock.sourcesRarity ?? "", tier: tierRarity(tier) } : null
  };
}

/** A time of day as minutes past midnight on `calendar`'s clock. */
const minutesOf = (time, calendar) => time.hour * calendar.minutesPerHour + time.minute;

/**
 * The two moments Players see beside Hours (design S2swP): an open minute and a closed one. The
 * shop's present state is shown as it is now; the other is its opening, or four hours before it
 * (the Closed frame's 3:00 for a 7:00 opening). Null for closed when the shop never closes.
 *
 * @param {{open: {hour: number, minute: number}, close: {hour: number, minute: number}}|null} hours
 * @param {number} minute  The minute of day now.
 * @param {{minutesPerHour: number, hoursPerDay: number}} calendar
 * @returns {{open: number, closed: number|null}}  Minutes of day.
 */
export function hoursSamples(hours, minute, calendar) {
  if (!isOpen(hours, minute, calendar)) return { open: minutesOf(hours.open, calendar), closed: minute };
  if (!hours) return { open: minute, closed: null };
  const day = calendar.minutesPerHour * calendar.hoursPerDay;
  const opens = minutesOf(hours.open, calendar);
  const closed = [opens - 4 * calendar.minutesPerHour, minutesOf(hours.close, calendar) + 1]
    .map(m => ((m % day) + day) % day).find(m => !isOpen(hours, m, calendar));
  return { open: minute, closed: closed ?? null };
}

/** How many minutes a day `hours` keeps the shop open, past midnight too; null for no hours. */
export function openMinutes(hours, calendar) {
  if (!hours) return null;
  const day = calendar.minutesPerHour * calendar.hoursPerDay;
  const open = minutesOf(hours.open, calendar);
  const close = minutesOf(hours.close, calendar);
  return open <= close ? close - open : day - open + close;
}
