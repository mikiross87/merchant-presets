import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorld, loadRuntime, source } from "./foundry-stub.mjs";

// #105's restock on the world clock, driven through the real merchant-presets.mjs: the
// schedule (schedule.mjs's dueRestock/planRestock, unit-tested in tools/schedule.test.mjs)
// wired to updateWorldTime, the shop's own stock table and the trade queue.

const DAY = 24 * 60 * 60;
const at = (day, hour = 0) => day * DAY + hour * 3600;
const tick = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)); };

/** A world with General Store (Town) (open 07:00-19:00, restocks every 3 days) and automatic restocking on. */
async function setUp() {
  const world = createWorld();
  world.settings.autoRestock = true;
  globalThis.game.time.calendar.days = { secondsPerMinute: 60, minutesPerHour: 60, hoursPerDay: 24 };
  globalThis.game.time.calendar.timeToComponents = t => ({ hour: Math.floor((t % DAY) / 3600), minute: 0 });
  // Settled in the world (1.x wired it to a world table), not fresh from the pack: the schedule, not
  // an arrival, gives it its first restock.
  const shop = world.merchant("General_Store_Town_", { table: "RollTable.worldCopy000001" });
  world.actors.push(shop);
  // Each stock table line's document, as the compendium serves it: the shelf's own copy, stripped
  // of what this shop stamped on it.
  const table = world.compendium.get(shop.flags["merchant-presets"].shop.restock.table);
  for (const result of table.results) {
    const onShelf = shop.items.find(i => i.name === result.name);
    const name = result.name;   // the item's own name, fixed: relabelling the table line doesn't rename it
    world.compendium.set(result.documentUuid, {
      name,
      toObject: () => ({ name, type: onShelf?.type ?? "loot", img: "x.webp",
        system: { quantity: 1, price: structuredClone(onShelf?.system.price ?? { value: 1, denomination: "gp" }) }, flags: {} })
    });
  }
  await loadRuntime(world);
  const clock = async (worldTime) => { globalThis.game.time.worldTime = worldTime; await world.fire("updateWorldTime", worldTime, 0); await tick(); };
  return { world, shop, clock };
}

/** Make the shop's stock table unfindable, wherever it lives (the compendium's, or a world copy); returns an undo. */
function hideTable(world, shop) {
  const uuid = shop.flags["merchant-presets"].shop.restock.table;
  const packed = world.compendium.get(uuid);
  const index = world.tables.findIndex(t => t.uuid === uuid);
  const [worldCopy] = index === -1 ? [] : world.tables.splice(index, 1);
  world.compendium.delete(uuid);
  return () => { if (packed) world.compendium.set(uuid, packed); if (worldCopy) world.tables.push(worldCopy); };
}

const byName = (shop, name) => shop.items.filter(i => i.name === name);
const drawn = item => !!item.flags?.["merchant-presets"]?.drawn;

test("the first tick a shop is seen adopts its shelf as drawn and schedules it, without restocking", async () => {
  const { shop, clock } = await setUp();
  const ids = shop.items.map(i => i._id).sort();
  await clock(at(0, 1));
  assert.deepEqual(shop.items.map(i => i._id).sort(), ids, "nothing redrawn yet");
  assert.ok(byName(shop, "Bell").every(drawn));
  assert.ok(!byName(shop, "Club").some(drawn), "the shopkeeper's own club is gear, not stock");
  assert.deepEqual(shop.flags["merchant-presets"].schedule, { lastRestock: at(0, 1), dueAt: at(3), every: 3 });
});

test("on the due day's opening the shelf is redrawn: hand-added goods, gear and a GM's stock edit all survive", async () => {
  const { shop, clock } = await setUp();
  await clock(at(0, 1));
  await shop.createEmbeddedDocuments("Item", [{ _id: "handAdded000001", name: "Grandma's Locket", type: "loot", system: { quantity: 1 }, flags: {} }]);
  byName(shop, "Bell")[0].flags["merchant-presets"].stock.hidden = true;   // the GM hid the bells
  const oldBell = byName(shop, "Bell")[0]._id;

  await clock(at(2, 12));   // day 2: not due yet
  assert.equal(byName(shop, "Bell")[0]._id, oldBell);

  await clock(at(3, 8));    // day 3, past the 07:00 opening
  const [bell, ...more] = byName(shop, "Bell");
  assert.equal(more.length, 0, "one Bell line, not a second shelf beside the first");
  assert.notEqual(bell._id, oldBell, "redrawn");
  assert.ok(drawn(bell));
  assert.equal(bell.flags["merchant-presets"].stock.hidden, true, "the GM's edit came through the reroll");
  assert.equal(byName(shop, "Grandma's Locket").length, 1);
  assert.equal(byName(shop, "Club").length, 1);
  assert.equal(byName(shop, "Waterskin").length, 3, "containers come back as their recorded count of documents");
  assert.deepEqual(shop.flags["merchant-presets"].schedule, { lastRestock: at(3, 7), dueAt: at(6), every: 3 });
});

test("a skipped week restocks once; rewinding the clock never does", async () => {
  const { world, shop, clock } = await setUp();
  await clock(at(0, 1));
  const creates = () => world.calls.writes.filter(w => w.type === "actorUpdate" && w.changes["flags.merchant-presets.schedule"]).length;
  await clock(at(10, 12));
  assert.equal(creates(), 2, "first sight, then one restock");
  assert.deepEqual(shop.flags["merchant-presets"].schedule, { lastRestock: at(10, 7), dueAt: at(13), every: 3 });
  await clock(at(4, 12));   // rewound
  assert.equal(creates(), 2);
});

test("with automatic restocking off, the clock redraws nothing", async () => {
  const world = createWorld();
  world.settings.autoRestock = false;
  const shop = world.merchant("General_Store_Town_");
  world.actors.push(shop);
  await loadRuntime(world);
  await world.fire("updateWorldTime", at(9, 12), 0);
  await tick();
  assert.equal(shop.flags["merchant-presets"].schedule ?? null, null);
});

test("a restock waits for a trade in progress on the same queue", async () => {
  const { world, shop, clock } = await setUp();
  await clock(at(0, 1));
  const tess = world.character("tess", { currency: { gp: 20 } });
  let release;
  const write = tess.createEmbeddedDocuments;
  tess.createEmbeddedDocuments = async (...args) => { await new Promise(r => { release = r; }); return write.apply(tess, args); };
  const bell = byName(shop, "Bell")[0];
  const trade = globalThis.game.modules.get("merchant-presets").api.trade({
    tradeId: "queued000000001", kind: "buy", shopUuid: shop.uuid, buyerUuid: tess.uuid, lines: [{ itemId: bell._id, quantity: 1 }] });
  await tick();
  const restock = globalThis.game.modules.get("merchant-presets").api.restock(shop);
  await tick();
  assert.equal(byName(shop, "Bell")[0]._id, bell._id, "the restock hasn't touched the shelf mid-trade");
  release();
  assert.equal((await trade).status, "sealed");
  await restock;
  assert.notEqual(byName(shop, "Bell")[0]._id, bell._id, "then it ran");
});

test("an assistant GM's client never restocks: only the active GM does (#135 review)", async () => {
  const { shop, clock } = await setUp();
  globalThis.game.users.activeGM = { id: "other-gm", isGM: true };
  await clock(at(0, 1));
  assert.equal(shop.flags["merchant-presets"].schedule ?? null, null);
});

test("Restock now is carried out by the tab holding the trade claim, as a trade is (#140 review, round 8)", async () => {
  const { shop, clock } = await setUp();
  await clock(at(0, 1));
  const gm = globalThis.game.users.activeGM;
  const asked = [];
  const query = gm.query;
  gm.query = (name, data, options) => { asked.push(name); return query.call(gm, name, data, options); };
  const bell = byName(shop, "Bell")[0];
  const restocked = await globalThis.game.modules.get("merchant-presets").api.restock(shop);
  gm.query = query;
  assert.deepEqual(asked, ["merchant-presets.restock"]);
  assert.ok(Array.isArray(restocked));
  assert.notEqual(byName(shop, "Bell")[0]._id, bell._id, "the claiming tab restocked it");
});

test("Set up shop is carried out by the tab holding the trade claim, so a clock tick there can't adopt a half-built shelf (#136)", async () => {
  const { world, shop, clock } = await setUp();
  await clock(at(0, 1));
  const city = "Compendium.merchant-presets.merchants.Actor.cityGeneralStore";
  world.compendium.set(city, { uuid: city, toObject: () => source("merchants", "General_Store_City_") });
  const gm = globalThis.game.users.activeGM;
  const asked = [];
  const query = gm.query;
  gm.query = (name, data, options) => { asked.push(name); return query.call(gm, name, data, options); };
  const lines = await globalThis.game.modules.get("merchant-presets").api.setUpShop(shop, city, []);
  gm.query = query;
  assert.deepEqual(asked, ["merchant-presets.setup"]);
  assert.ok(lines > 0);
  assert.equal(shop.flags["merchant-presets"].shop.source, city, "the claiming tab made it over");
});

test("a macro's setup with no gear list keeps no gear, as it always has (#136 review)", async () => {
  const { world, shop, clock } = await setUp();
  await clock(at(0, 1));
  const city = "Compendium.merchant-presets.merchants.Actor.cityGeneralStore";
  world.compendium.set(city, { uuid: city, toObject: () => source("merchants", "General_Store_City_") });
  const lines = await globalThis.game.modules.get("merchant-presets").api.setUpShop(shop, city);
  assert.ok(lines > 0);
  assert.equal(shop.flags["merchant-presets"].shop.source, city);
});

