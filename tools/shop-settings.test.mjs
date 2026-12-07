/**
 * The GM's Settings tab edits (#110), as plain config in, config out: every change comes back as
 * a full, valid shop config, or is refused with nothing to write.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { SHOP_DEFAULTS, shopFrom, validateShop } from "../scripts/schema.mjs";
import { applyChange, dealFields, descriptionText, dealReading, drawnRows, everyChoice, hoursSamples, onPresetTable, openMinutes, parseTime, percentOf, quantityRows, resetToPreset, sourcesKind, sourcesRow, stripes, tableIsPreset, timeText, wholeCoins } from "../scripts/shop-settings.mjs";

const WORLD = { sellsAt: 1, buysAt: 0.5 };
const shop = (over = {}) => shopFrom({ version: 1, ...over });

/** Applies `change` and asserts it was taken; returns the new config. */
function applied(config, change) {
  const result = applyChange(config, change);
  assert.equal(result.ok, true, result.errors?.join("; "));
  assert.equal(validateShop(result.shop).ok, true);
  return result.shop;
}

function refused(config, change) {
  const result = applyChange(config, change);
  assert.equal(result.ok, false);
  assert.ok(result.errors.length);
  assert.equal(result.shop, undefined);
}

test("a change never edits the config it was given", () => {
  const before = shop();
  const frozen = structuredClone(before);
  applied(before, { op: "rate", side: "sellsAt", percent: 120 });
  applied(before, { op: "addRule", category: "weapon", world: WORLD });
  assert.deepEqual(before, frozen);
});

/* ------------------------------------------------------------------ terms */

test("a shop rate is set from a percentage, and null hands it back to the world default", () => {
  let config = applied(shop(), { op: "rate", side: "sellsAt", percent: 120 });
  assert.equal(config.terms.sellsAt, 1.2);
  config = applied(config, { op: "rate", side: "buysAt", percent: 57 });
  assert.equal(config.terms.buysAt, 0.57);
  config = applied(config, { op: "rate", side: "sellsAt", percent: null });
  assert.equal(config.terms.sellsAt, null);
  assert.equal(config.terms.buysAt, 0.57);
});

test("a shop can't give its goods away, but it can refuse to pay anything", () => {
  refused(shop(), { op: "rate", side: "sellsAt", percent: 0 });
  refused(shop(), { op: "rate", side: "sellsAt", percent: NaN });
  refused(shop(), { op: "rate", side: "buysAt", percent: -1 });
  assert.equal(applied(shop(), { op: "rate", side: "buysAt", percent: 0 }).terms.buysAt, 0);
});

test("a category rule starts at the rates the shop charges now, and can be edited and removed", () => {
  let config = applied(shop({ terms: { sellsAt: 1.1, buysAt: null } }), { op: "addRule", category: "weapon", world: WORLD });
  assert.deepEqual(config.terms.categories, [{ category: "weapon", sellsAt: 1.1, buysAt: 0.5 }]);
  config = applied(config, { op: "addRule", category: "Valuables", world: WORLD });
  config = applied(config, { op: "ruleRate", category: "Valuables", side: "buysAt", percent: 100 });
  assert.equal(config.terms.categories[1].buysAt, 1);
  config = applied(config, { op: "removeRule", category: "weapon" });
  assert.deepEqual(config.terms.categories.map(c => c.category), ["Valuables"]);
});

test("a category can only be ruled once, and a rule it doesn't have can't be edited", () => {
  const config = applied(shop(), { op: "addRule", category: "weapon", world: WORLD });
  refused(config, { op: "addRule", category: "weapon", world: WORLD });
  refused(config, { op: "addRule", category: "", world: WORLD });
  refused(config, { op: "ruleRate", category: "armor", side: "sellsAt", percent: 100 });
  // Removing a rule that's gone (a second click) changes nothing, and isn't an error.
  assert.deepEqual(applied(config, { op: "removeRule", category: "armor" }), config);
  refused(config, { op: "ruleRate", category: "weapon", side: "sellsAt", percent: 0 });
});

/* --------------------------------------------------------------- won't buy */

test("won't-buy types and kinds switch on and off, without duplicates", () => {
  let config = applied(shop(), { op: "wontBuy", list: "types", value: "weapon", on: true });
  config = applied(config, { op: "wontBuy", list: "types", value: "weapon", on: true });
  config = applied(config, { op: "wontBuy", list: "kinds", value: "meal", on: true });
  assert.deepEqual(config.wontBuy, { types: ["weapon"], kinds: ["meal"] });
  config = applied(config, { op: "wontBuy", list: "types", value: "weapon", on: false });
  assert.deepEqual(config.wontBuy, { types: [], kinds: ["meal"] });
  refused(config, { op: "wontBuy", list: "moods", value: "x", on: true });
});

/* ------------------------------------------------------------------ hours */

