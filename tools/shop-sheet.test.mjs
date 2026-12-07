/**
 * The shop window's own behaviour (#103), driven through its registered actions under plain Node.
 * The base class stands in for V14's ActorSheetV2 only where the window relies on it: the
 * `isEditable` gate `DocumentSheetV2#_onRender` applies (document-sheet.mjs: a user below
 * `editPermission` gets every form control disabled), `tabGroups` and `render`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SHOP_DEFAULTS } from "../scripts/schema.mjs";

const OWNERSHIP = { NONE: 0, LIMITED: 1, OBSERVER: 2, OWNER: 3 };

class ActorSheetV2 {
  static DEFAULT_OPTIONS = { viewPermission: OWNERSHIP.LIMITED, editPermission: OWNERSHIP.OWNER };
  constructor(options = {}) {
    this.options = { ...ActorSheetV2.DEFAULT_OPTIONS, ...this.constructor.DEFAULT_OPTIONS, ...options };
    this.document = options.document;
    this.tabGroups = { primary: "buy" };
    this.renders = 0;
    this.disabled = false;
    globalThis.foundry.applications.instances.set(Symbol("app"), this);
  }
  get isEditable() { return this.document.testUserPermission(globalThis.game.user, this.options.editPermission); }
  get isVisible() { return this.document.testUserPermission(globalThis.game.user, this.options.viewPermission); }
  _canDragDrop() { return this.isEditable; }
  _toggleDisabled(disabled) { this.disabled = disabled; }
  async _onFirstRender() {}
  async _onRender() { if (!this.isEditable) this._toggleDisabled(true); }
  render(options = {}) { this.renders++; this.lastRender = options; }
  async _prepareContext() { return {}; }
  // HandlebarsApplicationMixin#_preSyncPartState (handlebars-application.mjs): each `scrollable`
  // selector's offset in the outgoing part, which `_syncPartState` puts back on the new one.
  _preSyncPartState(partId, _newElement, priorElement, state) {
    state.scrollPositions = [];
    for (const selector of this.constructor.PARTS[partId].scrollable ?? []) {
      const el = priorElement.querySelector(selector);
      if (el) state.scrollPositions.push([selector, el.scrollTop, el.scrollLeft]);
    }
  }
}

const CURRENCIES = {
  pp: { conversion: 0.1, abbreviation: "pp" }, gp: { conversion: 1, abbreviation: "gp" },
  ep: { conversion: 2, abbreviation: "ep" }, sp: { conversion: 10, abbreviation: "sp" },
  cp: { conversion: 100, abbreviation: "cp" }
};

globalThis.Actor = class {};
globalThis.CONFIG = { DND5E: { currencies: CURRENCIES, spellSchools: { abj: { label: "Abjuration" } } }, Item: { typeLabels: {} }, Actor: {} };
/** How the stubbed confirmation dialog answers. */
const dialog = { answer: true, asked: 0 };

/** The world clock's hour; noon unless a test moves it. */
const clock = { hour: 12 };
/** Hook handlers the window registers, by event name. */
const hooks = {};
globalThis.Hooks = { on: (name, fn) => { (hooks[name] ??= []).push(fn); } };
const fire = (name, ...args) => (hooks[name] ?? []).forEach(fn => fn(...args));
/** Template helpers the window registers, by name. */
const helpers = {};
globalThis.Handlebars = {
  registerHelper: (name, fn) => { helpers[name] = fn; },
  SafeString: class { constructor(text) { this.text = text; } toString() { return this.text; } }
};

globalThis.foundry = {
  applications: {
    sheets: { ActorSheetV2 },
    api: {
      HandlebarsApplicationMixin: Base => Base,
      // Answers every confirmation with `dialog.answer`, and counts the asks.
      DialogV2: { confirm: async () => { dialog.asked++; return dialog.answer; } }
    },
    apps: { DocumentSheetConfig: { registerSheet() {} } },
    instances: new Map()
  },
  utils: { randomID: () => "trade00000000001", cleanHTML: html => `clean:${html}` }
};
globalThis.ui = { notifications: { warn() {} } };
// A GM's window looks up the shop's preset and stock table (#110); nothing resolves unless a test says so.
globalThis.fromUuid = async () => null;
/** Foundry's Roll, as the Settings tab checks a typed formula (#229 review): every formula rolls, to 1. */
const FairRoll = class {
  constructor(formula) { this.formula = formula; }
  static validate() { return true; }
  evaluateSync() { return { total: 1 }; }
};
globalThis.Roll = FairRoll;
const api = {};
globalThis.game = {
  user: { isGM: false, character: null },
  // A GM is at the table unless a test says otherwise.
  users: { activeGM: { id: "gm", isGM: true } },
  modules: { get: () => ({ api }) },
  // Shop access from anywhere: these tests are about the bill, not who stands at the counter,
  // which has its own tests (#166) below.
  settings: { values: { merchantPurse: "finite", tradingHours: true, stockMode: "finite", followClock: "always", shopAccess: "anywhere" }, get(_module, key) { return this.values[key]; } },
  actors: [],
  // The world's roll tables, which the Restock card's Change offers (#190).
  tables: { contents: [] },
  i18n: { localize: key => key },
  // Noon on a 24-hour day: inside the shop's default 07:00-19:00.
  time: {
    worldTime: 0,
    calendar: {
      days: { secondsPerMinute: 60, minutesPerHour: 60, hoursPerDay: 24 },
      timeToComponents: () => ({ hour: clock.hour, minute: 0 }),
      format: time => `t${time}`
    }
  }
};

const { default: ShopSheet } = await import("../scripts/shop-sheet.mjs");
const actions = ShopSheet.DEFAULT_OPTIONS.actions;

/** An embedded collection: an array that also answers `get(id)`, like Foundry's. */
function collection(docs) {
  return Object.assign(docs, { get: id => docs.find(d => d.id === id) });
}

function item(id, { quantity = 1, price = { value: 1, denomination: "gp" }, flags = {}, type = "loot" } = {}) {
  const data = { _id: id, name: id, type, img: "", system: { quantity, price }, flags };
  // Like Document#toObject: the item's current data, so a test's later edits show through.
  return {
    id, ...data,
    toObject() {
      return structuredClone(Object.fromEntries(Object.entries(this).filter(([k, v]) => k !== "id" && typeof v !== "function")));
    }
  };
}

/** A stub actor; only a shop (`shop: true`, the default for the id "shop") carries a shop config. */
function actor(id, items, { permission = OWNERSHIP.OWNER, currency = { gp: 100 }, shop = id === "shop" } = {}) {
  return {
    id, uuid: `Actor.${id}`, name: id, type: "npc", flags: shop ? { "merchant-presets": { shop: structuredClone(SHOP_DEFAULTS) } } : {},
    system: { currency },
    items: collection(items),
    // Foundry takes a level's number or its name ("OWNER").
    testUserPermission: (_user, level) => permission >= (OWNERSHIP[level] ?? level)
  };
}

/** The Sell tab's rows, across its category sections. */
const packRows = sell => sell.sections.flatMap(s => s.rows);

/** A buyer's purse, as the bill reads it: [denomination, count] pairs. */
const coins = list => list.map(c => [c.denomination, c.count]);

/** A window on a shop selling `shopItems`, opened by a player who owns `buyer` and has `permission` on the shop. */

function openShop({ shopItems = [item("rope")], buyerItems = [], permission = OWNERSHIP.LIMITED } = {}) {
  const shop = actor("shop", shopItems, { permission });
  const buyer = actor("hero", buyerItems);
  globalThis.game.actors = [shop, buyer];
  globalThis.game.user.character = buyer;
  const sheet = new ShopSheet({ document: shop });
  return { sheet, shop, buyer };
}

/** Calls a registered action the way ApplicationV2 does: `this` is the sheet. */
const act = (sheet, name, dataset = {}) => actions[name].call(sheet, {}, { dataset });

test("a player with only Limited on the shop keeps live trade controls", async () => {
  const { sheet } = openShop({ permission: OWNERSHIP.LIMITED });
  await sheet._onRender({}, {});
  assert.equal(sheet.disabled, false);
});

test("a sale can't put more on the bill than the seller owns", () => {
  const { sheet } = openShop({ buyerItems: [item("gem", { quantity: 2 })] });
  sheet.tabGroups.primary = "sell";
  act(sheet, "addLine", { itemId: "gem" });
  act(sheet, "stepLine", { itemId: "gem", delta: "1" });
  act(sheet, "stepLine", { itemId: "gem", delta: "1" });
  assert.equal(sheet._baskets.sell.get("gem"), 2);
});

test("the request names the shop and the buyer, and the bundle price each line was shown at", async () => {
  const { sheet } = openShop({ shopItems: [item("rope", { quantity: 5, price: { value: 1, denomination: "gp" } })] });
  act(sheet, "addLine", { itemId: "rope" });
  let sent;
  api.trade = async request => { sent = request; return { status: "sealed" }; };
  await act(sheet, "seal");
  assert.deepEqual(sent, {
    tradeId: "trade00000000001", kind: "buy", shopUuid: "Actor.shop", buyerUuid: "Actor.hero",
    lines: [{ itemId: "rope", quantity: 1, expectedBundlePriceCp: 100 }]
  });
});

test("a line whose item has gone is dropped before sealing, not sent", async () => {
  const { sheet, shop } = openShop({ shopItems: [item("rope", { quantity: 5 }), item("lamp", { quantity: 5 })] });
  act(sheet, "addLine", { itemId: "rope" });
  act(sheet, "addLine", { itemId: "lamp" });
  shop.items.splice(shop.items.findIndex(i => i.id === "lamp"), 1);
  let sent;
  api.trade = async request => { sent = request; return { status: "sealed" }; };
  await act(sheet, "seal");
  assert.deepEqual(sent.lines.map(l => l.itemId), ["rope"]);
  assert.equal(sheet._baskets.buy.has("lamp"), false);
});

test("a second seal while one is in flight sends nothing", async () => {
  const { sheet } = openShop({ shopItems: [item("rope", { quantity: 5 })] });
  act(sheet, "addLine", { itemId: "rope" });
  const pending = [];
  api.trade = () => new Promise(resolve => pending.push(resolve));
  const seals = [act(sheet, "seal"), act(sheet, "seal")];
  await new Promise(setImmediate);
  const calls = pending.length;
  for (const resolve of pending) resolve({ status: "sealed" });
  await Promise.all(seals);
  assert.equal(calls, 1);
});

test("stock-changed strikes the lines whose price moved", async () => {
  const { sheet } = openShop({ shopItems: [item("rope", { quantity: 5 }), item("lamp", { quantity: 5 })] });
  act(sheet, "addLine", { itemId: "rope" });
  act(sheet, "addLine", { itemId: "lamp" });
  api.trade = async () => ({
    status: "refused", reason: "stock-changed",
    lines: [{ itemId: "rope", quantity: 1, bundlePriceCp: 100 }, { itemId: "lamp", quantity: 1, bundlePriceCp: 150 }]
  });
  await act(sheet, "seal");
  assert.equal(sheet._tradeState.buy, "stock-changed");
  assert.deepEqual([...sheet._struck.buy], ["lamp"]);
});

test("an unanswered trade keeps its tradeId until it's answered, edits included, so it can't land twice", async () => {
  const { sheet } = openShop({ shopItems: [item("rope", { quantity: 5 })] });
  act(sheet, "addLine", { itemId: "rope" });
  const ids = [];
  let n = 0;
  globalThis.foundry.utils.randomID = () => `trade${String(++n).padStart(11, "0")}`;
  api.trade = async request => { ids.push(request.tradeId); return { status: "unconfirmed" }; };
  await act(sheet, "seal");
  await act(sheet, "seal");
  act(sheet, "stepLine", { itemId: "rope", delta: "1" });
  api.trade = async request => { ids.push(request.tradeId); return { status: "refused", reason: "wont-buy" }; };
  await act(sheet, "seal");
  act(sheet, "stepLine", { itemId: "rope", delta: "-1" });
  await act(sheet, "seal");
  assert.equal(ids[0], ids[1]);
  assert.equal(ids[1], ids[2]);
  assert.notEqual(ids[2], ids[3]);
});

test("the Sell bill's purse-after is the seller's purse plus the sale, not the till's", async () => {
  const { sheet } = openShop({ buyerItems: [item("gem", { price: { value: 14, denomination: "gp" } })] });
  sheet.document.system.currency = { gp: 200 };
  sheet.tabGroups.primary = "sell";
  act(sheet, "addLine", { itemId: "gem" });
  const { sell } = await sheet._prepareContext({});
  assert.deepEqual(coins(sell.basket.afterCoins), [["gp", 107]]);
});

test("adding to a sealed bill starts a new one, so the sealed lines aren't traded again", async () => {
  const { sheet } = openShop({ shopItems: [item("rope", { quantity: 5 }), item("lamp", { quantity: 5 })] });
  act(sheet, "addLine", { itemId: "rope" });
  api.trade = async () => ({ status: "sealed" });
  await act(sheet, "seal");
  act(sheet, "addLine", { itemId: "lamp" });
  assert.deepEqual([...sheet._baskets.buy.keys()], ["lamp"]);
});

test("changing the buyer drops the last buyer's unanswered trade id", async () => {
  const { sheet } = openShop({ shopItems: [item("rope", { quantity: 5 })] });
  const other = actor("borin", []);
  globalThis.game.actors.push(other);
  act(sheet, "addLine", { itemId: "rope" });
  const ids = [];
  let n = 100;
  globalThis.foundry.utils.randomID = () => `trade${String(++n).padStart(11, "0")}`;
  api.trade = async request => { ids.push(request.tradeId); return { status: "unconfirmed" }; };
  await act(sheet, "seal");
  act(sheet, "pickBuyer", { actorUuid: other.uuid });
  await act(sheet, "seal");
  assert.notEqual(ids[0], ids[1]);
});

test("a sealed buy stays sealed on the bill after the purse it emptied is re-read", async () => {
  const { sheet, buyer } = openShop({ shopItems: [item("sword", { quantity: 5, price: { value: 15, denomination: "gp" } })] });
  buyer.system.currency = { gp: 20 };
  act(sheet, "addLine", { itemId: "sword" });
  api.trade = async () => { buyer.system.currency = { gp: 5 }; return { status: "sealed" }; };
  await act(sheet, "seal");
  const { buy } = await sheet._prepareContext({});
  assert.equal(buy.seal.state, "sealed");
  assert.deepEqual(buy.basket.lines.map(l => [l.itemId, l.quantity]), [["sword", 1]]);
});

test("a sealed sale of a whole stack keeps its bill once the item has left the seller", async () => {
  const { sheet, buyer } = openShop({ buyerItems: [item("gem", { quantity: 2 })] });
  sheet.tabGroups.primary = "sell";
  act(sheet, "addLine", { itemId: "gem" });
  act(sheet, "stepLine", { itemId: "gem", delta: "1" });
  api.trade = async () => { buyer.items.splice(0); return { status: "sealed" }; };
  await act(sheet, "seal");
  const { sell } = await sheet._prepareContext({});
  assert.equal(sell.seal.state, "sealed");
  assert.deepEqual(sell.basket.lines.map(l => [l.itemId, l.quantity]), [["gem", 2]]);
});

test("the basket can't change while a seal is waiting for its answer", async () => {
  const { sheet } = openShop({ shopItems: [item("rope", { quantity: 5 }), item("lamp", { quantity: 5 })] });
  act(sheet, "addLine", { itemId: "rope" });
  let finish;
  api.trade = () => new Promise(resolve => { finish = resolve; });
  const sealing = act(sheet, "seal");
  await new Promise(setImmediate);
  const id = sheet._tradeId.buy;
  act(sheet, "addLine", { itemId: "lamp" });
  act(sheet, "stepLine", { itemId: "rope", delta: "1" });
  assert.deepEqual([...sheet._baskets.buy], [["rope", 1]]);
  assert.equal(sheet._tradeId.buy, id);
  finish({ status: "sealed" });
  await sealing;
});

test("changing the buyer after a sealed buy doesn't bring its lines back as a new bill", async () => {
  const { sheet } = openShop({ shopItems: [item("rope", { quantity: 5 })] });
  const other = actor("borin", []);
  globalThis.game.actors.push(other);
  act(sheet, "addLine", { itemId: "rope" });
  api.trade = async () => ({ status: "sealed" });
  await act(sheet, "seal");
  act(sheet, "pickBuyer", { actorUuid: other.uuid });
  assert.equal(sheet._baskets.buy.size, 0);
});

test("with unlimited merchant coin an empty till still buys", async () => {
  globalThis.game.settings.values.merchantPurse = "unlimited";
  try {
    const { sheet } = openShop({ buyerItems: [item("gem", { price: { value: 7, denomination: "gp" } })] });
    sheet.document.system.currency = {};
    sheet.tabGroups.primary = "sell";
    act(sheet, "addLine", { itemId: "gem" });
    const { sell } = await sheet._prepareContext({});
    assert.notEqual(sell.seal.state, "till-short");
    assert.equal(sell.seal.disabled, false);
  } finally {
    globalThis.game.settings.values.merchantPurse = "finite";
  }
});

test("a buy refused till-short names what the till holds (#154 review)", async () => {
  await withLabels(async () => {
    const { sheet } = openShop({ shopItems: [item("rope", { quantity: 5 })] });
    sheet.document.system.currency = { gp: 3 };
    act(sheet, "addLine", { itemId: "rope" });
    api.trade = async () => ({ status: "refused", reason: "till-short" });
    await act(sheet, "seal");
    const { buy } = await sheet._prepareContext({});
    assert.equal(buy.slip.notice.text, "TillShortBuyNotice(3 gp)");
  });
});

test("a refusal on live data stays on the bill until that data changes", async () => {
  const { sheet } = openShop({ shopItems: [item("rope", { quantity: 5 })] });
  act(sheet, "addLine", { itemId: "rope" });
  api.trade = async () => ({ status: "refused", reason: "till-short" });
  await act(sheet, "seal");
  assert.equal((await sheet._prepareContext({})).buy.seal.state, "till-short");
  fire("updateActor", sheet.document);
  const { buy } = await sheet._prepareContext({});
  assert.equal(buy.seal.state, "idle");
  assert.equal(buy.seal.disabled, false);
});

test("with trading hours off the shop is open around the clock", async () => {
  globalThis.game.settings.values.tradingHours = false;
  clock.hour = 22;
  try {
    const { sheet } = openShop();
    const context = await sheet._prepareContext({});
    assert.equal(context.open, true);
  } finally {
    globalThis.game.settings.values.tradingHours = true;
    clock.hour = 12;
  }
});

test("where shops don't follow the world clock the window keeps no time: open at 22:00, no hours chip, fresh chip, New or bill date (#149)", async () => {
  globalThis.game.settings.values.followClock = "never";
  clock.hour = 22;
  const before = globalThis.game.time.worldTime;
  try {
    const { sheet, shop } = openShop({ shopItems: [item("rope", { quantity: 5, flags: { "merchant-presets": { newAt: 8 * 3600, drawn: true } } })] });
    shop.flags["merchant-presets"].restockedAt = 8 * 3600;
    globalThis.game.time.worldTime = 12 * 3600;
    const { open, header, buy } = await sheet._prepareContext({});
    assert.equal(open, true);
    assert.equal(header.hoursChip, false);
    assert.equal(header.fresh, false);
    assert.equal(buy.sections[0].rows[0].isNew, false);
    assert.equal(buy.basket.dateLabel, "");
  } finally {
    globalThis.game.settings.values.followClock = "always";
    globalThis.game.time.worldTime = before;
    clock.hour = 12;
  }
});

test("the window re-renders when the clock moves or its buyer's purse changes, not for other actors", () => {
  const { sheet, buyer } = openShop();
  const stranger = actor("stranger", []);
  const before = sheet.renders;
  fire("updateWorldTime", 3600);
  fire("updateActor", buyer);
  fire("updateActor", stranger);
  assert.equal(sheet.renders - before, 2);
});

test("the window re-renders when its buyer's items change, not another actor's", () => {
  const { sheet, buyer } = openShop();
  const stranger = actor("stranger", []);
  const before = sheet.renders;
  fire("createItem", { parent: buyer });
  fire("updateItem", { parent: buyer });
  fire("deleteItem", { parent: buyer });
  fire("createItem", { parent: stranger });
  assert.equal(sheet.renders - before, 3);
});

test("a shelf line with broken stock flags is left off the Buy tab instead of breaking the window", async () => {
  const broken = item("broken", { flags: { "merchant-presets": { stock: { bundle: 0 } } } });
  const { sheet } = openShop({ shopItems: [item("rope", { quantity: 5 }), broken] });
  const { buy } = await sheet._prepareContext({});
  assert.deepEqual(buy.sections.flatMap(s => s.rows.map(r => r.id)), ["rope"]);
});

test("a shop whose own config is broken still opens", async () => {
  const { sheet } = openShop();
  sheet.document.flags["merchant-presets"].shop = { version: "nope" };
  await assert.doesNotReject(sheet._prepareContext({}));
});

test("the Buy tab can say what the till holds, for a buy the till can't make change for", async () => {
  const { sheet } = openShop();
  sheet.document.system.currency = { gp: 3 };
  const { buy } = await sheet._prepareContext({});
  assert.equal(buy.tillText, "3 gp");
});

test("with no character to trade as, the seal says so instead of blaming the purse", async () => {
  const { sheet } = openShop({ shopItems: [item("rope", { quantity: 5 })] });
  globalThis.game.user.character = null;
  globalThis.game.actors = [sheet.document];
  sheet._buyerUuid = null;
  act(sheet, "addLine", { itemId: "rope" });
  const { buy } = await sheet._prepareContext({});
  assert.equal(buy.seal.state, "no-buyer");
  assert.equal(buy.seal.disabled, true);
});

test("under the world's unlimited stock mode a line without its own setting never runs out", () => {
  globalThis.game.settings.values.stockMode = "unlimited";
  try {
    const { sheet } = openShop({ shopItems: [item("rope", { quantity: 1 })] });
    act(sheet, "addLine", { itemId: "rope" });
    act(sheet, "addLine", { itemId: "rope" });
    assert.equal(sheet._baskets.buy.get("rope"), 2);
  } finally {
    globalThis.game.settings.values.stockMode = "finite";
  }
});