test("a player can't set a shop up through the query (#136)", async () => {
  const { world, shop, clock } = await setUp();
  await clock(at(0, 1));
  const city = "Compendium.merchant-presets.merchants.Actor.cityGeneralStore";
  world.compendium.set(city, { uuid: city, toObject: () => source("merchants", "General_Store_City_") });
  const shelf = shop.flags["merchant-presets"].shelf;
  const answer = await globalThis.CONFIG.queries["merchant-presets.setup"]({ shopUuid: shop.uuid, sourceUuid: city, keepIds: [] },
    { user: { id: "player", isGM: false } });
  assert.deepEqual(answer, { lines: null });
  assert.equal(shop.flags["merchant-presets"].shelf, shelf, "untouched");
});

test("a setup that throws on the claiming tab reads as failed, not as maybe still running (#136)", async () => {
  const { shop, clock } = await setUp();
  await clock(at(0, 1));
  const warned = console.error;
  console.error = () => {};
  try {
    const answer = await globalThis.game.modules.get("merchant-presets").api.requestSetUp(shop, "Compendium.merchant-presets.merchants.Actor.missing", []);
    assert.deepEqual(answer, { status: "failed", lines: null });
  } finally { console.error = warned; }
});

test("loading a world with scheduled restocking off doesn't log it as active (#136, from #107's live run)", async () => {
  const world = createWorld();
  world.settings.autoRestock = false;
  await loadRuntime(world);
  assert.ok(!world.logs.some(line => line.includes("restocking active")), world.logs.join("\n"));
});

test("a settled 1.x shop's first Restock now, before any tick adopts it, still marks what comes back New (#158 review)", async () => {
  const { shop } = await setUp();
  byName(shop, "Bell")[0].system.quantity = 0;                    // sold out while it was an Item Piles shop
  await globalThis.game.modules.get("merchant-presets").api.restock(shop);
  assert.ok(Number.isFinite(byName(shop, "Bell")[0].flags["merchant-presets"].newAt), "back in stock: New");
  assert.ok(Number.isFinite(shop.flags["merchant-presets"].restockedAt), "and fresh stock today");
});

test("a restock that throws on the claiming tab reads as failed, not as maybe still running (#140 review, round 10)", async () => {
  const { shop, clock } = await setUp();
  await clock(at(0, 1));
  shop.createEmbeddedDocuments = async () => { throw new Error("stub: create refused"); };
  const warned = console.error;
  console.error = () => {};
  try {
    const answer = await globalThis.game.modules.get("merchant-presets").api.requestRestock(shop);
    assert.deepEqual(answer, { status: "failed", restocked: null });
  } finally { console.error = warned; }
});

test("a player can't restock a shop through the query (#140 review, round 8)", async () => {
  const { shop, clock } = await setUp();
  await clock(at(0, 1));
  const bell = byName(shop, "Bell")[0];
  const answer = await globalThis.CONFIG.queries["merchant-presets.restock"]({ shopUuid: shop.uuid }, { user: { id: "player", isGM: false } });
  assert.deepEqual(answer, { restocked: null });
  assert.equal(byName(shop, "Bell")[0]._id, bell._id);
});

test("where shops don't follow the world clock, the clock never restocks a shop: only Restock now does (#149)", async () => {
  const { world, shop, clock } = await setUp();
  world.settings.followClock = "never";
  const bell = byName(shop, "Bell")[0]._id;
  await clock(at(0, 1));
  await clock(at(3, 8));
  assert.equal(shop.flags["merchant-presets"].schedule ?? null, null, "never scheduled");
  assert.equal(byName(shop, "Bell")[0]._id, bell);
  await globalThis.game.modules.get("merchant-presets").api.restock(shop);
  assert.notEqual(byName(shop, "Bell")[0]._id, bell, "Restock now still works");
});

test("switching back to following the world clock doesn't replay the restocks due while shops didn't (#161 review)", async () => {
  const { world, shop, clock } = await setUp();
  await clock(at(0, 1));                                  // adopted and scheduled: due day 3
  world.settings.followClock = "never";
  await clock(at(5, 12));                                 // the clock moves on while shops don't follow it
  world.settings.followClock = "always";
  const bell = byName(shop, "Bell")[0]._id;
  await clock(at(5, 13));
  assert.equal(byName(shop, "Bell")[0]._id, bell, "day 3's restock isn't run late");
});

test("turning restocking off mid-session stops it at the next tick (#135 review)", async () => {
  const { world, shop, clock } = await setUp();
  world.settings.autoRestock = false;   // what migrateShop does when a 1.x merchant arrives
  await clock(at(0, 1));
  assert.equal(shop.flags["merchant-presets"].schedule ?? null, null);
});

test("a shop whose stock table is missing isn't scheduled until it's found, so its shelf is adopted first (#135 review)", async () => {
  const { world, shop, clock } = await setUp();
  const restore = hideTable(world, shop);
  await clock(at(0, 1));
  assert.equal(shop.flags["merchant-presets"].schedule ?? null, null);
  restore();
  await clock(at(0, 2));
  assert.ok(byName(shop, "Bell").every(drawn));
  assert.ok(shop.flags["merchant-presets"].schedule);
});

test("a due shop whose table has gone isn't reported as restocked (#135 review)", async () => {
  const { world, shop, clock } = await setUp();
  await clock(at(0, 1));
  hideTable(world, shop);
  const told = [];
  globalThis.ui.notifications.info = message => told.push(message);
  const warn = console.warn;
  console.warn = () => {};
  try { await clock(at(3, 8)); } finally { console.warn = warn; }
  assert.deepEqual(told, []);
});

/** The shop's stock table, wherever it lives (the compendium's, or a world copy). */
const tableOf = (world, shop) => {
  const uuid = shop.flags["merchant-presets"].shop.restock.table;
  return world.compendium.get(uuid) ?? world.tables.find(t => t.uuid === uuid);
};

test("a restock that couldn't run keeps the shop due, and it restocks at the next opening (#135 review, round 3)", async () => {
  const { world, shop, clock } = await setUp();
  await clock(at(0, 1));
  const restore = hideTable(world, shop);
  const bell = byName(shop, "Bell")[0]._id;
  const warn = console.warn;
  console.warn = () => {};
  try { await clock(at(3, 8)); } finally { console.warn = warn; }
  assert.deepEqual(shop.flags["merchant-presets"].schedule, { lastRestock: at(0, 1), dueAt: at(3), every: 3 }, "still due");
  restore();
  await clock(at(4, 8));
  assert.notEqual(byName(shop, "Bell")[0]._id, bell, "restocked a day late rather than a cycle late");
  assert.deepEqual(shop.flags["merchant-presets"].schedule, { lastRestock: at(4, 7), dueAt: at(7), every: 3 });
});

test("a hidden line that sells out and leaves the shelf comes back hidden (#135 review, round 4)", async () => {
  const { shop, clock } = await setUp();
  await clock(at(0, 1));
  const bell = byName(shop, "Bell")[0];
  bell.flags["merchant-presets"].stock.hidden = true;
  await clock(at(3, 8));                                     // restocked: the shop notes each line's settings
  await shop.deleteEmbeddedDocuments("Item", byName(shop, "Bell").map(b => b._id));   // sold out, keep: false
  await clock(at(6, 8));
  const [back] = byName(shop, "Bell");
  assert.equal(back.flags["merchant-presets"].stock.hidden, true);
});

test("a second manual restock doesn't adopt a same-named good the GM added by hand since (#135 review, round 5)", async () => {
  const { shop } = await setUp();
  const api = globalThis.game.modules.get("merchant-presets").api;
  await api.restock(shop);                          // never scheduled (a 1.x world with the switch off)
  await shop.createEmbeddedDocuments("Item", [{ _id: "myOwnRope00001", name: "Rope", type: "consumable", system: { quantity: 2 }, flags: {} }]);
  await api.restock(shop);
  assert.ok(shop.items.some(i => i._id === "myOwnRope00001"), "the GM's own Rope stays");
});

test("a restock that fails part-way has already noted each line's settings (#135 review, round 5)", async () => {
  const { shop, clock } = await setUp();
  await clock(at(0, 1));
  byName(shop, "Bell")[0].flags["merchant-presets"].stock.hidden = true;
  shop.createEmbeddedDocuments = async () => { throw new Error("stub: a create failed validation"); };
  const error = console.error;
  console.error = () => {};
  try { await clock(at(3, 8)); } finally { console.error = error; }
  assert.equal(shop.flags["merchant-presets"].lines?.find(l => l.name === "Bell")?.stock?.hidden, true);
});

test("a duplicated shop still knows its own shelf: one line each, not a second shelf (#135 review, round 6)", async () => {
  const { world, shop, clock } = await setUp();
  await clock(at(0, 1));                              // adopted and scheduled
  const copy = world.merchant("General_Store_Town_");
  copy._id = copy.id = "copyOfTheStore0";
  copy.uuid = "Actor.copyOfTheStore0";
  copy.flags = structuredClone(shop.flags);
  copy.items.splice(0, copy.items.length);
  await copy.createEmbeddedDocuments("Item", shop.items.map(i => i.toObject()));
  world.actors.push(copy);
  await clock(at(3, 8));
  assert.equal(byName(copy, "Bell").length, 1);
  assert.notEqual(byName(copy, "Bell")[0]._id, byName(shop, "Bell")[0]._id);
});