test("a shop stops keeping hours, and starts again from the hours it's given", () => {
  let config = applied(shop(), { op: "keepHours", on: false, fallback: SHOP_DEFAULTS.hours });
  assert.equal(config.hours, null);
  config = applied(config, { op: "keepHours", on: true, fallback: { open: { hour: 9, minute: 0 }, close: { hour: 17, minute: 30 } } });
  assert.deepEqual(config.hours, { open: { hour: 9, minute: 0 }, close: { hour: 17, minute: 30 } });
  // Already keeping hours: switching it on again keeps the ones it has.
  config = applied(config, { op: "keepHours", on: true, fallback: SHOP_DEFAULTS.hours });
  assert.equal(config.hours.open.hour, 9);
});

test("opening and closing times are set from a time input's HH:MM", () => {
  let config = applied(shop(), { op: "hour", end: "open", time: "08:30" });
  config = applied(config, { op: "hour", end: "close", time: "02:00" });
  assert.deepEqual(config.hours, { open: { hour: 8, minute: 30 }, close: { hour: 2, minute: 0 } });
  refused(config, { op: "hour", end: "close", time: "08:30" });   // opens and closes at once
  refused(config, { op: "hour", end: "open", time: "25:00" });
  refused(config, { op: "hour", end: "open", time: "" });
  refused(shop({ hours: null }), { op: "hour", end: "open", time: "08:00" });
});

test("times read and write as HH:MM", () => {
  assert.equal(timeText({ hour: 7, minute: 5 }), "07:05");
  assert.deepEqual(parseTime("19:45"), { hour: 19, minute: 45 });
  for (const bad of ["", "7", "24:00", "12:60", "ab:cd", null]) assert.equal(parseTime(bad), null, String(bad));
});

/* ---------------------------------------------------------------- restock */

test("the restock schedule takes a number of days, a dice formula or never", () => {
  let config = applied(shop(), { op: "every", every: "3" });
  assert.equal(config.restock.every, 3);
  config = applied(config, { op: "every", every: "1d4+2" });
  assert.equal(config.restock.every, "1d4+2");
  config = applied(config, { op: "every", every: "never" });
  assert.equal(config.restock.every, "never");
  refused(config, { op: "every", every: "" });
  refused(config, { op: "every", every: "0" });
  refused(config, { op: "every", every: "soon" });
});

test("picking a schedule turns restocking back on for a shop that had it off", () => {
  const config = applied(shop({ restock: { onOpen: false } }), { op: "every", every: 7 });
  assert.equal(config.restock.onOpen, true);
  assert.equal(config.restock.every, 7);
});

test("the schedule reads back as the chip it matches", () => {
  const choice = restock => everyChoice(shop({ restock }).restock);
  assert.deepEqual(choice({ every: 7 }), { chip: "7", formula: "" });
  assert.deepEqual(choice({ every: 5 }), { chip: "dice", formula: "5" });
  assert.deepEqual(choice({ every: "2d4" }), { chip: "dice", formula: "2d4" });
  assert.deepEqual(choice({ every: "never" }), { chip: "never", formula: "" });
  assert.deepEqual(choice({ every: 7, onOpen: false }), { chip: "never", formula: "" });
});

test("a restock re-rolls the shelf or tops it up", () => {
  assert.equal(applied(shop(), { op: "mode", mode: "topup" }).restock.mode, "topup");
  refused(shop(), { op: "mode", mode: "burn" });
});

test("an unknown change is refused", () => {
  refused(shop(), { op: "paint" });
  refused(shop(), null);
});

/* ------------------------------------------------------------ quantities and table (#190) */

const PRESET_TABLE = "Compendium.merchant-presets.stock.RollTable.QxBxVISyvQqNO94G";
const preset190 = shop({ restock: { table: PRESET_TABLE, quantities: { r1: "2d6+4", r2: "1d2" } } });

test("a line's formula is set, and blanking it puts the preset's back, or hands it to New lines", () => {
  let config = applied(preset190, { op: "quantity", id: "r1", formula: " 1d4 ", preset: preset190 });
  assert.equal(config.restock.quantities.r1, "1d4", "trimmed");
  config = applied(config, { op: "quantity", id: "r1", formula: "", preset: preset190 });
  assert.equal(config.restock.quantities.r1, "2d6+4", "the preset's own formula");
  config = applied(config, { op: "quantity", id: "gm1", formula: "3", preset: preset190 });
  assert.equal(config.restock.quantities.gm1, "3");
  config = applied(config, { op: "quantity", id: "gm1", formula: "  ", preset: preset190 });
  assert.equal(Object.hasOwn(config.restock.quantities, "gm1"), false, "a line the preset never had falls to New lines");
  config = applied(config, { op: "quantity", id: "r2", formula: "", preset: null });
  assert.equal(Object.hasOwn(config.restock.quantities, "r2"), false, "no preset to restore from");
  refused(config, { op: "quantity", id: "r1", formula: "lots", preset: preset190 });
  refused(config, { op: "quantity", id: "", formula: "1", preset: preset190 });
});

