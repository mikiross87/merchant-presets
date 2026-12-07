/**
 * Stocking from Configure Sources (#251): which shop an item from another pack belongs to and what
 * stays out, from index entries alone.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { BOOK_IDENTIFIERS, ROUTED_KINDS, bandFormula, bookName, defaultCount, drawCount, drawable, excluded, holdsClasses, isMagic, parseCount, planSourcesDefault, priceGp, rareOdds, resolveLine, routeOf, sampleSources, scannablePacks, shopKindOfTable, tierRarity } from "../scripts/sources.mjs";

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
  assert.equal(routeOf(entry("weapon", "natural")), null);
  assert.equal(routeOf(entry("weapon", "siege")), null);
  assert.equal(routeOf(entry("weapon", "improv")), null);
  assert.equal(routeOf(entry("weapon", "")), null);
  assert.equal(routeOf(entry("loot", "resource")), null, "a mundane resource is nobody's stock");
  assert.equal(routeOf(entry("loot", "resource", magic)), null, "nor a magic one");
  assert.equal(routeOf(entry("loot", "mystery")), null);
  assert.equal(routeOf(entry("consumable", "light")), null, "a mundane consumable of an armour kind");
  assert.equal(routeOf(entry("equipment", "mystery")), null);
  assert.equal(routeOf(entry("equipment", "mystery", magic)), null, "only the empty kind takes a catch-all");
});

test("routes the rows added with the square-root count (#251, 2026-12-07)", () => {
  const rows = [
    [entry("weapon", "advancedMelee"), "armourer-blacksmith"],
    [entry("weapon", "exoticRANGED"), "fletcher-woodworker"],
    [entry("weapon", "advancedRanged"), "fletcher-woodworker"],
    [entry("weapon", "", magic), "armourer-blacksmith"],
    [entry("weapon", "improv", magic), "arcane-store"],
    [entry("weapon", "natural", magic), null],
    [entry("tool", "art", magic), "arcane-store"],
    [entry("tool", "", magic), "arcane-store"],
    [entry("tool", "art"), "tinkering-store"],
    [entry("tool", "game"), "general-store"],
    [entry("tool", ""), "general-store"],
    [entry("tool", "thieves"), "general-store"],
    [entry("tool", "music", magic), "musical-store"],
    [entry("loot", "material"), "arcane-store"],
    [entry("loot", "material", magic), "arcane-store"],
    [entry("loot", "art"), "jeweler"],
    [entry("loot", "treasure"), "jeweler"],
    [entry("loot", "art", magic), "arcane-store"],
    [entry("loot", "treasure", magic), "arcane-store"],
    [entry("loot", "trade"), "general-store"],
    [entry("loot", "gear", magic), "arcane-store"],
    [entry("loot", "", magic), "arcane-store"],
    [entry("loot", "mystery", magic), "arcane-store"],
    [entry("loot", "gem", magic), "jeweler"],
    [entry("consumable", ""), "alchemist-apothecary"],
    [entry("consumable", "", magic), "alchemist-apothecary"],
    [entry("consumable", "wondrous", magic), "arcane-store"],
    [entry("consumable", "mystery", magic), "arcane-store"],
    [entry("consumable", "potion", magic), "alchemist-apothecary"],
    [entry("equipment", ""), "general-store"],
    [entry("equipment", "", magic), "arcane-store"],
  ];
  for (const [e, shop] of rows) assert.equal(routeOf(e), shop, `${e.type}/${e.system.type?.value}${isMagic(e) ? " magic" : ""}`);
});

test("a route needs no system block", () => {
  assert.equal(routeOf({ type: "loot" }), "general-store");
  assert.equal(routeOf({ type: "weapon" }), null);
  assert.equal(routeOf({ type: "tool" }), "general-store");
  assert.equal(routeOf({ type: "consumable" }), "alchemist-apothecary");
  assert.equal(routeOf({ type: "equipment" }), "general-store");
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

test("bandFormula follows build_srd.py's STOCK_BANDS at every edge", () => {
  const rows = [
    [0.99, ["2d6+4", "3d6+8", "4d10+20"]], [1, ["1d6+2", "2d6+4", "3d8+8"]],
    [9.99, ["1d6+2", "2d6+4", "3d8+8"]], [10, ["1d4+1", "1d6+2", "2d6+4"]],
    [49.99, ["1d4+1", "1d6+2", "2d6+4"]], [50, ["1d2", "1d3+1", "1d4+2"]],
    [249.99, ["1d2", "1d3+1", "1d4+2"]], [250, ["1d2-1", "1d2", "1d3"]],
    [999.99, ["1d2-1", "1d2", "1d3"]], [1000, ["1d3-2", "1d2-1", "1d2-1"]],
  ];
  for (const [gp, formulas] of rows) {
    ["Village", "Town", "City"].forEach((tier, i) => assert.equal(bandFormula(gp, tier), formulas[i], `${gp} ${tier}`));
  }
  assert.throws(() => bandFormula(5, "Hamlet"), /tier/);
});

test("rareOdds follows MAGIC_ODDS", () => {
  assert.deepEqual(["Village", "Town", "City"].map(t => rareOdds("common", t)), [4, 3, 2]);
  assert.deepEqual(["Village", "Town", "City"].map(t => rareOdds("uncommon", t)), [null, 6, 4]);
  assert.deepEqual(["Village", "Town", "City"].map(t => rareOdds("rare", t)), [null, null, 10]);
  assert.equal(rareOdds("legendary", "City"), null);
  assert.equal(rareOdds("", "City"), null);
  assert.throws(() => rareOdds("common", "Hamlet"), /tier/);
});

test("priceGp converts a price to gold", () => {
  assert.equal(priceGp({ value: 5, denomination: "sp" }), 0.5);
  assert.equal(priceGp({ value: 2, denomination: "pp" }), 20);
  assert.equal(priceGp({ value: 3, denomination: "gp" }), 3);
  assert.equal(priceGp({ value: 4, denomination: "ep" }), 2);
  assert.equal(priceGp({ value: 100, denomination: "cp" }), 1);
  assert.equal(priceGp({ value: 3, denomination: "zz" }), null);
  assert.equal(priceGp(undefined), null);
  assert.equal(priceGp({ value: 3, denomination: "constructor" }), null);
  assert.equal(priceGp({ value: "3", denomination: "gp" }), null);
  assert.equal(priceGp({ value: -1, denomination: "gp" }), null);
  assert.equal(priceGp({ value: NaN, denomination: "gp" }), null);
});

const cand = (i, over = {}) => ({ uuid: `Compendium.hb.items.${i}`, name: `Item ${i}`, price: { value: 5, denomination: "gp" }, rarity: "", magic: false, ...over });
const many = (n, over) => Array.from({ length: n }, (_, i) => cand(i, over));

test("a restock draws its tier's count from the pool, the same lines for the same seed", () => {
  const draw = seed => sampleSources(many(400), { tier: "Town", clock: "restock", seed, formula: null });
  const a = draw("shelf/1000");
  assert.equal(a.length, 12, "0.6 of √400");
  assert.deepEqual(draw("shelf/1000"), a);
  assert.notDeepEqual(draw("shelf/2000"), a);
  assert.equal(new Set(a.map(l => l.uuid)).size, 12);
  assert.ok(a.every(l => l.formula === "1d6+2"), "a book's goods come in at the Village stack sizes, whatever the shop's size");
  assert.ok(sampleSources(many(100), { tier: "City", clock: "restock", seed: "s", formula: null }).every(l => l.formula === "1d6+2"), "a City shop too");
  const count = tier => sampleSources(many(100), { tier, clock: "restock", seed: "s", formula: null }).length;
  assert.deepEqual(["Village", "Town", "City"].map(count), [3, 6, 10], "0.3, 0.6 and 1 of √100");
  assert.deepEqual(sampleSources([], { tier: "City", clock: "restock", seed: "s", formula: null }), []);
});

test("a given formula replaces the price band", () => {
  const lines = sampleSources(many(50), { tier: "Town", clock: "restock", seed: "s", formula: "1d4" });
  assert.ok(lines.length && lines.every(l => l.formula === "1d4"));
});

test("a magic restock rolls each candidate against its odds, one copy each", () => {
  const items = many(50, { rarity: "common", magic: true });
  const draw = seed => sampleSources(items, { tier: "City", clock: "magic", seed, formula: null });
  for (const seed of ["a", "b", "c", "d"]) {
    const lines = draw(seed);
    assert.ok(lines.length <= 8, "a City's count of √50, rounded up at most");
    assert.ok(lines.every(l => l.formula === "1"));
  }
  assert.deepEqual(draw("a"), draw("a"));
  assert.ok(draw("a").length > 0 || draw("b").length > 0 || draw("c").length > 0);
  // No odds at this tier: nothing is found.
  const rare = many(50, { rarity: "rare", magic: true });
  assert.deepEqual(sampleSources(rare, { tier: "Town", clock: "magic", seed: "a", formula: null }), []);
});

test("sampleSources rejects an unknown tier", () => {
  assert.throws(() => sampleSources(many(3), { tier: "Hamlet", clock: "restock", seed: "s", formula: null }), /tier/);
});

test("a restock never draws an item whose price is unusable", () => {
  const bad = [
    cand(1, { price: undefined }), cand(2, { price: { value: "5", denomination: "gp" } }),
    cand(3, { price: { value: 5, denomination: "zz" } }), cand(4, { price: { denomination: "gp" } }),
    cand(5, { price: { value: null, denomination: "gp" } }), cand(6, { price: { value: 5, denomination: "constructor" } }),
  ];
  for (const formula of [null, "1d4"]) {
    const good = cand(99);
    const lines = sampleSources([...bad, good], { tier: "City", clock: "restock", seed: "s", formula, count: "100%" });
    assert.deepEqual(lines.map(l => l.uuid), [good.uuid]);
  }
});

test("a set formula never changes a magic find, which stays one copy", () => {
  const lines = sampleSources(many(50, { rarity: "common", magic: true }), { tier: "City", clock: "magic", seed: "a", formula: "1d4" });
  assert.ok(lines.length > 0 && lines.every(l => l.formula === "1"));
});

const line = (collection, id) => `Compendium.${collection}.Item.${id}`;
const own = { type: "weapon", identifier: "longsword" };
const book = (collection, entries) => [collection, entries.map(e => ({ type: "weapon", uuid: line(collection, e.id), ...e }))];
const boxes = (ticked, ...packs) => ({ ticked: c => ticked.includes(c), indexes: new Map(packs) });

test("a line whose pack is ticked stays as it is", () => {
  const uuid = line("dnd5e.equipment24", "abc");
  assert.deepEqual(resolveLine(uuid, own, boxes(["dnd5e.equipment24"])), { status: "as-is", uuid });
});

test("a world item is not governed by Configure Sources", () => {
  assert.deepEqual(resolveLine("Item.abc", own, boxes([])), { status: "as-is", uuid: "Item.abc" });
});

test("an unticked line reprinted under the same id in a ticked pack follows it", () => {
  const ctx = boxes(["x.book"], book("x.book", [{ id: "abc", identifier: "other" }]));
  assert.deepEqual(resolveLine(line("dnd5e.equipment24", "abc"), own, ctx), { status: "reprint", uuid: line("x.book", "abc") });
});

test("a same-id reprint is found without the identifier lookup", () => {
  const ctx = boxes(["a.book", "b.book"],
    book("a.book", [{ id: "zzz", identifier: "longsword" }]),
    book("b.book", [{ id: "abc", identifier: "unrelated" }]));
  assert.deepEqual(resolveLine(line("dnd5e.equipment24", "abc"), own, ctx), { status: "reprint", uuid: line("b.book", "abc") });
});

test("else the same identifier and type in a ticked pack is the reprint", () => {
  const ctx = boxes(["x.book"], book("x.book", [{ id: "new", identifier: "longsword" }]));
  assert.deepEqual(resolveLine(line("dnd5e.equipment24", "abc"), own, ctx), { status: "reprint", uuid: line("x.book", "new") });
});

test("the first pack by collection id wins among reprints", () => {
  const ctx = boxes(["zz.book", "aa.book"],
    book("zz.book", [{ id: "n1", identifier: "longsword" }]),
    book("aa.book", [{ id: "n2", identifier: "longsword" }]));
  assert.deepEqual(resolveLine(line("dnd5e.equipment24", "abc"), own, ctx), { status: "reprint", uuid: line("aa.book", "n2") });
});

test("a different type is never a reprint, nor is an empty identifier", () => {
  const ctx = boxes(["x.book"], ["x.book", [
    { id: "abc", type: "equipment", identifier: "longsword", uuid: line("x.book", "abc") },
    { id: "e", type: "weapon", identifier: "", uuid: line("x.book", "e") },
  ]]);
  assert.deepEqual(resolveLine(line("dnd5e.equipment24", "abc"), own, ctx), { status: "dropped", pack: "dnd5e.equipment24" });
  assert.deepEqual(resolveLine(line("dnd5e.equipment24", "q"), { type: "weapon", identifier: "" }, ctx), { status: "dropped", pack: "dnd5e.equipment24" });
});

test("a line is never reprinted into the pack it came from", () => {
  const ctx = boxes(["x.book"], book("dnd5e.equipment24", [{ id: "abc", identifier: "longsword" }]));
  assert.deepEqual(resolveLine(line("dnd5e.equipment24", "abc"), own, ctx), { status: "dropped", pack: "dnd5e.equipment24" });
});

test("a line with nothing ticked to follow it is dropped with its pack", () => {
  const uuid = line("merchant-presets.goods", "abc");
  assert.deepEqual(resolveLine(uuid, own, boxes([])), { status: "dropped", pack: "merchant-presets.goods" });
});

test("only the system's lines are reprinted: an unticked line of ours, or any other module's, is dropped (#251 review)", () => {
  const breastplate = { type: "equipment", identifier: "breastplate" };
  const ctx = boxes(["hb.armoury"], ["hb.armoury", [{ id: "hb1", type: "equipment", identifier: "breastplate", uuid: line("hb.armoury", "hb1") }]]);
  assert.deepEqual(resolveLine(line("merchant-presets.goods", "abc"), breastplate, ctx), { status: "dropped", pack: "merchant-presets.goods" });
  assert.deepEqual(resolveLine(line("other-module.book", "abc"), breastplate, ctx), { status: "dropped", pack: "other-module.book" });
  assert.deepEqual(resolveLine(line("dnd5e.equipment24", "abc"), breastplate, ctx), { status: "reprint", uuid: line("hb.armoury", "hb1") });
});

test("a ticked SRD line draws a ticked book's copy, else stays as it is (#251)", () => {
  const srd = line("dnd5e.equipment24", "abc");
  const withCopy = boxes(["dnd5e.equipment24", "x.book"], book("dnd5e.equipment24", [{ id: "abc", identifier: "longsword" }]), book("x.book", [{ id: "new", identifier: "longsword" }]));
  assert.deepEqual(resolveLine(srd, own, withCopy), { status: "reprint", uuid: line("x.book", "new") });
  const noCopy = boxes(["dnd5e.equipment24", "x.book"], book("dnd5e.equipment24", [{ id: "abc", identifier: "longsword" }]), book("x.book", [{ id: "n", identifier: "dagger" }]));
  assert.deepEqual(resolveLine(srd, own, noCopy), { status: "as-is", uuid: srd });
  const unticked = boxes(["x.book"], book("x.book", [{ id: "n", identifier: "dagger" }]));
  assert.deepEqual(resolveLine(srd, own, unticked), { status: "dropped", pack: "dnd5e.equipment24" });
});

test("another ticked system pack is not a book's copy (#251)", () => {
  const ctx = boxes(["dnd5e.equipment24", "dnd5e.items"], book("dnd5e.items", [{ id: "n", identifier: "longsword" }]));
  assert.deepEqual(resolveLine(line("dnd5e.equipment24", "abc"), own, ctx), { status: "as-is", uuid: line("dnd5e.equipment24", "abc") });
});

test("the DMG's own identifier finds the copy of an item the SRD names differently, after id and identifier (#251)", () => {
  const haversack = { type: "weapon", identifier: "handy-haversack" };
  const ctx = boxes(["dnd5e.equipment24", "x.book"], book("x.book", [{ id: "h", identifier: "hewards-handy-haversack" }]));
  assert.deepEqual(resolveLine(line("dnd5e.equipment24", "abc"), haversack, ctx), { status: "reprint", uuid: line("x.book", "h") });
  const both = boxes(["x.book", "y.book"], book("x.book", [{ id: "h", identifier: "hewards-handy-haversack" }]), book("y.book", [{ id: "s", identifier: "handy-haversack" }]));
  assert.deepEqual(resolveLine(line("dnd5e.equipment24", "abc"), haversack, both), { status: "reprint", uuid: line("y.book", "s") }, "the SRD's identifier outranks the table");
  assert.equal(Object.keys(BOOK_IDENTIFIERS).length, 18);
  assert.equal(BOOK_IDENTIFIERS["regeneration-ioun-stone"], "regneration-ioun-stone");
  assert.equal(BOOK_IDENTIFIERS["efficient-quiver"], "quiver-of-ehlonna");
  assert.ok(Object.isFrozen(BOOK_IDENTIFIERS));
});

test("a copy of another type is no swap, and our own ticked pack's lines are never swapped (#251)", () => {
  const ctx = boxes(["merchant-presets.goods", "x.book"], ["x.book", [{ id: "abc", type: "equipment", identifier: "longsword", uuid: line("x.book", "abc") }]]);
  assert.deepEqual(resolveLine(line("dnd5e.equipment24", "abc"), own, boxes(["x.book", "dnd5e.equipment24"], ...ctx.indexes)), { status: "as-is", uuid: line("dnd5e.equipment24", "abc") });
  const mine = line("merchant-presets.goods", "abc");
  const copy = boxes(["merchant-presets.goods", "x.book"], book("x.book", [{ id: "abc", identifier: "longsword" }]));
  assert.deepEqual(resolveLine(mine, own, copy), { status: "as-is", uuid: mine });
});

test("isMagic reads properties as an array, a set or an object of flags, and never throws (#251 review)", () => {
  const of = properties => isMagic({ system: { properties } });
  assert.equal(of(["mgc"]), true);
  assert.equal(of(new Set(["mgc"])), true);
  assert.equal(of({ mgc: true, fin: false }), true);
  assert.equal(of({ mgc: false }), false);
  assert.equal(of(undefined), false);
  assert.equal(of(null), false);
  assert.equal(of("mgc"), false);
  assert.equal(of(7), false);
});

test("the setting is on in a new world and off where shops already trade, once (#251)", () => {
  assert.equal(planSourcesDefault(false, true), false);
  assert.equal(planSourcesDefault(false, false), null);
  assert.equal(planSourcesDefault(true, true), null);
  assert.equal(planSourcesDefault(true, false), null);
});

test("a shop's own count replaces the default: a whole number is fixed, a percentage is of the pool, blank is k times the square root of it (#251)", () => {
  const draw = (tier, count, n = 50) => sampleSources(many(n), { tier, clock: "restock", seed: "s", formula: null, count }).length;
  // 400 goods: √ is 20, so a Village draws 6, a Town 12 and a City 20, on either clock's pool.
  assert.deepEqual(["Village", "Town", "City"].map(t => draw(t, undefined, 400)), [6, 12, 20]);
  assert.deepEqual(["Village", "Town", "City"].map(t => draw(t, null, 400)), [6, 12, 20]);
  assert.deepEqual([draw("Village", 9), draw("Town", 1), draw("City", 0)], [9, 1, 0], "a fixed count, above the default too");
  assert.equal(draw("Town", 80), 50, "never more than there are candidates");
  assert.deepEqual([draw("Town", "10%", 500), draw("Village", "100%"), draw("City", "0%"), draw("City", "2.5%", 400)], [50, 50, 0, 10], "a share of the pool, whatever the tier");
  const magic = sampleSources(many(50, { rarity: "common", magic: true }), { tier: "City", clock: "magic", seed: "a", formula: null, count: 1 });
  assert.ok(magic.length <= 1);
  const odds = sampleSources(many(500, { rarity: "common", magic: true }), { tier: "City", clock: "magic", seed: "a", formula: null });
  assert.ok(odds.length > 0 && odds.length <= 23, "the count is a ceiling: each good still rolls its rarity");
});

test("the default count is 0.3, 0.6 or 1 times the square root of the pool for a Village, Town or City, on either clock (#251, 2026-12-07)", () => {
  assert.deepEqual(["Village", "Town", "City"].map(t => defaultCount(t, 100)), [3, 6, 10]);
  assert.deepEqual(["Village", "Town", "City"].map(t => defaultCount(t, 0)), [0, 0, 0]);
  assert.ok(Math.abs(defaultCount("City", 242) - 15.556) < 0.001, "a City Arcane Store of 242 draws about 16");
  assert.ok(Math.abs(defaultCount("Town", 11) - 1.99) < 0.01);
  assert.throws(() => defaultCount("Hamlet", 4), /tier/);
});

test("a fraction of a good is rounded by chance: its whole part, plus 1 as often as its fraction (#251)", () => {
  const pool = n => ({ tier: "Town", pool: n });
  assert.equal(drawCount(null, { ...pool(0), rand: () => 0 }), 0, "nothing in the books, nothing drawn");
  assert.equal(drawCount(null, { ...pool(400), rand: () => 0.99 }), 12, "a whole count needs no luck");
  assert.equal(drawCount(null, { ...pool(1), rand: () => 0.59 }), 1, "0.6 of a good: rolled under it");
  assert.equal(drawCount(null, { ...pool(1), rand: () => 0.61 }), 0, "0.6: rolled over it");
  assert.equal(drawCount(null, { ...pool(4), rand: () => 0.19 }), 2, "1.2: the 0.2 comes up");
  assert.equal(drawCount(null, { ...pool(4), rand: () => 0.21 }), 1);
  assert.equal(drawCount(null, { tier: "City", pool: 9, rand: () => 0.99 }), 3);
  assert.equal(drawCount("5%", { ...pool(50), rand: () => 0.49 }), 3, "2.5");
  assert.equal(drawCount("5%", { ...pool(50), rand: () => 0.51 }), 2);
  assert.equal(drawCount("2.5%", { ...pool(40), rand: () => 0.99 }), 1, "2.5% of 40 is 1, not 0.9999999999999999 plus a chance");
  assert.equal(drawCount(7, { ...pool(40), rand: () => { throw new Error("a fixed count rolls nothing"); } }), 7);
  assert.equal(drawCount(0, { ...pool(40), rand: () => 0 }), 0);
  assert.equal(drawCount("100%", { ...pool(40), rand: () => 0.99 }), 40);
  const draws = Array.from({ length: 2000 }, (_, i) => sampleSources(many(1), { tier: "Town", clock: "restock", seed: `s${i}`, formula: null }).length);
  assert.ok(draws.every(n => n === 0 || n === 1));
  const hits = draws.filter(n => n === 1).length;
  assert.ok(hits > 1100 && hits < 1300, `${hits} of 2000 restocks drew the one good a 0.6 of a good rounds to`);
});

test("a typed count is blank, a whole number or a percentage 0 to 100; anything else is refused (#251)", () => {
  const parsed = v => parseCount(v)?.value;
  assert.deepEqual([parseCount(""), parseCount("  "), parseCount(null), parseCount(undefined)], [{ value: null }, { value: null }, { value: null }, { value: null }]);
  assert.deepEqual(["10", " 6 ", 10, "0", 0, "007"].map(parsed), [10, 6, 10, 0, 0, 7]);
  assert.deepEqual(["5%", " 5% ", "2.5%", "0%", "100%", "100.0%", "05%", "2.50%", "0.5%"].map(parsed), ["5%", "5%", "2.5%", "0%", "100%", "100%", "5%", "2.5%", "0.5%"]);
  for (const bad of ["-1", -1, "101%", "100.5%", "5 %", "1d4", "lots", "1.5", 1.5, NaN, Infinity, "1e2", "%", ".5%", "5.%", "-5%", "+5%", "5%%", "٣", {}, true]) {
    assert.equal(parseCount(bad), null, String(bad));
  }
});

test("the highest rarity: the tier's own by default, tierRarity naming it", () => {
  assert.deepEqual(["Village", "Town", "City"].map(tierRarity), ["common", "uncommon", "rare"]);
  const at = (rarity, tier, raised) => excluded(priced({ rarity }), { ...ctx(tier), rarity: raised });
  assert.equal(at("veryRare", "Village", undefined), "rarity");
  assert.equal(at("veryRare", "Village", null), "rarity");
  assert.equal(at("veryRare", "City", ""), "rarity");
});

test("raised to very rare, very rare goods pass in any tier and legendary ones still do not", () => {
  const at = (rarity, tier) => excluded(priced({ rarity }), { ...ctx(tier), rarity: "veryRare" });
  for (const tier of ["Village", "Town", "City"]) {
    assert.equal(at("veryRare", tier), null, tier);
    assert.equal(at("legendary", tier), "rarity", tier);
    assert.equal(at("artifact", tier), "rarity", tier);
  }
  assert.equal(at("rare", "Village"), "rarity", "the lower rarities keep the tier's rule");
  assert.equal(at("uncommon", "Village"), "rarity");
  assert.equal(at("common", "Village"), null);
});

test("raised to legendary, very rare and legendary pass in any tier, an artifact never", () => {
  const at = (rarity, tier) => excluded(priced({ rarity }), { ...ctx(tier), rarity: "legendary" });
  for (const tier of ["Village", "Town", "City"]) {
    assert.equal(at("veryRare", tier), null, tier);
    assert.equal(at("legendary", tier), null, tier);
    assert.equal(at("artifact", tier), "rarity", tier);
  }
  assert.equal(at("rare", "Town"), "rarity", "the lower rarities keep the tier's rule");
});

test("a rarity that isn't one of the two raises nothing", () => {
  assert.equal(excluded(priced({ rarity: "veryRare" }), { ...ctx("City"), rarity: "artifact" }), "rarity");
  assert.equal(excluded(priced({ rarity: "veryRare" }), { ...ctx("City"), rarity: "rare" }), "rarity");
});

test("very rare is found 1 restock in 20 and legendary 1 in 50, in any tier, only once raised", () => {
  for (const tier of ["Village", "Town", "City"]) {
    assert.equal(rareOdds("veryRare", tier), null, "not unless raised");
    assert.equal(rareOdds("veryRare", tier, "veryRare"), 20);
    assert.equal(rareOdds("veryRare", tier, "legendary"), 20);
    assert.equal(rareOdds("legendary", tier, "veryRare"), null);
    assert.equal(rareOdds("legendary", tier, "legendary"), 50);
    assert.equal(rareOdds("artifact", tier, "legendary"), null);
  }
  assert.equal(rareOdds("common", "City", "legendary"), 2, "the lower rarities keep their odds");
});

test("a raised magic restock finds very rare goods, at about 1 in 20 each", () => {
  const items = many(400, { rarity: "veryRare", magic: true });
  const found = raised => sampleSources(items, { tier: "Village", clock: "magic", seed: "x", formula: null, count: 400, rarity: raised }).length;
  assert.equal(found(undefined), 0);
  const n = found("veryRare");
  assert.ok(n > 5 && n < 45, `${n} of 400 at 1 in 20`);
  const legendary = many(1000, { rarity: "legendary", magic: true });
  const l = sampleSources(legendary, { tier: "City", clock: "magic", seed: "x", formula: null, count: 1000, rarity: "legendary" }).length;
  assert.ok(l > 5 && l < 45, `${l} of 1000 at 1 in 50`);
  assert.equal(sampleSources(legendary, { tier: "City", clock: "magic", seed: "x", formula: null, count: 1000, rarity: "veryRare" }).length, 0);
});

test("a book's name: a module's title, a world pack's label, the SRD's source book, our own pack's label", () => {
  const pack = over => ({ collection: "x.y", packageType: "module", packageName: "x", label: "Armoury", packageTitle: "Homebrew Armoury Book", ...over });
  assert.equal(bookName(pack({})), "Homebrew Armoury Book");
  assert.equal(bookName(pack({ packageType: "world", packageName: "w", packageTitle: "My World" })), "Armoury");
  assert.equal(bookName(pack({ packageType: "system", packageName: "dnd5e", label: "Equipment", packageTitle: "Dungeons & Dragons Fifth Edition", sourceBook: "SRD 5.2" })), "SRD 5.2");
  assert.equal(bookName(pack({ packageType: "system", packageName: "dnd5e", label: "Equipment", packageTitle: "Dungeons & Dragons Fifth Edition" })), "Equipment", "no source book: the pack's label");
  assert.equal(bookName(pack({ packageName: "merchant-presets", label: "Merchant Goods", packageTitle: "Merchant Presets" })), "Merchant Goods");
  assert.equal(bookName(pack({ packageTitle: undefined })), "Armoury", "a module that is gone: the pack's label");
  assert.equal(bookName(pack({ packageTitle: "  " })), "Armoury");
});

test("a pack holding classes or subclasses is not read for extras (Grim Hollow's class features)", () => {
  assert.equal(holdsClasses([{ type: "feat" }, { type: "class" }]), true);
  assert.equal(holdsClasses([{ type: "consumable" }, { type: "subclass" }]), true);
  assert.equal(holdsClasses([{ type: "weapon" }, { type: "consumable" }, { type: "loot" }]), false);
  assert.equal(holdsClasses([]), false);
  assert.equal(holdsClasses([{ name: "no type" }]), false);
});

test("drawable keeps what sampleSources could draw on the clock: a rarity the tier knows, a price that reads (#251 review)", () => {
  const gp = { value: 5, denomination: "gp" };
  const rows = [
    { uuid: "a", rarity: "common", price: gp }, { uuid: "b", rarity: "", price: gp }, { uuid: "c", rarity: "artifact", price: gp },
    { uuid: "d", rarity: "common", price: { value: 5, denomination: "zz" } }, { uuid: "e", rarity: "veryRare", price: undefined }
  ];
  const ids = (clock, rarity) => drawable(rows, { tier: "Town", clock, rarity }).map(c => c.uuid);
  assert.deepEqual(ids("magic"), ["a", "d"], "no rarity, an artifact or one above the tier has odds of none; the price is not read");
  assert.deepEqual(ids("magic", "veryRare"), ["a", "d", "e"], "raised, very rare has odds");
  assert.deepEqual(ids("restock"), ["a", "b", "c"], "an unreadable price is never drawn");
});

test("drawCount's pool is what can be drawn: sampleSources caps by the drawable goods alone (#251 review)", () => {
  const gp = { value: 5, denomination: "gp" };
  const candidates = [...Array.from({ length: 4 }, (_, i) => ({ uuid: `ok${i}`, price: gp })), ...Array.from({ length: 96 }, (_, i) => ({ uuid: `bad${i}`, price: null }))];
  const lines = sampleSources(candidates, { tier: "Town", clock: "restock", seed: "s", formula: null, count: "100%" });
  assert.equal(lines.length, 4);
  assert.equal(drawable(candidates, { tier: "Town", clock: "restock" }).length, 4);
});

test("ROUTED_KINDS is every shop routeOf can send an item to, and the five shops with no row are not in it (#251 review)", () => {
  const types = ["weapon", "tool", "container", "loot", "consumable", "equipment", "feat", "spell"];
  const subs = ["", "martialM", "simpleM", "advancedMelee", "martialR", "simpleR", "exoticRANGED", "improv", "natural", "siege", "music", "art", "game", "thieves",
    "gem", "gear", "material", "treasure", "trade", "resource", "mystery", "wand", "rod", "trinket", "ammo", "potion", "poison", "scroll", "food", "light",
    "medium", "heavy", "shield", "ring", "clothing", "wondrous", "vehicle"];
  const reached = new Set();
  for (const type of types) for (const sub of subs) for (const props of [[], ["mgc"]]) {
    const kind = routeOf({ type, system: { type: { value: sub }, properties: props } });
    if (kind) reached.add(kind);
  }
  assert.deepEqual([...ROUTED_KINDS].sort(), [...reached].sort());
  for (const kind of ["adventurers-store", "dock", "druidic-store", "stable", "temple-faith"]) assert.ok(!ROUTED_KINDS.has(kind), kind);
});