test("turning the schedule on after a manual restock doesn't adopt a good added by hand since (#135 review, round 6)", async () => {
  const { world, shop, clock } = await setUp();
  world.settings.autoRestock = false;
  await globalThis.game.modules.get("merchant-presets").api.restock(shop);
  await shop.createEmbeddedDocuments("Item", [{ _id: "myOwnRope00001", name: "Rope", type: "consumable", system: { quantity: 2 }, flags: {} }]);
  world.settings.autoRestock = true;
  await clock(at(0, 1));
  await clock(at(3, 8));
  assert.ok(shop.items.some(i => i._id === "myOwnRope00001"), "the GM's own Rope stays");
});

test("a table line labelled apart from its item still adopts that item (#135 review, round 6)", async () => {
  const { world, shop, clock } = await setUp();
  tableOf(world, shop).results.find(r => r.name === "Bell").name = "A bell, brass";
  await clock(at(0, 1));
  await clock(at(3, 8));
  assert.equal(byName(shop, "Bell").length, 1);
});

test("a due opening while no tab held the claim is still restocked once one does (#135 review, round 6)", async () => {
  const { shop, clock } = await setUp();
  await clock(at(0, 1));
  const gm = globalThis.game.user;
  const claim = gm.flags["merchant-presets"].tradeTab;
  const bell = byName(shop, "Bell")[0]._id;
  gm.flags["merchant-presets"].tradeTab = "tab-mid-handoff";
  await clock(at(3, 8));
  assert.equal(byName(shop, "Bell")[0]._id, bell);
  gm.flags["merchant-presets"].tradeTab = claim;
  await clock(at(3, 9));
  assert.notEqual(byName(shop, "Bell")[0]._id, bell, "restocked on the day, not a cycle later");
});

test("setting a shop up again starts its shelf afresh: no second shelf at the next reroll (#135 review, round 7)", async () => {
  const { world, shop, clock } = await setUp();
  await clock(at(0, 1));                                    // adopted and scheduled
  const api = globalThis.game.modules.get("merchant-presets").api;
  const city = "Compendium.merchant-presets.merchants.Actor.cityGeneralStore";
  world.compendium.set(city, { uuid: city, toObject: () => source("merchants", "General_Store_City_") });
  await api.setUpShop(shop, city, []);                      // made over as the City store
  const flags = shop.flags["merchant-presets"];
  assert.equal(flags.shelf ?? null, null);
  assert.equal(flags.schedule ?? null, null);
  assert.equal(flags.lines ?? null, null);
});

test("a plain text line in the stock table doesn't stop the shop restocking (#135 review, round 8)", async () => {
  const { world, shop, clock } = await setUp();
  tableOf(world, shop).results.push({ _id: "textLine0000001", id: "textLine0000001", type: "text", name: "Nothing today" });
  await clock(at(0, 1));
  const bell = byName(shop, "Bell")[0]._id;
  await clock(at(3, 8));
  assert.notEqual(byName(shop, "Bell")[0]._id, bell);
});

test("a shop given a shorter interval restocks on the new one, not the old due date (#135 review, round 8)", async () => {
  const { shop, clock } = await setUp();
  await clock(at(0, 1));                                  // every 3 days: due day 3
  shop.flags["merchant-presets"].shop.restock.every = 1;  // the GM makes it daily
  const bell = byName(shop, "Bell")[0]._id;
  await clock(at(1, 8));
  assert.notEqual(byName(shop, "Bell")[0]._id, bell, "restocked on day 1");
  assert.equal(shop.flags["merchant-presets"].schedule.dueAt, at(2));
});

test("restocking a scheduled shop by hand moves its next due date on (#135 review, round 9)", async () => {
  const { shop, clock } = await setUp();
  await clock(at(0, 1));                                   // due day 3
  globalThis.game.time.worldTime = at(2, 12);
  await globalThis.game.modules.get("merchant-presets").api.restock(shop);
  assert.equal(shop.flags["merchant-presets"].schedule.dueAt, at(5));
  const bell = byName(shop, "Bell")[0]._id;
  await clock(at(3, 8));
  assert.equal(byName(shop, "Bell")[0]._id, bell, "no second reroll the next morning");
});

test("a shelf isn't adopted while one of its table's items can't be found (#135 review, round 9)", async () => {
  const { world, shop, clock } = await setUp();
  const bellUuid = tableOf(world, shop).results.find(r => r.name === "Bell").documentUuid;
  const bellDoc = world.compendium.get(bellUuid);
  world.compendium.delete(bellUuid);
  const warn = console.warn;
  console.warn = () => {};
  try { await clock(at(0, 1)); } finally { console.warn = warn; }
  assert.equal(shop.flags["merchant-presets"].shelf ?? null, null);
  world.compendium.set(bellUuid, bellDoc);
  await clock(at(0, 2));
  assert.ok(byName(shop, "Bell").every(drawn));
});

test("a table line pointing at something other than an item is skipped, not an emptied shelf (#135 review, round 10)", async () => {
  const { world, shop, clock } = await setUp();
  world.compendium.set("Compendium.world.tables.RollTable.nestedTable0001", { name: "Trinkets", documentName: "RollTable",
    toObject: () => ({ name: "Trinkets", results: [] }) });
  tableOf(world, shop).results.push({ _id: "nestedLine00001", id: "nestedLine00001", type: "document", name: "Trinkets",
    documentUuid: "Compendium.world.tables.RollTable.nestedTable0001" });
  await clock(at(0, 1));
  const bell = byName(shop, "Bell")[0]._id;
  await clock(at(3, 8));
  assert.notEqual(byName(shop, "Bell")[0]?._id, bell, "restocked");
  assert.equal(byName(shop, "Trinkets").length, 0);
});

test("a line whose item records its own compendium source keeps it (#135 review, round 10)", async () => {
  const { world, shop, clock } = await setUp();
  const line = tableOf(world, shop).results.find(r => r.name === "Bell");
  const doc = world.compendium.get(line.documentUuid);
  world.compendium.set(line.documentUuid, { ...doc, toObject: () => ({ ...doc.toObject(), _stats: { compendiumSource: "Compendium.dnd5e.equipment24.Item.srdBell0000000" } }) });
  await clock(at(0, 1));
  await clock(at(3, 8));
  assert.equal(byName(shop, "Bell")[0]._stats.compendiumSource, "Compendium.dnd5e.equipment24.Item.srdBell0000000");
});

test("setting a shop up waits for a trade in progress on the same queue (#135 review, round 11)", async () => {
  const { world, shop, clock } = await setUp();
  await clock(at(0, 1));
  const tess = world.character("tess", { currency: { gp: 20 } });
  let release;
  const write = tess.createEmbeddedDocuments;
  tess.createEmbeddedDocuments = async (...args) => { await new Promise(r => { release = r; }); return write.apply(tess, args); };
  const api = globalThis.game.modules.get("merchant-presets").api;
  const trade = api.trade({ tradeId: "queued000000002", kind: "buy", shopUuid: shop.uuid, buyerUuid: tess.uuid,
    lines: [{ itemId: byName(shop, "Bell")[0]._id, quantity: 1 }] });
  await tick();
  const city = "Compendium.merchant-presets.merchants.Actor.cityGeneralStore";
  world.compendium.set(city, { uuid: city, toObject: () => source("merchants", "General_Store_City_") });
  const setup = api.setUpShop(shop, city, []);
  await tick();
  assert.ok(shop.flags["merchant-presets"].shelf, "not yet made over while the trade is in flight");
  release();
  await trade;
  await setup;
  assert.equal(shop.flags["merchant-presets"].shelf ?? null, null);
});

test("a restocked copy remembers the compendium item it came from (#135 review, round 2)", async () => {
  const { world, shop, clock } = await setUp();
  await clock(at(0, 1));
  await clock(at(3, 8));
  const bellSource = tableOf(world, shop).results.find(r => r.name === "Bell").documentUuid;
  assert.equal(byName(shop, "Bell")[0]._stats?.compendiumSource, bellSource);
});

test("a table line whose document can't be found stops the restock, rather than losing the line (#135 review, round 2)", async () => {
  const { world, shop, clock } = await setUp();
  await clock(at(0, 1));
  world.compendium.delete(tableOf(world, shop).results.find(r => r.name === "Bell").documentUuid);
  const bell = byName(shop, "Bell")[0]._id;
  const warn = console.warn;
  console.warn = () => {};
  try { await clock(at(3, 8)); } finally { console.warn = warn; }
  assert.equal(byName(shop, "Bell")[0]?._id, bell, "the Bell line is still on the shelf");
});

test("a topup that found nothing sold isn't reported as a restock (#135 review, round 2)", async () => {
  const { shop, clock } = await setUp();
  shop.flags["merchant-presets"].shop.restock.mode = "topup";
  shop.system.currency.gp = shop.flags["merchant-presets"].purse;
  for (const item of shop.items) if (item.system.quantity === 0) item.system.quantity = 1;
  await clock(at(0, 1));
  const told = [];
  globalThis.ui.notifications.info = message => told.push(message);
  await clock(at(3, 8));
  assert.deepEqual(told, []);
});