test("New lines takes a formula, and blank sets it back to 1", () => {
  let config = applied(preset190, { op: "defaultQuantity", formula: "1d4" });
  assert.equal(config.restock.default, "1d4");
  config = applied(config, { op: "defaultQuantity", formula: "" });
  assert.equal(config.restock.default, null);
  refused(config, { op: "defaultQuantity", formula: "some" });
});

test("Sourced goods takes a formula on either clock, blank clears it, and a formula that doesn't roll is refused (#251)", () => {
  let config = applied(preset190, { op: "sourcesQuantity", formula: " 1d4 " });
  assert.equal(config.restock.sources, "1d4");
  config = applied(config, { op: "sourcesQuantity", formula: "" });
  assert.equal(config.restock.sources, null);
  refused(config, { op: "sourcesQuantity", formula: "some" });
  config = applied({ ...preset190, magic: { ...preset190.restock, table: "RollTable.m" } }, { op: "sourcesQuantity", formula: "2", clock: "magic" });
  assert.equal(config.magic.sources, "2");
  assert.equal(Object.hasOwn(config.restock, "sources"), false);
});

test("Sourced goods' count is a whole number or a percentage on either clock, blank is the tier's share, anything else is refused (#251)", () => {
  let config = applied(preset190, { op: "sourcesCount", count: " 6 " });
  assert.equal(config.restock.sourcesCount, 6);
  config = applied(config, { op: "sourcesCount", count: 0 });
  assert.equal(config.restock.sourcesCount, 0, "0 stocks none from the sources");
  config = applied(config, { op: "sourcesCount", count: " 2.50% " });
  assert.equal(config.restock.sourcesCount, "2.5%", "a share is stored as the string, normalised");
  config = applied(config, { op: "sourcesCount", count: "5%" });
  assert.equal(config.restock.sourcesCount, "5%");
  for (const count of ["0%", "100%"]) assert.equal(applied(config, { op: "sourcesCount", count }).restock.sourcesCount, count);
  config = applied(config, { op: "sourcesCount", count: "" });
  assert.equal(config.restock.sourcesCount, null);
  config = applied(config, { op: "sourcesCount", count: null });
  assert.equal(config.restock.sourcesCount, null);
  for (const count of ["-1", -1, "1.5", 1.5, "lots", "1d4", NaN, "1e2", "101%", "5 %", "-5%"]) refused(config, { op: "sourcesCount", count });
  const magic = { ...preset190, magic: { ...preset190.restock, table: "RollTable.m" } };
  config = applied(magic, { op: "sourcesCount", count: "2", clock: "magic" });
  assert.equal(config.magic.sourcesCount, 2);
  assert.equal(Object.hasOwn(config.restock, "sourcesCount"), false);
  assert.equal(applied(magic, { op: "sourcesCount", count: "3%", clock: "magic" }).magic.sourcesCount, "3%");
});

test("The highest rarity is the magic shelf's, very rare or legendary, blank for the tier's own (#251)", () => {
  const magic = { ...preset190, magic: { ...preset190.restock, table: "RollTable.m" } };
  let config = applied(magic, { op: "sourcesRarity", rarity: "veryRare", clock: "magic" });
  assert.equal(config.magic.sourcesRarity, "veryRare");
  config = applied(config, { op: "sourcesRarity", rarity: "legendary", clock: "magic" });
  assert.equal(config.magic.sourcesRarity, "legendary");
  config = applied(config, { op: "sourcesRarity", rarity: "", clock: "magic" });
  assert.equal(config.magic.sourcesRarity, null);
  for (const rarity of ["rare", "artifact", "Legendary", 4]) refused(magic, { op: "sourcesRarity", rarity, clock: "magic" });
  refused(magic, { op: "sourcesRarity", rarity: "legendary" });
  refused(magic, { op: "sourcesRarity", rarity: "legendary", clock: "restock" });
  refused(preset190, { op: "sourcesRarity", rarity: "legendary", clock: "magic" });
});

test("a new stock table keeps the formulas of the lines it shares with the old one", () => {
  const config = applied(preset190, { op: "table", uuid: "RollTable.mine", resultIds: ["r1", "new"] });
  assert.equal(config.restock.table, "RollTable.mine");
  assert.deepEqual(config.restock.quantities, { r1: "2d6+4" });
  refused(preset190, { op: "table", uuid: "", resultIds: [] });
  refused(preset190, { op: "table", uuid: "RollTable.mine" });
});

test("resetting the table puts back the preset's table and formulas, and nothing else", () => {
  let config = applied(preset190, { op: "table", uuid: "RollTable.mine", resultIds: ["new"] });
  config = applied(config, { op: "defaultQuantity", formula: "2" });
  config = applied(config, { op: "mode", mode: "topup" });
  config = applied(config, { op: "resetTable", preset: preset190 });
  assert.deepEqual(config.restock, { ...preset190.restock, mode: "topup" });
  refused(config, { op: "resetTable", preset: null });
});