test("the NPC sheet button brings an open dnd5e sheet forward rather than opening a second", () => {
  const { sheet, shop } = openShop();
  shop.apps = {};
  let built = 0, rendered = 0;
  class NPCSheet {
    constructor({ document }) { built++; this.id = "npc-sheet"; document.apps[this.id] = this; }
    render() { rendered++; }
  }
  globalThis.CONFIG.Actor.sheetClasses = { npc: { "dnd5e.NPCActorSheet": { id: "dnd5e.NPCActorSheet", cls: NPCSheet } } };
  act(sheet, "npcSheet");
  act(sheet, "npcSheet");
  assert.equal(built, 1);
  assert.equal(rendered, 2);
});

test("with trading hours off the header reads always open, not the shop's hours", async () => {
  globalThis.game.settings.values.tradingHours = false;
  try {
    const { sheet } = openShop();
    const { header } = await sheet._prepareContext({});
    assert.equal(header.openLabel, "MERCHANT_PRESETS.Shop.AlwaysOpen");
  } finally {
    globalThis.game.settings.values.tradingHours = true;
  }
});

test("a category that empties falls back to all goods rather than an empty tab", async () => {
  const { sheet } = openShop({ shopItems: [item("rope", { quantity: 5 })] });
  sheet._activeCategory = "potion";
  const { buy } = await sheet._prepareContext({});
  assert.deepEqual(buy.sections.flatMap(s => s.rows.map(r => r.id)), ["rope"]);
  assert.equal(sheet._activeCategory, "all");
});

test("a buyer that drops out of reach clears the last buyer's unanswered trade", async () => {
  const { sheet, buyer } = openShop({ shopItems: [item("rope", { quantity: 5 })] });
  const other = actor("borin", []);
  globalThis.game.actors.push(other);
  act(sheet, "addLine", { itemId: "rope" });
  api.trade = async () => ({ status: "unconfirmed" });
  await act(sheet, "seal");
  assert.notEqual(sheet._tradeId.buy, null);
  globalThis.game.actors.splice(globalThis.game.actors.indexOf(buyer), 1);
  globalThis.game.user.character = null;
  await sheet._prepareContext({});
  assert.equal(sheet._buyerUuid, other.uuid);
  assert.equal(sheet._tradeId.buy, null);
});

test("a basket asking for more than is left is cut to what's left", async () => {
  const { sheet, shop } = openShop({ shopItems: [item("torch", { quantity: 6 })] });
  for (let i = 0; i < 5; i++) act(sheet, "addLine", { itemId: "torch" });
  shop.items.get("torch").system.quantity = 1;
  await sheet._prepareContext({});
  assert.equal(sheet._baskets.buy.get("torch"), 1);
});

test("the Sell tab lists goods, not the seller's spells and features", async () => {
  const { sheet } = openShop({ buyerItems: [item("gem"), item("fireball", { type: "spell" }), item("rage", { type: "feat" })] });
  const { sell } = await sheet._prepareContext({});
  assert.deepEqual(packRows(sell).map(r => r.id), ["gem"]);
});

test("a basket the shelf changed under is reset like any other edit", async () => {
  const { sheet, shop } = openShop({ shopItems: [item("torch", { quantity: 6 })] });
  for (let i = 0; i < 5; i++) act(sheet, "addLine", { itemId: "torch" });
  api.trade = async () => ({ status: "refused", reason: "out-of-stock" });
  await act(sheet, "seal");
  shop.items.get("torch").system.quantity = 2;
  const { buy } = await sheet._prepareContext({});
  assert.equal(sheet._baskets.buy.get("torch"), 2);
  assert.equal(buy.seal.state, "idle");
});

test("a sale starts at the fewest that are worth a coin", () => {
  const { sheet } = openShop({ buyerItems: [item("chalk", { quantity: 5, price: { value: 1, denomination: "cp" } })] });
  sheet.tabGroups.primary = "sell";
  return sheet._prepareContext({}).then(() => {
    act(sheet, "addLine", { itemId: "chalk" });
    assert.equal(sheet._baskets.sell.get("chalk"), 2);
    act(sheet, "stepLine", { itemId: "chalk", delta: "-1" });
    assert.equal(sheet._baskets.sell.has("chalk"), false);
  });
});

test("an empty purse reads as no coin, not as worthless", async () => {
  const { sheet, buyer } = openShop({ shopItems: [item("rope", { quantity: 5 })] });
  buyer.system.currency = { gp: 1 };
  act(sheet, "addLine", { itemId: "rope" });
  const { buyerPurse, buy } = await sheet._prepareContext({});
  assert.deepEqual(coins(buyerPurse), [["gp", 1]]);
  assert.deepEqual(coins(buy.basket.afterCoins), [["gp", 0]]);
});

test("an unanswered trade that landed and moved the shelf keeps its id through the prune", async () => {
  const { sheet, shop } = openShop({ shopItems: [item("lantern", { quantity: 1 }), item("ration", { quantity: 20 })] });
  act(sheet, "addLine", { itemId: "lantern" });
  act(sheet, "addLine", { itemId: "ration" });
  api.trade = async () => {
    shop.items.splice(shop.items.findIndex(i => i.id === "lantern"), 1);
    return { status: "unconfirmed" };
  };
  await act(sheet, "seal");
  const id = sheet._tradeId.buy;
  const { buy } = await sheet._prepareContext({});
  assert.equal(sheet._tradeId.buy, id);
  assert.equal(buy.seal.state, "no-gm");
});

test("a sealed answer to a resent trade stamps what the GM carried out, not the edited bill", async () => {
  const { sheet, shop } = openShop({ shopItems: [item("arrows", { quantity: 10 }), item("rope", { quantity: 5 })] });
  act(sheet, "addLine", { itemId: "arrows" });
  api.trade = async () => {
    shop.items.splice(shop.items.findIndex(i => i.id === "arrows"), 1);
    return { status: "unconfirmed" };
  };
  await act(sheet, "seal");
  await sheet._prepareContext({});
  act(sheet, "addLine", { itemId: "rope" });
  api.trade = async () => ({ status: "sealed", lines: [{ itemId: "arrows", quantity: 1, lineTotalCp: 100 }] });
  await act(sheet, "seal");
  const { buy } = await sheet._prepareContext({});
  assert.equal(buy.seal.state, "sealed");
  assert.deepEqual(buy.basket.lines.map(l => [l.itemId, l.name, l.quantity]), [["arrows", "arrows", 1]]);
  assert.deepEqual([...sheet._baskets.buy.keys()], ["rope"]);
});

test("a buyer lost while a seal is out leaves the bill alone until the answer", async () => {
  const { sheet, buyer } = openShop({ shopItems: [item("rope", { quantity: 5 })] });
  globalThis.game.actors.push(actor("borin", []));
  act(sheet, "addLine", { itemId: "rope" });
  let finish;
  api.trade = () => new Promise(resolve => { finish = resolve; });
  const sealing = act(sheet, "seal");
  await new Promise(setImmediate);
  globalThis.game.actors.splice(globalThis.game.actors.indexOf(buyer), 1);
  globalThis.game.user.character = null;
  await sheet._prepareContext({});
  assert.equal(sheet._tradeState.buy, "sealing");
  finish({ status: "sealed" });
  await sealing;
});

test("keep shopping leaves lines the sealed trade never carried on the bill", async () => {
  const { sheet } = openShop({ shopItems: [item("arrows", { quantity: 10 }), item("rope", { quantity: 5 })] });
  act(sheet, "addLine", { itemId: "arrows" });
  act(sheet, "addLine", { itemId: "rope" });
  api.trade = async () => ({ status: "sealed", lines: [{ itemId: "arrows", quantity: 1, lineTotalCp: 100 }] });
  await act(sheet, "seal");
  act(sheet, "keepShopping");
  assert.deepEqual([...sheet._baskets.buy], [["rope", 1]]);
});

test("a step that changes nothing leaves the stamped bill alone", async () => {
  const { sheet } = openShop({ shopItems: [item("lamp", { quantity: 1 }), item("rope", { quantity: 5 })] });
  act(sheet, "addLine", { itemId: "rope" });
  api.trade = async () => ({ status: "sealed" });
  await act(sheet, "seal");
  act(sheet, "addLine", { itemId: "lamp" });
  act(sheet, "addLine", { itemId: "lamp" });
  assert.deepEqual([...sheet._baskets.buy], [["lamp", 1]]);
  sheet._tradeState.buy = "stock-changed";
  sheet._struck.buy.add("lamp");
  act(sheet, "addLine", { itemId: "lamp" });
  assert.equal(sheet._tradeState.buy, "stock-changed");
  assert.deepEqual([...sheet._struck.buy], ["lamp"]);
});

test("a GM with no character of their own buys as a player character, not the first actor", () => {
  const monster = actor("goblin", []);
  const pc = Object.assign(actor("aria", []), { type: "character" });
  const shop = actor("shop", [item("rope")]);
  globalThis.game.actors = [monster, shop, pc];
  globalThis.game.user.character = null;
  const sheet = new ShopSheet({ document: shop });
  sheet._buyerUuid = null;
  return sheet._prepareContext({}).then(() => assert.equal(sheet._buyerUuid, pc.uuid));
});

test("a line the GM hides after it went on the bill leaves the bill too", async () => {
  const { sheet, shop } = openShop({ shopItems: [item("rope", { quantity: 5 }), item("lamp", { quantity: 5 })] });
  act(sheet, "addLine", { itemId: "rope" });
  act(sheet, "addLine", { itemId: "lamp" });
  shop.items.get("lamp").flags = { "merchant-presets": { stock: { hidden: true } } };
  const { buy } = await sheet._prepareContext({});
  assert.deepEqual([...sheet._baskets.buy.keys()], ["rope"]);
  assert.deepEqual(buy.basket.lines.map(l => l.itemId), ["rope"]);
});

test("a sale the shop has stopped taking leaves the bill", async () => {
  const { sheet } = openShop({ buyerItems: [item("gem"), item("bread", { type: "consumable" })] });
  sheet.tabGroups.primary = "sell";
  act(sheet, "addLine", { itemId: "gem" });
  act(sheet, "addLine", { itemId: "bread" });
  sheet.document.flags["merchant-presets"].shop.wontBuy.types = ["consumable"];
  await sheet._prepareContext({});
  assert.deepEqual([...sheet._baskets.sell.keys()], ["gem"]);
});

test("a sale matching a broken shelf line reads as refused, as the engine refuses it", async () => {
  const broken = item("gem", { flags: { "merchant-presets": { stock: { bundle: 0 } } } });
  const { sheet } = openShop({ shopItems: [broken], buyerItems: [item("gem")] });
  const { sell } = await sheet._prepareContext({});
  assert.deepEqual(packRows(sell).filter(r => !r.refusal).map(r => r.id), []);
  assert.deepEqual(packRows(sell).filter(r => r.refusal).map(r => r.id), ["gem"]);
});

test("selling an equipped or packed item asks first, and a no leaves it off the bill", async () => {
  const worn = item("armour");
  worn.system.equipped = true;
  const packed = item("potion");
  packed.system.container = "bag";
  const { sheet } = openShop({ buyerItems: [worn, packed, item("gem")] });
  sheet.tabGroups.primary = "sell";
  dialog.asked = 0;
  dialog.answer = false;
  await act(sheet, "addLine", { itemId: "armour" });
  await act(sheet, "addLine", { itemId: "potion" });
  await act(sheet, "addLine", { itemId: "gem" });
  assert.equal(dialog.asked, 2);
  assert.deepEqual([...sheet._baskets.sell.keys()], ["gem"]);
  dialog.answer = true;
  await act(sheet, "addLine", { itemId: "armour" });
  await act(sheet, "addLine", { itemId: "armour" });
  assert.equal(dialog.asked, 3, "asked once, not again for the next step");
  assert.equal(sheet._baskets.sell.has("armour"), true);
});

test("the header purse shows the coins the character holds, not a re-split", async () => {
  const { sheet, buyer } = openShop();
  buyer.system.currency = { pp: 0, gp: 150, ep: 0, sp: 30, cp: 0 };
  const { buyerPurse } = await sheet._prepareContext({});
  assert.deepEqual(coins(buyerPurse), [["gp", 150], ["sp", 30]]);
});

test("the basket can't change once a seal went out while the sale question was open", async () => {
  const worn = item("armour");
  worn.system.equipped = true;
  const { sheet } = openShop({ buyerItems: [worn, item("gem")] });
  sheet.tabGroups.primary = "sell";
  act(sheet, "addLine", { itemId: "gem" });
  let answer;
  const original = globalThis.foundry.applications.api.DialogV2.confirm;
  globalThis.foundry.applications.api.DialogV2.confirm = () => new Promise(resolve => { answer = resolve; });
  try {
    const asking = act(sheet, "addLine", { itemId: "armour" });
    let finish;
    api.trade = () => new Promise(resolve => { finish = resolve; });
    const sealing = act(sheet, "seal");
    await new Promise(setImmediate);
    answer(true);
    await asking;
    assert.equal(sheet._tradeState.sell, "sealing");
    assert.equal(sheet._baskets.sell.has("armour"), false);
    finish({ status: "sealed" });
    await sealing;
  } finally {
    globalThis.foundry.applications.api.DialogV2.confirm = original;
  }
});

test("a sealed answer takes off only the quantity it carried", async () => {
  const { sheet } = openShop({ shopItems: [item("arrows", { quantity: 40 })] });
  act(sheet, "addLine", { itemId: "arrows" });
  act(sheet, "addLine", { itemId: "arrows" });
  api.trade = async () => ({ status: "sealed", lines: [{ itemId: "arrows", quantity: 1, lineTotalCp: 100 }] });
  await act(sheet, "seal");
  assert.deepEqual([...sheet._baskets.buy], [["arrows", 1]]);
});

test("an assigned character the player doesn't own isn't who they trade as", async () => {
  const { sheet, buyer } = openShop();
  const observed = Object.assign(actor("ward", [], { permission: OWNERSHIP.OBSERVER }), { type: "character" });
  globalThis.game.actors.push(observed);
  globalThis.game.user.character = observed;
  sheet._buyerUuid = null;
  await sheet._prepareContext({});
  assert.equal(sheet._buyerUuid, buyer.uuid);
});

test("a container holding shopkeeper gear can't be sold, as the engine refuses it", async () => {
  const bag = item("bag", { type: "container" });
  const tongs = item("tongs", { flags: { "merchant-presets": { kind: "gear" } } });
  tongs.system.container = "bag";
  const { sheet } = openShop({ buyerItems: [bag, tongs] });
  const { sell } = await sheet._prepareContext({});
  assert.deepEqual(packRows(sell).filter(r => !r.refusal).map(r => r.id), []);
});

test("picking a buyer closes the picker before the re-render could restore it", () => {
  const { sheet } = openShop();
  const other = actor("borin", []);
  globalThis.game.actors.push(other);
  const picker = { open: true, hidePopover() { this.open = false; } };
  sheet.element = { querySelector: selector => (selector === ".buyer-picker" ? picker : null) };
  act(sheet, "pickBuyer", { actorUuid: other.uuid });
  assert.equal(picker.open, false);
});

test("the search box's focus is read from its own window's document, popped out or not", async () => {
  const { sheet } = openShop();
  const popout = { activeElement: null };
  const search = { value: "ar", selectionStart: 2, ownerDocument: popout };
  popout.activeElement = search;
  sheet.element = { querySelector: selector => (selector === ".buyer-search" ? search : null) };
  await sheet._preRender({}, {});
  assert.equal(sheet._searchFocus, 2);
});

test("the buyer search hides a group's heading once it filters out everyone under it", async () => {
  const { sheet } = openShop();
  const node = (cls, name) => ({
    classList: { contains: c => c === cls }, hidden: false,
    querySelector: selector => (selector === ".buyer-entry-name" ? { textContent: name } : null)
  });
  // The GM's picker as the template lays it out: each heading, then its entries, as siblings.
  const picker = [
    node("mp-picker-group"), node("buyer-entry", "Aria"), node("buyer-entry", "Borin"),
    node("mp-picker-group"), node("buyer-entry", "Goblin"), node("buyer-entry", "Wolf")
  ];
  picker.forEach((n, i) => { n.nextElementSibling = picker[i + 1] ?? null; });
  const listeners = {};
  const search = { value: "", addEventListener: (type, fn) => { listeners[type] = fn; }, focus() {}, setSelectionRange() {} };
  sheet.element = {
    querySelector: selector => (selector === ".buyer-search" ? search : null),
    querySelectorAll: selector => ({
      ".buyer-picker .buyer-entry": picker.filter(n => n.classList.contains("buyer-entry")),
      ".buyer-picker .mp-picker-group": picker.filter(n => n.classList.contains("mp-picker-group"))
    })[selector] ?? []
  };
  await sheet._onRender({}, {});
  search.value = "ar";
  listeners.input();
  assert.deepEqual(picker.map(n => n.hidden), [false, false, true, true, true, true]);
  search.value = "";
  listeners.input();
  assert.deepEqual(picker.map(n => n.hidden), [false, false, false, false, false, false]);
});

test("the shop description is cleaned before it's put in the page", async () => {
  const { sheet } = openShop();
  sheet.document.flags["merchant-presets"].shop.description = "<img src=x onerror=alert(1)>";
  const { header } = await sheet._prepareContext({});
  assert.equal(header.description, "clean:<img src=x onerror=alert(1)>");
});

test("on an endless line, a buy starts at the fewest worth a coin rather than dropping", async () => {
  const candle = item("candle", { quantity: 0, price: { value: 1, denomination: "cp" }, flags: { "merchant-presets": { stock: { infinite: true, category: "cheap" } } } });
  const { sheet } = openShop({ shopItems: [candle] });
  sheet.document.flags["merchant-presets"].shop.terms.categories = [{ category: "cheap", sellsAt: 0.5, buysAt: 0.25 }];
  await sheet._prepareContext({});
  act(sheet, "addLine", { itemId: "candle" });
  assert.equal(sheet._baskets.buy.get("candle"), 2);
});

test("a bundled line's bill shows the bundle's price, not a unit price floored to nothing", async () => {
  const bullets = item("bullets", { quantity: 40, price: { value: 4, denomination: "cp" }, flags: { "merchant-presets": { stock: { bundle: 20 } } } });
  const { sheet } = openShop({ shopItems: [bullets] });
  act(sheet, "addLine", { itemId: "bullets" });
  const { buy } = await sheet._prepareContext({});
  const [line] = buy.basket.lines;
  assert.deepEqual(coins(line.unitCoins), [["cp", 4]]);
  assert.equal(line.bundle, 20);
});

test("under unlimited merchant coin the Sell tab doesn't say the till caps a sale", async () => {
  globalThis.game.settings.values.merchantPurse = "unlimited";
  try {
    const { sheet } = openShop();
    const { sell } = await sheet._prepareContext({});
    assert.equal(sell.tillCapsSales, false);
  } finally {
    globalThis.game.settings.values.merchantPurse = "finite";
  }
});

test("a seal that lands after closing still shows its stamp, not the closed card", async () => {
  const { sheet } = openShop({ shopItems: [item("rope", { quantity: 5 })] });
  act(sheet, "addLine", { itemId: "rope" });
  api.trade = async () => ({ status: "sealed" });
  await act(sheet, "seal");
  clock.hour = 22;
  try {
    const { buy } = await sheet._prepareContext({});
    assert.equal(buy.showClosed, false);
    assert.equal(buy.seal.state, "sealed");
  } finally {
    clock.hour = 12;
  }
});

test("the stamp keeps the date the trade sealed, not the clock's latest", async () => {
  const { sheet } = openShop({ shopItems: [item("rope", { quantity: 5 })] });
  act(sheet, "addLine", { itemId: "rope" });
  api.trade = async () => ({ status: "sealed" });
  globalThis.game.time.worldTime = 0;
  await act(sheet, "seal");
  globalThis.game.time.worldTime = 3600;
  try {
    const { buy } = await sheet._prepareContext({});
    assert.equal(buy.basket.dateLabel, "t0");
  } finally {
    globalThis.game.time.worldTime = 0;
  }
});

test("the stamp stays when a shelf change trims a line the sealed trade didn't carry", async () => {
  const { sheet, shop } = openShop({ shopItems: [item("rope", { quantity: 5 }), item("shield", { quantity: 3 })] });
  act(sheet, "addLine", { itemId: "rope" });
  for (let i = 0; i < 3; i++) act(sheet, "addLine", { itemId: "shield" });
  api.trade = async () => ({ status: "sealed", lines: [{ itemId: "rope", quantity: 1, lineTotalCp: 100 }] });
  await act(sheet, "seal");
  shop.items.get("shield").system.quantity = 1;
  const { buy } = await sheet._prepareContext({});
  assert.equal(buy.seal.state, "sealed");
  assert.deepEqual(buy.basket.lines.map(l => l.itemId), ["rope"]);
});

test("a used-up item (quantity 0) isn't offered for sale", async () => {
  const { sheet } = openShop({ buyerItems: [item("potion", { quantity: 0 }), item("gem")] });
  const { sell } = await sheet._prepareContext({});
  assert.deepEqual(packRows(sell).map(r => r.id), ["gem"]);
});

test("a basket the shelf emptied drops the unanswered trade id, so a new bill isn't taken for it", async () => {
  const { sheet, buyer } = openShop({ buyerItems: [item("gem"), item("ring")] });
  sheet.tabGroups.primary = "sell";
  act(sheet, "addLine", { itemId: "gem" });
  api.trade = async () => {
    buyer.items.splice(buyer.items.findIndex(i => i.id === "gem"), 1);
    return { status: "unconfirmed" };
  };
  await act(sheet, "seal");
  await sheet._prepareContext({});
  assert.equal(sheet._baskets.sell.size, 0);
  assert.equal(sheet._tradeId.sell, null);
  assert.equal(sheet._tradeState.sell, "idle");
});