test("every restock notes when it ran, scheduled or by hand, for the window's Fresh chip (#145)", async () => {
  const { world, shop, clock } = await setUp();
  await clock(at(0, 1));
  assert.equal(shop.flags["merchant-presets"].restockedAt ?? null, null, "adopting a shelf isn't a restock");
  await clock(at(3, 8));
  assert.equal(shop.flags["merchant-presets"].restockedAt, at(3, 7), "the opening it was due at");

  world.settings.autoRestock = false;
  globalThis.game.time.worldTime = at(4, 10);
  await globalThis.game.modules.get("merchant-presets").api.restock(shop);
  assert.equal(shop.flags["merchant-presets"].restockedAt, at(4, 10));
});

test("every restock notes when it ran, even one that brought nothing back, for Settings' last restock (#154 review)", async () => {
  const { world, shop, clock } = await setUp();
  await clock(at(0, 1));
  await clock(at(3, 8));
  assert.equal(shop.flags["merchant-presets"].lastRestockAt, at(3, 7));
  shop.flags["merchant-presets"].shop.restock.mode = "topup";
  for (const item of shop.items) if (item.system.quantity === 0) item.system.quantity = 1;
  world.settings.autoRestock = false;
  globalThis.game.time.worldTime = at(4, 10);
  const freshAt = shop.flags["merchant-presets"].restockedAt ?? null;
  await globalThis.game.modules.get("merchant-presets").api.restock(shop);
  assert.equal(shop.flags["merchant-presets"].lastRestockAt, at(4, 10));
  assert.equal(shop.flags["merchant-presets"].restockedAt ?? null, freshAt, "nothing came back, so nothing is New");
});

test("a restock the clock catches up on is stamped at the opening it was due, New goods too (#152 review)", async () => {
  const { shop, clock } = await setUp();
  await clock(at(0, 1));
  for (const bell of byName(shop, "Bell")) bell.system.quantity = 0;
  await clock(at(3, 20));   // one jump from before opening to after closing
  assert.equal(shop.flags["merchant-presets"].restockedAt, at(3, 7));
  assert.ok(byName(shop, "Bell").every(b => b.flags["merchant-presets"].newAt === at(3, 7)), JSON.stringify(byName(shop, "Bell").map(b => b.flags)));
});

test("a top-up that brought nothing back isn't fresh stock (#152 review)", async () => {
  const { shop, clock } = await setUp();
  shop.flags["merchant-presets"].shop.restock.mode = "topup";
  for (const item of shop.items) if (item.system.quantity === 0) item.system.quantity = 1;
  await clock(at(0, 1));
  await clock(at(3, 8));
  assert.equal(shop.flags["merchant-presets"].restockedAt ?? null, null);
});

/* ------------------------------------------------------------ the magic clock (#234) */

const MAGIC_LINES = ["Lamp", "Lantern, Hooded"];

/** The General Store with two of its lines moved to a magic table of their own, on a 10-day clock. */
async function setUpMagic({ every = 10 } = {}) {
  const ctx = await setUp();
  giveMagicClock(ctx, every);
  return ctx;
}

/** What Reset to preset does to a shop the preset now gives a magic clock: two lines move to its own table. */
function giveMagicClock({ world, shop }, every = 10) {
  const config = shop.flags["merchant-presets"].shop;
  const everyday = world.compendium.get(config.restock.table) ?? world.tables.find(t => t.uuid === config.restock.table);
  const uuid = "Compendium.merchant-presets.stock.RollTable.magicTest00001";
  world.compendium.set(uuid, { uuid, name: "General Store · Magic (Town)",
    results: everyday.results.filter(r => MAGIC_LINES.includes(r.name)) });
  everyday.results = everyday.results.filter(r => !MAGIC_LINES.includes(r.name));
  config.magic = { table: uuid, quantities: {}, default: null, onOpen: true, every, mode: "reroll" };
}

const stampOf = item => item.flags?.["merchant-presets"]?.drawn;
const ids = (shop, names) => shop.items.filter(i => names.includes(i.name)).map(i => i._id).sort();
const everydayIds = shop => shop.items.filter(i => !MAGIC_LINES.includes(i.name) && stampOf(i)).map(i => i._id).sort();

test("the first tick adopts each table's goods with its own clock's key, and schedules both clocks (#234)", async () => {
  const { shop, clock } = await setUpMagic();
  await clock(at(0, 1));
  const flags = shop.flags["merchant-presets"];
  assert.ok(byName(shop, "Bell").every(i => stampOf(i) === flags.shelf));
  assert.ok(MAGIC_LINES.flatMap(n => byName(shop, n)).every(i => stampOf(i) === `${flags.shelf}/magic`));
  assert.deepEqual(flags.schedule, { lastRestock: at(0, 1), dueAt: at(3), every: 3 });
  assert.deepEqual(flags.magicSchedule, { lastRestock: at(0, 1), dueAt: at(10), every: 10 });
});

test("an everyday restock leaves the magic shelf, and the magic clock keeps its own day (#234)", async () => {
  const { shop, clock } = await setUpMagic();
  await clock(at(0, 1));
  const magic = ids(shop, MAGIC_LINES);
  await clock(at(3, 8));
  assert.deepEqual(ids(shop, MAGIC_LINES), magic, "the magic finds are still there");
  assert.equal(shop.flags["merchant-presets"].lastRestockAt, at(3, 7));
  assert.equal(shop.flags["merchant-presets"].magicLastRestockAt ?? null, null);

  await clock(at(10, 8));
  assert.notDeepEqual(ids(shop, MAGIC_LINES), magic, "the magic shelf was redrawn");
  assert.equal(shop.flags["merchant-presets"].magicLastRestockAt, at(10, 7));
  assert.equal(shop.flags["merchant-presets"].magicSchedule.dueAt, at(20));
});

test("a magic restock on its own leaves the till alone (#234)", async () => {
  const { shop, clock } = await setUpMagic({ every: 2 });
  shop.flags["merchant-presets"].shop.restock.every = 30;   // only the magic clock falls due
  await clock(at(0, 1));
  shop.system.currency.gp = 5;
  const everyday = everydayIds(shop);
  await clock(at(2, 8));
  assert.equal(shop.system.currency.gp, 5);
  assert.deepEqual(everydayIds(shop), everyday);
  assert.equal(shop.flags["merchant-presets"].magicLastRestockAt, at(2, 7));
});

test("both clocks due in one tick restock once each, and each is scheduled again from its own day (#234)", async () => {
  const { shop, clock } = await setUpMagic({ every: 3 });
  await clock(at(0, 1));
  const magic = ids(shop, MAGIC_LINES);
  const everyday = everydayIds(shop);
  await clock(at(3, 8));
  assert.notDeepEqual(ids(shop, MAGIC_LINES), magic);
  assert.notDeepEqual(everydayIds(shop), everyday);
  assert.equal(byName(shop, "Lamp").length <= 1 && byName(shop, "Bell").length <= 1, true, "no second shelf");
  assert.equal(shop.flags["merchant-presets"].schedule.dueAt, at(6));
  assert.equal(shop.flags["merchant-presets"].magicSchedule.dueAt, at(6));
});

test("Restock now names its clock: the magic one redraws only the magic shelf and moves only its own due day (#234)", async () => {
  const { shop, clock } = await setUpMagic();
  await clock(at(0, 1));
  const everyday = everydayIds(shop);
  const magic = ids(shop, MAGIC_LINES);
  globalThis.game.time.worldTime = at(1, 12);
  const answer = await globalThis.game.modules.get("merchant-presets").api.requestRestock(shop, { clock: "magic" });
  assert.equal(answer.status, "restocked");
  assert.notDeepEqual(ids(shop, MAGIC_LINES), magic);
  assert.deepEqual(everydayIds(shop), everyday);
  assert.equal(shop.flags["merchant-presets"].magicSchedule.dueAt, at(11));
  assert.equal(shop.flags["merchant-presets"].schedule.dueAt, at(3), "the everyday clock keeps its day");
  await globalThis.game.modules.get("merchant-presets").api.requestRestock(shop);
  assert.notDeepEqual(everydayIds(shop), everyday, "the everyday clock by default");
});

test("setting a shop up again clears the magic clock's state too (#234)", async () => {
  const { world, shop, clock } = await setUpMagic();
  await clock(at(0, 1));
  shop.flags["merchant-presets"].magicLastRestockAt = at(0, 1);
  const city = "Compendium.merchant-presets.merchants.Actor.cityGeneralStore";
  world.compendium.set(city, { uuid: city, toObject: () => source("merchants", "General_Store_City_") });
  await globalThis.game.modules.get("merchant-presets").api.setUpShop(shop, city, []);
  assert.equal(shop.flags["merchant-presets"].magicSchedule ?? null, null);
  assert.equal(shop.flags["merchant-presets"].magicLastRestockAt ?? null, null);
});