test("the table matches its preset until the table, a formula or New lines changes", () => {
  assert.equal(tableIsPreset(preset190.restock, preset190.restock), true);
  assert.equal(tableIsPreset(preset190.restock, null), true, "no preset: nothing to reset to");
  assert.equal(tableIsPreset({ ...preset190.restock, table: "RollTable.mine" }, preset190.restock), false);
  assert.equal(tableIsPreset({ ...preset190.restock, quantities: { r1: "1", r2: "1d2" } }, preset190.restock), false);
  assert.equal(tableIsPreset({ ...preset190.restock, quantities: { r2: "1d2", r1: "2d6+4" } }, preset190.restock), true, "key order doesn't matter");
  assert.equal(tableIsPreset({ ...preset190.restock, default: "2" }, preset190.restock), false);
});

test("setting the sourced goods' formula leaves the table a preset table (#251)", () => {
  const set = applied(preset190, { op: "sourcesQuantity", formula: "1d4" });
  assert.equal(tableIsPreset(set.restock, preset190.restock), true);
  assert.equal(tableIsPreset({ ...preset190.restock, sources: null }, preset190.restock), true);
});

test("the sourced goods rows carry the count, the formula, what a blank count came to, what the last restock drew and from which books, and hide unless they apply (#251)", () => {
  const restock = { sources: "1d4", sourcesCount: 3 };
  const sourced = { count: 4, pool: 44, books: ["Homebrew Armoury", "Homebrew Trinkets"], goods: [], dropped: [] };
  const base = { restock, sourced, settingOn: true, preset: true, tier: "Town" };
  assert.deepEqual(sourcesRow(base), {
    value: "1d4", field: true, countValue: "3", expected: 4, count: 4, books: ["Homebrew Armoury", "Homebrew Trinkets"], rarity: null
  });
  assert.equal(sourcesRow({ ...base, settingOn: false }), null);
  assert.equal(sourcesRow({ ...base, preset: false }), null);
  assert.deepEqual(sourcesRow({ ...base, restock: {}, sourced: undefined }),
    { value: "", field: true, countValue: "", expected: null, count: 0, books: [], rarity: null }, "before the first restock: nothing to show");
  assert.deepEqual(sourcesRow({ ...base, restock: { sources: null, sourcesCount: null } }), sourcesRow({ ...base, restock: {} }), "null is the same as absent");
  assert.equal(sourcesRow({ ...base, restock: { sourcesCount: 0 } }).countValue, "0");
  assert.equal(sourcesRow({ ...base, restock: { sourcesCount: "5%" } }).countValue, "5%");
  // 0.3, 0.6 and 1 × √44: 1.99, 3.98 and 6.63.
  assert.deepEqual(["Village", "Town", "City"].map(tier => sourcesRow({ ...base, tier }).expected), [2, 4, 7]);
  assert.deepEqual(["Village", "Town", "City"].map(tier => sourcesRow({ ...base, tier, clock: "magic" }).expected), [2, 4, 7], "the same on the magic shelf");
  assert.equal(sourcesRow({ ...base, sourced: { ...sourced, pool: 0 } }).expected, null, "no goods in the books: nothing to show");
});

test("the magic clock's rows: no formula field, what a blank count came to, and the highest rarity with the tier's own as default (#251)", () => {
  const base = { restock: {}, sourced: { count: 1, pool: 25, books: ["Homebrew Wonders"] }, settingOn: true, preset: true, clock: "magic", tier: "Town" };
  assert.deepEqual(sourcesRow(base), {
    value: "", field: false, countValue: "", expected: 3, count: 1, books: ["Homebrew Wonders"], rarity: { value: "", tier: "uncommon" }
  });
  assert.deepEqual(["Village", "Town", "City"].map(tier => sourcesRow({ ...base, tier }).rarity.tier), ["common", "uncommon", "rare"]);
  assert.equal(sourcesRow({ ...base, restock: { sourcesRarity: "legendary" } }).rarity.value, "legendary");
  assert.equal(sourcesRow({ ...base, restock: { sourcesRarity: null } }).rarity.value, "");
});

test("a clock is on its preset's table while the table is the preset's, whatever formulas changed (#251 review)", () => {
  const preset = { restock: preset190.restock };
  assert.equal(onPresetTable(preset190.restock, preset, "restock"), true);
  assert.equal(onPresetTable({ ...preset190.restock, quantities: { r1: "9" }, default: "2" }, preset, "restock"), true, "an edited formula keeps it");
  assert.equal(onPresetTable({ ...preset190.restock, table: "RollTable.mine" }, preset, "restock"), false, "a GM's own table");
  assert.equal(onPresetTable({ table: preset190.restock.table }, preset, "magic"), false, "the preset has no magic clock");
  assert.equal(onPresetTable({ table: "Compendium.merchant-presets.stock.RollTable.abc" }, null, "restock"), true, "no preset: our stock pack's table");
  assert.equal(onPresetTable({ table: "RollTable.mine" }, null, "restock"), false);
  assert.equal(onPresetTable({ table: null }, null, "restock"), false);
});

