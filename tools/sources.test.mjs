/**
 * Stocking from Configure Sources (#251): which shop an item from another pack belongs to and what
 * stays out, from index entries alone.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { excluded, routeOf, scannablePacks, shopKindOfTable } from "../scripts/sources.mjs";

const entry = (type, sub, over = {}) => ({ type, system: { type: { value: sub }, ...over } });
const magic = { properties: ["mgc"] };

test("routes every row of #251's table", () => {
  const rows = [
    [entry("weapon", "martialM"), "armourer-blacksmith"],
    [entry("weapon", "simpleM"), "armourer-blacksmith"],
    [entry("weapon", "simpleR"), "fletcher-woodworker"],
    [entry("weapon", "martialR"), "fletcher-woodworker"],
    [entry("consumable", "ammo"), "fletcher-woodworker"],
    [entry("equipment", "light"), "leatherworker"],
    [entry("equipment", "medium"), "armourer-blacksmith"],
    [entry("equipment", "heavy"), "armourer-blacksmith"],
    [entry("equipment", "shield"), "armourer-blacksmith"],
    [entry("consumable", "potion"), "alchemist-apothecary"],
    [entry("consumable", "poison"), "criminal-illicit"],
    [entry("consumable", "scroll"), "arcane-store"],
    [entry("equipment", "wand"), "arcane-store"],
    [entry("consumable", "wand"), "arcane-store"],
    [entry("equipment", "rod"), "arcane-store"],
    [entry("equipment", "wondrous", magic), "arcane-store"],
    [entry("loot", "gem"), "jeweler"],
    [entry("equipment", "ring"), "jeweler"],
    [entry("tool", "music"), "musical-store"],
    [entry("equipment", "clothing"), "tailor-textile"],
    [entry("consumable", "food"), "inn-tavern"],
    [entry("loot", "gear"), "general-store"],
    [entry("loot", ""), "general-store"],
    [{ type: "container", system: {} }, "general-store"],
    [entry("equipment", "trinket"), "general-store"],
    [entry("consumable", "trinket"), "general-store"],
  ];
  for (const [e, shop] of rows) assert.equal(routeOf(e), shop, `${e.type}/${e.system.type?.value}`);
});

test("routes nothing else", () => {
  assert.equal(routeOf({ type: "feat", system: {} }), null);
  assert.equal(routeOf({ type: "spell", system: {} }), null);
  assert.equal(routeOf(entry("equipment", "vehicle")), null);
  assert.equal(routeOf(entry("equipment", "wondrous")), null, "mundane wondrous has no row");
  assert.equal(routeOf(entry("loot", "gear", magic)), null, "magic gear is not mundane gear");
  assert.equal(routeOf(entry("tool", "art")), null);
});

test("a route needs no system block", () => {
  assert.equal(routeOf({ type: "loot" }), "general-store");
  assert.equal(routeOf({ type: "weapon" }), null);
});

const ctx = (tier = "Town", ids = []) => ({ srdIdentifiers: new Set(ids), tier });
const priced = (over = {}) => ({ type: "weapon", system: { identifier: "glaive-x", price: { value: 5, denomination: "gp" }, rarity: "", ...over } });

test("excluded: an SRD identifier is a copy", () => {
  assert.equal(excluded(priced({ identifier: "longsword" }), ctx("Town", ["longsword"])), "srd");
  assert.equal(excluded(priced(), ctx("Town", ["longsword"])), null);
});

test("excluded: unpriced or free", () => {
  assert.equal(excluded(priced({ price: { value: 0, denomination: "gp" } }), ctx()), "unpriced");
  assert.equal(excluded(priced({ price: undefined }), ctx()), "unpriced");
  assert.equal(excluded(priced({ price: { denomination: "gp" } }), ctx()), "unpriced");
});

test("excluded: rarity above the settlement", () => {
  const at = (rarity, tier) => excluded(priced({ rarity }), ctx(tier));
  assert.equal(at("", "Village"), null);
  assert.equal(at("common", "Village"), null);
  assert.equal(at("uncommon", "Village"), "rarity");
  assert.equal(at("uncommon", "Town"), null);
  assert.equal(at("rare", "Town"), "rarity");
  assert.equal(at("rare", "City"), null);
  for (const r of ["veryRare", "legendary", "artifact"]) assert.equal(at(r, "City"), "rarity");
});

test("scannablePacks keeps ticked Item packs of other packages", () => {
  const pack = (collection, packageName, documentName = "Item") => ({ collection, packageName, documentName });
  const packs = [
    pack("dnd5e.items", "dnd5e"),
    pack("merchant-presets.goods", "merchant-presets"),
    pack("hb.armoury", "hb"),
    pack("hb.shields", "hb"),
    pack("hb.bestiary", "hb", "Actor"),
    pack("hb.new", "hb"),
  ];
  const config = { "dnd5e.items": true, "hb.armoury": false, "hb.shields": true };
  assert.deepEqual(scannablePacks(packs, config), ["hb.shields", "hb.new"]);
  assert.deepEqual(scannablePacks(packs, {}), ["hb.armoury", "hb.shields", "hb.new"]);
});

test("shopKindOfTable maps stock table names", () => {
  assert.equal(shopKindOfTable("Armourer & Blacksmiths · Magic (Town)"), "armourer-blacksmith");
  assert.equal(shopKindOfTable("Armourer & Blacksmiths (Village)"), "armourer-blacksmith");
  assert.equal(shopKindOfTable("Alchemists & Apothecaries (City)"), "alchemist-apothecary");
  assert.equal(shopKindOfTable("Trade Days (Town)"), null);
  assert.equal(shopKindOfTable("My own table"), null);
  assert.equal(shopKindOfTable(""), null);
});

test("every shipped shop table maps to a shop", () => {
  const dir = new URL("../_source/stock/", import.meta.url);
  const names = readdirSync(dir).filter(f => f.endsWith(".json"))
    .map(f => JSON.parse(readFileSync(new URL(f, dir), "utf8")).name);
  const tables = names.filter(n => /\((Village|Town|City)\)$/.test(n) && !n.startsWith("Trade Days"));
  assert.ok(tables.length >= 80, `${tables.length} tables`);
  for (const n of tables) assert.ok(shopKindOfTable(n), n);
  assert.equal(new Set(tables.map(shopKindOfTable)).size, 17);
});