test("a shop given a magic clock after its shelf was adopted moves its magic goods onto the magic shelf (#234 review)", async () => {
  const ctx = await setUp();
  const { shop, clock } = ctx;
  await clock(at(0, 1));                         // adopted with one table: the lamps carry the shelf key
  const shelf = shop.flags["merchant-presets"].shelf;
  giveMagicClock(ctx);                           // Reset to preset
  const lamps = ids(shop, MAGIC_LINES);
  await clock(at(1, 1));                         // the magic clock's first tick
  assert.ok(MAGIC_LINES.flatMap(n => byName(shop, n)).every(i => stampOf(i) === `${shelf}/magic`), "now the magic clock's");
  assert.deepEqual(ids(shop, MAGIC_LINES), lamps, "kept, not deleted");
  await clock(at(3, 8));                         // the everyday restock
  assert.deepEqual(ids(shop, MAGIC_LINES), lamps, "the everyday reroll leaves them");
  await globalThis.game.modules.get("merchant-presets").api.requestRestock(shop, { clock: "magic" });
  assert.ok(MAGIC_LINES.every(n => byName(shop, n).length <= 1), "no second copy beside the first");
});

/* ------------------------------------------------- stock from your sources (#251) */

const SOURCES = "dnd5e.packSourceConfiguration";
const ARMOURY = "hb.armoury";
const TRINKETS = "hb.trinkets";
const HB_SWORD = `Compendium.${ARMOURY}.Item.hbLongsword00001`;
const HB_ARROWS = `Compendium.${ARMOURY}.Item.hbArrows0000001`;
const SRD_ARROWS = "Compendium.dnd5e.equipment24.Item.phbamoArrows0000";
const slug = name => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** A homebrew armoury: two goods the Armourer sells, a common magic shield, and a reprint of the SRD's Arrows. */
const armouryDocs = () => [
  { _id: "hbLongsword00001", name: "Moonsteel Longsword", type: "weapon", img: "moon.webp", flags: { hb: { forged: "moon" } },
    system: { type: { value: "martialM" }, price: { value: 15, denomination: "gp" }, rarity: "", properties: [], identifier: "moonsteel-longsword", quantity: 1,
      description: { value: "<p>Cold to the touch.</p>" } } },
  { _id: "hbKiteShield0001", name: "Kite Shield", type: "equipment",
    system: { type: { value: "shield" }, price: { value: 12, denomination: "gp" }, rarity: "", properties: [], identifier: "kite-shield", quantity: 1 } },
  { _id: "hbWardShield0001", name: "Shield of Warding", type: "equipment",
    system: { type: { value: "shield" }, price: { value: 90, denomination: "gp" }, rarity: "common", properties: ["mgc"], identifier: "shield-of-warding", quantity: 1 } },
  { _id: "hbArrows0000001", name: "Arrows", type: "consumable",
    system: { type: { value: "ammo" }, price: { value: 1, denomination: "gp" }, rarity: "", properties: [], identifier: "arrows", quantity: 20 } }
];
const trinketDocs = () => [
  { _id: "hbWhistle000001", name: "Brass Whistle", type: "loot",
    system: { type: { value: "trinket" }, price: { value: 2, denomination: "sp" }, rarity: "", properties: [], identifier: "brass-whistle", quantity: 1 } }
];

/**
 * A shop fresh from the pack with the setting on: its table lines served by the compendium (each with
 * its type and identifier), the merchant it came from findable (its preset), the SRD equipment pack
 * indexed, and the homebrew packs `hb.armoury` and `hb.trinkets`.
 */
async function setUpSources(prefix = "Armourer_Blacksmiths_Village_", { on = true, sources = {}, before } = {}) {
  const world = createWorld();
  world.settings.stockFromSources = on;
  world.settings.stockFromSourcesDecided = true;   // the world's choice stands; the default's own tests are below
  world.settings[SOURCES] = sources;
  const shop = world.merchant(prefix);
  const presetUuid = `Compendium.merchant-presets.merchants.Actor.${shop._id}`;
  world.compendium.set(presetUuid, { uuid: presetUuid, ...source("merchants", prefix) });
  shop._stats = { ...shop._stats, compendiumSource: presetUuid };
  world.actors.push(shop);
  const srd = [];
  const config = shop.flags["merchant-presets"].shop;
  for (const uuid of [config.restock.table, config.magic?.table].filter(Boolean)) {
    for (const result of world.compendium.get(uuid).results) {
      const onShelf = shop.items.find(i => i.name === result.name);
      const name = result.name;
      const type = onShelf?.type ?? "loot";
      const system = { identifier: slug(name), quantity: 1, price: structuredClone(onShelf?.system.price ?? { value: 1, denomination: "gp" }) };
      world.compendium.set(result.documentUuid, { name, type, system, uuid: result.documentUuid,
        toObject: () => ({ name, type, img: "x.webp", system: structuredClone(system), flags: {} }) });
      if (result.documentUuid.startsWith("Compendium.dnd5e.equipment24.")) srd.push({ _id: result.documentUuid.split(".").at(-1), name, type, system });
    }
  }
  srd.push({ _id: "phbamoArrows0000", name: "Arrows", type: "consumable", system: { identifier: "arrows", quantity: 20 } });
  world.addPack("dnd5e.equipment24", { packageName: "dnd5e", packageType: "system", sourceBook: "SRD 5.2", label: "Equipment", docs: srd.filter((d, i) => srd.findIndex(e => e._id === d._id) === i) });
  // The SRD's Arrows as the Fletcher's line serves them: a bundle of 20.
  if (world.compendium.has(SRD_ARROWS)) world.compendium.get(SRD_ARROWS).system.quantity = 20;
  world.addPack(ARMOURY, { label: "Homebrew Armoury", docs: armouryDocs() });
  world.addPack(TRINKETS, { label: "Homebrew Trinkets", docs: trinketDocs() });
  // A small pool's default share rounds to a chance of one good, so these shops take the whole pool unless a test says otherwise.
  config.restock.sourcesCount = "100%";
  before?.(world, shop);
  await loadRuntime(world);   // the shop arrives, and its first roll is a restock
  const api = globalThis.game.modules.get("merchant-presets").api;
  const restock = async (clock = "restock") => { await api.requestRestock(shop, { clock }); await tick(); };
  /** Tick or untick packs in Configure Sources, as dnd5e's dialog writes the setting. */
  const configure = async changes => {
    world.settings[SOURCES] = { ...world.settings[SOURCES], ...changes };
    await world.fire("updateSetting", { key: SOURCES, value: world.settings[SOURCES] }, { value: world.settings[SOURCES] }, {}, "gm");
  };
  return { world, shop, api, restock, configure };
}

const sourced = shop => shop.flags["merchant-presets"].sourced;
const drawnNames = shop => shop.items.filter(drawn).map(i => i.name).sort();

test("with the setting off, only dnd5e's packs are indexed, for bundles as ever, and a restock reads none (#251)", async () => {
  const { world, shop, restock } = await setUpSources(undefined, { on: false });
  assert.deepEqual(world.calls.getIndex, [{ collection: "dnd5e.equipment24", fields: ["system.quantity"] }]);
  world.calls.getIndex.length = 0;
  await restock();
  assert.deepEqual(world.calls.getIndex, []);
  assert.equal(byName(shop, "Moonsteel Longsword").length, 0);
  assert.equal(sourced(shop), undefined);
});

test("the setting is a world checkbox, on by default, worded from lang/en.json (#251)", async () => {
  const { world } = await setUpSources(undefined, { on: false });
  const setting = world.registered.stockFromSources;
  assert.deepEqual({ scope: setting.scope, config: setting.config, type: setting.type, default: setting.default },
    { scope: "world", config: true, type: Boolean, default: true });
  assert.equal(setting.name, "MERCHANT_PRESETS.Sources.Setting.Name");
  assert.equal(setting.hint, "MERCHANT_PRESETS.Sources.Setting.Hint");
});

test("a preset shop's restock draws its sourced goods whole and stamped; unticking their pack takes exactly those away (#251)", async () => {
  const { world, shop, restock, configure } = await setUpSources();
  await restock();
  const shelf = shop.flags["merchant-presets"].shelf;
  const [sword] = byName(shop, "Moonsteel Longsword");
  assert.ok(sword, "the homebrew longsword is on the shelf");
  assert.equal(sword.flags["merchant-presets"].drawn, shelf);
  assert.equal(sword._stats.compendiumSource, HB_SWORD);
  assert.equal(sword.img, "moon.webp");
  assert.deepEqual(sword.flags.hb, { forged: "moon" }, "copied whole, the source module's own flags too");
  assert.equal(sword.system.description.value, "<p>Cold to the touch.</p>");
  assert.equal(byName(shop, "Kite Shield").length, 1);
  assert.equal(byName(shop, "Shield of Warding").length, 0, "a magic item isn't an everyday good, and this shop has no magic clock");
  assert.equal(byName(shop, "Brass Whistle").length, 0, "a trinket goes to the General Store");
  const record = sourced(shop).restock;
  assert.deepEqual({ ...record, goods: [...record.goods].sort((a, b) => a.name.localeCompare(b.name)) },
    { count: 2, pool: 2, books: ["Homebrew Armoury"], dropped: [],
      goods: [{ name: "Kite Shield", book: "Homebrew Armoury" }, { name: "Moonsteel Longsword", book: "Homebrew Armoury" }] },
    "the goods drawn, each with its book's name, and how many the books had for this shop");

  await shop.createEmbeddedDocuments("Item", [{ _id: "handAdded000002", name: "Moonsteel Longsword", type: "weapon", system: { quantity: 1 }, flags: {} }]);
  const tess = world.character("tess", { items: [{ _id: "boughtSword0001", name: "Moonsteel Longsword", type: "weapon", system: { quantity: 1 },
    flags: { "merchant-presets": { drawn: shelf } } }] });
  const srdLines = drawnNames(shop).filter(n => !["Moonsteel Longsword", "Kite Shield"].includes(n));

  await configure({ [ARMOURY]: false });
  await restock();
  assert.deepEqual(byName(shop, "Moonsteel Longsword").map(i => i._id), ["handAdded000002"], "the hand-added copy stays");
  assert.equal(byName(shop, "Kite Shield").length, 0);
  assert.equal(tess.items.length, 1, "the bought copy stays");
  assert.deepEqual(drawnNames(shop), srdLines, "the curated lines are untouched");
  assert.deepEqual(sourced(shop).restock, { count: 0, pool: 0, books: [], goods: [], dropped: [] });
});