test("the quantity rows mark the lines a restock dropped, naming the book that is unticked (#251)", () => {
  const lines = [{ id: "r1", name: "Chain" }, { id: "bell", name: "Bell" }];
  const rows = quantityRows(lines, { quantities: {}, default: null }, new Map([["bell", "SRD 5.2"]]));
  assert.deepEqual(rows.map(r => r.dropped), [undefined, true]);
  assert.deepEqual(rows.map(r => r.book), [undefined, "SRD 5.2"]);
  assert.equal(quantityRows(lines, { quantities: {}, default: null })[1].dropped, undefined);
});

test("the drawn goods list: those of the last restock still on the shelf, with their book and what is left (#251)", () => {
  const goods = [{ name: "Ironwood Glaive", book: "Homebrew Armoury" }, { name: "Brass Whistle Charm", book: "Homebrew Trinkets" },
    { name: "Scale Hauberk", book: "Homebrew Armoury" }, { name: "Waxed Satchel", book: "Homebrew Trinkets" }];
  const shelf = [{ name: "Scale Hauberk", quantity: 1 }, { name: "Ironwood Glaive", quantity: 3 }, { name: "Chain", quantity: 9 },
    { name: "Waxed Satchel", quantity: 0 }];
  assert.deepEqual(drawnRows(goods, shelf), [
    { name: "Ironwood Glaive", book: "Homebrew Armoury", quantity: 3 },
    { name: "Scale Hauberk", book: "Homebrew Armoury", quantity: 1 }
  ], "in the record's order; sold out or gone ones are not on the shelf; a table line is not drawn");
  assert.deepEqual(drawnRows(undefined, shelf), []);
  assert.deepEqual(drawnRows(goods, []), []);
});

test("the quantity list's stripes run through the drawn goods and the table's lines (#251)", () => {
  assert.deepEqual(stripes(2, 3), [false, true, false, true, false]);
  assert.deepEqual(stripes(0, 2), [false, true]);
  assert.deepEqual(stripes(1, 0), [false]);
});

test("the quantity list shows each line's own formula, or New lines as its placeholder", () => {
  const lines = [{ id: "r1", name: "Chain" }, { id: "gm1", name: "Shovel" }];
  assert.deepEqual(quantityRows(lines, { quantities: { r1: "2d6+4" }, default: "1d4" }), [
    { id: "r1", name: "Chain", value: "2d6+4", placeholder: "1d4" },
    { id: "gm1", name: "Shovel", value: "", placeholder: "1d4" }
  ]);
  assert.equal(quantityRows(lines, { quantities: {}, default: null })[1].placeholder, "1");
});

/* ------------------------------------------------------------ reset, misc */

test("reset puts back the preset's config and keeps which preset the shop came from", () => {
  const preset = shop({ source: "Compendium.merchant-presets.merchants.Actor.abc", tier: "City", terms: { sellsAt: 1.25, buysAt: null } });
  const edited = { ...shop({ source: "Compendium.merchant-presets.merchants.Actor.abc", hours: null }), description: "mine" };
  const { ok, shop: reset } = resetToPreset(edited, { ...preset, source: "somewhere-else" });
  assert.equal(ok, true);
  assert.deepEqual(reset, { ...preset, source: edited.source });
});

test("reset is a change like any other, keeping the shop's own source", () => {
  const preset = shop({ tier: "City", hours: null });
  const config = applied(shop({ source: "Actor.mine" }), { op: "reset", preset });
  assert.deepEqual(config, { ...preset, source: "Actor.mine" });
  refused(shop(), { op: "reset", preset: { version: 1, tier: "Hamlet" } });
});

test("reset refuses a preset config that isn't valid", () => {
  const result = resetToPreset(shop(), { version: 1, tier: "Hamlet" });
  assert.equal(result.ok, false);
  assert.equal(resetToPreset(shop(), null).ok, false);
});

test("a rate shows as a percentage without float noise", () => {
  assert.equal(percentOf(0.57), 57);
  assert.equal(percentOf(1.15), 115);
  assert.equal(percentOf(0.125), 12.5);
});

test("a rule's side can be handed back to the shop's rate, but not both sides (#143 review)", () => {
  let config = applied(shop(), { op: "addRule", category: "Valuables", world: WORLD });
  config = applied(config, { op: "ruleRate", category: "Valuables", side: "sellsAt", percent: null });
  assert.deepEqual(config.terms.categories[0], { category: "Valuables", sellsAt: null, buysAt: 0.5 });
  refused(config, { op: "ruleRate", category: "Valuables", side: "buysAt", percent: null });
});