test("a basket the player empties by hand keeps the unanswered trade id", async () => {
  const { sheet } = openShop({ shopItems: [item("rope", { quantity: 5 })] });
  act(sheet, "addLine", { itemId: "rope" });
  api.trade = async () => ({ status: "unconfirmed" });
  await act(sheet, "seal");
  const id = sheet._tradeId.buy;
  act(sheet, "stepLine", { itemId: "rope", delta: "-1" });
  await sheet._prepareContext({});
  assert.equal(sheet._tradeId.buy, id);
});

test("a line trimmed below the fewest worth a coin leaves the bill", async () => {
  const cheap = item("pins", { quantity: 25, price: { value: 1, denomination: "cp" }, flags: { "merchant-presets": { stock: { bundle: 20 } } } });
  const { sheet, shop } = openShop({ shopItems: [cheap] });
  await sheet._prepareContext({});
  act(sheet, "addLine", { itemId: "pins" });
  act(sheet, "addLine", { itemId: "pins" });
  assert.equal(sheet._baskets.buy.get("pins"), 25);
  shop.items.get("pins").system.quantity = 5;
  await sheet._prepareContext({});
  assert.equal(sheet._baskets.buy.has("pins"), false);
});

test("a bill line whose one-bundle price floors to nothing shows no unit price, not Free each", async () => {
  const { sheet } = openShop({ buyerItems: [item("chalk", { quantity: 5, price: { value: 1, denomination: "cp" } })] });
  sheet.tabGroups.primary = "sell";
  await sheet._prepareContext({});
  act(sheet, "addLine", { itemId: "chalk" });
  const { sell } = await sheet._prepareContext({});
  const [line] = sell.basket.lines;
  assert.equal(line.quantity, 2);
  assert.equal(line.showUnit, false);
});

/* ------------------------------------------------------------ settings tab (#110) */

/** The config writes a GM's Settings tab made, as `actor.update` got them. */
const PRESET_UUID = "Compendium.merchant-presets.merchants.Actor.smith";

/**
 * A shop window opened by the GM (or a player, with `gm: false`), whose shop records its updates
 * and came from a preset merchant selling at 125%. Restores the player user and the world
 * settings when the test ends.
 */
function openSettings(t, { gm = true, shopConfig = {}, ownership = 0 } = {}) {
  const opened = openShop({ permission: OWNERSHIP.OWNER });
  const { shop } = opened;
  shop.ownership = { default: ownership };
  shop.flags["merchant-presets"].shop = { ...structuredClone(SHOP_DEFAULTS), source: PRESET_UUID, ...shopConfig };
  shop.updates = [];
  // Like a real update: it lands a moment later, and then the document holds it.
  shop.update = async changes => {
    shop.updates.push(changes);
    await new Promise(resolve => setImmediate(resolve));
    const written = changes["flags.merchant-presets.shop"];
    if (written) (shop.flags["merchant-presets"] ??= {}).shop = structuredClone(written.replaced);
  };
  const preset = { ...structuredClone(SHOP_DEFAULTS), tier: "City", terms: { sellsAt: 1.25, buysAt: null, categories: [] } };
  const warnings = [];
  const saved = { isGM: globalThis.game.user.isGM, values: { ...globalThis.game.settings.values }, warn: globalThis.ui.notifications.warn };
  globalThis.game.user.isGM = gm;
  globalThis.ui.notifications.warn = message => warnings.push(message);
  globalThis._replace = value => ({ replaced: value });
  globalThis.fromUuid = async uuid => (uuid === PRESET_UUID ? { flags: { "merchant-presets": { shop: preset, purse: 800 } } } : null);
  t.after(() => {
    globalThis.game.user.isGM = saved.isGM;
    globalThis.game.settings.values = saved.values;
    globalThis.ui.notifications.warn = saved.warn;
  });
  return { ...opened, preset, warnings };
}

/** The shop config the last update wrote, unwrapped from `_replace`. */
const writtenShop = shop => shop.updates.at(-1)["flags.merchant-presets.shop"].replaced;

/** A change event on a Settings-tab control, as the window hears it. */
const change = (sheet, dataset, { value = "", checked = false } = {}) => sheet._onSettingChange({ dataset, value, checked });

test("a player's window never gets the Settings tab's context", async t => {
  const { sheet } = openSettings(t, { gm: false });
  assert.equal((await sheet._prepareContext({})).settings, null);
});

test("the GM's Settings tab shows the shop's rates, following the world's own where it has none", async t => {
  const { sheet } = openSettings(t, { shopConfig: { terms: { sellsAt: null, buysAt: 0.4, categories: [] } } });
  globalThis.game.settings.values.sellsAt = 110;
  const { settings } = await sheet._prepareContext({});
  assert.deepEqual(
    [settings.terms.sells.percent, settings.terms.sells.worldDefault, settings.terms.buys.percent, settings.terms.buys.worldDefault],
    [110, true, 40, false]);
});

test("the window prices from the world's own rate setting, as the trade does", async t => {
  const { sheet } = openSettings(t);
  globalThis.game.settings.values.sellsAt = 200;
  const { buy } = await sheet._prepareContext({});
  // A 1 gp rope at 200%.
  assert.equal(buy.sections[0].rows[0].bundlePriceCp, 200);
});

test("a rate the GM types is written as the whole shop config, replacing the old one", async t => {
  const { sheet, shop } = openSettings(t);
  await change(sheet, { op: "rate", side: "sellsAt" }, { value: "120" });
  assert.equal(shop.updates.length, 1);
  const written = writtenShop(shop);
  assert.equal(written.terms.sellsAt, 1.2);
  assert.equal(written.source, PRESET_UUID);
});

test("ticking World default hands the rate back to the world, and unticking keeps the world's figure", async t => {
  const { sheet, shop } = openSettings(t, { shopConfig: { terms: { sellsAt: 1.3, buysAt: null, categories: [] } } });
  globalThis.game.settings.values.buysAt = 45;
  await change(sheet, { op: "rateDefault", side: "sellsAt" }, { checked: true });
  assert.equal(writtenShop(shop).terms.sellsAt, null);
  await change(sheet, { op: "rateDefault", side: "buysAt" }, { checked: false });
  assert.equal(writtenShop(shop).terms.buysAt, 0.45);
});

test("an edit the config can't hold is refused with a warning, and nothing is written", async t => {
  const { sheet, shop, warnings } = openSettings(t);
  const renders = sheet.renders;
  await change(sheet, { op: "rate", side: "sellsAt" }, { value: "0" });
  await change(sheet, { op: "rate", side: "sellsAt" }, { value: "" });
  assert.equal(shop.updates.length, 0);
  assert.equal(warnings.length, 2);
  // Re-rendered, so the field shows the value the shop still has.
  assert.equal(sheet.renders, renders + 2);
});

test("a player can't write the shop's config, whatever reaches the window", async t => {
  const { sheet, shop } = openSettings(t, { gm: false });
  await change(sheet, { op: "rate", side: "sellsAt" }, { value: "120" });
  await act(sheet, "setEvery", { every: "3" });
  assert.equal(shop.updates.length, 0);
});

test("each Settings-tab control makes its own edit", async t => {
  const { sheet, shop } = openSettings(t);
  const last = () => writtenShop(shop);
  await act(sheet, "addRule", { category: "weapon" });
  assert.deepEqual(last().terms.categories, [{ category: "weapon", sellsAt: 1, buysAt: 0.5 }]);
  shop.flags["merchant-presets"].shop = last();
  await change(sheet, { op: "ruleRate", category: "weapon", side: "buysAt" }, { value: "75" });
  assert.equal(last().terms.categories[0].buysAt, 0.75);
  await act(sheet, "removeRule", { category: "weapon" });
  assert.deepEqual(last().terms.categories, []);
  await change(sheet, { op: "wontBuy", list: "kinds", value: "meal" }, { checked: true });
  assert.deepEqual(last().wontBuy.kinds, ["meal"]);
  await change(sheet, { op: "hour", end: "open" }, { value: "09:15" });
  assert.deepEqual(last().hours.open, { hour: 9, minute: 15 });
  await change(sheet, { op: "keepHours" }, { checked: false });
  assert.equal(last().hours, null);
  await act(sheet, "setEvery", { every: "14" });
  assert.equal(last().restock.every, 14);
  await change(sheet, { op: "every" }, { value: "2d6" });
  assert.equal(last().restock.every, "2d6");
  await change(sheet, { op: "mode" }, { value: "topup" });
  assert.equal(last().restock.mode, "topup");
});

test("keeping hours again starts from the preset's hours", async t => {
  const { sheet, shop, preset } = openSettings(t, { shopConfig: { hours: null } });
  preset.hours = { open: { hour: 5, minute: 0 }, close: { hour: 13, minute: 0 } };
  await sheet._prepareContext({});
  await change(sheet, { op: "keepHours" }, { checked: true });
  assert.deepEqual(writtenShop(shop).hours, preset.hours);
});

test("Players can visit sets the shop's default ownership and marks the GM's choice", async t => {
  const { sheet, shop } = openSettings(t);
  await change(sheet, { op: "visit" }, { checked: true });
  assert.deepEqual(shop.updates.at(-1), { "ownership.default": 1, "flags.merchant-presets.visibility": true });
  await change(sheet, { op: "visit" }, { checked: false });
  assert.deepEqual(shop.updates.at(-1), { "ownership.default": 0, "flags.merchant-presets.visibility": false });
  assert.equal((await sheet._prepareContext({})).settings.visit, false);
});

test("Reset to preset asks first, then puts back the preset's config", async t => {
  const { sheet, shop, preset } = openSettings(t, { shopConfig: { hours: null, description: "mine" } });
  dialog.answer = false;
  await act(sheet, "resetToPreset");
  assert.equal(shop.updates.length, 0);
  dialog.answer = true;
  await act(sheet, "resetToPreset");
  assert.deepEqual(writtenShop(shop), { ...preset, source: PRESET_UUID });
});

test("a shop whose preset can't be found offers no reset", async t => {
  const { sheet, shop } = openSettings(t, { shopConfig: { source: null } });
  assert.equal((await sheet._prepareContext({})).settings.canReset, false);
  await act(sheet, "resetToPreset");
  assert.equal(shop.updates.length, 0);
});

test("Restock now restocks the shop through the runtime", async t => {
  const { sheet, shop } = openSettings(t);
  const restocked = [];
  api.requestRestock = async actor => { restocked.push(actor); return { status: "restocked", restocked: [] }; };
  t.after(() => { delete api.requestRestock; });
  await act(sheet, "restockNow");
  assert.deepEqual(restocked, [shop]);
});

test("a change to the module's world settings re-renders every open shop window", async t => {
  const { sheet } = openSettings(t);
  const renders = sheet.renders;
  fire("updateSetting", { key: "merchant-presets.sellsAt" });
  fire("updateSetting", { key: "core.fontSize" });
  fire("createSetting", { key: "merchant-presets.buysAt" });
  assert.equal(sheet.renders, renders + 2);
});

test("a shop imported from the pack resets to the merchant it was imported from", async t => {
  // Live data: a pack import leaves `shop.source` null; core records the pack entry in `_stats`.
  const { sheet, shop, preset } = openSettings(t, { shopConfig: { source: null, hours: null } });
  shop._stats = { compendiumSource: PRESET_UUID };
  assert.equal((await sheet._prepareContext({})).settings.canReset, true);
  await act(sheet, "resetToPreset");
  assert.deepEqual(writtenShop(shop), { ...preset, source: null });
});

/* ------------------------------------------------------------ #190 restock quantities and table */

const PRESET_TABLE = "Compendium.merchant-presets.stock.RollTable.smith";
/** The GM's own copy of the smith's table: its Chain line kept its id, Shovel added, and a text line. */
const OWN_TABLE = {
  documentName: "RollTable", uuid: "RollTable.mine", name: "Smith (Ironbridge)",
  results: [
    { id: "r1", name: "Chain", documentUuid: "Compendium.dnd5e.equipment24.Item.chain" },
    { id: "gm1", name: "Shovel", documentUuid: "Item.shovel" },
    { id: "t1", name: "Nothing today", documentUuid: null }
  ]
};

/** A GM's Settings on a shop that restocks from `table`; its preset's table is the pack's. */
function openRestock(t, restock) {
  const opened = openSettings(t, { shopConfig: { restock: { ...structuredClone(SHOP_DEFAULTS.restock), ...restock } } });
  opened.preset.restock = { ...structuredClone(SHOP_DEFAULTS.restock), table: PRESET_TABLE, quantities: { r1: "2d6+4", r2: "1d2" } };
  const presetUuid = globalThis.fromUuid;
  globalThis.fromUuid = async uuid => (uuid === OWN_TABLE.uuid ? OWN_TABLE : presetUuid(uuid));
  const tables = globalThis.game.tables;
  globalThis.game.tables = { contents: [OWN_TABLE] };
  t.after(() => { globalThis.game.tables = tables; });
  return opened;
}

test("Restock lists each item line of the shop's table with its formula, New lines its placeholder (#190, design PfjAq)", async t => {
  const { sheet } = openRestock(t, { table: OWN_TABLE.uuid, quantities: { r1: "2d6+4" }, default: "1d4" });
  const { restock } = (await sheet._prepareContext({})).settings;
  assert.equal(restock.table.meta, "MERCHANT_PRESETS.Shop.Settings.Restock.TableMeta");
  assert.deepEqual(restock.quantities.map(q => [q.id, q.name, q.value, q.placeholder]),
    [["r1", "Chain", "2d6+4", "1d4"], ["gm1", "Shovel", "", "1d4"]], "the text line has no quantity");
  assert.equal(restock.newLines, "1d4");
  assert.equal(restock.canResetTable, true, "another table than the preset's");
  assert.equal(restock.tables.length, 2, "the world's table and the preset's");
  assert.ok(restock.tables.some(o => o.uuid === PRESET_TABLE), "the preset's own table is offered back");
  assert.ok(restock.tables.find(o => o.uuid === OWN_TABLE.uuid).selected);
});

test("a shop on its preset's table and formulas offers no Reset (#190, design aaJcp)", async t => {
  const { sheet } = openRestock(t, { table: PRESET_TABLE, quantities: { r1: "2d6+4", r2: "1d2" } });
  assert.equal((await sheet._prepareContext({})).settings.restock.canResetTable, false);
});

test("a line's formula, New lines, another table and Reset each write the shop (#190)", async t => {
  const { sheet, shop } = openRestock(t, { table: PRESET_TABLE, quantities: { r1: "2d6+4", r2: "1d2" } });
  await change(sheet, { op: "quantity", id: "r1" }, { value: "" });
  assert.equal(writtenShop(shop).restock.quantities.r1, "2d6+4", "blank puts the preset's back");
  await change(sheet, { op: "quantity", id: "r1" }, { value: "3" });
  assert.equal(writtenShop(shop).restock.quantities.r1, "3");
  await change(sheet, { op: "defaultQuantity" }, { value: "1d4" });
  assert.equal(writtenShop(shop).restock.default, "1d4");
  await change(sheet, { op: "table" }, { value: OWN_TABLE.uuid });
  assert.equal(writtenShop(shop).restock.table, OWN_TABLE.uuid);
  assert.deepEqual(writtenShop(shop).restock.quantities, { r1: "3" }, "r2 isn't on the new table");
  await act(sheet, "resetTable");
  const { table, quantities, default: newLines } = writtenShop(shop).restock;
  assert.deepEqual([table, quantities, newLines], [PRESET_TABLE, { r1: "2d6+4", r2: "1d2" }, null]);
});

test("a table that can't be found is refused with a warning, and nothing is written (#190)", async t => {
  const { sheet, shop, warnings } = openRestock(t, { table: PRESET_TABLE });
  await change(sheet, { op: "table" }, { value: "RollTable.gone" });
  assert.equal(shop.updates.length, 0);
  assert.deepEqual(warnings, ["MERCHANT_PRESETS.Shop.Settings.Restock.NoSuchTable"]);
});

test("a formula that wouldn't roll is refused before it's saved, so the shop can still restock (#229 review)", async t => {
  const { sheet, shop, warnings } = openRestock(t, { table: PRESET_TABLE, quantities: { r1: "2d6+4" } });
  // Foundry's own check tries the roll: "1d4+" parses as characters but not as dice.
  globalThis.Roll = StrictRoll;
  t.after(() => { globalThis.Roll = FairRoll; });
  let renders = 0;
  sheet.render = () => { renders++; };
  await change(sheet, { op: "quantity", id: "r1" }, { value: "1d4+" });
  await change(sheet, { op: "defaultQuantity" }, { value: "2d" });
  assert.equal(shop.updates.length, 0);
  assert.equal(renders, 2, "each field shows it was refused");
  await change(sheet, { op: "quantity", id: "r1" }, { value: "" });
  assert.equal(writtenShop(shop).restock.quantities.r1, "2d6+4", "a blank field isn't a formula to check");
  assert.deepEqual(warnings, [], "the field says so, not a notification (design U9Jt8Z)");
});

/** The Restock context the window would render now. */
const restockOf = async sheet => (await sheet._prepareContext({})).settings.restock;
const REFUSED = "MERCHANT_PRESETS.Shop.Settings.Restock.NotDice";

test("a refused formula stays in its field, marked, until it's left with one that rolls (#229 review, design U9Jt8Z)", async t => {
  const { sheet, shop } = openRestock(t, { table: OWN_TABLE.uuid, quantities: { r1: "2d6+4" }, default: "1d4" });
  globalThis.Roll = StrictRoll;
  t.after(() => { globalThis.Roll = FairRoll; });
  sheet.render = () => {};
  await change(sheet, { op: "quantity", id: "r1" }, { value: "1d2-" });
  await change(sheet, { op: "defaultQuantity" }, { value: "2d" });
  let restock = await restockOf(sheet);
  const chain = () => restock.quantities.find(q => q.id === "r1");
  assert.deepEqual([chain().value, chain().refused], ["1d2-", REFUSED], "what was typed, and why");
  assert.deepEqual([restock.newLines, restock.newLinesRefused], ["2d", REFUSED]);
  assert.equal(restock.quantities.find(q => q.id === "gm1").refused, null, "only the field that was refused");
  restock = await restockOf(sheet);
  assert.equal(chain().refused, REFUSED, "a re-render (a clock tick) keeps it");
  assert.equal(shop.updates.length, 0);

  await change(sheet, { op: "quantity", id: "r1" }, { value: "3" });
  await change(sheet, { op: "defaultQuantity" }, { value: "" });
  restock = await restockOf(sheet);
  assert.deepEqual([chain().value, chain().refused], ["3", null], "left with one that rolls: saved, and the mark goes");
  assert.deepEqual([restock.newLines, restock.newLinesRefused], ["", null], "left blank: the fallback, and the mark goes");
});

test("a schedule picked another way lets go of a refused formula (#229 review, round 2)", async t => {
  const { sheet } = openRestock(t, { table: PRESET_TABLE, every: "1d4+2" });
  globalThis.Roll = StrictRoll;
  t.after(() => { globalThis.Roll = FairRoll; });
  sheet.render = () => {};
  await change(sheet, { op: "every" }, { value: "1d4+" });
  await act(sheet, "setEvery", { every: "7" });
  const restock = await restockOf(sheet);
  assert.deepEqual([restock.showFormula, restock.formulaRefused], [false, null], "7 days: no formula field, no mark");
});

test("Reset, Reset to preset and another table let go of refused formulas (#229 review, round 2)", async t => {
  const { sheet, preset } = openRestock(t, { table: OWN_TABLE.uuid, quantities: { r1: "3" }, default: "1d4" });
  globalThis.Roll = StrictRoll;
  t.after(() => { globalThis.Roll = FairRoll; });
  sheet.render = () => {};
  const refuseBoth = async () => {
    await change(sheet, { op: "quantity", id: "r1" }, { value: "2d" });
    await change(sheet, { op: "defaultQuantity" }, { value: "2d" });
  };
  const marks = async () => {
    const restock = await restockOf(sheet);
    return [restock.quantities.find(q => q.id === "r1")?.refused ?? null, restock.newLinesRefused];
  };

  await refuseBoth();
  await change(sheet, { op: "table" }, { value: OWN_TABLE.uuid });
  assert.deepEqual(await marks(), [null, null], "another table");

  await refuseBoth();
  await act(sheet, "resetTable");
  // Back on the preset's table, which this harness doesn't resolve: no lines, so read the map itself.
  assert.equal(sheet._refused.size, 0, "Reset");

  await change(sheet, { op: "table" }, { value: OWN_TABLE.uuid });
  await refuseBoth();
  preset.restock.table = OWN_TABLE.uuid;
  await act(sheet, "resetToPreset");
  assert.equal(sheet._refused.size, 0, "Reset to preset");
});

test("a refused schedule formula stays in its field, marked, the same way (#229 review)", async t => {
  const { sheet, shop } = openRestock(t, { table: PRESET_TABLE, every: "1d4+2" });
  globalThis.Roll = StrictRoll;
  t.after(() => { globalThis.Roll = FairRoll; });
  sheet.render = () => {};
  await change(sheet, { op: "every" }, { value: "1d4+" });
  let restock = await restockOf(sheet);
  assert.deepEqual([restock.formula, restock.formulaRefused], ["1d4+", REFUSED]);
  await change(sheet, { op: "every" }, { value: "2d6" });
  restock = await restockOf(sheet);
  assert.deepEqual([writtenShop(shop).restock.every, restock.formulaRefused], ["2d6", null]);
});

/** A Roll that refuses a formula ending in an operator or a bare `d`, and rolls Infinity for one dividing by 0. */
const StrictRoll = class extends FairRoll {
  static validate(formula) { return !/[+\-*/d]$/.test(formula); }
  evaluateSync() { return { total: /\/\s*0\b/.test(this.formula) ? Infinity : 1 }; }
};

test("a quantity that would roll Infinity is refused too (#229 review)", async t => {
  const { sheet, shop, warnings } = openRestock(t, { table: OWN_TABLE.uuid, quantities: { r1: "2d6+4" } });
  globalThis.Roll = StrictRoll;
  t.after(() => { globalThis.Roll = FairRoll; });
  sheet.render = () => {};
  await change(sheet, { op: "quantity", id: "r1" }, { value: "1/0" });
  await change(sheet, { op: "defaultQuantity" }, { value: "2d6/0" });
  assert.equal(shop.updates.length, 0);
  assert.deepEqual(warnings, []);
  const restock = await restockOf(sheet);
  assert.equal(restock.quantities.find(q => q.id === "r1").refused, REFUSED);
  assert.equal(restock.newLinesRefused, REFUSED);
});