test("a GM's own table gets no sourced goods (#251)", async () => {
  {
    const { shop, restock } = await setUpSources(undefined, { before(world, shop) {
      const config = shop.flags["merchant-presets"].shop.restock;
      world.tables.push({ ...world.compendium.get(config.table), uuid: "RollTable.gmsOwnForge0001" });
      config.table = "RollTable.gmsOwnForge0001";
    } });
    globalThis.game.time.worldTime = 500;
    await restock();
    assert.equal(shop.flags["merchant-presets"].lastRestockAt, 500, "restocked");
    assert.equal(byName(shop, "Moonsteel Longsword").length, 0);
    assert.equal(sourced(shop), undefined);
  }
});

test("a preset table with an edited quantity or New lines still stocks from the sources: the table is what counts (#251 review)", async () => {
  const { shop, restock } = await setUpSources(undefined, { before(_world, shop) {
    const config = shop.flags["merchant-presets"].shop.restock;
    config.quantities = { ...config.quantities, [Object.keys(config.quantities)[0]]: "9" };
    config.default = "2";
  } });
  await restock();
  assert.equal(byName(shop, "Moonsteel Longsword").length, 1);
  assert.equal(sourced(shop).restock.count, 2);
  assert.deepEqual(sourced(shop).restock.books, ["Homebrew Armoury"]);
});

test("unticking the SRD sells a ticked book's reprint in place of a line, and drops the lines nobody reprints (#251)", async () => {
  const { shop, api, restock, configure } = await setUpSources("Fletcher_Woodworker_Village_");
  await restock();
  assert.equal(byName(shop, "Arrows")[0]._stats.compendiumSource, HB_ARROWS, "ticked too, the book's copy already wins");
  await configure({ "dnd5e.equipment24": false });
  await restock();
  const arrows = byName(shop, "Arrows");
  assert.equal(arrows.length, 1, "the SRD copy is swapped, not kept beside the reprint");
  assert.equal(arrows[0]._stats.compendiumSource, HB_ARROWS);
  assert.ok(drawn(arrows[0]));
  assert.equal(api.bundleOf(arrows[0]), 20, "the reprint keeps its bundle of 20");
  assert.deepEqual(drawnNames(shop), ["Arrows"], "every other line is SRD-only, and drops");
  const dropped = sourced(shop).restock.dropped;
  assert.equal(dropped.length, 16);
  assert.ok(!dropped.some(d => d.id === "ow3T8BuYwdTVUwFA"), "the Arrows line isn't dropped");
  assert.ok(dropped.every(d => d.book === "SRD 5.2"), "each names the unticked book as Configure Sources tags it");
});

test("a ticked book's copy wins over a ticked SRD's line, and the shelf item still matches its line (#251)", async () => {
  const { shop, api, restock } = await setUpSources("Fletcher_Woodworker_Village_");
  await restock();
  const arrows = byName(shop, "Arrows");
  assert.equal(arrows.length, 1, "one copy, not the SRD's beside the book's");
  assert.equal(arrows[0]._stats.compendiumSource, HB_ARROWS);
  assert.equal(api.bundleOf(arrows[0]), 20);
  assert.ok(!sourced(shop).restock.goods.some(g => g.name === "Arrows"), "a swapped line is the shop's own, not a sourced good");
  await restock();
  assert.equal(byName(shop, "Arrows").length, 1, "a second restock rerolls it in place");
});

test("with the setting off, the line keeps the SRD's copy though a ticked book has a reprint (#251)", async () => {
  const { shop, restock } = await setUpSources("Fletcher_Woodworker_Village_", { on: false });
  await restock();
  assert.equal(byName(shop, "Arrows")[0]._stats.compendiumSource, SRD_ARROWS);
});

test("unticking Merchant Goods drops the meals, lodging and services (#251)", async () => {
  const { shop, restock, configure } = await setUpSources("Inn_Tavern_Village_");
  await restock();
  assert.ok(byName(shop, "Meal, Modest").length);
  await configure({ "merchant-presets.goods": false });
  await restock();
  const shelf = shop.flags["merchant-presets"].shelf;
  assert.deepEqual(shop.items.filter(i => i.flags?.["merchant-presets"]?.drawn === shelf).map(i => i.name), ["Water (Pint)"],
    "the everyday shelf keeps only its SRD line");
});

test("unticking Merchant Goods drops our magic breastplates though a ticked pack has a breastplate: ours are never reprinted (#251 review)", async () => {
  const HB_BREASTPLATE = `Compendium.${ARMOURY}.Item.hbBreastplate001`;
  const { world, shop, restock, configure } = await setUpSources("Armourer_Blacksmiths_Town_", { before(world, shop) {
    // As the goods pack ships them: our magic breastplates carry the SRD's `breastplate` identifier.
    const magic = world.compendium.get(shop.flags["merchant-presets"].shop.magic.table);
    for (const result of magic.results.filter(r => r.documentUuid.startsWith("Compendium.merchant-presets.goods.") && /Breastplate/.test(r.name))) {
      const doc = world.compendium.get(result.documentUuid);
      doc.type = "equipment";
      doc.system.identifier = "breastplate";
    }
    globalThis.game.packs.get(ARMOURY).getIndex = async ({ fields } = {}) => {
      world.calls.getIndex.push({ collection: ARMOURY, fields });
      return [...armouryDocs(), { _id: "hbBreastplate001", name: "Homebrew Breastplate", type: "equipment",
        system: { type: { value: "medium" }, price: { value: 400, denomination: "gp" }, rarity: "", properties: [], identifier: "breastplate", quantity: 1 } }]
        .map(d => ({ ...d, uuid: `Compendium.${ARMOURY}.Item.${d._id}` }));
    };
    world.compendium.set(HB_BREASTPLATE, { name: "Homebrew Breastplate", type: "equipment", uuid: HB_BREASTPLATE, system: { identifier: "breastplate" },
      toObject: () => ({ name: "Homebrew Breastplate", type: "equipment", img: "x.webp", system: { identifier: "breastplate", quantity: 1 }, flags: {} }) });
  } });
  const magic = world.compendium.get(shop.flags["merchant-presets"].shop.magic.table);
  const ours = magic.results.filter(r => /Breastplate/.test(r.name) && r.documentUuid.startsWith("Compendium.merchant-presets.goods."));
  assert.equal(ours.length, 2, "Adamantine and Mithral Breastplate");
  await configure({ "merchant-presets.goods": false });
  await restock("magic");
  const magicShelf = `${shop.flags["merchant-presets"].shelf}/magic`;
  const onMagic = shop.items.filter(i => i.flags?.["merchant-presets"]?.drawn === magicShelf);
  assert.ok(!onMagic.some(i => i._stats?.compendiumSource === HB_BREASTPLATE), "nothing reprinted onto the magic shelf");
  assert.ok(!onMagic.some(i => /Breastplate/.test(i.name)), "our breastplates are gone");
  for (const r of ours) assert.ok(sourced(shop).magic.dropped.some(d => d.id === (r.id ?? r._id) && d.book === "Merchant Goods"), `${r.name} is dropped, its book Merchant Goods`);
});

test("a source pack that keeps properties as an object of flags still stocks the shop (#251 review)", async () => {
  const { shop, restock } = await setUpSources(undefined, { before() {
    const pack = globalThis.game.packs.get(ARMOURY);
    const read = pack.getIndex;
    pack.getIndex = async options => (await read(options)).map(e => ({ ...e,
      system: { ...e.system, properties: Object.fromEntries((e.system.properties ?? []).map(p => [p, true])) } }));
  } });
  await restock();
  assert.equal(byName(shop, "Moonsteel Longsword").length, 1);
  assert.equal(byName(shop, "Kite Shield").length, 1);
  assert.equal(byName(shop, "Shield of Warding").length, 0, "still magic, read from {mgc: true}");
});

test("a shop whose every line is dropped empties, and the GM is warned once a session with its name (#251)", async () => {
  const { shop, restock, configure } = await setUpSources("General_Store_Village_", { sources: { [TRINKETS]: false } });
  await restock();
  const warned = [];
  globalThis.ui.notifications.warn = message => warned.push(message);
  globalThis.game.i18n.localize = (key, data) => (data ? `${key} ${JSON.stringify(data)}` : key);
  await configure({ "dnd5e.equipment24": false });
  await restock();
  assert.deepEqual(drawnNames(shop), []);
  assert.ok(byName(shop, "Club").length, "the shopkeeper's gear stays");
  await restock();
  assert.deepEqual(warned, [`MERCHANT_PRESETS.Sources.EmptyShop ${JSON.stringify({ shop: shop.name })}`]);
});