/* ---------------------------------------------------------- Hours preview (design S2swP) */

const DAYS = { minutesPerHour: 60, hoursPerDay: 24, secondsPerMinute: 60 };
const SMITH = { open: { hour: 7, minute: 0 }, close: { hour: 19, minute: 0 } };

test("Players see an open hour and a closed one: now for whichever the shop is, the other beside it", () => {
  // 10:00, open: now, and four hours before it opens (3:00, the Closed frame's hour).
  assert.deepEqual(hoursSamples(SMITH, 600, DAYS), { open: 600, closed: 180 });
  // 3:00, closed: now, and its opening.
  assert.deepEqual(hoursSamples(SMITH, 180, DAYS), { open: 420, closed: 180 });
  // Past midnight: a tavern open 18:00-02:00, at 20:00, closed at 14:00.
  assert.deepEqual(hoursSamples({ open: { hour: 18, minute: 0 }, close: { hour: 2, minute: 0 } }, 1200, DAYS), { open: 1200, closed: 840 });
});

test("a shop open around the clock has no closed hour to show", () => {
  assert.deepEqual(hoursSamples(null, 600, DAYS), { open: 600, closed: null });
  assert.deepEqual(hoursSamples({ open: { hour: 0, minute: 0 }, close: { hour: 23, minute: 59 } }, 600, DAYS), { open: 600, closed: null });
});

test("how long the shop is open a day, past midnight too", () => {
  assert.equal(openMinutes(SMITH, DAYS), 720);
  assert.equal(openMinutes({ open: { hour: 18, minute: 0 }, close: { hour: 2, minute: 30 } }, DAYS), 510);
  assert.equal(openMinutes(null, DAYS), null);
});

/* ---------------------------------------------------------- the deal form (design Q6UvA) */

test("a deal side reads in plain words beside its field", () => {
  assert.deepEqual(dealReading("buy", "−10"), { key: "BuyLess", percent: 10 });
  assert.deepEqual(dealReading("buy", "15"), { key: "BuyMore", percent: 15 });
  assert.deepEqual(dealReading("sell", "20"), { key: "SellMore", percent: 20 });
  assert.deepEqual(dealReading("sell", "-5"), { key: "SellLess", percent: 5 });
  // Blank, zero or not a number: the shop's own price.
  for (const blank of ["", "0", "abc", null]) assert.deepEqual(dealReading("buy", blank), { key: "ShopPrice", percent: null });
});

test("a deal's percent takes a true minus as typed or pasted (design Q6UvA)", () => {
  const fields = dealFields({ actor: "Actor.a", buy: "−10", sell: "", ends: "never", days: null, note: "" },
    { name: "Aria", worldTime: 0, hours: null, calendar: DAYS, previous: null });
  assert.equal(fields.buy, -10);
  assert.equal(fields.sell, null);
});

test("a deal can't end after some days where shops don't follow the world clock (#149, #161 review)", () => {
  const form = { actor: "Actor.a", buy: "−10", sell: "", ends: "days", days: 3, note: "" };
  const context = { name: "A", worldTime: 0, hours: null, calendar: { secondsPerMinute: 60, minutesPerHour: 60, hoursPerDay: 24 }, previous: null };
  assert.ok(dealFields(form, { ...context, clock: false }).error);
  assert.equal(dealFields(form, context).ends.when, "date");
});

test("a till field takes a whole number of coins, and nothing else (#147)", () => {
  for (const [text, count] of [["212", 212], [" 0 ", 0], ["07", 7]]) assert.equal(wholeCoins(text), count, text);
  for (const text of ["", "  ", "-3", "1.5", "12gp", "abc", "1e3", "+5"]) assert.equal(wholeCoins(text), null, text);
});

test("the Customers table card names a busy-day table, or goes back to the shipped one (#226)", () => {
  const own = applyChange(shop(), { op: "customersTable", uuid: "RollTable.mine" });
  assert.equal(own.ok, true);
  assert.equal(own.shop.customers.table, "RollTable.mine");
  assert.equal(applyChange(own.shop, { op: "customersTable", uuid: null }).shop.customers.table, null);
});

/* ------------------------------------------------------------ the magic clock (#234) */

const MAGIC_TABLE = "Compendium.merchant-presets.stock.RollTable.magic";
const magicPreset = shop({ restock: { table: PRESET_TABLE, quantities: { r1: "2d6+4" } },
  magic: { table: MAGIC_TABLE, quantities: { m1: "1d6-5" }, default: null, onOpen: true, every: "3d6+14", mode: "reroll" } });