test("the schedule's dice formula must roll a number of days too (#229 review)", async t => {
  const { sheet, shop, warnings } = openRestock(t, { table: PRESET_TABLE });
  globalThis.Roll = StrictRoll;
  t.after(() => { globalThis.Roll = FairRoll; });
  sheet.render = () => {};
  await change(sheet, { op: "every" }, { value: "1d4+" });
  await change(sheet, { op: "every" }, { value: "7/0" });
  assert.equal(shop.updates.length, 0);
  assert.deepEqual(warnings, []);
  assert.equal((await restockOf(sheet)).formulaRefused, REFUSED);
  await change(sheet, { op: "every" }, { value: "1d4+2" });
  assert.equal(writtenShop(shop).restock.every, "1d4+2");
  await change(sheet, { op: "every" }, { value: "3" });
  assert.equal(writtenShop(shop).restock.every, 3, "a number of days needs no roll");
});

test("a table that can't be found puts the Change menu back on the shop's own (#229 review)", async t => {
  const { sheet, shop } = openRestock(t, { table: PRESET_TABLE });
  let renders = 0;
  sheet.render = () => { renders++; };
  await change(sheet, { op: "table" }, { value: "RollTable.gone" });
  assert.equal(shop.updates.length, 0);
  assert.equal(renders, 1);
});

test("a RollTable dropped on Restock becomes the stock table; dropped elsewhere it does nothing (#190)", async t => {
  const { sheet, shop } = openRestock(t, { table: PRESET_TABLE });
  const on = inRestock => ({ target: { closest: selector => (inRestock && selector === "[data-section='restock']" ? {} : null) } });
  assert.equal(await sheet._onDropDocument(on(false), OWN_TABLE), null);
  assert.equal(shop.updates.length, 0);
  await sheet._onDropDocument(on(true), OWN_TABLE);
  assert.equal(writtenShop(shop).restock.table, OWN_TABLE.uuid);
});

/* ------------------------------------------------------------ #140 review, round 1 */

test("two quick edits both land: the second reads the config the first wrote", async t => {
  const { sheet, shop } = openSettings(t);
  // Not awaited in between: the GM leaves Sells at and ticks a box before the first save lands.
  const first = change(sheet, { op: "rate", side: "sellsAt" }, { value: "120" });
  const second = change(sheet, { op: "rateDefault", side: "buysAt" }, { checked: true });
  const third = change(sheet, { op: "keepHours" }, { checked: false });
  await Promise.all([first, second, third]);
  const written = shop.flags["merchant-presets"].shop;
  assert.equal(written.terms.sellsAt, 1.2);
  assert.equal(written.terms.buysAt, null);
  assert.equal(written.hours, null);
});

test("only the world settings a shop window shows re-render it, not the restock clock", async t => {
  const { sheet } = openSettings(t);
  const renders = sheet.renders;
  for (const key of ["lastRestockTime", "autoRestockDecided", "spellcastingToChat"]) fire("updateSetting", { key: `merchant-presets.${key}` });
  assert.equal(sheet.renders, renders);
  for (const key of ["sellsAt", "buysAt", "stockMode", "merchantPurse", "tradingHours", "autoRestock", "followClock"]) {
    fire("updateSetting", { key: `merchant-presets.${key}` });
  }
  // dnd5e's calendar switch too: Auto reads it (#149, #161 review).
  fire("updateSetting", { key: "dnd5e.calendarConfig" });
  assert.equal(sheet.renders, renders + 8);
});

test("a shop whose config can't be read is never overwritten with the defaults", async t => {
  const { sheet, shop, warnings } = openSettings(t);
  shop.flags["merchant-presets"].shop = { version: 1, tier: "Hamlet", restock: { table: "RollTable.keep" } };
  assert.equal((await sheet._prepareContext({})).settings.broken, true);
  await change(sheet, { op: "rate", side: "sellsAt" }, { value: "120" });
  await act(sheet, "setEvery", { every: "3" });
  await act(sheet, "removeRule", { category: "weapon" });
  await act(sheet, "resetToPreset");
  assert.equal(shop.updates.length, 0);
  assert.ok(warnings.length >= 3);
});

test("a GM opening an NPC that was never a shop makes it one, so its settings save (#261)", async t => {
  const { sheet, shop, warnings } = openSettings(t);
  shop.flags = {};   // an NPC the GM gave the shop sheet by hand: no config of ours at all
  await sheet._onFirstRender({}, {});
  assert.deepEqual(shop.flags["merchant-presets"]?.shop, SHOP_DEFAULTS);
  assert.equal((await sheet._prepareContext({})).settings.broken, false);
  await change(sheet, { op: "rate", side: "sellsAt" }, { value: "120" });
  assert.equal(writtenShop(shop).terms.sellsAt, 1.2);
  assert.deepEqual(warnings, []);
});

test("a refused write while making an NPC a shop still opens its window (#261 review)", async t => {
  const { sheet, shop } = openSettings(t);
  shop.flags = {};
  shop.update = async () => { throw new Error("server says no"); };
  const errors = [];
  const logged = console.error;
  console.error = (...args) => errors.push(args);
  t.after(() => { console.error = logged; });
  await sheet._onFirstRender({}, {});   // resolves: the render goes on
  assert.equal(errors.length, 1);
  assert.equal((await sheet._prepareContext({})).settings.broken, true);
});

test("opening a shop window makes nothing a shop that has a config, a 1.x merchant's or a player's or a compendium copy (#261)", async t => {
  const cases = [
    ["a 1.x merchant not yet migrated", shop => { shop.flags = { "merchant-presets": { itemFlags: {} } }; }, {}],
    ["a broken config", shop => { shop.flags["merchant-presets"].shop = { version: 1 }; }, {}],
    ["a player's window", shop => { shop.flags = {}; }, { gm: false }],
    ["a compendium copy", shop => { shop.flags = {}; shop.pack = "world.shops"; }, {}]
  ];
  for (const [what, arrange, options] of cases) {
    const { sheet, shop } = openSettings(t, options);
    arrange(shop);
    await sheet._onFirstRender({}, {});
    assert.equal(shop.updates.length, 0, what);
  }
});

test("a double click on a rule's trash removes that rule only (#140 review, round 2)", async t => {
  const rules = ["weapon", "armor", "loot"].map(category => ({ category, sellsAt: 1, buysAt: 0.5 }));
  const { sheet, shop } = openSettings(t, { shopConfig: { terms: { sellsAt: null, buysAt: null, categories: rules } } });
  // Both clicks land on the same button before the window re-renders.
  await Promise.all([act(sheet, "removeRule", { category: "weapon" }), act(sheet, "removeRule", { category: "weapon" })]);
  assert.deepEqual(shop.flags["merchant-presets"].shop.terms.categories.map(r => r.category), ["armor", "loot"]);
});

test("the Terms section words a rate as the shop charges it, capped (#140 review, round 3)", async t => {
  await withLabels(async () => {
    const { sheet } = openSettings(t, { shopConfig: { terms: { sellsAt: 0.4, buysAt: null, categories: [] } } });
    const { settings } = await sheet._prepareContext({});
    // Never buys above what it sells at: the world's half is capped to 40%, as the chip and trades say.
    assert.equal(settings.terms.buys.word, "OfValue(40%)");
  });
});

test("a save the server refuses is said, and the field put back (#140 review, round 4)", async t => {
  const { sheet, shop, warnings } = openSettings(t);
  shop.update = async () => { throw new Error("server says no"); };
  const renders = sheet.renders;
  const errors = [];
  const logged = console.error;
  console.error = (...args) => errors.push(args);
  t.after(() => { console.error = logged; });
  await change(sheet, { op: "rate", side: "sellsAt" }, { value: "120" });   // resolves: nothing left unhandled
  assert.deepEqual(warnings, ["MERCHANT_PRESETS.Shop.Settings.SaveFailed"]);
  assert.equal(sheet.renders, renders + 1);
  assert.equal(errors.length, 1);
  // The next edit still runs.
  shop.update = async changes => { shop.updates.push(changes); };
  await change(sheet, { op: "rate", side: "sellsAt" }, { value: "130" });
  assert.equal(writtenShop(shop).terms.sellsAt, 1.3);
});

test("the next restock date shows only while it's the one the shop will keep (#140 review, round 4)", async t => {
  const { sheet, shop } = openSettings(t, { shopConfig: { restock: { ...SHOP_DEFAULTS.restock, table: "RollTable.t", every: 1 } } });
  // Scheduled at 14 days; the GM has just made it daily. The clock recounts it at its next tick.
  shop.flags["merchant-presets"].schedule = { lastRestock: 0, dueAt: 14 * 86400, every: 14 };
  assert.equal((await sheet._prepareContext({})).settings.restock.next, null);
  shop.flags["merchant-presets"].schedule.every = 1;
  // "Next: <date> at <time>, in 14 days" (design aaJcp), on the date the schedule keeps.
  const next = await withLabels(async () => (await sheet._prepareContext({})).settings.restock.next);
  assert.equal(next, `Next(At(t${14 * 86400},12:00),InDays(14))`);
  // No table: it never restocks, so there's no next date.
  shop.flags["merchant-presets"].shop.restock.table = null;
  assert.equal((await sheet._prepareContext({})).settings.restock.next, null);
});

test("a render that fails doesn't leave the window deaf to typed fields (#140 review, round 4)", async t => {
  const { sheet } = openSettings(t);
  await sheet._preRender({}, {});
  const base = Object.getPrototypeOf(Object.getPrototypeOf(sheet));
  const render = base.render;
  base.render = () => { throw new Error("template broke"); };
  t.after(() => { base.render = render; });
  await assert.rejects(Promise.resolve().then(() => sheet.render()));
  assert.equal(sheet._settingsRendering, false);
});

test("a Players can visit write the server refuses is said, and the box put back (#140 review, round 5)", async t => {
  const { sheet, shop, warnings } = openSettings(t);
  shop.update = async () => { throw new Error("server says no"); };
  const logged = console.error;
  console.error = () => {};
  t.after(() => { console.error = logged; });
  const renders = sheet.renders;
  await change(sheet, { op: "visit" }, { checked: true });   // resolves: nothing left unhandled
  assert.deepEqual(warnings, ["MERCHANT_PRESETS.Shop.Settings.SaveFailed"]);
  assert.equal(sheet.renders, renders + 1);
});

test("choosing a category in Add rule adds nothing until Add is pressed (#140 review, round 5)", async t => {
  const { sheet, shop } = openSettings(t);
  // Arrowing through a closed select fires change for each option on Windows and Linux.
  await change(sheet, { op: "addRule" }, { value: "weapon" });
  assert.equal(shop.updates.length, 0);
  await act(sheet, "addRule", { category: "weapon" });
  assert.deepEqual(writtenShop(shop).terms.categories.map(r => r.category), ["weapon"]);
});

test("Add rule asks which category in a form, and rules the one picked (#145: the design has only the button)", async t => {
  const { sheet, shop } = openSettings(t);
  const DialogV2 = globalThis.foundry.applications.api.DialogV2;
  const input = DialogV2.input;
  const asked = [];
  DialogV2.input = async options => { asked.push(options); return { category: "tool" }; };
  t.after(() => { DialogV2.input = input; });
  await act(sheet, "addRule");
  assert.match(asked[0].content, /<option value="tool">/);
  assert.deepEqual(writtenShop(shop).terms.categories.map(c => c.category), ["tool"]);
  // Dismissed, it adds nothing.
  DialogV2.input = async () => null;
  const writes = shop.updates.length;
  await act(sheet, "addRule");
  assert.equal(shop.updates.length, writes);
});

test("the Settings tab keeps its scroll position across re-renders (#140 review, round 7)", () => {
  assert.ok(ShopSheet.PARTS.body.scrollable.includes(".settings-body"));
});

test("Restock now tells a failed restock from one the GM's tab hasn't answered yet (#140 review, round 9)", async t => {
  const { sheet, warnings } = openSettings(t);
  t.after(() => { delete api.requestRestock; });
  api.requestRestock = async () => ({ status: "no-answer", restocked: null });
  await act(sheet, "restockNow");
  api.requestRestock = async () => ({ status: "restocked", restocked: [] });
  await act(sheet, "restockNow");
  assert.deepEqual(warnings, ["MERCHANT_PRESETS.Shop.Settings.Restock.NoAnswer"]);
});

test("the Settings tab says when players keep their own access to a shop hidden by default (#140 review, round 9)", async t => {
  const { sheet, shop } = openSettings(t);
  globalThis.game.users = Object.assign([{ id: "gm1", isGM: true }, { id: "rogue", isGM: false }],
    { get(id) { return this.find(u => u.id === id); } });
  t.after(() => { delete globalThis.game.users; });
  shop.ownership = { default: 0, gm1: 3, rogue: 1, gone: 2 };
  assert.equal((await sheet._prepareContext({})).settings.visitOthers, 1);
});

test("a restock that can't run says so without blaming a missing table", async t => {
  const { sheet, warnings } = openSettings(t);
  api.requestRestock = async () => ({ status: "failed", restocked: null });
  t.after(() => { delete api.requestRestock; });
  await act(sheet, "restockNow");
  assert.deepEqual(warnings, ["MERCHANT_PRESETS.Shop.Settings.Restock.Failed"]);
  const lang = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url)));
  assert.doesNotMatch(lang.MERCHANT_PRESETS.Shop.Settings.Restock.Failed, /table is missing/);
});

test("a buyer's deal prices the bill as the trade will, so the seal matches (#111)", async () => {
  const { sheet, shop, buyer } = openShop({ shopItems: [item("rope", { quantity: 5 })], buyerItems: [item("gem", { quantity: 2 })] });
  shop.flags["merchant-presets"].shop.deals = [{ actor: buyer.uuid, name: "hero", buy: -0.1, sell: 0.2, note: "", ends: null }];
  act(sheet, "addLine", { itemId: "rope" });
  let sent;
  api.trade = async request => { sent = request; return { status: "sealed" }; };
  await act(sheet, "seal");
  assert.deepEqual(sent.lines, [{ itemId: "rope", quantity: 1, expectedBundlePriceCp: 90 }]);
  sheet.tabGroups.primary = "sell";
  act(sheet, "addLine", { itemId: "gem" });
  await act(sheet, "seal");
  assert.deepEqual(sent.lines, [{ itemId: "gem", quantity: 1, expectedBundlePriceCp: 60 }]);
});

test("another buyer's deal, or an ended one, leaves the price at list (#111)", async () => {
  const { sheet, shop, buyer } = openShop({ shopItems: [item("rope", { quantity: 5 })] });
  const config = shop.flags["merchant-presets"].shop;
  config.deals = [{ actor: "Actor.someoneElse", name: "x", buy: -0.5, sell: null, note: "", ends: null }];
  act(sheet, "addLine", { itemId: "rope" });
  let sent;
  api.trade = async request => { sent = request; return { status: "sealed" }; };
  await act(sheet, "seal");
  assert.equal(sent.lines[0].expectedBundlePriceCp, 100);
  config.deals = [{ actor: buyer.uuid, name: "hero", buy: -0.5, sell: null, note: "", ends: { at: 0, when: "close" } }];
  act(sheet, "addLine", { itemId: "rope" });
  await act(sheet, "seal");
  assert.equal(sent.lines[0].expectedBundlePriceCp, 100);
});

/** Runs `fn` with localize filling in its data, so a test can read what a label says. */
async function withLabels(fn) {
  const { localize } = globalThis.game.i18n;
  globalThis.game.i18n.localize = (key, data) => (data ? `${key.split(".").pop()}(${Object.values(data).join(",")})` : key);
  try { return await fn(); }
  finally { globalThis.game.i18n.localize = localize; }
}

test("the header chip tells the buyer their deal, and only them (#111)", async () => {
  await withLabels(async () => {
    const { sheet, shop, buyer } = openShop();
    const config = shop.flags["merchant-presets"].shop;
    config.deals = [{ actor: buyer.uuid, name: "hero", buy: -0.1, sell: 0.2, note: "secret", ends: null }];
    let { header } = await sheet._prepareContext({});
    // The design's "Sells at list · Your price −10%": the selling rate, then what the deal changes.
    assert.equal(header.termsChip, "TermsChipSells(MERCHANT_PRESETS.Shop.Terms.List) · YourPrice(−10%) · YourOffers(+20%)");
    config.deals = [{ actor: "Actor.someoneElse", name: "x", buy: -0.1, sell: null, note: "", ends: null }];
    ({ header } = await sheet._prepareContext({}));
    assert.equal(header.termsChip, "TermsChip(MERCHANT_PRESETS.Shop.Terms.List,½)");
  });
});

test("a bill line the deal priced is marked as the buyer's deal (#111)", async () => {
  const { sheet, shop, buyer } = openShop({ shopItems: [item("rope", { quantity: 5 })] });
  const config = shop.flags["merchant-presets"].shop;
  config.deals = [{ actor: buyer.uuid, name: "hero", buy: -0.1, sell: null, note: "", ends: null }];
  act(sheet, "addLine", { itemId: "rope" });
  let context = await sheet._prepareContext({});
  assert.equal(context.buy.basket.lines[0].dealt, true);
  assert.equal(context.buy.sections[0].rows[0].listText, "1 gp");
  config.deals = [{ actor: buyer.uuid, name: "hero", buy: null, sell: 0.1, note: "", ends: null }];
  context = await sheet._prepareContext({});
  assert.equal(context.buy.basket.lines[0].dealt, false);
  assert.equal(context.buy.sections[0].rows[0].listText, "");
});

test("the GM's note on a deal never reaches the player's window (#111)", async () => {
  const { sheet, shop, buyer } = openShop();
  shop.flags["merchant-presets"].shop.deals = [{ actor: buyer.uuid, name: "hero", buy: -0.1, sell: null, note: "SECRET-NOTE", ends: null }];
  // The shop's own documents are in the context whole, as they're on the client anyway; nothing
  // built for display may carry the note.
  const context = await sheet._prepareContext({});
  const shown = Object.fromEntries(Object.entries(context).filter(([key]) => key !== "actor" && key !== "config"));
  assert.ok(!JSON.stringify(shown).includes("SECRET-NOTE"));
});

/* ------------------------------------------------------------ deals section (#111) */

/** The GM's window, with the buyer made a player's character a deal can be for. */
function openDeals(t, deals = []) {
  const opened = openSettings(t, { shopConfig: { deals } });
  opened.buyer.type = "character";
  opened.buyer.name = "Aria";
  const Sheet = opened.sheet.constructor;
  const ask = Sheet.askDeal;
  opened.asked = [];
  // The form the GM fills in (DealForm): set `opened.answer` before the action.
  Sheet.askDeal = async context => { opened.asked.push(context); return opened.answer; };
  t.after(() => { Sheet.askDeal = ask; });
  return opened;
}

const ARIA_DEAL = uuid => ({ actor: uuid, name: "Aria", buy: -0.1, sell: null, note: "Saved the smith's daughter", ends: null });

test("the Deals section lists each deal with what it changes and when it ends", async t => {
  await withLabels(async () => {
    const { sheet, buyer } = openDeals(t);
    const config = sheet.document.flags["merchant-presets"].shop;
    config.deals = [ARIA_DEAL(buyer.uuid),
      { actor: "Actor.tomas", name: "Tomas", buy: null, sell: 0.1, note: "", ends: { at: 50, when: "close" } },
      { actor: "Actor.old", name: "Old", buy: -0.2, sell: 0.2, note: "", ends: { at: -1, when: "date" } },
      { actor: "Actor.bram", name: "Bram", buy: -0.1, sell: null, note: "", ends: { at: -1, when: "close" } }];
    const { settings } = await sheet._prepareContext({});
    assert.deepEqual(settings.deals.list.map(d => [d.name, d.initial, d.badges, d.ended]), [
      ["Aria", "A", ["Buying(−10%)"], false],
      ["Tomas", "T", ["Selling(+10%)"], false],
      ["Old", "O", ["Buying(−20%)", "Selling(+20%)"], true],
      ["Bram", "B", ["Buying(−10%)"], true]
    ]);
    const [aria, tomas, old, bram] = settings.deals.list.map(d => d.line);
    assert.equal(aria, "Saved the smith's daughter · MERCHANT_PRESETS.Shop.Settings.Deals.NoEnd");
    assert.equal(tomas, "MERCHANT_PRESETS.Shop.Settings.Deals.UntilClose");
    // An ended deal says when it ended: on its date, or at that day's closing (design Q6UvA).
    assert.match(old, /^EndedOn\(.+\)$/);
    assert.match(bram, /^EndedClose\(.+\)$/);
    // Players see: only the deals in force that move a Buy-list price, each for its own character.
    assert.deepEqual(settings.preview.deals.map(d => d.name), ["Aria"]);
    assert.match(settings.preview.deals[0].chip, /YourPrice\(−10%\)/);
  });
});

test("adding a deal writes it from the form, for the character picked", async t => {
  const opened = openDeals(t);
  const { sheet, shop, buyer } = opened;
  opened.answer = { actor: buyer.uuid, buy: -10, sell: null, ends: "never", days: null, note: "Saved the smith's daughter" };
  await act(sheet, "addDeal");
  assert.deepEqual(writtenShop(shop).deals, [ARIA_DEAL(buyer.uuid)]);
  assert.ok(opened.asked[0].characters.some(c => c.uuid === buyer.uuid), "the character is offered");
});

test("the deal form offers player characters, not the mounts and shops players own (#111 live run)", async t => {
  const opened = openDeals(t);
  const { sheet, shop, buyer } = opened;
  const camel = { uuid: "Actor.camel", name: "Camel", type: "npc", hasPlayerOwner: true };
  globalThis.game.actors = [shop, buyer, camel];
  opened.answer = null;
  await act(sheet, "addDeal");
  const offered = opened.asked[0].characters.map(c => c.uuid);
  assert.ok(offered.includes(buyer.uuid));
  assert.ok(!offered.includes("Actor.camel"));
});