test("after Configure Sources changes, a shop that empties again is warned again (#251 review)", async () => {
  const { shop, restock, configure } = await setUpSources("General_Store_Village_", { sources: { [TRINKETS]: false } });
  const warned = [];
  globalThis.ui.notifications.warn = message => warned.push(message);
  await configure({ "dnd5e.equipment24": false });
  await restock();
  await configure({ "dnd5e.equipment24": true });
  await restock();
  await configure({ "dnd5e.equipment24": false });
  await restock();
  assert.equal(warned.length, 2, "once for each time the boxes emptied it");
  assert.ok(drawnNames(shop).length === 0);
});

test("the sources' indexes are read once a session, and again after Configure Sources changes (#251)", async () => {
  const { world, restock, configure } = await setUpSources();
  const first = world.calls.getIndex.length;   // the shop's arrival restocked it
  assert.ok(world.calls.getIndex.some(c => c.collection === ARMOURY && c.fields.includes("system.rarity")));
  await restock();
  assert.equal(world.calls.getIndex.length, first, "the second restock reads no index");
  await configure({ [TRINKETS]: false });
  await restock();
  assert.ok(world.calls.getIndex.length > first, "read again after the change");
});

test("a reprinted bundle keeps its size while the setting is on, and only its ticked packs' goods become bundles (#251)", async () => {
  const { world, api, configure } = await setUpSources(undefined, { on: false });
  const arrows = { _stats: { compendiumSource: HB_ARROWS } };
  assert.equal(api.bundleOf(arrows), undefined, "off: a homebrew pack's goods are left as they are");
  world.settings.stockFromSources = true;
  await world.fire("updateSetting", { key: "merchant-presets.stockFromSources", value: true }, { value: true }, {}, "gm");
  await tick();
  assert.equal(api.bundleOf(arrows), 20);
  await configure({ [ARMOURY]: false });
  await tick();
  assert.equal(api.bundleOf(arrows), undefined, "unticked: not a source");
});

test("a ticked pack whose index can't be read leaves the other bundles working (#251 review)", async () => {
  const { world, api } = await setUpSources(undefined, { on: false, before(world) {
    world.addPack("hb.broken", { label: "Broken" }).getIndex = async () => { throw new Error("stub: broken pack"); };
  } });
  const arrows = { _stats: { compendiumSource: HB_ARROWS } };
  const warn = console.warn;
  console.warn = () => {};
  try {
    world.settings.stockFromSources = true;
    await world.fire("updateSetting", { key: "merchant-presets.stockFromSources", value: true }, { value: true }, {}, "gm");
    await tick();
  } finally { console.warn = warn; }
  assert.equal(api.bundleOf(arrows), 20, "the broken pack is left out, not every bundle");
});

test("a top-up shop takes nothing from the sources and doesn't follow the boxes (#251)", async () => {
  const { shop, restock, configure } = await setUpSources(undefined, { before(_world, shop) {
    shop.flags["merchant-presets"].shop.restock.mode = "topup";
  } });
  await configure({ "dnd5e.equipment24": false });
  byName(shop, "Longsword")[0].system.quantity = 0;   // sold out: a top-up refills it from its line
  globalThis.game.time.worldTime = 500;
  await restock();
  assert.equal(shop.flags["merchant-presets"].lastRestockAt, 500, "restocked");
  assert.equal(byName(shop, "Moonsteel Longsword").length, 0);
  const [sword] = byName(shop, "Longsword");
  assert.ok(sword.system.quantity > 0, "refilled from its SRD line, not dropped");
  assert.equal(sword._stats.compendiumSource, "Compendium.dnd5e.equipment24.Item.phbwepLongsword0");
  assert.equal(sourced(shop), undefined);
});

test("one source whose index can't be read is left out; the others still stock the shop (#251)", async () => {
  const { shop, restock } = await setUpSources(undefined, { before(world) {
    globalThis.game.packs.get(TRINKETS).getIndex = async () => { throw new Error("stub: broken pack"); };
    world.addPack("hb.broken", { label: "Broken" }).getIndex = async () => { throw new Error("stub: broken pack"); };
  } });
  const warn = console.warn;
  console.warn = () => {};
  try { await restock(); } finally { console.warn = warn; }
  assert.equal(byName(shop, "Moonsteel Longsword").length, 1);
});

test("the sourced count holds only goods that reach the shelf: a curated line of the same name wins it (#251)", async () => {
  const { shop, restock } = await setUpSources(undefined, { before(world) {
    const doc = world.compendium.get(`Compendium.${ARMOURY}.Item.hbKiteShield0001`);
    doc.name = "Shield";   // the Armourer's own SRD line is called Shield
  } });
  await restock();
  assert.equal(byName(shop, "Shield").length, 1);
  assert.equal(byName(shop, "Shield")[0]._stats.compendiumSource.startsWith("Compendium.dnd5e."), true, "the curated line keeps the shelf");
  assert.equal(sourced(shop).restock.count, 1);
  assert.deepEqual(sourced(shop).restock.books, ["Homebrew Armoury"]);
});

/** The setting's own `onChange`, as Foundry calls it on a client: (value, options, userId of the writer). */
const toggled = (world, value, userId = "gm") => { world.registered.stockFromSources.onChange(value, {}, userId); return tick(); };
/** How many times each shop's clocks were restocked: a restock redraws `drawn` goods, so count the queries instead. */
const spyRestocks = () => {
  const seen = [];
  const query = globalThis.game.user.query;
  globalThis.game.user.query = (name, data) => { seen.push(`${data.shopUuid}:${data.clock}`); return query.call(globalThis.game.user, name, data); };
  return seen;
};

test("turning the setting on asks the GM once, and Yes restocks every clock of every shop in turn (#251)", async () => {
  const { world, shop } = await setUpSources("Armourer_Blacksmiths_Village_", { on: false });
  const second = world.merchant("Fletcher_Woodworker_Village_");
  world.actors.push(second);
  const seen = spyRestocks();
  world.calls.confirmAnswer = true;
  await toggled(world, true);
  assert.equal(world.calls.confirms.length, 1);
  assert.equal(world.calls.confirms[0].window.title, "MERCHANT_PRESETS.Sources.Setting.Name");
  assert.match(world.calls.confirms[0].content, /MERCHANT_PRESETS\.Sources\.RestockNow/);
  const clocks = actor => (actor.flags["merchant-presets"].shop.magic ? ["restock", "magic"] : ["restock"]).map(c => `${actor.uuid}:${c}`);
  assert.deepEqual(seen, [...clocks(shop), ...clocks(second)]);
});

test("Yes restocks only the clocks that stock from the sources: not a top-up one, nor one on a GM's own table (#251 review)", async () => {
  const { world, shop } = await setUpSources("Armourer_Blacksmiths_Village_", { on: false });
  const topup = world.merchant("Fletcher_Woodworker_Village_");
  topup.flags["merchant-presets"].shop.restock.mode = "topup";
  delete topup.flags["merchant-presets"].shop.magic;
  const own = world.merchant("General_Store_Village_");
  const config = own.flags["merchant-presets"].shop.restock;
  world.tables.push({ ...world.compendium.get(config.table), name: "My Shop", uuid: "RollTable.gmsOwnShop00001" });
  config.table = "RollTable.gmsOwnShop00001";
  delete own.flags["merchant-presets"].shop.magic;
  world.actors.push(topup, own);
  const seen = spyRestocks();
  world.calls.confirmAnswer = true;
  await toggled(world, true);
  const clocks = (shop.flags["merchant-presets"].shop.magic ? ["restock", "magic"] : ["restock"]).map(c => `${shop.uuid}:${c}`);
  assert.deepEqual(seen, clocks);
});

test("No leaves every shop alone (#251)", async () => {
  const { world } = await setUpSources("Armourer_Blacksmiths_Village_", { on: false });
  const seen = spyRestocks();
  world.calls.confirmAnswer = false;
  await toggled(world, true);
  assert.equal(world.calls.confirms.length, 1);
  assert.deepEqual(seen, []);
});

test("turning it off, or a change another user made, or a player's client, opens nothing (#251)", async () => {
  const { world } = await setUpSources("Armourer_Blacksmiths_Village_", { on: true });
  const seen = spyRestocks();
  await toggled(world, false);
  await toggled(world, true, "someone-else");
  globalThis.game.user.isGM = false;
  await toggled(world, true);
  assert.deepEqual(world.calls.confirms, []);
  assert.deepEqual(seen, []);
});

/** The setting's writes in a world's first load, and whether it asked the GM anything. */
async function loadForSourcesDefault({ shops = false, stored = false, decided = false } = {}) {
  const world = createWorld();
  if (shops) world.actors.push(world.merchant("Armourer_Blacksmiths_Village_"));
  if (stored) globalThis.game.settings.storage.get = () => ({ find: () => ({ key: "merchant-presets.stockFromSources" }) });
  if (decided) world.settings.stockFromSourcesDecided = true;
  await loadRuntime(world);
  const writes = world.calls.writes.filter(w => w.type === "setting" && w.key.startsWith("stockFromSources")).map(w => `${w.key}=${w.value}`);
  return { world, writes };
}