test("each restock edit lands on the clock it names, the everyday one by default (#234)", () => {
  let config = applied(magicPreset, { op: "every", every: "14", clock: "magic" });
  assert.equal(config.magic.every, 14);
  assert.equal(config.restock.every, 7, "the everyday clock is untouched");
  config = applied(config, { op: "mode", mode: "topup", clock: "magic" });
  assert.deepEqual([config.magic.mode, config.restock.mode], ["topup", "reroll"]);
  config = applied(config, { op: "quantity", id: "m1", formula: "1d4-3", preset: magicPreset, clock: "magic" });
  assert.deepEqual(config.magic.quantities, { m1: "1d4-3" });
  config = applied(config, { op: "quantity", id: "m1", formula: "", preset: magicPreset, clock: "magic" });
  assert.deepEqual(config.magic.quantities, { m1: "1d6-5" }, "blank puts the magic preset's back");
  config = applied(config, { op: "defaultQuantity", formula: "1d2-1", clock: "magic" });
  assert.deepEqual([config.magic.default, config.restock.default], ["1d2-1", null]);
  config = applied(config, { op: "every", every: "3" });
  assert.deepEqual([config.restock.every, config.magic.every], [3, 14]);
});

test("the magic clock takes its own table, and Reset puts the magic preset's back (#234)", () => {
  let config = applied(magicPreset, { op: "table", uuid: "RollTable.myMagic", resultIds: ["m1"], clock: "magic" });
  assert.deepEqual([config.magic.table, config.magic.quantities, config.restock.table], ["RollTable.myMagic", { m1: "1d6-5" }, PRESET_TABLE]);
  config = applied(config, { op: "resetTable", preset: magicPreset, clock: "magic" });
  assert.deepEqual(config.magic, magicPreset.magic);
  assert.equal(tableIsPreset(config.magic, magicPreset.magic), true);
  refused(config, { op: "resetTable", preset: preset190, clock: "magic" });   // that preset has no magic clock
});

test("a shop with no magic clock refuses magic edits, and Reset to preset brings the preset's (#234)", () => {
  refused(preset190, { op: "every", every: "7", clock: "magic" });
  refused(preset190, { op: "table", uuid: "RollTable.x", resultIds: [], clock: "magic" });
  refused(preset190, { op: "every", every: "7", clock: "weekly" });
  assert.deepEqual(applied(preset190, { op: "reset", preset: magicPreset }).magic, magicPreset.magic);
  assert.equal(applied(magicPreset, { op: "reset", preset: preset190 }).magic, null);
});

/* ------------------------------------------------------------ size (#284) */

test("the size is set to one of the three, and nothing else moves", () => {
  const before = shop({ tier: "Town", description: "<p>Sells Instruments.</p>" });
  const after = applied(before, { op: "tier", tier: "City" });
  assert.equal(after.tier, "City");
  assert.deepEqual({ ...after, tier: "Town" }, before);
});

test("a size that isn't Village, Town or City is refused", () => {
  refused(shop(), { op: "tier", tier: "Hamlet" });
  refused(shop(), { op: "tier" });
});

/* ------------------------------------------------------------ description */

const TEMPLE = "<p>Sells Spell Scrolls.</p><p><em>Casts spells &amp; more.</em></p>";

test("a description shows as its paragraphs' text, a blank line between", () => {
  assert.equal(descriptionText(TEMPLE), "Sells Spell Scrolls.\n\nCasts spells & more.");
  assert.equal(descriptionText("Sells rope."), "Sells rope.");
  assert.equal(descriptionText("<p>Rope<br>and nails</p>"), "Rope\nand nails");
  assert.equal(descriptionText(""), "");
  assert.equal(descriptionText("<p>Casts <em>spells</em>, more.</p>"), "Casts spells, more.");
});

test("a paragraph with inline markup, left as it was, keeps it", () => {
  const html = "<p>Casts <em>spells</em>, more.</p>";
  assert.equal(applied(shop({ description: html }), { op: "description", text: descriptionText(html) }).description, html);
});

test("a paragraph left as it was keeps its own markup; a changed one is plain", () => {
  const after = applied(shop({ description: TEMPLE }), { op: "description", text: "Sells scrolls.\n\nCasts spells & more." });
  assert.equal(after.description, "<p>Sells scrolls.</p><p><em>Casts spells &amp; more.</em></p>");
});

test("what's typed is stored escaped and reads back as typed", () => {
  const after = applied(shop(), { op: "description", text: `Use <b> & "quotes"` });
  assert.equal(after.description, "<p>Use &lt;b&gt; &amp; &quot;quotes&quot;</p>");
  assert.equal(descriptionText(after.description), `Use <b> & "quotes"`);
});

test("paragraphs split on any blank line, and blank ones go", () => {
  const after = applied(shop(), { op: "description", text: " One.\r\n\r\n\n\nTwo. \n\n  \n" });
  assert.equal(after.description, "<p>One.</p><p>Two.</p>");
  assert.equal(applied(shop({ description: TEMPLE }), { op: "description", text: " \n " }).description, "");
});

test("the same text writes the same description", () => {
  const config = shop({ description: TEMPLE });
  assert.equal(applied(config, { op: "description", text: descriptionText(TEMPLE) }).description, TEMPLE);
});