test("a character with a deal isn't offered for another", async t => {
  const opened = openDeals(t);
  const { sheet, buyer } = opened;
  sheet.document.flags["merchant-presets"].shop.deals = [ARIA_DEAL(buyer.uuid)];
  opened.answer = null;
  await act(sheet, "addDeal");
  assert.ok(!(opened.asked[0]?.characters ?? []).some(c => c.uuid === buyer.uuid));
});

test("a deal is edited in the same form, for the same character, and removed by its button", async t => {
  const opened = openDeals(t);
  const { sheet, shop, buyer } = opened;
  sheet.document.flags["merchant-presets"].shop.deals = [{ ...ARIA_DEAL(buyer.uuid), ends: { at: 999, when: "date" } }];
  // A form can't swap the character: the edit is for the deal it opened on.
  opened.answer = { actor: "Actor.someoneElse", buy: -15, sell: 5, ends: "keep", days: null, note: "Paid in advance" };
  await act(sheet, "editDeal", { actor: buyer.uuid });
  assert.deepEqual(writtenShop(shop).deals,
    [{ actor: buyer.uuid, name: "Aria", buy: -0.15, sell: 0.05, note: "Paid in advance", ends: { at: 999, when: "date" } }]);
  await act(sheet, "removeDeal", { actor: buyer.uuid });
  assert.deepEqual(writtenShop(shop).deals, []);
});

test("a cancelled deal form writes nothing, and a bad one warns and writes nothing", async t => {
  const opened = openDeals(t);
  const { sheet, shop, buyer, warnings } = opened;
  opened.answer = null;
  await act(sheet, "addDeal");
  opened.answer = { actor: buyer.uuid, buy: -100, sell: null, ends: "never", days: null, note: "" };
  await act(sheet, "addDeal");
  opened.answer = { actor: buyer.uuid, buy: -10, sell: null, ends: "days", days: 0, note: "" };
  await act(sheet, "addDeal");
  assert.equal(shop.updates.length, 0);
  assert.equal(warnings.length, 2);
});

test("a player's window can't make, edit or remove a deal", async t => {
  const opened = openDeals(t);
  const { sheet, shop, buyer } = opened;
  globalThis.game.user.isGM = false;
  opened.answer = { actor: buyer.uuid, buy: -10, sell: null, ends: "never", days: null, note: "" };
  await act(sheet, "addDeal");
  await act(sheet, "removeDeal", { actor: buyer.uuid });
  assert.equal(shop.updates.length, 0);
  assert.equal(opened.asked.length, 0);
});

test("without a world clock no deal can end after some days: nothing would ever move it on (#149, #161 review)", async t => {
  const opened = openDeals(t);
  const { sheet, shop, buyer, warnings } = opened;
  globalThis.game.settings.values.followClock = "never";
  opened.answer = { actor: buyer.uuid, buy: -10, sell: null, ends: "days", days: 3, note: "" };
  await act(sheet, "addDeal");
  const ends = opened.asked[0].ends;
  assert.equal(ends.find(e => e.value === "days").disabled, true);
  assert.equal(ends.find(e => e.value === "close").disabled, true);
  assert.equal(shop.updates.length, 0);
  assert.equal(warnings.length, 1);
});

test("with trading hours off a shop never closes, so no deal can last until it does (#142 review)", async t => {
  const opened = openDeals(t);
  const { sheet, shop, buyer, warnings } = opened;
  globalThis.game.settings.values.tradingHours = false;
  opened.answer = { actor: buyer.uuid, buy: -10, sell: null, ends: "close", days: null, note: "" };
  await act(sheet, "addDeal");
  assert.equal(opened.asked[0].ends.find(e => e.value === "close").disabled, true);
  assert.equal(shop.updates.length, 0);
  assert.equal(warnings.length, 1);
});

test("the chip promises what the deal really gives once the cap has cut it (#142 review)", async t => {
  await withLabels(async () => {
    const { sheet, buyer } = openDeals(t);
    // Sells at list, buys at half: +150% on offers would pay 125% of list, capped at 100% (+100%).
    sheet.document.flags["merchant-presets"].shop.deals = [{ actor: buyer.uuid, name: "Aria", buy: null, sell: 1.5, note: "", ends: null }];
    const { header, settings } = await sheet._prepareContext({});
    assert.match(header.termsChip, /YourOffers\(\+100%\)$/);
    // Offers aren't a Buy-list price, so Players see has no row for it.
    assert.deepEqual(settings.preview.deals, []);
  });
});