test("a fresh world keeps stock from sources on and decides it once (#251)", async () => {
  const { world, writes } = await loadForSourcesDefault();
  assert.deepEqual(writes, ["stockFromSourcesDecided=true"]);
  assert.equal(world.registered.stockFromSourcesDecided.config, false);
  assert.deepEqual(world.calls.confirms, []);
});

test("a world whose shops already trade gets stock from sources off, without asking the GM (#251)", async () => {
  const { world, writes } = await loadForSourcesDefault({ shops: true });
  assert.deepEqual(writes, ["stockFromSources=false", "stockFromSourcesDecided=true"]);
  assert.equal(world.settings.stockFromSources, false);
  assert.deepEqual(world.calls.confirms, [], "the write is the default's own, not a turn-on");
  await toggled(world, false);
  assert.deepEqual(world.calls.confirms, []);
});

test("a stored choice of stock from sources is kept (#251)", async () => {
  const { writes } = await loadForSourcesDefault({ shops: true, stored: true });
  assert.deepEqual(writes, ["stockFromSourcesDecided=true"]);
});

test("stock from sources is decided once: a later load changes nothing (#251)", async () => {
  const { writes } = await loadForSourcesDefault({ shops: true, decided: true });
  assert.deepEqual(writes, []);
});

/** `n` goods the Armourer sells in one pack, each of `rarity` and magic. */
const relics = (rarity, n) => Array.from({ length: n }, (_, i) => ({ _id: `hb${rarity}${String(i).padStart(4, "0")}`.slice(0, 16).padEnd(16, "x"),
  name: `${rarity} blade ${i}`, type: "weapon",
  system: { type: { value: "martialM" }, price: { value: 900, denomination: "gp" }, rarity, properties: ["mgc"], identifier: `${rarity}-blade-${i}`, quantity: 1 } }));

test("a shop's own count replaces the default: a number is fixed, a percentage is of the pool, blank is 0.3 times the square root of it for a Village (#251)", async () => {
  const draw = async count => {
    const { shop, restock } = await setUpSources("Armourer_Blacksmiths_Village_", { before(world, shop) {
      world.addPack("hb.many", { label: "Many", docs: Array.from({ length: 500 }, (_, i) => ({ _id: `hbMany${String(i).padStart(10, "0")}`, name: `Plain sword ${i}`, type: "weapon",
        system: { type: { value: "simpleM" }, price: { value: 5, denomination: "gp" }, rarity: "", properties: [], identifier: `plain-sword-${i}`, quantity: 1 } })) });
      const config = shop.flags["merchant-presets"].shop.restock;
      if (count === undefined) delete config.sourcesCount;
      else config.sourcesCount = count;
    } });
    await restock();
    return sourced(shop).restock;
  };
  const record = await draw(undefined);
  const village = record.count;
  assert.ok(record.pool >= 500 && record.pool <= 502, `${record.pool}: the pool the record keeps, 500 and the odd extra good`);
  assert.ok(village >= 6 && village <= 7, `${village}: 0.3 of √500`);
  const blank = (await draw(null)).count;
  assert.ok(blank >= 6 && blank <= 7, `${blank}: null is the default too (a fraction rounds by chance, and the seed moves with the test before it)`);
  assert.equal((await draw(7)).count, 7);
  assert.equal((await draw(0)).count, 0);
  const tenth = (await draw("10%")).count;
  assert.ok(tenth >= 50 && tenth <= 51, `${tenth}: 10% of a pool of about 500`);
  assert.equal((await draw("0%")).count, 0);
});

test("a magic shelf raised to very rare or legendary draws them, each 1 restock in 20 or 50; unraised it never does (#251)", async () => {
  const found = async (raised, rarity) => {
    const { shop, restock } = await setUpSources("Armourer_Blacksmiths_Town_", { before(world, shop) {
      world.addPack("hb.relics", { label: "Relics", docs: [...relics("veryRare", 400), ...relics("legendary", 400), ...relics("artifact", 40)] });
      const magic = shop.flags["merchant-presets"].shop.magic;
      magic.sourcesCount = 1000;
      if (raised) magic.sourcesRarity = raised;
    } });
    await restock("magic");
    const goods = sourced(shop).magic.goods.map(g => g.name);
    return { total: goods.length, of: goods.filter(n => n.startsWith(rarity)).length, artifacts: goods.filter(n => n.startsWith("artifact")).length,
      legendary: goods.filter(n => n.startsWith("legendary")).length };
  };
  const plain = await found(undefined, "veryRare");
  assert.equal(plain.of + plain.legendary + plain.artifacts, 0, "the tier's own: a town sells uncommon at most");
  const veryRare = await found("veryRare", "veryRare");
  assert.ok(veryRare.of > 5 && veryRare.of < 60, `${veryRare.of} of 400 very rare`);
  assert.equal(veryRare.legendary + veryRare.artifacts, 0, "no legendary one");
  const legendary = await found("legendary", "legendary");
  assert.ok(legendary.of > 0 && legendary.of < veryRare.of + 10, `${legendary.of} of 400 legendary at 1 in 50`);
  assert.equal(legendary.artifacts, 0, "an artifact never");
});

test("a class pack is not read for goods, and a book's name is its module's title or its world pack's label (#251)", async () => {
  const { shop, restock } = await setUpSources("Armourer_Blacksmiths_Village_", { before(world, shop) {
    world.addPack("hb.classes", { label: "Classes", docs: [
      { _id: "hbClassAlchemist1", name: "Alchemist", type: "class", system: {} },
      { _id: "hbClassBlade0001x", name: "Class Blade", type: "weapon",
        system: { type: { value: "martialM" }, price: { value: 15, denomination: "gp" }, rarity: "", properties: [], identifier: "class-blade", quantity: 1 } }] });
    world.addPack("hb.world", { label: "My Forge", packageName: "stub-world", packageType: "world", docs: [
      { _id: "hbWorldAxe00001x", name: "Forge Axe", type: "weapon",
        system: { type: { value: "martialM" }, price: { value: 10, denomination: "gp" }, rarity: "", properties: [], identifier: "forge-axe", quantity: 1 } }] });
    globalThis.game.modules.set("hb", { title: "Homebrew Book" });
    shop.flags["merchant-presets"].shop.restock.sourcesCount = 50;
  } });
  await restock();
  assert.equal(byName(shop, "Class Blade").length, 0, "the class pack's goods stay off");
  const goods = sourced(shop).restock.goods;
  assert.ok(goods.some(g => g.name === "Moonsteel Longsword" && g.book === "Homebrew Book"), "a module's title");
  assert.ok(goods.some(g => g.name === "Forge Axe" && g.book === "My Forge"), "a world pack's label");
  assert.deepEqual(sourced(shop).restock.books, ["Homebrew Book", "My Forge"]);
});

test("a restock that takes nothing from the sources clears that clock's record of the last one (#251 review)", async () => {
  const { world, shop, restock } = await setUpSources();
  await restock();
  assert.ok(sourced(shop).restock.count > 0, "the first restock drew from the sources");
  shop.flags["merchant-presets"].sourced.magic = { count: 1, pool: 1, books: ["Homebrew Armoury"], goods: [], dropped: [] };
  world.settings.stockFromSources = false;
  await restock();
  assert.equal(sourced(shop).restock, undefined, "the setting off: nothing drawn, so nothing to say was");
  assert.equal(sourced(shop).magic.count, 1, "the other clock's record is its own");
});

test("when bundle indexing runs twice at once, the later call's answer stands, however slowly the earlier one reads (#251 review)", async () => {
  const { world, api } = await setUpSources(undefined, { on: false });
  const arrows = { _stats: { compendiumSource: HB_ARROWS } };
  const pack = globalThis.game.packs.get(ARMOURY);
  const read = pack.getIndex.bind(pack);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  pack.getIndex = async fields => { await held; return read(fields); };
  world.settings.stockFromSources = true;
  await world.fire("updateSetting", { key: "merchant-presets.stockFromSources", value: true }, { value: true }, {}, "gm");   // reads while on, and waits on the pack
  pack.getIndex = read;
  world.settings.stockFromSources = false;
  await world.fire("updateSetting", { key: "merchant-presets.stockFromSources", value: false }, { value: false }, {}, "gm");
  await tick();
  release();
  await tick();
  assert.equal(api.bundleOf(arrows), undefined, "the setting is off: the slow read of the on state is not what stands");
});

test("deleting a setting Configure Sources or the stock setting rests on is a change too (#251 review)", async () => {
  const { world, api } = await setUpSources(undefined, { on: false });
  const arrows = { _stats: { compendiumSource: HB_ARROWS } };
  world.settings.stockFromSources = true;
  await world.fire("updateSetting", { key: "merchant-presets.stockFromSources", value: true }, { value: true }, {}, "gm");
  await tick();
  assert.equal(api.bundleOf(arrows), 20);
  world.settings[SOURCES] = { [ARMOURY]: false };
  await world.fire("deleteSetting", { key: SOURCES }, {}, "gm");
  await tick();
  assert.equal(api.bundleOf(arrows), undefined, "the boxes are read afresh");
  world.settings.stockFromSources = false;
  await world.fire("deleteSetting", { key: "merchant-presets.stockFromSources" }, {}, "gm");
  await tick();
  assert.equal(api.bundleOf({ _stats: { compendiumSource: SRD_ARROWS } }), 20, "the SRD's own are bundles still");
});