test("a description that isn't text is refused", () => {
  refused(shop(), { op: "description", text: 3 });
});

test("numeric and common named entities read as their characters, an unknown one as it was (#283 review)", () => {
  assert.equal(descriptionText("<p>Mara&#8217;s wares &mdash; cheap&hellip;</p>"), "Mara’s wares — cheap…");
  assert.equal(descriptionText("<p>It&#x27;s &#X27;ok&#39; &ldquo;a&rdquo; &lsquo;b&rsquo; 1&ndash;2</p>"), "It's 'ok' “a” ‘b’ 1–2");
  assert.equal(descriptionText("<p>a&zwj;b &#1114112; &#xD800;</p>"), "a&zwj;b &#1114112; &#xD800;");
  const after = applied(shop({ description: "<p>Mara&#8217;s wares</p>" }), { op: "description", text: "Mara’s wares, cheap." });
  assert.equal(after.description, "<p>Mara’s wares, cheap.</p>");
});

test("blocks that aren't text paragraphs are kept, after the typed paragraphs (#283 review)", () => {
  const list = "<p>Intro</p><ul><li>Rope</li></ul><h2>Hours</h2>";
  assert.equal(descriptionText(list), "Intro");
  assert.equal(applied(shop({ description: list }), { op: "description", text: "Intro!" }).description, "<p>Intro!</p><ul><li>Rope</li></ul><h2>Hours</h2>");
  assert.equal(applied(shop({ description: list }), { op: "description", text: "Intro" }).description, list);
  const image = "<p>Intro</p><p><img src=\"x.webp\"></p>";
  assert.equal(applied(shop({ description: image }), { op: "description", text: "Intro, longer." }).description, "<p>Intro, longer.</p><p><img src=\"x.webp\"></p>");
  assert.equal(applied(shop({ description: image }), { op: "description", text: "Intro" }).description, image);
  const between = "<p>A</p><ul><li>x</li></ul><p>B</p>";
  assert.equal(applied(shop({ description: between }), { op: "description", text: "A\n\nB" }).description, between, "unchanged text keeps the order too");
  assert.equal(applied(shop({ description: TEMPLE }), { op: "description", text: descriptionText(TEMPLE) }).description, TEMPLE);
  assert.equal(applied(shop({ description: "Bare text" }), { op: "description", text: "Bare text, new" }).description, "<p>Bare text, new</p>");
});

test("a single Enter is a line break and a blank line a new paragraph (#283 review)", () => {
  const after = applied(shop(), { op: "description", text: "Open dawn to dusk.\nClosed on Sundays." });
  assert.equal(after.description, "<p>Open dawn to dusk.<br>Closed on Sundays.</p>");
  assert.equal(descriptionText(after.description), "Open dawn to dusk.\nClosed on Sundays.");
  assert.equal(applied(after, { op: "description", text: "Open dawn to dusk.\nClosed on Sundays." }).description, after.description);
  assert.equal(applied(shop(), { op: "description", text: "One  \n  two\n\nThree" }).description, "<p>One<br>two</p><p>Three</p>");
  assert.equal(descriptionText("<p>Rope\n  and <br>nails</p>"), "Rope and\nnails");
});

test("stripping tags leaves no tag a nested one was hiding, and a typed &lt;b&gt; stays text (#283 review)", () => {
  assert.equal(descriptionText("<p>a<scr<b>ipt>b</p>"), "aipt>b");
  assert.doesNotMatch(descriptionText("<p>a<<b>script>alert(1)</p>"), /<[a-z]/i);
  assert.equal(descriptionText("<p>Food &amp; &lt;b&gt;Ale&lt;/b&gt;</p>"), "Food & <b>Ale</b>");
});

test("sourcesKind: the shop kind a clock sources, only on a reroll preset table of a kind that has a route (#251 review)", () => {
  const table = "Compendium.merchant-presets.stock.RollTable.smith";
  const config = { mode: "reroll", table };
  const smith = "Armourer & Blacksmiths (Village)";
  assert.equal(sourcesKind(config, null, "restock", smith), "armourer-blacksmith");
  assert.equal(sourcesKind(config, null, "magic", "Arcane Store · Magic (Town)"), "arcane-store");
  assert.equal(sourcesKind({ ...config, mode: "topup" }, null, "restock", smith), null, "a top-up clock");
  assert.equal(sourcesKind({ ...config, table: "RollTable.mine" }, null, "restock", smith), null, "the GM's own table");
  assert.equal(sourcesKind(config, null, "restock", "Trade Days (Town)"), null, "no kind");
  assert.equal(sourcesKind(config, null, "restock", "Smith"), null, "no kind");
  for (const name of ["Dock", "Stable", "Temple & Faith Store", "Druidic Store", "Adventurers' Store"]) {
    assert.equal(sourcesKind(config, null, "restock", `${name} (Town)`), null, `${name} has no route`);
  }
});