test("a bill at a deal's price tags each line with the deal and says what it saved (design Q6UvA)", async () => {
  await withLabels(async () => {
    const { sheet, shop, buyer } = openShop({ shopItems: [item("rope", { quantity: 5 })], buyerItems: [item("gem", { quantity: 2 })] });
    const config = shop.flags["merchant-presets"].shop;
    config.deals = [{ actor: buyer.uuid, name: "hero", buy: -0.1, sell: 0.2, note: "", ends: null }];
    act(sheet, "addLine", { itemId: "rope" });
    act(sheet, "addLine", { itemId: "rope" });
    sheet.tabGroups.primary = "sell";
    act(sheet, "addLine", { itemId: "gem" });
    const { buy, sell } = await sheet._prepareContext({});
    // Two ropes at 90 cp instead of 100: the line wears −10%, and the bill says 20 cp saved.
    assert.equal(buy.basket.lines[0].dealTag, "−10%");
    assert.equal(buy.basket.dealText, "Saves(2 sp)");
    // A sale at the deal's +20%: what the deal added.
    assert.equal(sell.basket.lines[0].dealTag, "+20%");
    assert.match(sell.basket.dealText, /^Adds\(/);
    config.deals = [];
    const plain = await sheet._prepareContext({});
    assert.equal(plain.buy.basket.lines[0].dealTag, null);
    assert.equal(plain.buy.basket.dealText, null);
  });
});

test("a bill line whose total the deal didn't move isn't marked as the deal's (#142 review)", async () => {
  const { sheet, shop, buyer } = openShop({ shopItems: [item("twine", { quantity: 5, price: { value: 1, denomination: "sp" } })] });
  shop.flags["merchant-presets"].shop.deals = [{ actor: buyer.uuid, name: "hero", buy: 0.02, sell: null, note: "", ends: null }];
  act(sheet, "addLine", { itemId: "twine" });
  const context = await sheet._prepareContext({});
  assert.equal(context.buy.basket.lines[0].lineTotalCp, 10);
  assert.equal(context.buy.basket.lines[0].dealt, false);
  assert.equal(context.buy.sections[0].rows[0].listText, "");
});

/** The Terms popover's category rule lines, as the rates they state. */
const ruleTerms = header => header.terms.rows.filter(r => r.rule).map(r => r.rule);

test("a rule side left blank follows the shop's rate, shown as its placeholder (#143 review)", async t => {
  const { sheet, shop } = openSettings(t, { shopConfig: { terms: { sellsAt: 1.2, buysAt: null, categories: [{ category: "Valuables", sellsAt: 1.2, buysAt: 1 }] } } });
  await change(sheet, { op: "ruleRate", category: "Valuables", side: "sellsAt" }, { value: "" });
  assert.deepEqual(writtenShop(shop).terms.categories[0], { category: "Valuables", sellsAt: null, buysAt: 1 });
  const { settings, header } = await sheet._prepareContext({});
  const rule = settings.terms.rules[0];
  assert.equal(rule.sellsPercent, "");
  assert.equal(rule.sellsFollows, 120);
  // The Terms popover says what the rule charges, the shop's rate on its unset side.
  assert.deepEqual(ruleTerms(header)[0], { category: "Valuables", sellsAt: 1.2, buysAt: 1 });
});

test("the Terms popover and a rule's placeholders show what trades pay, capped (#143 review)", async t => {
  const { sheet } = openSettings(t, { shopConfig: { terms: { sellsAt: null, buysAt: null, categories: [
    { category: "Valuables", sellsAt: null, buysAt: 1 },
    { category: "weapon", sellsAt: 0.3, buysAt: null }
  ] } } });
  // The world sells at 80%: Valuables can't be bought back at full value above what they sell for.
  globalThis.game.settings.values.sellsAt = 80;
  globalThis.game.settings.values.buysAt = 50;
  const { header, settings } = await sheet._prepareContext({});
  assert.deepEqual(ruleTerms(header), [
    { category: "Valuables", sellsAt: 0.8, buysAt: 0.8 },
    { category: "weapon", sellsAt: 0.3, buysAt: 0.3 }
  ]);
  assert.deepEqual(settings.terms.rules.map(r => [r.sellsFollows, r.buysFollows]), [[80, 80], [30, 30]]);
});

/* ------------------------------------------------------------ design names (#145) */

test("a coin is named as the design names it where it shows: by metal, metal and count, or place", () => {
  const gold = { denomination: "gp", label: "Gold Pieces", count: 15 };
  assert.equal(helpers.mpCoinPen("metal", gold, 0), "gold");
  assert.equal(helpers.mpCoinPen("count", gold, 0), "gold 15");
  assert.equal(helpers.mpCoinPen("price", gold, 0), "Price");
  assert.equal(helpers.mpCoinPen("price", { denomination: "sp", count: 5 }, 1), "Price Minor");
  assert.equal(helpers.mpCoinPen("metal", { denomination: "shell", label: "Cowrie" }, 0), "cowrie");
});

test("an icon helper call gives the inline Lucide icon, named for the checker, from a script's \"lucide:\" name too", () => {
  const html = String(helpers.mpIcon("lucide:scale", { hash: { pen: "Terms icon" } }));
  assert.match(html, /^<svg class="mp-icon" data-icon="scale" data-pen="Terms icon"/);
  assert.doesNotMatch(String(helpers.mpIcon("scale", { hash: {} })), /data-pen/);
});

test("the Buy list keeps the shelf's own order, the one a GM drags on the NPC sheet (#145)", async () => {
  const anvil = Object.assign(item("anvil"), { sort: 200 }), bellows = Object.assign(item("bellows"), { sort: 100 });
  const { sheet } = openShop({ shopItems: [anvil, bellows] });
  const { buy } = await sheet._prepareContext({});
  assert.deepEqual(buy.sections.flatMap(s => s.rows.map(r => r.name)), ["bellows", "anvil"]);
});

test("Players see and the Terms example show the first good on the Buy list, by name and value (#145)", async t => {
  await withLabels(async () => {
    const { sheet, buyer } = openDeals(t, []);
    sheet.document.flags["merchant-presets"].shop.deals = [ARIA_DEAL(buyer.uuid)];
    const { settings } = await sheet._prepareContext({});
    const coins = list => list.map(c => `${c.count} ${c.denomination}`);
    // The shelf's one good, a 1 gp rope: sold at list, bought back at half.
    assert.equal(settings.terms.example.text, "ExampleItem(rope,1 gp)");
    assert.deepEqual(coins(settings.terms.example.sell), ["1 gp"]);
    assert.deepEqual(coins(settings.terms.example.buy), ["5 sp"]);
    assert.equal(settings.preview.item.name, "rope");
    assert.deepEqual(coins(settings.preview.item.priceCoins), ["1 gp"]);
    // As Aria sees it: her price, list struck above, and what her deal takes off.
    const aria = settings.preview.deals[0].item;
    assert.deepEqual(coins(aria.priceCoins), ["9 sp"]);
    assert.equal(aria.listText, "1 gp");
    assert.equal(aria.tag.text, "−10%");
  });
});

test("an empty shelf keeps the fixed 15 gp example and shows no preview row (#145)", async t => {
  const opened = openSettings(t);
  opened.shop.items = [];
  const { settings } = await opened.sheet._prepareContext({});
  assert.equal(settings.terms.example.text, "MERCHANT_PRESETS.Shop.Settings.Terms.ExampleSells");
  assert.equal(settings.preview.item, null);
});

test("the fixed 15 gp example is priced at the shop's own rates (#154 review)", async t => {
  const opened = openSettings(t);
  opened.shop.items = [];
  const { settings } = await opened.sheet._prepareContext({});
  const coins = list => list.map(c => `${c.count} ${c.denomination}`);
  // The defaults: sold at list, bought back at half.
  assert.deepEqual(coins(settings.terms.example.sell), ["15 gp"]);
  assert.deepEqual(coins(settings.terms.example.buy), ["7 gp", "5 sp"]);
});

test("Settings' last restock is the last one that ran, fresh stock or not (#154 review)", async t => {
  await withLabels(async () => {
    const { sheet, shop } = openSettings(t);
    // Fresh stock came back on day 5; a top-up on day 12 brought nothing back but still ran.
    shop.flags["merchant-presets"].restockedAt = 5 * 86400;
    shop.flags["merchant-presets"].lastRestockAt = 12 * 86400;
    shop.flags["merchant-presets"].schedule = { lastRestock: 12 * 86400, dueAt: null };
    const { settings } = await sheet._prepareContext({});
    assert.match(settings.restock.last, new RegExp(`t${12 * 86400}\\b`));
  });
});

test("the visit hint says \"entirely\" only while no player has access of their own (#145)", async t => {
  const { sheet, shop } = openSettings(t);
  assert.equal((await sheet._prepareContext({})).settings.visitHint, "MERCHANT_PRESETS.Shop.Settings.Visit.HintAll");
  globalThis.game.users = Object.assign([{ id: "rogue", isGM: false }], { get(id) { return this.find(u => u.id === id); } });
  t.after(() => { delete globalThis.game.users; });
  shop.ownership = { default: 0, rogue: 1 };
  assert.equal((await sheet._prepareContext({})).settings.visitHint, "MERCHANT_PRESETS.Shop.Settings.Visit.Hint");
});

test("the window is titled with the shop's name alone, and its kind chip wears its trade (#145)", async () => {
  const { sheet, shop } = openShop();
  shop.name = "Armourer & Blacksmiths (Town)";
  assert.equal(sheet.title, "Armourer & Blacksmiths");
  // Its preset, as an imported shop records it: the pack's own entry names its kind.
  const lookup = globalThis.fromUuidSync;
  globalThis.fromUuidSync = uuid => (uuid === "Compendium.merchant-presets.merchants.Actor.smith" ? { name: "Armourer & Blacksmiths (Town)" } : null);
  try {
    shop._stats = { compendiumSource: "Compendium.merchant-presets.merchants.Actor.smith" };
    assert.equal((await sheet._prepareContext({})).header.kindIcon, "lucide:hammer");
    shop._stats = {};
    assert.equal((await sheet._prepareContext({})).header.kindIcon, "lucide:store");
  } finally { globalThis.fromUuidSync = lookup; }
});

test("the hours read as the frames write them, without a leading zero (#145)", async () => {
  await withLabels(async () => {
    const { sheet } = openShop();
    assert.equal((await sheet._prepareContext({})).header.openLabel, "OpenUntil(19:00)");
    clock.hour = 3;
    try { assert.equal((await sheet._prepareContext({})).header.openLabel, "ClosedOpensAt(7:00)"); }
    finally { clock.hour = 12; }
  });
});

test("an unidentified good shows the name dnd5e gives it, never its true one, on the rows and the bill", async () => {
  // dnd5e prepares an unidentified item's name as its unidentified one; its source data keeps the true name.
  const unidentified = id => Object.assign(item(id, { price: { value: 20, denomination: "gp" } }), { name: "Unidentified Ring" });
  const secret = obj => { const toObject = obj.toObject; obj.toObject = function () { return { ...toObject.call(this), name: "Ring of Protection" }; }; return obj; };
  const { sheet } = openShop({ shopItems: [secret(unidentified("shelfRing"))], buyerItems: [secret(unidentified("packRing"))] });
  act(sheet, "addLine", { itemId: "shelfRing" });
  sheet.tabGroups.primary = "sell";
  act(sheet, "addLine", { itemId: "packRing" });
  const { buy, sell } = await sheet._prepareContext({});
  const shown = JSON.stringify({ buy: buy.sections, bill: buy.basket.lines, sell: packRows(sell), sellBill: sell.basket.lines });
  assert.ok(!shown.includes("Ring of Protection"), "the true name never reaches the window");
  assert.equal(buy.sections[0].rows[0].name, "Unidentified Ring");
  assert.equal(buy.basket.lines[0].name, "Unidentified Ring");
});

test("the Sell tab groups the pack by kind of good, and its category narrows only the Sell list", async () => {
  const { sheet } = openShop({
    shopItems: [item("rope"), item("sword", { type: "weapon" })],
    buyerItems: [item("axe", { type: "weapon" }), item("gem"), item("dagger", { type: "weapon" })]
  });
  const { sell: before } = await sheet._prepareContext({});
  assert.deepEqual(before.sections.map(s => [s.group, s.rows.map(r => r.id)]), [["weapons", ["axe", "dagger"]], ["gear", ["gem"]]]);
  assert.deepEqual(before.categories.map(c => [c.id, c.count]), [["all", 3], ["weapons", 2], ["gear", 1]]);

  act(sheet, "selectCategory", { kind: "sell", category: "gear" });
  const { buy, sell } = await sheet._prepareContext({});
  assert.deepEqual(sell.sections.map(s => s.group), ["gear"]);
  assert.equal(sell.categories.find(c => c.active).id, "gear");
  assert.equal(buy.categories.find(c => c.active).id, "all", "the Buy tab keeps its own category");
});

/** The selectors core would put back after a render with these options (#335). */
async function savedScroll(sheet, options) {
  const prior = { querySelector: selector => ({ scrollTop: 120, scrollLeft: 0, selector }) };
  const state = {};
  await sheet._preRender({}, options);
  sheet._preSyncPartState("body", {}, prior, state);
  return state.scrollPositions.map(([selector]) => selector);
}

test("picking a category starts its list at the top; other re-renders keep the scroll (#335)", async () => {
  const { sheet } = openShop();
  act(sheet, "selectCategory", { category: "weapons" });
  assert.ok(!(await savedScroll(sheet, sheet.lastRender)).includes(".shop-stock"), "the Buy list drops All goods' offset");
  assert.ok((await savedScroll(sheet, {})).includes(".shop-stock"), "the next re-render (a purchase) keeps the Buy list where it is");
  act(sheet, "selectCategory", { kind: "sell", category: "gear" });
  const afterSell = await savedScroll(sheet, sheet.lastRender);
  assert.ok(!afterSell.includes(".sell-stock"), "the Sell list drops its offset too");
  assert.ok(afterSell.includes(".shop-stock") && afterSell.includes(".settings-body"), "only the list whose category changed");
});

test("a category pick whose render never comes leaves the next re-render's scroll alone (#341 review)", async () => {
  const { sheet } = openShop();
  act(sheet, "selectCategory", { category: "weapons" });
  // The window closed, or the render failed, before it synced; a purchase re-renders later.
  assert.ok((await savedScroll(sheet, {})).includes(".shop-stock"));
});

test("a narrow window's category dropdown also starts the list at the top (#341 review)", async () => {
  const { sheet } = openShop();
  const listeners = {};
  const select = { value: "", dataset: { kind: "sell" }, classList: { contains: () => false },
    addEventListener: (type, fn) => { listeners[type] = fn; } };
  sheet.element = { querySelector: () => null, querySelectorAll: selector => (selector === ".mp-category-native" ? [select] : []) };
  await sheet._onRender({}, {});
  select.value = "gear";
  listeners.change();
  assert.equal(sheet._sellCategory, "gear");
  const saved = await savedScroll(sheet, sheet.lastRender);
  assert.ok(!saved.includes(".sell-stock") && saved.includes(".shop-stock"));
});

test("the Buyer Picker lists no merchants, and each group alphabetically (design n9I5aQ)", async t => {
  const { sheet, buyer } = openShop();
  const pc = name => Object.assign(actor(name, []), { type: "character" });
  const inn = actor("inn", [], { shop: true });
  const [kess, brom] = [pc("kess"), pc("brom")];
  const tomas = actor("tomas", []);
  globalThis.game.actors.push(inn, kess, brom, tomas);
  // A GM's other actors are whoever stands on the scene (#201): the inn stands there too.
  const saved = globalThis.canvas;
  t.after(() => { globalThis.canvas = saved; });
  globalThis.canvas = { ready: true, scene: { tokens: [tomas, inn, buyer].map(a => ({ actor: a, actorLink: true, actorId: a.id })) } };
  globalThis.game.user.isGM = true;
  try {
    const { buyerPicker } = await sheet._prepareContext({});
    assert.deepEqual(buyerPicker.characters.map(e => e.name), ["brom", "kess"]);
    assert.deepEqual(buyerPicker.others.map(e => e.name), ["hero", "tomas"], "no shop, the inn included");
  } finally { globalThis.game.user.isGM = false; }
  // A player sees their own, their assigned character first.
  const { buyerPicker } = await sheet._prepareContext({});
  assert.equal(buyerPicker.actors[0].uuid, buyer.uuid);
});

test("the Fresh chip and New badges show until the shop closes, then clear (#152)", async () => {
  const { sheet, shop } = openShop({ shopItems: [item("rope", { quantity: 5, flags: { "merchant-presets": { newAt: 8 * 3600, drawn: true } } })] });
  shop.flags["merchant-presets"].restockedAt = 8 * 3600;      // restocked at 8:00; the shop keeps 7:00-19:00
  const before = globalThis.game.time.worldTime;
  const seen = async () => {
    const { header, buy } = await sheet._prepareContext({});
    return [header.fresh, buy.sections[0].rows[0].isNew];
  };
  try {
    globalThis.game.time.worldTime = 12 * 3600;
    assert.deepEqual(await seen(), [true, true]);
    globalThis.game.time.worldTime = 19 * 3600 + 60;
    assert.deepEqual(await seen(), [false, false]);
  } finally {
    globalThis.game.time.worldTime = before;
  }
});

test("a New good that sells out again loses its badge: New is for goods back in stock (#152 review)", async () => {
  const flags = { "merchant-presets": { newAt: 8 * 3600, drawn: true, stock: { keep: true } } };
  const { sheet, shop } = openShop({ shopItems: [item("rope", { quantity: 0, flags })] });
  shop.flags["merchant-presets"].restockedAt = 8 * 3600;
  const before = globalThis.game.time.worldTime;
  try {
    globalThis.game.time.worldTime = 12 * 3600;
    const { buy } = await sheet._prepareContext({});
    const row = buy.sections.flatMap(s => s.rows).find(r => r.id === "rope");
    assert.ok(row, "the sold-out line is still listed");
    assert.equal(row.isNew, false);
  } finally {
    globalThis.game.time.worldTime = before;
  }
});

test("with trading hours off a restock's New lasts a whole day, not until closing or midnight (#152 review)", async () => {
  const { sheet, shop } = openShop({ shopItems: [item("rope", { quantity: 5, flags: { "merchant-presets": { newAt: 18 * 3600, drawn: true } } })] });
  shop.flags["merchant-presets"].shop.hours = { open: { hour: 20, minute: 0 }, close: { hour: 4, minute: 0 } };
  shop.flags["merchant-presets"].restockedAt = 18 * 3600;   // before its 20:00 opening
  globalThis.game.settings.values.tradingHours = false;
  const before = globalThis.game.time.worldTime;
  const seen = async () => {
    const { header, buy } = await sheet._prepareContext({});
    return [header.fresh, buy.sections[0].rows[0].isNew];
  };
  try {
    globalThis.game.time.worldTime = 24 * 3600 + 17 * 3600 + 59 * 60;   // 17:59 the next day: past its closing, midnight and opening
    assert.deepEqual(await seen(), [true, true]);
    globalThis.game.time.worldTime = 24 * 3600 + 18 * 3600;             // a day on
    assert.deepEqual(await seen(), [false, false]);
  } finally {
    globalThis.game.time.worldTime = before;
    globalThis.game.settings.values.tradingHours = true;
  }
});

/* ------------------------------------------------------------- trade states (design WNYhA) */

test("a line that sells out while on the bill is struck off as sold out, and the bill says so (design WNYhA, state 6)", async () => {
  const sword = item("sword", { quantity: 1, price: { value: 15, denomination: "gp" } });
  const { sheet } = openShop({ shopItems: [sword, item("axe", { quantity: 5, price: { value: 5, denomination: "gp" } })] });
  act(sheet, "addLine", { itemId: "sword" });
  act(sheet, "addLine", { itemId: "axe" });
  await sheet._prepareContext({});
  sword.system.quantity = 0;      // someone else bought the last one
  const { buy } = await sheet._prepareContext({});
  assert.equal(buy.seal.state, "stock-changed");
  assert.deepEqual(buy.basket.gone, [{ name: "sword", quantity: 1, pen: "gold 15" }]);
  assert.deepEqual(buy.basket.lines.map(l => l.itemId), ["axe"], "struck off, it isn't on the sum");
  assert.equal(buy.slip.notice.text, "MERCHANT_PRESETS.Shop.Seal.SoldOutNotice");
  assert.equal(buy.slip.notice.first, true, "the notice sits under the slip's head");
  act(sheet, "stepLine", { itemId: "axe", delta: "1" });
  assert.deepEqual((await sheet._prepareContext({})).buy.basket.gone, [], "the next edit is a new bill");
});

test("with no GM at the table a sent bill waits for one, and says so (design WNYhA, state 4)", async () => {
  const { sheet } = openShop({ shopItems: [item("rope", { quantity: 5 })] });
  const users = globalThis.game.users;
  globalThis.game.users = { activeGM: null };
  api.trade = async () => ({ status: "no-gm" });
  try {
    act(sheet, "addLine", { itemId: "rope" });
    await act(sheet, "seal");
    const { buy } = await sheet._prepareContext({});
    assert.equal(buy.seal.labelKey, "MERCHANT_PRESETS.Shop.Seal.NoGmWaiting");
    assert.equal(buy.seal.disabled, true);
    assert.equal(buy.slip.notice.text, "MERCHANT_PRESETS.Shop.Seal.NoGmNotice");
    assert.equal(buy.slip.purse, "after", "the purse after still shows while it waits");
  } finally {
    globalThis.game.users = users;
  }
});

test("a sealed bill shows the purse now and what was delivered (design WNYhA, state 2)", async () => {
  const { sheet, buyer } = openShop({ shopItems: [item("rope", { quantity: 5, price: { value: 1, denomination: "gp" } })] });
  act(sheet, "addLine", { itemId: "rope" });
  act(sheet, "stepLine", { itemId: "rope", delta: "1" });
  api.trade = async () => { buyer.system.currency = { gp: 98 }; return { status: "sealed", lines: [{ itemId: "rope", quantity: 2, lineTotalCp: 200 }] }; };
  await withLabels(async () => {
    await act(sheet, "seal");
    const { buy } = await sheet._prepareContext({});
    assert.equal(buy.seal.state, "sealed");
    assert.equal(buy.slip.purse, "now");
    assert.deepEqual(buy.basket.afterCoins.map(c => [c.denomination, c.count]), [["gp", 98]], "the coins it left, not a second payment");
    assert.equal(buy.slip.delivered, "DeliveredBuyMany(2 × rope,hero)");
    assert.equal(buy.slip.totalLabel, "MERCHANT_PRESETS.Shop.Bill.Paid");
    assert.equal(buy.slip.foot, null);
  });
});

test("where shops don't follow the world clock, Settings says so in Hours and Restock and Players see shows no chips (#149, design RRqQ7)", async t => {
  const { sheet } = openSettings(t);
  globalThis.game.settings.values.followClock = "never";
  sheet._settingsSection = "hours";
  const { settings } = await sheet._prepareContext({});
  assert.equal(settings.hours.noClock, true);
  assert.equal(settings.restock.noClock, true);
  assert.deepEqual(settings.preview.hours, { samples: [], noClock: true });
  globalThis.game.settings.values.followClock = "always";
  const clocked = (await sheet._prepareContext({})).settings;
  assert.equal(clocked.hours.noClock, false);
  assert.ok(clocked.preview.hours.samples.length > 0);
});

test("without a world clock, Restock's Players see falls back to the terms, not badges that never show (#149, #161 review)", async t => {
  const { sheet } = openSettings(t);
  globalThis.game.settings.values.followClock = "never";
  sheet._settingsSection = "restock";
  assert.equal((await sheet._prepareContext({})).settings.preview.restock, null);
  globalThis.game.settings.values.followClock = "always";
  assert.ok((await sheet._prepareContext({})).settings.preview.restock);
});

/* -------------------------------------------------------------- Till (#147, design U0HcWc / Yusa2) */

test("Settings has a Till section after Restock (#147, design U0HcWc)", async t => {
  const { sheet } = openSettings(t);
  const { settings } = await sheet._prepareContext({});
  assert.deepEqual(settings.sections.map(s => s.id), ["details", "terms", "deals", "wontBuy", "hours", "restock", "customers", "till"]);
  assert.equal(settings.sections.at(-1).icon, "lucide:coins");
});

test("Settings opens on Details, first with dnd5e's word for it, and the narrow dock reads the size (#283, #284, design umwfH, bXBEW)", async t => {
  const { sheet } = openSettings(t, { shopConfig: { tier: "City" } });
  const { settings } = await sheet._prepareContext({});
  assert.equal(sheet._settingsSection, "details");
  assert.equal(settings.sections[0].label, "DND5E.Details");
  assert.equal(settings.activeSection.id, "details");
  assert.equal(settings.preview.line, "City");
  sheet._settingsSection = "terms";
  assert.equal((await sheet._prepareContext({})).settings.preview.details, null);
});

test("the Details section marks the shop's size and shows its description as text (#283, #284)", async t => {
  const { sheet } = openSettings(t, { shopConfig: { tier: "City", description: "<p>One <em>two</em></p><p>Three</p>" } });
  sheet._settingsSection = "details";
  const { settings } = await sheet._prepareContext({});
  assert.deepEqual(settings.details.tiers, [{ id: "Village", label: "Village", active: false }, { id: "Town", label: "Town", active: false }, { id: "City", label: "City", active: true }]);
  assert.equal(settings.details.description, "One two\n\nThree");
  assert.equal(settings.preview.details.tier, "City");
});

test("a size pill writes the shop's tier, and a description field writes only what changed (#283, #284)", async t => {
  const { sheet, shop } = openSettings(t, { shopConfig: { tier: "Town", description: "<p>One <em>two</em></p><p>Three</p>" } });
  await act(sheet, "setTier", { tier: "City" });
  assert.equal(writtenShop(shop).tier, "City");
  shop.updates.length = 0;
  await change(sheet, { op: "description" }, { value: "One two\n\nThree" });
  assert.equal(shop.updates.length, 0, "the text as it stood writes nothing");
  await change(sheet, { op: "description" }, { value: "One two\n\nFour" });
  assert.match(writtenShop(shop).description, /Four/);
  assert.match(writtenShop(shop).description, /<em>two<\/em>/, "a paragraph left alone keeps its markup");
});

test("the Till section shows every coin the shop holds, what a restock refills it to and the preset's (#147)", async t => {
  const { sheet, shop } = openSettings(t);
  shop.system.currency = { pp: 0, gp: 212, ep: 0, sp: 3, cp: 0 };
  shop.flags["merchant-presets"].purse = 500;
  const { till } = (await sheet._prepareContext({})).settings;
  assert.deepEqual(till.coins.map(c => [c.denomination, c.count]), [["pp", 0], ["gp", 212], ["ep", 0], ["sp", 3], ["cp", 0]]);
  assert.equal(till.purseGp, 500);
  assert.equal(till.presetGp, 800);
  assert.equal(till.unlimited, false);
});

test("a shop with no refill amount shows the field blank, and no preset line without a preset (#147)", async t => {
  const { sheet, shop } = openSettings(t);
  delete shop.flags["merchant-presets"].purse;
  globalThis.fromUuid = async () => null;
  const { till } = (await sheet._prepareContext({})).settings;
  assert.equal(till.purseGp, null);
  assert.equal(till.presetGp, null);
});

test("under unlimited merchant coin the Till section is a note, and Players see has no till card (#147, design Yusa2)", async t => {
  const { sheet } = openSettings(t);
  globalThis.game.settings.values.merchantPurse = "unlimited";
  sheet._settingsSection = "till";
  const { settings } = await sheet._prepareContext({});
  assert.equal(settings.till.unlimited, true);
  assert.deepEqual(settings.preview.till, { card: null });
});

test("jumped to Till, Players see shows the Sell tab's till card: the coins held, no meter (#147, design U0HcWc)", async t => {
  const { sheet, shop } = openSettings(t);
  shop.system.currency = { pp: 0, gp: 212, ep: 0, sp: 0, cp: 0 };
  sheet._settingsSection = "till";
  const { preview } = (await sheet._prepareContext({})).settings;
  assert.deepEqual(preview.till.card.coins.map(c => [c.denomination, c.count]), [["gp", 212]]);
  sheet._settingsSection = "restock";
  assert.equal((await sheet._prepareContext({})).settings.preview.till, null);
});

test("a coin count the GM types is written to the shop's own currency, that coin alone (#147)", async t => {
  const { sheet, shop } = openSettings(t);
  await change(sheet, { op: "till", denomination: "sp" }, { value: "40" });
  assert.deepEqual(shop.updates, [{ "system.currency.sp": 40 }]);
});

test("a refill amount the GM types is written to the shop's purse flag (#147)", async t => {
  const { sheet, shop } = openSettings(t);
  await change(sheet, { op: "purse" }, { value: "1200" });
  assert.deepEqual(shop.updates, [{ "flags.merchant-presets.purse": 1200 }]);
});

test("a till or refill that isn't a whole number of coins is refused, the field put back and nothing written (#147)", async t => {
  const { sheet, shop, warnings } = openSettings(t);
  for (const value of ["-5", "2.5", "", "lots"]) {
    await change(sheet, { op: "till", denomination: "gp" }, { value });
    await change(sheet, { op: "purse" }, { value });
  }
  assert.deepEqual(shop.updates, []);
  assert.equal(warnings.length, 8);
  await change(sheet, { op: "till", denomination: "gp" }, { value: "x" });
  assert.match(sheet._resetTyping, /\[data-op="till"\]\[data-denomination="gp"\]/, "that coin's field goes back, not another coin's");
});

test("a coin the world's currencies don't have is never written (#147)", async t => {
  const { sheet, shop } = openSettings(t);
  await change(sheet, { op: "till", denomination: "zz" }, { value: "4" });
  assert.deepEqual(shop.updates, []);
});

test("under unlimited merchant coin the till fields write nothing (#147, design Yusa2)", async t => {
  const { sheet, shop } = openSettings(t);
  globalThis.game.settings.values.merchantPurse = "unlimited";
  await change(sheet, { op: "till", denomination: "gp" }, { value: "4" });
  await change(sheet, { op: "purse" }, { value: "4" });
  assert.deepEqual(shop.updates, []);
});

/* -------------------------------------------------------------- service shops (#151, design IeGac / pI7Yd) */

const spellGood = (id, name, spell = null) => item(id, { price: { value: 75, denomination: "gp" },
  flags: { "merchant-presets": { kind: "spellcasting", ...(spell ? { spell } : {}), stock: { service: true, infinite: true } } } });

test("a named spell's row and bill line show the spell by name, its level and school, cast for the buyer (#151)", async t => {
  const protection = spellGood("prot", "x", "Compendium.dnd5e.spells24.Item.prot");
  protection.name = "Spellcasting: Protection from Evil and Good";
  const { sheet, buyer } = openShop({ shopItems: [protection] });
  buyer.system.currency = { gp: 200 };
  const saved = globalThis.fromUuid;
  globalThis.fromUuid = async uuid => (uuid === "Compendium.dnd5e.spells24.Item.prot" ? { system: { level: 1, school: "abj" } } : null);
  t.after(() => { globalThis.fromUuid = saved; });
  act(sheet, "addLine", { itemId: "prot" });
  const { buy } = await sheet._prepareContext({});
  const row = buy.sections.flatMap(s => s.rows)[0];
  assert.equal(row.name, "Protection from Evil and Good");
  assert.equal(row.meta, "MERCHANT_PRESETS.Shop.Meta.Service · MERCHANT_PRESETS.Shop.Meta.SpellOf");
  const [line] = buy.basket.lines;
  assert.equal(line.name, "Protection from Evil and Good");
  assert.deepEqual([line.note, line.noteIcon], ["MERCHANT_PRESETS.Shop.Bill.CastFor", "lucide:sparkles"]);
});

test("a bought mount's bill line says it joins the buyer, where bought animals spawn (#151, design pI7Yd)", async t => {
  const horse = item("horse", { price: { value: 75, denomination: "gp" }, quantity: 4,
    flags: { "merchant-presets": { kind: "mount", actor: "Compendium.dnd5e.actors24.Actor.h", stock: {} } } });
  const { sheet, buyer } = openShop({ shopItems: [horse] });
  buyer.system.currency = { gp: 200 };
  const saved = { ...globalThis.game.settings.values };
  t.after(() => { globalThis.game.settings.values = saved; });
  globalThis.game.settings.values.animalsSpawn = true;
  act(sheet, "addLine", { itemId: "horse" });
  let [line] = (await sheet._prepareContext({})).buy.basket.lines;
  assert.deepEqual([line.note, line.noteIcon], ["MERCHANT_PRESETS.Shop.Bill.Joins", "lucide:paw-print"]);
  globalThis.game.settings.values.animalsSpawn = false;
  [line] = (await sheet._prepareContext({})).buy.basket.lines;
  assert.equal(line.note, null);
});

test("a three-digit price takes the seal's short label (#151, design IeGac: Seal it · 105 gp)", async () => {
  const { sheet, buyer } = openShop({ shopItems: [item("idol", { price: { value: 105, denomination: "gp" } })] });
  buyer.system.currency = { gp: 200 };
  act(sheet, "addLine", { itemId: "idol" });
  const { buy } = await sheet._prepareContext({});
  assert.equal(buy.seal.label, "MERCHANT_PRESETS.Shop.Seal.BargainShort");
});

/* ------------------------------------------------------------ reach (#166) */

/**
 * Within reach: the window opens, and "Buying as" lists, only what stands at the counter on the
 * scene the player's canvas shows. `tokens` is [actor, column, row] on a 100 px grid of 5 ft squares.
 */
function atCounter(t, { tokens, ready = true }) {
  const saved = { values: { ...globalThis.game.settings.values }, canvas: globalThis.canvas };
  t.after(() => { globalThis.game.settings.values = saved.values; globalThis.canvas = saved.canvas; });
  globalThis.game.settings.values.shopAccess = "reach";
  const token = ([actor, col, row], i) => ({ id: `t${i}`, actorId: actor.id, actorLink: true, hidden: false,
    x: col * 100, y: row * 100, width: 1, height: 1, actor });
  globalThis.canvas = { ready, scene: { id: "market", grid: { size: 100, distance: 5, type: 1 }, tokens: tokens.map(token) } };
}

test("within reach, a player's window opens only while a token of theirs stands at the counter (#166)", t => {
  const { sheet, shop, buyer } = openShop({ permission: OWNERSHIP.NONE });
  atCounter(t, { tokens: [[shop, 5, 5], [buyer, 6, 6]] });
  assert.equal(sheet.isVisible, true, "diagonal to the stall");
  globalThis.canvas.scene.tokens[1].x = 800;
  assert.equal(sheet.isVisible, false, "two squares off");
  globalThis.canvas = undefined;
  assert.equal(sheet.isVisible, false, "no canvas, no counter");
});

test("within reach, Buying as lists only the player's characters standing at the counter (#166)", async t => {
  const { sheet, shop, buyer } = openShop({ permission: OWNERSHIP.NONE });
  const mule = actor("mule", []);
  globalThis.game.actors.push(mule);
  atCounter(t, { tokens: [[shop, 5, 5], [buyer, 4, 5], [mule, 9, 9]] });
  const { buyerPicker } = await sheet._prepareContext({});
  assert.deepEqual(buyerPicker.actors.map(a => a.name), ["hero"]);
});

test("a GM's window opens, and trades for anyone on the scene, wherever the tokens stand (#166, #201)", async t => {
  const { sheet, shop, buyer } = openShop({ permission: OWNERSHIP.OWNER });
  const mule = actor("mule", []);
  globalThis.game.actors.push(mule);
  // Both far out of reach of the counter.
  atCounter(t, { tokens: [[shop, 5, 5], [buyer, 20, 20], [mule, 30, 30]] });
  globalThis.game.user.isGM = true;
  t.after(() => { globalThis.game.user.isGM = false; });
  assert.equal(sheet.isVisible, true);
  const { buyerPicker } = await sheet._prepareContext({});
  assert.deepEqual([...buyerPicker.characters, ...buyerPicker.others].map(a => a.name).sort(), ["hero", "mule"]);
});

/* ------------------------------------------------------------ a good's details (#168) */

test("each Buy row carries its good's card and the page a click opens; each Sell row the seller's own (#168)", async t => {
  const SRC = "Compendium.dnd5e.equipment24.Item.phbagRope0000000";
  const rope = item("rope");
  rope._stats = { compendiumSource: SRC };
  const { sheet } = openShop({ shopItems: [rope], buyerItems: [item("gem", { price: { value: 14, denomination: "gp" } })] });
  const card = uuid => '<section class="loading" data-uuid="' + uuid + '"><i class="fas fa-spinner fa-spin-pulse" inert></i></section>';
  const { buy, sell } = await sheet._prepareContext({});
  assert.deepEqual(buy.sections[0].rows[0].inspect, { tooltip: card("Actor.shop.Item.rope"), open: SRC });
  assert.deepEqual(packRows(sell)[0].inspect, { tooltip: card("Actor.hero.Item.gem"), open: "Actor.hero.Item.gem" });
  // A GM opens the shop's own copy.
  globalThis.game.user.isGM = true;
  t.after(() => { globalThis.game.user.isGM = false; });
  const { buy: gmBuy } = await sheet._prepareContext({});
  assert.equal(gmBuy.sections[0].rows[0].inspect.open, "Actor.shop.Item.rope");
});

test("clicking a good's picture or name opens the page its row names (#168)", async t => {
  const opened = [];
  const saved = globalThis.fromUuid;
  t.after(() => { globalThis.fromUuid = saved; });
  globalThis.fromUuid = async uuid => ({ sheet: { render: options => opened.push([uuid, options]) } });
  const { sheet } = openShop();
  await actions.inspect.call(sheet, {}, { dataset: { uuid: "Compendium.dnd5e.equipment24.Item.phbagRope0000000" } });
  assert.deepEqual(opened, [["Compendium.dnd5e.equipment24.Item.phbagRope0000000", { force: true }]]);
  // Nothing to open: nothing happens.
  await actions.inspect.call(sheet, {}, { dataset: {} });
  assert.equal(opened.length, 1);
});

/* ------------------------------------------------ who a GM trades and deals as (#200, #201) */

/**
 * The GM's canvas on a scene holding `tokens`, each `[actor, { linked = true }]`. An unlinked
 * token carries its own synthetic actor, as core gives it: `isToken`, and a uuid under the token.
 */
function gmOnScene(t, tokens) {
  const saved = { isGM: globalThis.game.user.isGM, canvas: globalThis.canvas };
  t.after(() => { globalThis.game.user.isGM = saved.isGM; globalThis.canvas = saved.canvas; });
  globalThis.game.user.isGM = true;
  const token = ([a, { linked = true } = {}], i) => {
    const id = `t${i}`;
    const tokenActor = linked ? a
      : { ...a, isToken: true, token: { id }, uuid: `Scene.market.Token.${id}.Actor.${a.id}` };
    return { id, actorId: a.id, actorLink: linked, hidden: false, x: i * 300, y: 0, width: 1, height: 1, actor: tokenActor };
  };
  globalThis.canvas = { ready: true, scene: { id: "market", grid: { size: 100, distance: 5, type: 1 }, tokens: tokens.map(token) } };
}

/** A premade adventure's cast, none of them a player's: `type` as dnd5e has them. */
const cast = (id, type = "npc") => Object.assign(actor(id, []), { type });

test("a GM's Buying as lists the world's characters and whoever stands linked on the scene, not every actor (#201)", async t => {
  const { sheet, shop } = openShop({ permission: OWNERSHIP.OWNER });
  const kess = cast("kess", "character");
  const [goblin, bandit, tomas] = [cast("goblin"), cast("bandit"), cast("tomas")];
  const wolves = cast("wolves", "encounter");
  const inn = actor("inn", [], { shop: true });
  globalThis.game.actors.push(kess, goblin, bandit, tomas, wolves, inn);
  gmOnScene(t, [[shop], [goblin], [bandit, { linked: false }], [wolves], [inn]]);
  const { buyerPicker } = await sheet._prepareContext({});
  assert.deepEqual(buyerPicker.characters.map(e => e.name), ["kess"], "every character in the world, on the scene or not");
  assert.deepEqual(buyerPicker.others.map(e => [e.name, e.uuid]), [["goblin", "Actor.goblin"]],
    "only a linked token on the scene: not the unlinked bandit, a group, a shop, or hero and tomas off it");
});

test("with no scene on the canvas, a GM's Buying as lists only the world's characters (#201)", async t => {
  const { sheet } = openShop({ permission: OWNERSHIP.OWNER });
  const kess = cast("kess", "character");
  globalThis.game.actors.push(kess, cast("goblin"));
  gmOnScene(t, []);
  globalThis.canvas = undefined;
  const { buyerPicker } = await sheet._prepareContext({});
  assert.deepEqual(buyerPicker.characters.map(e => e.name), ["kess"]);
  assert.deepEqual(buyerPicker.others, []);
});

test("the deal form offers an NPC standing on the scene, for roleplay, where the world has no characters (#200)", async t => {
  const opened = openDeals(t);
  const { sheet, shop } = opened;
  const goblin = cast("goblin");
  globalThis.game.actors = [shop, cast("tomas"), goblin, cast("wolves", "encounter")];
  gmOnScene(t, [[shop], [goblin], [globalThis.game.actors[3]]]);
  opened.answer = null;
  await act(sheet, "addDeal");
  assert.deepEqual(opened.asked[0]?.characters.map(c => c.uuid), ["Actor.goblin"]);
  assert.deepEqual(opened.warnings, []);
});

test("the deal form never offers an unlinked token: an expendable copy has no deal to keep (#200)", async t => {
  const opened = openDeals(t);
  const { sheet, shop } = opened;
  const bandit = cast("bandit");
  globalThis.game.actors = [shop, bandit];
  gmOnScene(t, [[shop], [bandit, { linked: false }]]);
  await act(sheet, "addDeal");
  assert.equal(opened.asked.length, 0);
  assert.deepEqual(opened.warnings, ["MERCHANT_PRESETS.Shop.Settings.Deals.NoOne"]);
});

test("with no one to offer, the deal form says there's no one, not that everyone has a deal (#200)", async t => {
  const opened = openDeals(t);
  const { sheet, shop, buyer } = opened;
  globalThis.game.actors = [shop, cast("tomas")];
  gmOnScene(t, [[shop]]);
  await act(sheet, "addDeal");
  assert.deepEqual(opened.warnings, ["MERCHANT_PRESETS.Shop.Settings.Deals.NoOne"]);
  // Everyone offered already has a deal: that message still says so.
  globalThis.game.actors = [shop, buyer];
  sheet.document.flags["merchant-presets"].shop.deals = [ARIA_DEAL(buyer.uuid)];
  await act(sheet, "addDeal");
  assert.deepEqual(opened.warnings.at(-1), "MERCHANT_PRESETS.Shop.Settings.Deals.NoCharacters");
  assert.equal(opened.asked.length, 0);
});

test("a GM's open window re-reads Buying as when a token comes or goes on the viewed scene, or the scene changes (#202 review)", t => {
  const { sheet, shop } = openShop({ permission: OWNERSHIP.OWNER });
  gmOnScene(t, [[shop]]);
  sheet.rendered = true;
  t.after(() => { sheet.rendered = false; });
  const scene = globalThis.canvas.scene;
  const before = sheet.renders;
  fire("createToken", { parent: scene });
  fire("deleteToken", { parent: scene });
  fire("canvasReady", globalThis.canvas);
  // Nothing that changes who's listed: another scene's token, a move, an actor's update.
  fire("createToken", { parent: { id: "elsewhere" } });
  fire("updateToken", { parent: scene });
  fire("updateActor", actor("stranger", []));
  assert.equal(sheet.renders - before, 3);
});

/* ------------------------------------------------------------ compendium preview (#199) */

/**
 * A shop window opened on a merchant inside a compendium (design band 16): the Merchants pack's,
 * or a world compendium a shop was exported to. `gm` opens it as the GM; the shop records updates.
 */
function openPreview(t, { gm = true, permission = OWNERSHIP.OBSERVER } = {}) {
  const opened = openSettings(t, { gm });
  opened.shop.pack = "merchant-presets.merchants";
  opened.shop.testUserPermission = (_user, level) => permission >= (OWNERSHIP[level] ?? level);
  return opened;
}

test("a shop opened inside a compendium previews its shelf: no buyer, no Sell tab, nothing to add (#199)", async t => {
  const { sheet } = openPreview(t);
  const context = await sheet._prepareContext({});
  assert.equal(context.preview.canImport, true);
  assert.equal(context.buyer, null, "no Buying as");
  assert.equal(context.canAdd, false, "no add buttons, open or not");
  assert.equal(context.stockClosed, false, "the shelf isn't dimmed as closed");
  assert.deepEqual(sheet._getTabsConfig("primary").tabs.map(tab => tab.id), ["buy", "settings"]);
  assert.equal(context.settings.readOnly, true);
});

test("a player's preview has the Buy tab alone and no Import shop (#199)", async t => {
  const { sheet } = openPreview(t, { gm: false });
  const context = await sheet._prepareContext({});
  assert.equal(context.preview.canImport, false);
  assert.deepEqual(sheet._getTabsConfig("primary").tabs.map(tab => tab.id), ["buy"]);
});

test("a world shop's window is no preview (#199)", async t => {
  const { sheet } = openSettings(t);
  const context = await sheet._prepareContext({});
  assert.equal(context.preview, null);
  assert.equal(context.canAdd, true);
  assert.equal(context.settings.readOnly, false);
  assert.deepEqual(sheet._getTabsConfig("primary").tabs.map(tab => tab.id), ["buy", "sell", "settings"]);
});

test("a preview wears no Fresh chip or New badge: a world's restock isn't the compendium copy's (#199)", async () => {
  const { sheet, shop } = openShop({ shopItems: [item("rope", { quantity: 5, flags: { "merchant-presets": { newAt: 8 * 3600, drawn: true } } })] });
  shop.flags["merchant-presets"].restockedAt = 8 * 3600;      // exported the morning it restocked
  shop.pack = "world.my-shops";
  const before = globalThis.game.time.worldTime;
  try {
    globalThis.game.time.worldTime = 12 * 3600;
    const { header, buy } = await sheet._prepareContext({});
    assert.deepEqual([header.fresh, buy.sections[0].rows[0].isNew], [false, false]);
  } finally {
    globalThis.game.time.worldTime = before;
  }
});

test("a preview puts nothing on the bill and seals nothing (#199)", async t => {
  const { sheet } = openPreview(t);
  let sent = null;
  api.trade = async request => { sent = request; return { status: "sealed" }; };
  await act(sheet, "addLine", { itemId: "rope" });
  assert.equal(sheet._baskets.buy.size, 0);
  sheet._baskets.buy.set("rope", 1);   // however a line got there
  await act(sheet, "seal");
  assert.equal(sent, null);
});

test("a preview's Settings write nothing to the compendium copy (#199)", async t => {
  const { sheet, shop } = openPreview(t);
  const restocked = [];
  api.requestRestock = async actor => { restocked.push(actor); return { status: "restocked", restocked: [] }; };
  t.after(() => { delete api.requestRestock; });
  const control = (op, extra = {}) => ({ dataset: { op, ...extra }, value: "120", checked: true });
  await sheet._onSettingChange(control("rate", { side: "sellsAt" }));
  await sheet._onSettingChange(control("visit"));
  await sheet._onSettingChange(control("till", { denomination: "gp" }));
  await act(sheet, "setEvery", { every: "3" });
  await act(sheet, "addRule", { category: "weapon" });
  await act(sheet, "removeDeal", { actor: "Actor.hero" });
  await act(sheet, "resetToPreset");
  await act(sheet, "restockNow");
  let asked = 0;
  const askDeal = ShopSheet.askDeal;
  ShopSheet.askDeal = async () => { asked++; return null; };
  t.after(() => { ShopSheet.askDeal = askDeal; });
  await act(sheet, "addDeal");
  assert.deepEqual(shop.updates, []);
  assert.deepEqual(restocked, []);
  assert.equal(asked, 0);
});

test("Import shop imports the merchant, closes the preview and opens the world shop (#199)", async t => {
  const { sheet, shop } = openPreview(t);
  shop.id = "smith";
  const pack = { collection: "merchant-presets.merchants" };
  const opened = [];
  const imported = { sheet: { render: force => opened.push(force) } };
  const calls = [];
  const saved = { packs: globalThis.game.packs, actors: globalThis.game.actors };
  t.after(() => Object.assign(globalThis.game, saved));
  globalThis.game.packs = { get: id => (id === pack.collection ? pack : undefined) };
  globalThis.game.actors = Object.assign([], { importFromCompendium: async (...args) => { calls.push(args); return imported; } });
  let closed = 0;
  sheet.close = async () => { closed++; };
  await act(sheet, "importShop");
  // Core's own import options (DocumentSheetV2's importDocument): a shop already in the world asks
  // Replace or New instead of being overwritten, and ownership stays as the pack has it.
  assert.deepEqual(calls, [[pack, "smith", {}, { clearOwnership: false, dialog: true }]]);
  assert.equal(closed, 1);
  assert.deepEqual(opened, [true]);
});

test("an import the GM cancels leaves the preview open (#199 review)", async t => {
  const { sheet, shop } = openPreview(t);
  shop.id = "smith";
  const saved = { packs: globalThis.game.packs, actors: globalThis.game.actors };
  t.after(() => Object.assign(globalThis.game, saved));
  globalThis.game.packs = { get: () => ({ collection: "merchant-presets.merchants" }) };
  globalThis.game.actors = Object.assign([], { importFromCompendium: async () => undefined });
  let closed = 0;
  sheet.close = async () => { closed++; };
  await act(sheet, "importShop");
  assert.equal(closed, 0);
});

test("nothing can be dropped on a preview, even from an unlocked world compendium (#199 review)", t => {
  const { sheet } = openPreview(t, { permission: OWNERSHIP.OWNER });
  assert.equal(sheet.isEditable, true, "core would let the GM edit it");
  assert.equal(sheet._canDragDrop(".mp-stock"), false);
  assert.equal(openSettings(t).sheet._canDragDrop(".mp-stock"), true, "a world shop still takes drops");
});

test("a player can't import from a preview (#199)", async t => {
  const { sheet } = openPreview(t, { gm: false });
  const calls = [];
  const saved = globalThis.game.actors;
  t.after(() => { globalThis.game.actors = saved; });
  globalThis.game.actors = Object.assign([], { importFromCompendium: async (...args) => { calls.push(args); } });
  await act(sheet, "importShop");
  assert.deepEqual(calls, []);
});

test("a preview opens on the compendium's own permission, not at a counter (#199)", t => {
  atCounter(t, { tokens: [] });
  assert.equal(openPreview(t, { gm: false, permission: OWNERSHIP.LIMITED }).sheet.isVisible, true);
  assert.equal(openPreview(t, { gm: false, permission: OWNERSHIP.NONE }).sheet.isVisible, false);
});

/* ------------------------------------------------------------ calling for a haggle (#112) */

/** The GM's Deals section with `api.callHaggle` answering `opened.result`, and the call form answering `opened.answer`. */
function openHaggle(t, deals = []) {
  const opened = openDeals(t, deals);
  const Sheet = opened.sheet.constructor;
  const ask = Sheet.askHaggle;
  opened.forms = [];
  opened.calls = [];
  opened.result = { status: "called", messageId: "m1" };
  Sheet.askHaggle = async context => { opened.forms.push(context); return opened.answer; };
  api.callHaggle = async call => { opened.calls.push(call); return opened.result; };
  const users = globalThis.game.users;
  globalThis.game.users = [{ id: "gm1", isGM: true }, { id: "p1", isGM: false }];
  t.after(() => { Sheet.askHaggle = ask; delete api.callHaggle; globalThis.game.users = users; });
  return opened;
}

test("Call for a haggle offers the player characters with no deal, and calls the desk with the form's answer (design hQVb5)", async t => {
  await withLabels(async () => {
    const opened = openHaggle(t);
    const { sheet, shop, buyer, warnings } = opened;
    shop.name = "Smith";
    shop.system.skills = { ins: { passive: 14 } };
    const kess = { uuid: "Actor.kess", name: "Kess", type: "character", testUserPermission: () => true };
    const tomas = { uuid: "Actor.tomas", name: "Tomas", type: "npc" };
    globalThis.game.actors = [shop, buyer, kess, tomas];
    sheet.document.flags["merchant-presets"].shop.deals = [{ actor: kess.uuid, name: "Kess", buy: -0.1, sell: null, note: "", ends: null }];
    opened.answer = { actor: buyer.uuid, side: "sell", skill: "", dc: "15" };
    await act(sheet, "callHaggle");
    const [form] = opened.forms;
    assert.deepEqual(form.characters, [{ uuid: buyer.uuid, name: "Aria", selected: true }]);
    assert.equal(form.dc, 14);
    assert.equal(form.dcHint, "DcHint(Smith,14)");
    // The player's choice is the default, and its value is empty.
    assert.deepEqual(form.skills.map(s => [s.value, !!s.selected]), [["per", false], ["dec", false], ["itm", false], ["", true]]);
    assert.equal(form.buys, true);
    assert.deepEqual(opened.calls, [{ shopUuid: shop.uuid, actorUuid: buyer.uuid, side: "sell", skill: null, dc: 15 }]);
    assert.deepEqual(warnings, []);
  });
});

test("a shop that doesn't buy offers no Offer side, and a named skill goes to the desk as picked", async t => {
  const opened = openHaggle(t);
  const { sheet, buyer } = opened;
  globalThis.game.settings.values.buysAt = 0;
  opened.answer = { actor: buyer.uuid, side: "buy", skill: "dec", dc: "12" };
  await act(sheet, "callHaggle");
  assert.equal(opened.forms[0].buys, false);
  assert.equal(opened.calls[0].skill, "dec");
});

test("with every character already dealt with, Call for a haggle warns and opens nothing", async t => {
  const opened = openHaggle(t);
  const { sheet, buyer, warnings } = opened;
  sheet.document.flags["merchant-presets"].shop.deals = [ARIA_DEAL(buyer.uuid)];
  await act(sheet, "callHaggle");
  assert.equal(opened.forms.length, 0);
  assert.deepEqual(warnings, ["MERCHANT_PRESETS.Haggle.Form.NoOne"]);
});

test("with no player character anyone owns, Call for a haggle says so rather than that all have deals", async t => {
  const opened = openHaggle(t);
  const { sheet, buyer, warnings } = opened;
  buyer.testUserPermission = (user, level) => user.isGM && level === "OWNER";
  await act(sheet, "callHaggle");
  assert.equal(opened.forms.length, 0);
  assert.deepEqual(warnings, ["MERCHANT_PRESETS.Haggle.Form.NoCharacters"]);
  buyer.type = "npc";
  await act(sheet, "callHaggle");
  assert.deepEqual(warnings, Array(2).fill("MERCHANT_PRESETS.Haggle.Form.NoCharacters"));
});

test("a call the desk doesn't post is said, with its reason; a cancelled form calls nothing", async t => {
  const opened = openHaggle(t);
  const { sheet, buyer, warnings } = opened;
  opened.answer = null;
  await act(sheet, "callHaggle");
  assert.equal(opened.calls.length, 0);
  opened.answer = { actor: buyer.uuid, side: "buy", skill: "", dc: "99" };
  opened.result = { status: "refused", reason: "invalid-call" };
  await act(sheet, "callHaggle");
  opened.result = { status: "no-gm" };
  await act(sheet, "callHaggle");
  opened.result = undefined;
  await act(sheet, "callHaggle");
  assert.deepEqual(warnings, ["MERCHANT_PRESETS.Haggle.Refusal.invalid-call", "MERCHANT_PRESETS.Haggle.Refusal.no-gm",
    "MERCHANT_PRESETS.Haggle.Refusal.no-gm"]);
});

test("a player's window can't call for a haggle", async t => {
  const opened = openHaggle(t);
  globalThis.game.user.isGM = false;
  await act(opened.sheet, "callHaggle");
  assert.equal(opened.forms.length, 0);
  assert.equal(opened.calls.length, 0);
});

test("the Deals foot has Call for a haggle beside Add deal, and a read-only preview has neither (design hiyHK)", () => {
  const hbs = readFileSync(new URL("../templates/parts/settings-tab.hbs", import.meta.url), "utf8");
  const foot = hbs.slice(hbs.indexOf('data-pen="Deals foot"'), hbs.indexOf("</section>", hbs.indexOf('data-pen="Deals foot"')));
  assert.match(foot, /\{\{#unless readOnly\}\}<button[^>]*data-action="callHaggle" data-pen="Call haggle"/);
  assert.ok(foot.indexOf("callHaggle") < foot.indexOf("addDeal"));
});

test("the sources rows: the count's placeholder is what blank came to, the Each formula's is by price, and only a row with a field shows one (#251, design XxxBG)", () => {
  const hbs = readFileSync(new URL("../templates/parts/settings-tab.hbs", import.meta.url), "utf8");
  const count = hbs.match(/<input[^>]*data-op="sourcesCount"[^>]*>/)[0];
  assert.match(count, /placeholder="\{\{restock\.sources\.placeholder\}\}"/, "blank is the count the last restock came to");
  const each = hbs.match(/<input[^>]*data-op="sourcesQuantity"[^>]*>/)[0];
  assert.match(each, /placeholder="\{\{localize 'MERCHANT_PRESETS\.Shop\.Settings\.Restock\.Sources\.ByPrice'\}\}"/, "blank rolls each good's price band, not 1");
  const row = hbs.slice(hbs.indexOf('data-pen="Sources row"'), hbs.indexOf('data-pen="Sources packs"'));
  assert.ok(row.indexOf("{{#if restock.sources.field}}") < row.indexOf('data-pen="Field Sources"'), "the field sits inside the field check");
});

test("the magic clock's Each row says one of each, with no formula to apply (#251, design AOQGD)", () => {
  const hbs = readFileSync(new URL("../templates/parts/settings-tab.hbs", import.meta.url), "utf8");
  const row = hbs.slice(hbs.indexOf('data-pen="Sources row"'), hbs.indexOf('data-pen="Sources packs"'));
  const [withField, without] = row.slice(row.indexOf("{{#if restock.sources.field}}")).split("{{else}}");
  assert.match(withField, /Sources\.EachPlain"/);
  assert.match(without.slice(0, without.indexOf("{{/if}}")), /data-pen="Sources plain">\{\{localize "MERCHANT_PRESETS\.Shop\.Settings\.Restock\.Sources\.OneEach"\}\}/);
  const en = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8")).MERCHANT_PRESETS.Shop.Settings.Restock;
  assert.equal(en.Sources.OneEach, "one of each good from your books");
  assert.equal(en.Sources.EachPlain, "how many of each good from your books; blank: the cheaper, the more");
  assert.equal(en.Sources.ByPrice, "by price");
});

test("the frames' words for the sources rows, as the design draws them (#251, design XxxBG, AOQGD)", () => {
  const { Sources, NotCount } = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8")).MERCHANT_PRESETS.Shop.Settings.Restock;
  assert.deepEqual(
    [Sources.Label, Sources.CountPlain, Sources.About, Sources.Auto, Sources.RarityLabel, Sources.RarityPlain, Sources.Each, Sources.Drew, Sources.Configure, Sources.Off,
      Sources.Rarity.uncommon, Sources.Rarity.veryRare, Sources.Rarity.legendary],
    ["From your sources", "goods each restock; blank: grows with your books", "about {count}", "auto", "Highest rarity", "{tier} default; above it, very rare 1 restock in 20, legendary 1 in 50", "Each",
      "Last restock drew {count} goods from: {books}", "Configure Sources", "Off: {book} is unticked in Configure Sources",
      "Uncommon", "Very rare", "Legendary"]);
  assert.ok(NotCount.includes("{count}"));
});

/* ------------------------------------------------------------ #226 other customers */

/** A GM's own busy-day table: two kinds of day, each carrying its multipliers. */
const DAYS_TABLE = {
  documentName: "RollTable", uuid: "RollTable.days", name: "Ironbridge Days",
  results: collection([
    { id: "d1", name: "Market day", description: "<p>Stalls filled the square.</p>", flags: { "merchant-presets": { day: { global: 3, boosts: {} } } } },
    { id: "d2", name: "Militia mustering", description: "The watch is arming up.", flags: { "merchant-presets": { day: { global: 1, boosts: { Weapons: 3, Armor: 3 } } } } }
  ])
};
const MARKET_DAY = { id: "d1", name: "Market day", text: "Stalls filled the square.", global: 3, boosts: {} };

/** A GM's Settings on a shop whose other customers roll on DAYS_TABLE, at `level`, today's day kept as `day`. */
function openCustomers(t, { level = "busy", day = null } = {}) {
  const opened = openSettings(t, { shopConfig: { customers: { table: DAYS_TABLE.uuid } } });
  if (day) opened.shop.flags["merchant-presets"].customers = { drainedTo: 0, day };
  const values = globalThis.game.settings.values;
  const before = values.otherCustomers;
  values.otherCustomers = level;
  const lookup = globalThis.fromUuid;
  globalThis.fromUuid = async uuid => (uuid === DAYS_TABLE.uuid ? DAYS_TABLE : lookup(uuid));
  t.after(() => { values.otherCustomers = before; globalThis.fromUuid = lookup; });
  return opened;
}

test("Customers, off in this world, says so and offers nothing to set (#226, design E6jfnh)", async t => {
  const { sheet } = openCustomers(t, { level: "off" });
  sheet._settingsSection = "customers";
  const { settings, header } = await sheet._prepareContext({});
  assert.deepEqual(settings.customers, { off: true, levelName: "MERCHANT_PRESETS.Shop.Settings.Customers.Level.off" });
  assert.deepEqual(settings.preview.customers, { off: true });
  assert.equal(header.day, null, "no chip in the header either");
});

test("Customers shows today's kind of day as rolled, its table, and puts the chip in the header (#226, design GVLI3)", async t => {
  const { sheet } = openCustomers(t, { day: { index: 0, rolled: MARKET_DAY, override: null } });
  sheet._settingsSection = "customers";
  const { settings, header } = await sheet._prepareContext({});
  const c = settings.customers;
  assert.equal(c.off, false);
  assert.equal(c.today.name, "Market day");
  assert.equal(c.today.text, "Stalls filled the square.");
  assert.equal(c.overridden, false);
  assert.deepEqual(c.days.map(d => [d.id, d.selected]), [["d1", false], ["d2", false]]);
  assert.equal(c.table.uuid, DAYS_TABLE.uuid);
  assert.equal(c.canResetTable, true, "a table of the GM's own");
  assert.deepEqual(settings.preview.customers, { day: MARKET_DAY });
  assert.deepEqual(header.day, MARKET_DAY);
});

test("a day kept from yesterday isn't today's: not rolled yet, no chip (#226)", async t => {
  globalThis.game.time.worldTime = 0;
  const { sheet } = openCustomers(t, { day: { index: -1, rolled: MARKET_DAY, override: null } });
  const { settings, header } = await sheet._prepareContext({});
  assert.equal(settings.customers.today.name, "MERCHANT_PRESETS.Shop.Settings.Customers.NotYet");
  assert.equal(settings.customers.today.trade, null);
  assert.equal(header.day, null);
});

test("Today picks another kind of day for today, kept with the roll; As rolled puts the roll back (#226)", async t => {
  const { sheet, shop } = openCustomers(t, { day: { index: 0, rolled: MARKET_DAY, override: null } });
  shop.update = async changes => {
    shop.updates.push(changes);
    const day = changes["flags.merchant-presets.customers.day"];
    if (day) shop.flags["merchant-presets"].customers.day = structuredClone(day.replaced ?? day);
  };
  await change(sheet, { op: "customersDay" }, { value: "d2" });
  const picked = shop.flags["merchant-presets"].customers.day;
  assert.equal(picked.rolled.name, "Market day", "the roll is kept");
  assert.deepEqual(picked.override, { id: "d2", name: "Militia mustering", text: "The watch is arming up.", global: 1, boosts: { Weapons: 3, Armor: 3 } });
  const { settings, header } = await sheet._prepareContext({});
  assert.equal(settings.customers.overridden, true);
  assert.equal(header.day.name, "Militia mustering");
  await change(sheet, { op: "customersDay" }, { value: "" });
  assert.equal(shop.flags["merchant-presets"].customers.day.override, null);
});

test("a RollTable dropped on Customers becomes the busy-day table (#226)", async t => {
  const { sheet, shop } = openCustomers(t);
  shop.flags["merchant-presets"].shop.customers = { table: null };
  const on = section => ({ target: { closest: selector => (selector === `[data-section='${section}']` ? {} : null) } });
  await sheet._onDropDocument(on("customers"), DAYS_TABLE);
  assert.equal(writtenShop(shop).customers.table, DAYS_TABLE.uuid);
  assert.equal(writtenShop(shop).restock.table, null, "not the stock table");
});

/* ------------------------------------------------------------ #234 the magic clock */

/** The magic table (design wtrSi): two magic lines at their #233 odds. */
const MAGIC_TABLE = {
  documentName: "RollTable", uuid: "Compendium.merchant-presets.stock.RollTable.smithMagic", name: "Armourer & Blacksmiths · Magic (Town)",
  results: [
    { id: "m1", name: "Adamantine Breastplate", documentUuid: "Compendium.dnd5e.equipment24.Item.adBreast" },
    { id: "m2", name: "Battleaxe +1", documentUuid: "Compendium.dnd5e.equipment24.Item.axe1" }
  ]
};
const MAGIC = { table: MAGIC_TABLE.uuid, quantities: { m1: "1d6-5", m2: "1d6-5" }, default: null, onOpen: true, every: "3d6+14", mode: "reroll" };

/** A GM's Settings on a shop with both clocks, its preset the same. */
function openMagic(t, magic = MAGIC) {
  const opened = openRestock(t, { table: OWN_TABLE.uuid, quantities: { r1: "2d6+4" } });
  opened.shop.flags["merchant-presets"].shop.magic = structuredClone(magic);
  opened.preset.magic = structuredClone(MAGIC);
  const before = globalThis.fromUuid;
  globalThis.fromUuid = async uuid => (uuid === MAGIC_TABLE.uuid ? MAGIC_TABLE : before(uuid));
  return opened;
}

test("a shop with no magic clock shows no switch (#234)", async t => {
  const { sheet } = openRestock(t, { table: OWN_TABLE.uuid });
  assert.equal((await restockOf(sheet)).clocks, null);
});

test("the switch shows Everyday first, then Magic shows the magic clock's own table, lines and schedule (#234, design wtrSi)", async t => {
  const { sheet } = openMagic(t);
  sheet.render = () => {};
  let restock = await restockOf(sheet);
  assert.deepEqual(restock.clocks.map(c => [c.id, c.active]), [["restock", true], ["magic", false]]);
  assert.equal(restock.table.uuid, OWN_TABLE.uuid);
  assert.equal(restock.magic, false);
  await act(sheet, "restockClock", { clock: "magic" });
  restock = await restockOf(sheet);
  assert.deepEqual(restock.clocks.map(c => c.active), [false, true]);
  assert.equal(restock.magic, true, "no till note on the magic side");
  assert.equal(restock.table.uuid, MAGIC_TABLE.uuid);
  assert.deepEqual(restock.quantities.map(q => [q.name, q.value]), [["Adamantine Breastplate", "1d6-5"], ["Battleaxe +1", "1d6-5"]]);
  assert.deepEqual([restock.showFormula, restock.formula], [true, "3d6+14"]);
  assert.ok(restock.chips.find(c => c.id === "dice").active);
  assert.equal(restock.canResetTable, false, "the magic preset's own");
});

test("on the Magic side, edits, Reset and Restock now act on the magic clock (#234)", async t => {
  const { sheet, shop } = openMagic(t, { ...MAGIC, quantities: { m1: "1d4-3" } });
  sheet.render = () => {};
  await act(sheet, "restockClock", { clock: "magic" });
  await change(sheet, { op: "quantity", id: "m2" }, { value: "1d2-1" });
  assert.deepEqual(writtenShop(shop).magic.quantities, { m1: "1d4-3", m2: "1d2-1" });
  assert.deepEqual(writtenShop(shop).restock.quantities, { r1: "2d6+4" }, "the everyday clock untouched");
  await change(sheet, { op: "every" }, { value: "14" });
  assert.equal(writtenShop(shop).magic.every, 14);
  await act(sheet, "resetTable");
  assert.deepEqual(writtenShop(shop).magic.quantities, MAGIC.quantities);
  const asked = [];
  api.requestRestock = async (actor, options) => { asked.push(options); return { status: "restocked", restocked: [] }; };
  t.after(() => { delete api.requestRestock; });
  await act(sheet, "restockNow");
  assert.deepEqual(asked, [{ clock: "magic" }]);
  await act(sheet, "restockClock", { clock: "restock" });
  await act(sheet, "restockNow");
  assert.deepEqual(asked.at(-1), { clock: "restock" });
});

test("switching sides lets go of a refused formula, which belonged to the other clock (#234)", async t => {
  const { sheet } = openMagic(t);
  globalThis.Roll = StrictRoll;
  t.after(() => { globalThis.Roll = FairRoll; });
  sheet.render = () => {};
  await change(sheet, { op: "defaultQuantity" }, { value: "2d" });
  await act(sheet, "restockClock", { clock: "magic" });
  assert.equal((await restockOf(sheet)).newLinesRefused, null);
});

test("each side's Players see shows its own clock's goods: the Everyday side leaves the magic finds out (#234 review)", async t => {
  const { sheet, shop } = openMagic(t);
  sheet.render = () => {};
  shop.flags["merchant-presets"].shelf = "shelfA";
  // The magic find first on the shelf, where Players see always shows a row.
  shop.items.splice(0, shop.items.length, ...[["lamp", "shelfA/magic"], ["rope", "shelfA"]].map(([id, drawn]) =>
    item(id, { quantity: 1, flags: { "merchant-presets": { drawn } } })));
  globalThis.game.settings.values.followClock = "always";
  sheet._settingsSection = "restock";
  const names = async () => (await sheet._prepareContext({})).settings.preview.restock.rows.map(r => r.name);
  assert.ok(!(await names()).includes("lamp"), "no magic find on the Everyday side");
  await act(sheet, "restockClock", { clock: "magic" });
  assert.deepEqual(await names(), ["lamp"]);
});

/* ------------------------------------------------------------ #251 the From your sources row */

const SOURCED = { count: 4, pool: 44, books: ["Homebrew Armoury", "Homebrew Trinkets"], dropped: [{ id: "r2", book: "SRD 5.2" }],
  goods: [{ name: "Ironwood Glaive", book: "Homebrew Armoury" }, { name: "Brass Whistle Charm", book: "Homebrew Trinkets" },
    { name: "Scale Hauberk", book: "Homebrew Armoury" }, { name: "Waxed Satchel", book: "Homebrew Trinkets" }] };

/** A shop on its preset's table (lines r1 and r2), the world stocking from sources, the last restock's record on it. */
function openSources(t, { restock = {}, on = true, sourced = { restock: SOURCED }, name = "Armourer & Blacksmiths (Village)" } = {}) {
  const opened = openRestock(t, { table: PRESET_TABLE, quantities: { r1: "2d6+4", r2: "1d2" }, ...restock });
  opened.shop.flags["merchant-presets"].sourced = sourced;
  const fromUuid = globalThis.fromUuid;
  globalThis.fromUuid = async uuid => (uuid === PRESET_TABLE ? { documentName: "RollTable", uuid, name, results: [
    { id: "r1", name: "Chain", documentUuid: "Compendium.dnd5e.equipment24.Item.chain" },
    { id: "r2", name: "Bell", documentUuid: "Compendium.dnd5e.equipment24.Item.bell" }
  ] } : fromUuid(uuid));
  globalThis.game.settings.values.stockFromSources = on;
  t.after(() => { delete globalThis.game.settings.values.stockFromSources; globalThis.fromUuid = fromUuid; });
  return opened;
}

test("Restock shows the From your sources rows with the count, the formula and what was drawn from which books, and marks the dropped line (#251, band 24)", async t => {
  const { sheet } = openSources(t, { restock: { sources: "1d4", sourcesCount: 3 } });
  const { sources, quantities } = await restockOf(sheet);
  assert.deepEqual({ ...sources, rarity: undefined }, {
    value: "1d4", field: true, countValue: "3", expected: 4, placeholder: "MERCHANT_PRESETS.Shop.Settings.Restock.Sources.About", count: 4, books: ["Homebrew Armoury", "Homebrew Trinkets"], rarity: undefined,
    drew: "MERCHANT_PRESETS.Shop.Settings.Restock.Sources.Drew", refused: null, countRefused: null });
  assert.deepEqual(quantities.map(q => [q.id, !!q.dropped]), [["r1", false], ["r2", true]]);
  const localize = globalThis.game.i18n.localize;
  globalThis.game.i18n.localize = (key, data) => (data?.books ? data.books : localize(key, data));
  t.after(() => { globalThis.game.i18n.localize = localize; });
  assert.equal((await restockOf(sheet)).sources.drew, "Homebrew Armoury · Homebrew Trinkets", "books apart by dots: a title can hold a comma");
  assert.equal(quantities[1].book, "SRD 5.2", "the book that is unticked");
  assert.equal(quantities[1].offReason, "MERCHANT_PRESETS.Shop.Settings.Restock.Sources.Off");
});

test("a restock that drew one good says so in the singular, and one that drew none says that (#251)", async t => {
  const one = openSources(t, { sourced: { restock: { ...SOURCED, count: 1, books: ["Homebrew Armoury"] } } });
  assert.match((await restockOf(one.sheet)).sources.drew, /Sources\.DrewOne$/);
  const none = openSources(t, { sourced: { restock: { count: 0, books: [], goods: [], dropped: [] } } });
  assert.match((await restockOf(none.sheet)).sources.drew, /Sources\.DrewNone$/);
  const before = openSources(t, { sourced: {} });
  assert.equal((await restockOf(before.sheet)).sources.drew, "", "nothing drawn yet to speak of");
  assert.match((await restockOf(before.sheet)).sources.placeholder, /Sources\.Auto$/, "and nothing yet to say blank comes to");
});

/** The shop's shelf as a restock leaves it: the goods drawn from the sources among the table's. */
function shelve(shop, goods, key = "shelfA") {
  shop.flags["merchant-presets"].shelf = "shelfA";
  shop.items.splice(0, shop.items.length, ...goods.map(([name, quantity, drawn = key]) =>
    ({ ...item(name, { quantity, flags: { "merchant-presets": { drawn } } }), name })));
}

test("the quantity list leads with the goods the last restock drew that are still on the shelf, read-only, striped through the lines (#251, design XxxBG)", async t => {
  const { sheet, shop } = openSources(t);
  shelve(shop, [["Scale Hauberk", 1], ["Ironwood Glaive", 3], ["Chain", 9], ["Waxed Satchel", 0], ["Brass Whistle Charm", 6]]);
  const { drawn, quantities } = await restockOf(sheet);
  assert.deepEqual(drawn.map(d => [d.name, d.book, d.quantity, d.alt]), [
    ["Ironwood Glaive", "Homebrew Armoury", 3, false], ["Brass Whistle Charm", "Homebrew Trinkets", 6, true], ["Scale Hauberk", "Homebrew Armoury", 1, false]]);
  assert.deepEqual(quantities.map(q => q.alt), [true, false], "the stripes carry on through the table's lines");
  const hbs = readFileSync(new URL("../templates/parts/settings-tab.hbs", import.meta.url), "utf8");
  const row = hbs.slice(hbs.indexOf("{{#each restock.drawn}}"), hbs.indexOf("{{/each}}", hbs.indexOf("{{#each restock.drawn}}")));
  assert.ok(!row.includes("<input"), "drawn goods have no field");
  for (const pen of ['Sourced {{name}}', '{{name}} name', '{{name}} book', '{{name}} drawn', '{{name}} quantity']) assert.ok(row.includes(`data-pen="${pen}"`), pen);
});

test("a good the other clock drew is not listed, nor any good before the shop has a shelf (#251)", async t => {
  const { sheet, shop } = openSources(t);
  shelve(shop, [["Ironwood Glaive", 3, "shelfA/magic"], ["Scale Hauberk", 1]]);
  assert.deepEqual((await restockOf(sheet)).drawn.map(d => d.name), ["Scale Hauberk"]);
  shop.flags["merchant-presets"].shelf = undefined;
  assert.deepEqual((await restockOf(sheet)).drawn, []);
});

test("the sources row stays when the GM edits a line's formula or New lines: only the table counts (#251 review)", async t => {
  const { sheet } = openSources(t, { restock: { quantities: { r1: "9", r2: "1d2" }, default: "2" } });
  assert.equal((await restockOf(sheet)).sources?.count, 4);
});

test("the sources row and dropped marks are absent with the setting off, on a top-up clock or on the shop's own table (#251)", async t => {
  const off = openSources(t, { on: false });
  const offRestock = await restockOf(off.sheet);
  assert.equal(offRestock.sources, null);
  assert.ok(offRestock.quantities.every(q => !q.dropped));
  const topup = openSources(t, { restock: { mode: "topup" } });
  const topupRestock = await restockOf(topup.sheet);
  assert.equal(topupRestock.sources, null, "sources apply only to a reroll clock");
  assert.ok(topupRestock.quantities.every(q => !q.dropped));
  assert.equal((await restockOf(openSources(t, { restock: { table: OWN_TABLE.uuid, quantities: {} } }).sheet)).sources, null);
});

test("the sources rows are absent where a restock never draws: a table with no shop kind, or a kind no item routes to (#251 review)", async t => {
  for (const name of ["Smith", "Trade Days (Town)", "Dock (Village)", "Stable (Town)", "Temple & Faith Store (City)", "Druidic Store (Town)", "Adventurers' Store (Village)"]) {
    const { sheet } = openSources(t, { name });
    assert.equal((await restockOf(sheet)).sources, null, name);
  }
});

test("the sources field writes sourcesQuantity, and a formula that wouldn't roll is refused as New lines' is (#251, #229)", async t => {
  const { sheet, shop } = openSources(t);
  await change(sheet, { op: "sourcesQuantity" }, { value: "1d4" });
  assert.equal(writtenShop(shop).restock.sources, "1d4");
  globalThis.Roll = StrictRoll;
  t.after(() => { globalThis.Roll = FairRoll; });
  sheet.render = () => {};
  const before = shop.updates.length;
  await change(sheet, { op: "sourcesQuantity" }, { value: "2d" });
  assert.equal(shop.updates.length, before, "nothing is saved");
  const { sources } = await restockOf(sheet);
  assert.deepEqual([sources.value, sources.refused], ["2d", REFUSED]);
  await change(sheet, { op: "sourcesQuantity" }, { value: "" });
  assert.equal((await restockOf(sheet)).sources.refused, null, "blank clears the mark");
});

test("the count field writes sourcesCount, blank puts the default back, a number or a percentage is kept, and anything else is refused where it stands (#251)", async t => {
  const { sheet, shop } = openSources(t);
  await change(sheet, { op: "sourcesCount" }, { value: "7" });
  assert.equal(writtenShop(shop).restock.sourcesCount, 7);
  await change(sheet, { op: "sourcesCount" }, { value: " " });
  assert.equal(writtenShop(shop).restock.sourcesCount, null);
  sheet.render = () => {};
  const before = shop.updates.length;
  for (const value of ["-1", "1.5", "lots", "1d4", "101%", "5 %"]) {
    await change(sheet, { op: "sourcesCount" }, { value });
    assert.equal(shop.updates.length, before, `${value}: nothing is saved`);
    const { sources } = await restockOf(sheet);
    assert.deepEqual([sources.countValue, sources.countRefused], [value, "MERCHANT_PRESETS.Shop.Settings.Restock.NotCount"]);
  }
  await change(sheet, { op: "sourcesCount" }, { value: "0" });
  assert.equal(writtenShop(shop).restock.sourcesCount, 0, "0 is a count");
  assert.equal((await restockOf(sheet)).sources.countRefused, null, "a count that holds clears the mark");
  await change(sheet, { op: "sourcesCount" }, { value: "2.50%" });
  assert.equal(writtenShop(shop).restock.sourcesCount, "2.5%", "a share is kept as the string, normalised");
});

test("the Magic side shows the magic clock's own record, count, rarity and dropped lines (#251)", async t => {
  const { sheet, shop } = openMagic(t, { ...MAGIC, sources: "1", sourcesCount: 1, sourcesRarity: "veryRare" });
  shop.flags["merchant-presets"].sourced = { restock: SOURCED, magic: { count: 3, books: ["Homebrew Wonders"], goods: [], dropped: [{ id: "m2", book: "Merchant Goods" }] } };
  globalThis.game.settings.values.stockFromSources = true;
  t.after(() => { delete globalThis.game.settings.values.stockFromSources; });
  sheet.render = () => {};
  await act(sheet, "restockClock", { clock: "magic" });
  const restock = await restockOf(sheet);
  assert.equal(restock.sources.field, false, "no formula field: a magic find is always one copy");
  assert.equal(restock.sources.value, "1");
  assert.deepEqual([restock.sources.countValue, restock.sources.placeholder, restock.sources.count, restock.sources.books],
    ["1", "MERCHANT_PRESETS.Shop.Settings.Restock.Sources.Auto", 3, ["Homebrew Wonders"]], "a record with no pool: auto");
  assert.deepEqual(restock.sources.rarity.options.map(o => [o.id, o.selected]), [["", false], ["veryRare", true], ["legendary", false]]);
  assert.match(restock.sources.rarity.current, /Rarity\.veryRare$/);
  assert.deepEqual(restock.quantities.map(q => [q.id, !!q.dropped, q.book]), [["m1", false, undefined], ["m2", true, "Merchant Goods"]]);
  await change(sheet, { op: "sourcesQuantity" }, { value: "1d2" });
  assert.equal(writtenShop(shop).magic.sources, "1d2");
  assert.equal(writtenShop(shop).restock.sources ?? null, null, "the everyday clock untouched");
});

test("the highest rarity shows the tier's own while unset, and only the magic side has it (#251, design AOQGD)", async t => {
  const { sheet, shop } = openMagic(t, { ...MAGIC });
  shop.flags["merchant-presets"].sourced = { restock: SOURCED, magic: SOURCED };
  globalThis.game.settings.values.stockFromSources = true;
  t.after(() => { delete globalThis.game.settings.values.stockFromSources; });
  sheet.render = () => {};
  await act(sheet, "restockClock", { clock: "magic" });
  const { rarity } = (await restockOf(sheet)).sources;
  assert.match(rarity.current, /Rarity\.uncommon$/, "a Town's");
  assert.deepEqual(rarity.options.map(o => [o.id, o.label.split(".").at(-1), o.selected]),
    [["", "uncommon", true], ["veryRare", "veryRare", false], ["legendary", "legendary", false]]);
  await change(sheet, { op: "sourcesRarity" }, { value: "legendary" });
  assert.equal(writtenShop(shop).magic.sourcesRarity, "legendary");
  await change(sheet, { op: "sourcesRarity" }, { value: "" });
  assert.equal(writtenShop(shop).magic.sourcesRarity, null, "blank puts the tier's own back");
  await act(sheet, "restockClock", { clock: "restock" });
  assert.equal((await restockOf(sheet)).sources?.rarity ?? null, null);
});
