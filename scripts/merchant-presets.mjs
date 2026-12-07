/**
 * Merchant Presets — the runtime: the shops arriving in a world (migrated, made visitable, their
 * first shelf rolled), restocking on the world clock, the GM-side trade desk the shop window asks,
 * the double-click that opens a shop at its counter, and the listeners that act on a trade
 * (meals, animals, spellcasting).
 */

// First, so its own `init` runs before ours: libWrapper, or its fallback (#166).
import { libWrapper } from "./libwrapper-shim.mjs";
import { FOLLOW_CLOCK_MODES, worldFollowsClock } from "./clock.mjs";
import { accessModeOf, accessOf, accessOwnership, actorInReach, canOpenOn, canVisit } from "./reach.mjs";
import { applyMeal, mealsFeed, NUTRITION_MINIMUM, NUTRITION_MODULE, nutritionOfItem, oneAtATime, snRecordsUse, usageConsumes, weightInPounds } from "./nutrition.mjs";
import { activityEffects, actorEffects, castActivity, castFlavor, castingMessage, castsIn, chatRecipients, spellCard, spellCards }
  from "./casting.mjs";
import { isPreset, keepableItems, listShops, needsWiring, planShop, retiredGoods, rollsOnArrival, TIERS, tierOf } from "./shop.mjs";
import { boughtWith, goodFlag } from "./trade.mjs";
import { categoryFor, lineTotalCp, planTrade, safeShopOf } from "./trade-plan.mjs";
import { isDrainable, keptDay, LEVELS, planCustomersDefault, planDrain, tableAverage } from "./customers.mjs";
import { customersTable, rollDay } from "./customers-world.mjs";
import { activeDeal } from "./deals.mjs";
import { allowedSkills, callable, checkRollMessage, haggleCard, haggleCardView, haggleEnds, resolveCall, validCall } from "./haggle.mjs";
import { coinsFor, effectiveRates } from "./pricing.mjs";
import { DRINK_IDENTIFIERS, partOfDay, shelfCardProperties } from "./shop-view.mjs";
import { bookName, drawable, excluded, holdsClasses, isMagic, planSourcesDefault, propertiesOf, resolveLine, routeOf, sampleSources, scannablePacks } from "./sources.mjs";
import { sourcesKind } from "./shop-settings.mjs";
import { shopFrom, validateShop } from "./schema.mjs";
import {
  adoptDrawn, clockOf, dropsNewMark, dueRestock, initialSchedule, intervalOf, isOpen, isItemLine, lineMemory, openSecondsPerDay, openSpansByDay, planRestock,
  CLOCK_FLAGS, magicKey, moveToMagic, quantityFormula, restockStockFlags, rolledCount, scheduleNext, secondsPerDay
} from "./schedule.mjs";
import {
  bundleResolver, checkParties, CLAIM_HEARTBEAT_MS, claimsTrades, clientOutcome, HAGGLE_QUERY, hookPayload, outcomes, QUERY, QUERY_TIMEOUT_MS,
  RESTOCK_QUERY, SETUP_QUERY, receiptHtml, receiptIcons, recipients, recordedOutcome, resultOf, serial, shouldReclaim, TRADE_HOOK, withRecord,
  worldTerms
} from "./trade-desk.mjs";
import "./shop-sheet.mjs"; // #103: the shop window; self-registers as an actor sheet on import
import { derivedShop, dropStock, hasCurrentShop, isMadeVisitable, isMigratable, isOwnershipChosen, needsMigration, packShopCandidates, planActorUpdate,
  planAutoRestockDefault, planItemUpdates, planTokenMigration, planTokenUpdates, shopSheetOnArrival, shouldForceAutoRestockOff, stockFromRecord,
  tokenNeedsMigration,
  worldHasLegacyShops }
  from "./migrate.mjs";

const MODULE = "merchant-presets";


/** Ids of the shops `setUpShopNow` is building right now: `arrive` leaves them alone. */
const rewiring = new Set();

/** Closed for the rest of the session if the autoRestock-default write
 *  (`applyAutoRestockDefault`, #105) fails: a migration completing while
 *  that write is unconfirmed would erase the "world holds 1.x merchants"
 *  signal before a retry on the next load could read it (#100 review). */
let migrationGateOpen = true;
let autoRestockNoticeShown = false;

const log = (...args) => console.log(`${MODULE} |`, ...args);

/* -------------------------------------------------------------------- rolls */

/**
 * Roll one stock count.
 *
 * Must be async: `Roll#evaluateSync` refuses anything non-deterministic and a
 * DiceTerm reports `isDeterministic === false`, so it throws on every formula
 * here. `allowInteractive: false` keeps a GM who has configured manual dice
 * fulfillment from being asked to physically roll a thousand stock counts.
 */
const rollStock = async formula =>
  rolledCount((await new Roll(formula).evaluate({ allowInteractive: false })).total);

/**
 * Whether an item is the shopkeeper's own kit rather than stock.
 *
 * Merchants carry an SRD stat block, and its gear rides along as ordinary
 * embedded items. The helpers below walk `actor.items` directly and match on
 * name, so without this the mage's own Wand would be treated as merchandise.
 */
const isGear = item =>
  foundry.utils.getProperty(item, "flags.merchant-presets.kind") === "gear";

/* ------------------------------------------------------------------ helpers */

async function ensureFolder(name, type) {
  const existing = game.folders.find(f => f.type === type && f.name === name && !f.folder);
  return existing ?? Folder.implementation.create({ name, type, sorting: "a" });
}

/* ------------------------------------------------------------------ restock */

/** Minutes since midnight, using this calendar's own hour length. */
function minuteOfDay(components) {
  const { minutesPerHour } = game.time.calendar.days;
  return (components.hour * minutesPerHour) + components.minute;
}

/**
 * Keep the shop's own goods off the shopkeeper's back.
 *
 * A merchant's wares live in its inventory, so a shopkeeper is carrying every
 * barrel and anvil on the shelves —
 * 14,775 lb for a city stable, against a capacity of 240. dnd5e ignores this
 * until a world turns encumbrance on, and then the shopkeeper is Exceeding
 * Carrying Capacity for good, which in the 2024 rules means Speed 0.
 *
 * The stock is the shop, so it stays on the actor; cancel its weight instead: an effect raising the thresholds by exactly what
 * the shop holds, leaving the shopkeeper's own kit to count normally. Off by
 * default, because dnd5e ships encumbrance off and then none of this bites.
 *
 * `encumbrance.value` is the system's own total, currency included, so the
 * shop's till is cancelled along with its goods — both belong to the shop
 * rather than to whoever minds it.
 *
 * @param {Actor} actor
 * @returns {Promise<boolean>} whether the effect was added, changed or removed
 */
async function syncStockWeight(actor) {
  const existing = actor.effects.find(e => e.getFlag(MODULE, "stockWeight"));

  if (!game.settings.get(MODULE, "ignoreStockWeight")) {
    if (!existing) return false;
    await existing.delete();
    return true;
  }

  const base = CONFIG.DND5E.encumbrance.baseUnits;
  const units = (base[actor.type] ?? base.default)[
    game.settings.get("dnd5e", "metricWeightUnits") ? "metric" : "imperial"];
  const carried = actor.system.attributes?.encumbrance?.value ?? 0;
  // Contained items are already outside the system's own sum; skipping them
  // here too keeps this the exact complement of what it measured.
  const personal = actor.items
    .filter(i => !i.container && isGear(i))
    .reduce((w, i) => w + (i.system.totalWeightIn?.(units) ?? 0), 0);
  const shop = Math.max(0, Math.ceil(carried - personal));

  // These bonuses are roll formulas, so ADD appends rather than replaces and a
  // leading "+" keeps the result a valid formula — "10" from another module
  // becomes "10+700", which simplifyBonus evaluates to 710 rather than losing
  // one of them.
  const changes = [{
    key: "system.attributes.encumbrance.bonuses.overall",
    mode: CONST.ACTIVE_EFFECT_MODES.ADD,
    value: `+${shop}`
  }];

  if (existing) {
    if (existing.changes[0]?.value === changes[0].value && !existing.disabled) return false;
    await existing.update({ changes, disabled: false });
    return true;
  }

  await actor.createEmbeddedDocuments("ActiveEffect", [{
    name: "Shop stock (not carried)",
    img: "icons/commodities/currency/coins-assorted-mix-copper-silver-gold.webp",
    description: "<p>The shop's goods and till sit in this actor's inventory. This cancels their "
      + "weight, so only the shopkeeper's own equipment counts against their carrying capacity.</p>",
    changes,
    flags: { [MODULE]: { stockWeight: true } }
  }]);
  return true;
}

/**
 * Apply the stock-weight setting across every merchant already in the world.
 * @returns {Promise<number>} how many actors changed
 */
async function syncStockWeightAll() {
  if (!game.user.isGM) return 0;
  let n = 0;
  for (const actor of game.actors) {
    if (!isPreset(actor)) continue;
    try { if (await syncStockWeight(actor)) n++; }
    catch (err) { console.error(`${MODULE} | could not set stock weight on "${actor.name}"`, err); }
  }
  return n;
}

/**
 * Let go of goods that name a container the merchant does not hold.
 *
 * The SRD kits ship their contents as items of their own, each carrying the
 * kit's id in `system.container`, and earlier builds stocked Rope, Tinderbox
 * and nine more goods from those copies. dnd5e lists such an item as loose,
 * but the shop window counts it as contained and hides it (#89). Merchants
 * dragged in from those builds still hold the copies.
 *
 * @param {Actor} actor
 * @returns {Promise<number>} how many items were let go
 */
async function releaseStrays(actor) {
  const held = new Set(actor.items.map(i => i.id));
  const updates = actor.items
    .filter(i => i.system?.container && !held.has(i.system.container))
    .map(i => ({ _id: i.id, "system.container": null }));
  if (updates.length) await actor.updateEmbeddedDocuments("Item", updates);
  return updates.length;
}

/**
 * Let go of stray kit ids across every merchant already in the world.
 * @returns {Promise<number>} how many merchants changed
 */
async function releaseStraysAll() {
  if (game.users.activeGM !== game.user) return 0;     // one GM does the writing
  let n = 0;
  for (const actor of game.actors) {
    if (!isPreset(actor)) continue;
    try { if (await releaseStrays(actor)) n++; }
    catch (err) { console.error(`${MODULE} | could not release strays on "${actor.name}"`, err); }
  }
  return n;
}

/**
 * Let go of the goods this module no longer ships (#243) on one shop: its world stock table's
 * lines for them, its line dice for lines its table no longer has, and their copies on its shelf.
 * Left on the table, a dropped good stops the shop restocking for good (`drawsFor`). A stock table
 * still in the pack is current. Nothing is let go while the goods pack isn't loaded, and no dice
 * while the shop's table can't be read.
 *
 * @param {Actor} actor
 * @returns {Promise<boolean>} whether anything was let go
 */
async function retireGoods(actor) {
  const index = game.packs?.get(`${MODULE}.goods`)?.index;
  const shop = safeShopOf(actor);
  if (!index || !shop) return false;
  let changed = 0;
  // Each clock's table and dice (#234 review): a GM's own magic table holds goods too.
  for (const clock of clocksOf(shop)) {
    const config = clockOf(shop, clock);
    const table = config.table ? await fromUuid(config.table).catch(() => null) : null;
    const { resultIds, itemIds, diceIds: lines } = retiredGoods([...(table?.results ?? [])], [...actor.items],
      id => index.has(id), config.quantities);
    // Without a table to read, which dice are dead can't be told: they wait for it.
    const diceIds = table ? lines : [];
    if (resultIds.length && !table.pack) await table.deleteEmbeddedDocuments("TableResult", resultIds);
    if (diceIds.length) await actor.update(Object.fromEntries(diceIds.map(id => [`flags.${MODULE}.shop.${clock}.quantities.-=${id}`, null])));
    if (itemIds.length) await actor.deleteEmbeddedDocuments("Item", itemIds);
    changed += resultIds.length + itemIds.length + diceIds.length;
  }
  return changed > 0;
}

/**
 * Let go of goods no longer shipped across every one of our shops in the world.
 * @returns {Promise<number>} how many shops changed
 */
async function retireGoodsAll() {
  if (game.users.activeGM !== game.user) return 0;     // one GM does the writing
  let n = 0;
  for (const actor of game.actors) {
    if (!isPreset(actor)) continue;
    try { if (await retireGoods(actor)) n++; }
    catch (err) { console.error(`${MODULE} | could not let go of retired goods on "${actor.name}"`, err); }
  }
  return n;
}

/** A restock interval as a whole number of days, rolling a dice formula; null for "never". */
async function daysOf(every) {
  const interval = intervalOf(every);
  if (!interval) return null;
  return interval.days ?? rollStock(interval.formula);
}

/** Shops already warned this session that their table doesn't resolve: once each, not every tick. */
const unresolvedWarned = new Set();

/**
 * The names of the items a stock table's lines point to: what adoption stamps
 * as drawn. The documents' own names, as the shelf carries them, not the
 * results' labels, which a GM's own table may word differently. Null while
 * any line's document can't be found: adopting by a guessed name could leave
 * that line's copy unstamped for good (#135 review).
 */
async function lineNames(table) {
  const names = [];
  for (const result of table.results ?? []) {
    if (!isItemLine(result)) continue;
    // The pack's index has the name, without loading the document: a world's first tick adopts
    // every shop at once, and loading each line made that take seconds per shop (#105 live run).
    let entry = null;
    try { entry = fromUuidSync(result.documentUuid, { strict: false }); } catch { /* not indexed */ }
    const doc = entry?.name ? entry : await fromUuid(result.documentUuid).catch(() => null);
    if (!doc) return null;
    names.push(doc.name);
  }
  return names;
}

/* ------------------------------------------------------- your sources (#251) */

/** The index fields routing, filtering and sampling read off a source's items. */
const SOURCE_FIELDS = ["system.type", "system.price", "system.rarity", "system.properties", "system.identifier", "system.quantity"];
const SOURCES_SETTING = "dnd5e.packSourceConfiguration";

/** The ticked packs' indexes, read once a session: per shop, loading them took seconds a shop (#105). */
let sourceCache = null;
/** Shops already warned this session that dropped lines left their shelf empty: once each. */
const emptyWarned = new Set();

// Configure Sources changed: the next restock reads the ticked packs afresh, and the bundles follow
// the boxes, as they follow the setting itself. A world setting is a Setting document, created at
// its first write and updated after; deleted, it falls back to its default.
for (const hook of ["createSetting", "updateSetting", "deleteSetting"]) {
  Hooks.on(hook, setting => {
    // The boxes changed: read the packs afresh, and warn again of a shop they empty.
    if (setting.key === SOURCES_SETTING) { sourceCache = null; emptyWarned.clear(); }
    if (setting.key === SOURCES_SETTING || setting.key === `${MODULE}.stockFromSources`) {
      loadBundles().catch(err => console.error(`${MODULE} | could not index the Item packs' bundles`, err));
    }
  });
}

/**
 * Every Item pack Configure Sources leaves ticked (never ours or the system's), indexed, with the
 * SRD's identifiers to keep its reprints out. Read on first use, kept until Configure Sources changes.
 *
 * @returns {Promise<{config: object, packs: Map<string, {book: string, entries: object[]}>, srdIdentifiers: Set<string>, srdLines: Map<string, {type: string, identifier: string}>}>}
 */
function sourceIndex() {
  // A failed read clears only itself: Configure Sources may have started a newer one meanwhile.
  const read = sourceCache ??= readSources().catch(err => { if (sourceCache === read) sourceCache = null; throw err; });
  return read;
}

/** The collections of the Item packs Configure Sources leaves ticked, never ours or the system's. */
function tickedSources(config) {
  const all = [...(game.packs ?? [])];
  return scannablePacks(all.map(p => ({ collection: p.collection, packageName: p.metadata?.packageName, documentName: p.documentName })), config);
}

/** The name of the book a pack is, as Configure Sources shows it (`bookName`): what Settings says a good came from. */
function bookOf(collection) {
  const pack = game.packs.get(collection);
  const { packageType, packageName, label, flags } = pack?.metadata ?? {};
  return bookName({ packageType, packageName, label: pack?.title ?? label ?? collection,
    packageTitle: game.modules?.get(packageName)?.title, sourceBook: flags?.dnd5e?.sourceBook });
}

async function readSources() {
  const config = game.settings.get("dnd5e", "packSourceConfiguration") ?? {};
  const packs = new Map();
  for (const collection of tickedSources(config)) {
    const pack = game.packs.get(collection);
    // One pack that can't be read is left out, rather than holding up every shop's restock.
    let index;
    try { index = await pack.getIndex({ fields: SOURCE_FIELDS }); }
    catch (err) { console.warn(`${MODULE} | could not read the index of ${collection}; its goods are left out`, err); continue; }
    // dnd5e's index may hand `system.properties` back as an array or a set, and a pack made before
    // dnd5e 3.0 as an object of flags: each becomes an array, so one old pack never stops a restock.
    const entries = [...index].map(e => ({ ...e, system: { ...e.system, properties: propertiesOf(e) } }));
    // A book's class pack (Grim Hollow's class features, Decoctions among them) holds no goods.
    if (holdsClasses(entries)) continue;
    packs.set(collection, { book: bookOf(collection), entries });
  }
  const srd = game.packs.get("dnd5e.equipment24");
  const srdIndex = srd ? await srd.getIndex({ fields: ["system.identifier"] }) : [];
  const srdIdentifiers = new Set([...srdIndex].map(e => e.system?.identifier).filter(Boolean));
  // What each SRD line is, for `resolveLine`, so a restock reads no document to find its book's copy.
  const srdLines = new Map([...srdIndex].map(e => [e.uuid, { type: e.type, identifier: e.system?.identifier ?? "" }]));
  return { config, packs, srdIdentifiers, srdLines };
}

/**
 * Whether `actor`'s `clock` takes part in stocking from the sources, the setting aside: a reroll
 * clock (a top-up one never takes goods away, so sourced ones would pile up) on a shop's table
 * that is still its preset's, whatever formulas the GM edited (`sourcesKind`; a GM's own table
 * is theirs to curate). The preset is the merchant the shop was made from (shop-sheet.mjs
 * `#preset`). Returns the shop kind its table names, when the sources table has a route for it, or null.
 */
async function sourcingKind(actor, shop, clock, config, table) {
  const uuid = shop.source ?? actor._stats?.compendiumSource;
  const merchant = uuid ? await Promise.resolve(fromUuid(uuid)).catch(() => null) : null;
  const raw = merchant?.flags?.[MODULE]?.shop;
  const preset = raw && validateShop(raw).ok ? shopFrom(raw) : null;
  return sourcesKind(config, preset, clock, table.name);
}

/** What a restock of `actor`'s `clock` takes from the sources, or null when it takes nothing (the setting off, or see `sourcingKind`). */
async function sourcesFor(actor, shop, clock, config, table, seed) {
  if (!game.settings.get(MODULE, "stockFromSources")) return null;
  const kind = await sourcingKind(actor, shop, clock, config, table);
  if (!kind) return null;
  // The shop's own count, and on the magic clock how far up the rarities it reaches.
  return { kind, clock, tier: shop.tier, seed, index: await sourceIndex(),
    count: config.sourcesCount ?? null, rarity: clock === "magic" ? config.sourcesRarity ?? null : null };
}

/**
 * The goods from the sources a shop of `kind` sells on this clock: routed to it, not left out, and
 * magic for the magic clock, mundane for the everyday one, each with its book's name.
 */
function sourcedCandidates({ kind, clock, tier, rarity, index }) {
  const candidates = [];
  for (const { book, entries } of index.packs.values()) {
    for (const entry of entries) {
      if (routeOf(entry) !== kind || excluded(entry, { srdIdentifiers: index.srdIdentifiers, tier, rarity })) continue;
      if (isMagic(entry) !== (clock === "magic")) continue;
      candidates.push({ uuid: entry.uuid, name: entry.name, price: entry.system?.price, rarity: entry.system?.rarity ?? "", magic: isMagic(entry), book });
    }
  }
  return candidates;
}

/** A drawn document as the shelf takes it: copied whole, its compendium source recorded as an import would. */
async function drawOf(doc, uuid, formula) {
  const data = doc.toObject();
  // A world item that already records where it came from keeps that source (#135 review).
  data._stats = { ...data._stats, compendiumSource: data._stats?.compendiumSource ?? doc.uuid ?? uuid };
  return { name: doc.name, data, quantity: await rollStock(formula) };
}

/**
 * This restock's draw from a shop's stock table: each line's document, with
 * its compendium source recorded as an import would (stacking, the shelf match
 * and the bundle fallback all read it), and its quantity freshly rolled from
 * the shop's own formula for that line, or its New lines one (#190). Null if any line's document can't be
 * found (the SRD pack not loaded, a world item deleted): a reroll would delete
 * that line's drawn copy and have nothing to replace it with, so the whole
 * restock waits for the table to resolve (#135 review).
 *
 * With `sources` (`sourcesFor`, #251), a line of the system's draws a ticked book's copy when there
 * is one, and a line whose pack Configure Sources leaves unticked is dropped when there is not; then the sample drawn from the sources joins the draw. What
 * it took is noted on `sources.sourced` (`{count, pool, books, goods, dropped}`) for Settings to show: the
 * sourced goods that reach the shelf (in stock, and not named like a good drawn before it, which
 * wins the shelf, schedule.mjs `dedupedByName`) as `goods` (`{name, book}`), their count, the size of the pool they came from and the books'
 * names, and the lines dropped (`{id, book}`, the book being the unticked one). A sourced good whose document has
 * gone is simply left out: it never holds a restock up.
 */
async function drawsFor(table, restock, sources = null) {
  const draws = [];
  const dropped = [];
  const ticked = collection => sources.index.config[collection] !== false;
  const indexes = sources && new Map([...sources.index.packs].map(([collection, { entries }]) =>
    [collection, entries.map(e => ({ id: e._id, type: e.type, identifier: e.system?.identifier ?? "", uuid: e.uuid }))]));
  for (const result of table.results ?? []) {
    if (!isItemLine(result)) continue;
    const id = result.id ?? result._id;
    let uuid = result.documentUuid;
    const pack = /^Compendium\.(.+)\.Item\.[^.]+$/.exec(uuid)?.[1];
    if (sources && pack && (!ticked(pack) || pack.startsWith("dnd5e."))) {
      // The SRD's index says what its line is; Configure Sources doesn't stop fromUuid, so another pack's line is read.
      const own = sources.index.srdLines.get(uuid) ?? await fromUuid(uuid).catch(() => null);
      const line = resolveLine(uuid, { type: own?.type, identifier: own?.system?.identifier ?? own?.identifier ?? "" }, { ticked, indexes });
      if (line.status === "dropped") { dropped.push({ id, book: bookOf(pack) }); continue; }
      uuid = line.uuid;
    }
    const doc = await fromUuid(uuid).catch(() => null);
    if (!doc) {
      console.warn(`${MODULE} | stock table "${table.name}": no document for "${result.name}"; restock skipped`);
      return null;
    }
    draws.push(await drawOf(doc, uuid, quantityFormula(restock, id)));
  }
  if (!sources) return draws;
  const candidates = drawable(sourcedCandidates(sources), { tier: sources.tier, clock: sources.clock, rarity: sources.rarity });
  const books = new Map(candidates.map(c => [c.uuid, c.book]));
  const lines = sampleSources(candidates, { tier: sources.tier, clock: sources.clock, seed: sources.seed, formula: restock.sources ?? null,
    count: sources.count, rarity: sources.rarity });
  const names = new Set(draws.map(d => d.name));
  const goods = [];
  for (const line of lines) {
    const doc = await fromUuid(line.uuid).catch(() => null);
    if (!doc) continue;
    const draw = await drawOf(doc, line.uuid, line.formula);
    if (!names.has(draw.name) && draw.quantity > 0) goods.push({ name: draw.name, book: books.get(line.uuid) });
    names.add(draw.name);
    draws.push(draw);
  }
  sources.sourced = { count: goods.length, pool: candidates.length, books: [...new Set(goods.map(g => g.book))].sort(), goods, dropped };
  return draws;
}

/**
 * A shop's shelf key: what its restocks stamp as `drawn`, so a reroll knows its
 * own goods from ones another shop drew (schedule.mjs `isDrawn`). A random id
 * kept on the shop, not its actor id: a duplicated or re-imported shop carries
 * its items' stamps and this key together, and still knows its own shelf
 * (#135 review). Made once, when the shop is adopted.
 */
const shelfKeyOf = actor => actor.flags?.[MODULE]?.shelf ?? null;
/**
 * Whether user `id` is a player, for `isOwnershipChosen`: a level given to one, Owner included, is
 * the GM's choice; a GM's own entry, or one left for a user deleted since, lets nobody in.
 */
const isPlayer = id => { const user = game.users.get(id); return !!user && !user.isGM; };

/**
 * A shop's restock clocks (#234): the everyday one, and the magic one when it has one. Each keeps
 * its schedule and its last restock under its own flags (schedule.mjs `CLOCK_FLAGS`).
 */
const clocksOf = shop => (shop?.magic ? ["restock", "magic"] : ["restock"]);
/** What a clock stamps its goods with: the shelf key, or its magic key (schedule.mjs `magicKey`). */
const drawnKey = (shelf, clock) => (clock === "magic" ? magicKey(shelf) : shelf);

/**
 * Adopt a shop's shelf, once, before its first native restock: give it a shelf
 * key, and stamp its current table goods with it (schedule.mjs `adoptDrawn`),
 * each clock's table's goods with that clock's key (#234).
 * A shop with a key is adopted
 * already, so a good the GM adds by hand later, under a table line's name,
 * stays theirs.
 *
 * @param {Actor} actor
 * @param {object} shop  its complete config (`safeShopOf`)
 * @returns {Promise<string|null>} the shop's shelf key; null if it can't be
 *   adopted yet (a table missing, or see `lineNames`)
 */
async function adoptOnce(actor, shop) {
  const known = shelfKeyOf(actor);
  if (known) return known;
  const tables = [];
  for (const clock of clocksOf(shop)) {
    const table = await fromUuid(clockOf(shop, clock).table).catch(() => null);
    tables.push({ clock, names: table ? await lineNames(table) : null });
  }
  if (tables.some(t => !t.names)) {
    if (!unresolvedWarned.has(actor.uuid)) {
      unresolvedWarned.add(actor.uuid);
      console.warn(`${MODULE} | "${actor.name}": not every line of its stock table resolves; not restocking it yet`);
    }
    return null;
  }
  const key = foundry.utils.randomID();
  const items = actor.items.map(i => i.toObject());
  const updates = tables.flatMap(({ clock, names }) => adoptDrawn(items, names, drawnKey(key, clock)));
  if (updates.length) await actor.updateEmbeddedDocuments("Item", updates);
  await actor.update({ [`flags.${MODULE}.shelf`]: key });
  return key;
}

/**
 * A magic clock seen for the first time on a shelf adopted before it had one (#234 review, Reset
 * to preset): the goods under its table's lines move onto the magic shelf (schedule.mjs
 * `moveToMagic`). A shop adopted with its magic clock has none to move. False while the magic
 * table can't be read.
 */
async function adoptMagic(actor, shop, shelf) {
  const flags = actor.flags?.[MODULE] ?? {};
  if (flags[CLOCK_FLAGS.magic.schedule] || flags[CLOCK_FLAGS.magic.last] != null) return true;
  const table = await fromUuid(shop.magic.table).catch(() => null);
  const names = table ? await lineNames(table) : null;
  if (!names) return false;
  const updates = moveToMagic(actor.items.map(i => i.toObject()), names, shelf);
  if (updates.length) await actor.updateEmbeddedDocuments("Item", updates);
  return true;
}

/**
 * Restock one shop from its own stock table (#105), off the trade queue's
 * back: a restock and a trade on the same shelf never interleave (#134
 * review). What's replaced is only what a restock drew (`planRestock`); goods
 * the GM added by hand and the shopkeeper's gear stay, and each redrawn line
 * keeps the stock config its shelf item had.
 *
 * @param {Actor} actor
 * @returns {Promise<string[]|null>} the lines it drew or topped up; null if
 *   it couldn't restock at all (no shop config, or its table is gone)
 */
function restock(actor, options = {}) {
  return runTrade(async () => {
    const clock = options.clock ?? "restock";
    const restocked = await restockNow(actor, options);
    // A scheduled shop restocked by hand counts its next due day from today, as a scheduled
    // restock would, or the next opening would reroll the shelf just rolled (#135 review). Only
    // the clock that restocked (#234).
    const key = CLOCK_FLAGS[clock].schedule;
    const state = actor.flags?.[MODULE]?.[key];
    const every = clockOf(safeShopOf(actor) ?? {}, clock)?.every;
    const days = restocked !== null && state ? await daysOf(every) : null;
    if (days != null) {
      await actor.update({ [`flags.${MODULE}.${key}`]: { ...scheduleNext(game.time.worldTime, days, game.time.calendar.days), every } });
    }
    return restocked;
  });
}

/**
 * Turning *Shops stock from your sources* on offers to restock every shop now (#251): a shop
 * dropped from the pack carries its shipped SRD copies until its first restock. `onChange` runs on
 * every client, so only the GM who flipped it is asked (`userId` is the writer); it fires only on
 * a real change, so `value` true is off to on. Each clock that takes part (`sourcingKind`)
 * restocks in turn, as "Restock now" does, on the claiming tab's trade queue; the others are left
 * as they are.
 *
 * @param {boolean} value  the setting's new value
 * @param {string} userId  the user who changed it
 */
async function offerSourcesRestock(value, userId) {
  if (!value || !game.user.isGM || userId !== game.user.id) return;
  const yes = await foundry.applications.api.DialogV2.confirm({
    window: { title: "MERCHANT_PRESETS.Sources.Setting.Name" },
    content: `<p>${game.i18n.localize("MERCHANT_PRESETS.Sources.RestockNow")}</p>`,
    rejectClose: false
  });
  if (!yes) return;
  for (const actor of game.actors) {
    const shop = safeShopOf(actor);
    if (!shop) continue;
    for (const clock of clocksOf(shop)) {
      const config = clockOf(shop, clock);
      const table = config?.table ? await Promise.resolve(fromUuid(config.table)).catch(() => null) : null;
      if (!table || !await sourcingKind(actor, shop, clock, config, table)) continue;
      await requestRestock(actor, { clock }).catch(err => console.error(`${MODULE} | restock of "${actor.name}" failed`, err));
    }
  }
}

/** Restock every clock a shop has (#234), the everyday one first: what arriving in the world rolls. */
async function restockAll(actor, restockWith = restockNow) {
  let restocked = null;
  for (const clock of clocksOf(safeShopOf(actor))) {
    const lines = await restockWith(actor, { clock });
    if (lines) restocked = [...(restocked ?? []), ...lines];
  }
  return restocked;
}

/**
 * Restocks `actor`'s `clock` now (#234: the everyday one unless it's magic). `at` is when the
 * restock happened: the opening a scheduled one was due at, even when the clock caught up with it
 * later, or now. A shop's first roll, from whichever caller,
 * brings nothing back in stock (#152): one that's still fresh pack data (`needsWiring`) with no
 * shelf key yet has never been drawn (#153). A shop that sold out entirely keeps its key, and one
 * a 1.x world wired to its own table was drawn there (#158 review).
 */
async function restockNow(actor, { at = game.time.worldTime, clock = "restock" } = {}) {
  const raw = actor.flags?.[MODULE]?.shop;
  const shop = safeShopOf(actor);
  const config = shop ? clockOf(shop, clock) : null;
  if (!config?.table) return null;
  const table = await fromUuid(config.table).catch(() => null);
  if (!table) {
    console.warn(`${MODULE} | "${actor.name}": its stock table ${config.table} is gone; nothing restocked`);
    return null;
  }
  // A clock's first roll on fresh pack data brings nothing back: the everyday one before the shelf
  // has a key, the magic one before it has ever restocked (it rolls after the everyday one, #234).
  const rolledBefore = clock === "magic" ? actor.flags?.[MODULE]?.magicLastRestockAt != null : shelfKeyOf(actor) != null;
  const markNew = rolledBefore || !needsWiring(actor);
  const shelf = await adoptOnce(actor, shop);
  if (!shelf || (clock === "magic" && !await adoptMagic(actor, shop, shelf))) return null;
  const drawnBy = drawnKey(shelf, clock);

  const items = actor.items.map(i => i.toObject());
  const sources = await sourcesFor(actor, shop, clock, config, table, `${shelf}/${clock}/${at}`);
  const draws = await drawsFor(table, config, sources);
  if (!draws) return null;
  if (sources && !draws.length && sources.sourced.dropped.length && !emptyWarned.has(actor.uuid)) {
    emptyWarned.add(actor.uuid);
    ui.notifications.warn(game.i18n.localize("MERCHANT_PRESETS.Sources.EmptyShop", { shop: actor.name }));
  }
  const record = actor.flags?.[MODULE]?.itemFlags ?? {};
  // What the shelf says of each line now, over what it said at earlier restocks: a line that
  // left the shelf comes back with the GM's settings (schedule.mjs `lineMemory`).
  const memory = lineMemory(actor.flags?.[MODULE]?.lines, items, drawnBy);
  const remembered = new Map(memory.map(line => [line.name, line]));
  const plan = planRestock(raw, items, draws, {
    purse: actor.flags?.[MODULE]?.purse,
    currentGp: actor.system?.currency?.gp,
    stockFlags: restockStockFlags(items, draws, name => remembered.get(name)?.stock ?? stockFromRecord(record[name]), drawnBy),
    containers: actor.flags?.[MODULE]?.containers ?? {},
    drawnBy,
    clock,
    at,
    markNew
  });
  // Noted before anything is deleted: a restock that fails part-way still has each line's settings.
  await actor.update({ [`flags.${MODULE}.lines`]: memory });
  // Updates first: they move goods out of a container before it's deleted (#153).
  if (plan.updates.length) await actor.updateEmbeddedDocuments("Item", plan.updates);
  if (plan.deletes.length) await actor.deleteEmbeddedDocuments("Item", plan.deletes);
  if (plan.creates.length) await actor.createEmbeddedDocuments("Item", plan.creates);
  // The till; when the shelf was last restocked, whatever did it, for Settings' Last restock; and
  // when it last brought fresh stock, for the shop window's "Fresh stock today" (#145, #152): not a
  // shop's first roll, nor one that brought back nothing players can see. One update, so open
  // windows render the new shelf with its chip at once.
  await actor.update({
    ...(plan.currency != null ? { "system.currency.gp": plan.currency } : {}),
    [`flags.${MODULE}.${CLOCK_FLAGS[clock].last}`]: at,
    // What came from the sources (#251), for Settings → Restock to show.
    // A restock that took nothing leaves no record of an older one for Settings to show.
    ...(sources ? { [`flags.${MODULE}.sourced.${clock}`]: sources.sourced }
      : actor.flags?.[MODULE]?.sourced?.[clock] ? { [`flags.${MODULE}.sourced.-=${clock}`]: null } : {}),
    ...(markNew && plan.fresh ? { [`flags.${MODULE}.restockedAt`]: at } : {})
  });
  await syncStockWeight(actor);        // the shelf and the till have both just moved
  return plan.restocked;
}

/**
 * One shop's turn on the clock: seen for the first time, it's adopted and
 * scheduled (no restock); due (`dueRestock`), it restocks and is scheduled
 * again from that opening.
 *
 * @returns {Promise<string[]|null>} the lines restocked, or null if it wasn't due
 */
async function scheduleShop(actor, now, previous, calendar, { restocks = true, level = 0 } = {}) {
  if (!restocks) {
    await drainShop(actor, previous, now, calendar, level);
    return null;
  }
  const raw = actor.flags[MODULE].shop;
  const shop = safeShopOf(actor);
  const dues = [];
  for (const clock of clocksOf(shop)) {
    const key = CLOCK_FLAGS[clock].schedule;
    let state = actor.flags[MODULE][key];
    if (!state) {
      await scheduleFirst(actor, now, calendar, clock);
      continue;
    }
    // The GM changed the interval since it was scheduled: count the new one from the last restock,
    // rather than waiting out the old due date (#135 review).
    const every = shop ? clockOf(shop, clock)?.every : undefined;
    if (every !== undefined && state.every !== undefined && state.every !== every) {
      const days = await daysOf(every);
      if (days != null) {
        state = { ...scheduleNext(state.lastRestock, days, calendar), every };
        await actor.update({ [`flags.${MODULE}.${key}`]: state });
      }
    }
    const due = dueRestock(raw, state, previous, now, calendar, clock);
    if (due.due) dues.push({ ...due, clock });
  }
  // Unscheduled (no table, or it never restocks) is no reason for nobody to shop there (#226 review).
  if (!dues.length) {
    await drainShop(actor, previous, now, calendar, level);
    return null;
  }
  // Other customers shop up to each restock, and again from it (#226): a shop restocked at dawn
  // has lost stock by dusk. Both clocks due at once restock in the order they fell due (#234).
  dues.sort((a, b) => a.at - b.at);
  let from = previous;
  let restocked = null;
  for (const due of dues) {
    await drainShop(actor, from, due.at, calendar, level);
    from = due.at;
    const lines = await restockNow(actor, { at: due.at, clock: due.clock });
    // Couldn't run (its table or a line's document is missing): still due, so the next opening
    // tries again, rather than the shop skipping a whole cycle.
    if (lines === null) continue;
    const days = await daysOf(due.nextEvery);
    await actor.update({ [`flags.${MODULE}.${CLOCK_FLAGS[due.clock].schedule}`]: { ...scheduleNext(due.at, days ?? 1, calendar), every: due.nextEvery } });
    log(`"${actor.name}": ${due.clock === "magic" ? "magic" : "everyday"} restock`);
    restocked = [...(restocked ?? []), ...lines];
  }
  await drainShop(actor, from, now, calendar, level);
  return restocked;
}

/** A shop's `clock` seen by the clock for the first time: adopted and scheduled, no restock. */
async function scheduleFirst(actor, now, calendar, clock = "restock") {
  const shop = safeShopOf(actor);
  const config = shop ? clockOf(shop, clock) : null;
  const days = config ? await daysOf(config.every) : null;
  if (days == null || !config.table) return;
  // No table yet (repointed, or its pack not loaded): try again next tick. Scheduling it now
  // would skip the adoption, and its first restock would add a second shelf.
  const shelf = await adoptOnce(actor, shop);
  if (!shelf || (clock === "magic" && !await adoptMagic(actor, shop, shelf))) return;
  await actor.update({ [`flags.${MODULE}.${CLOCK_FLAGS[clock].schedule}`]: { ...initialSchedule(now, days, calendar), every: config.every } });
}

/**
 * Restock every shop whose due day's opening fell between `previous` and
 * `worldTime` (#105), one at a time on the trade queue.
 *
 * @param {number} worldTime  The new world time.
 * @param {number} previous   The world time last processed.
 * @returns {Promise<number>} how many shops were restocked
 */
async function scheduledRestocks(worldTime, previous, options = {}) {
  const calendar = game.time.calendar.days;
  const restocked = [];
  for (const actor of game.actors) {
    if (!actor.flags?.[MODULE]?.shop || actor.pack) continue;
    try {
      const lines = await runTrade(() => scheduleShop(actor, worldTime, previous, calendar, options));
      if (lines?.length) restocked.push(actor.name);
    } catch (err) {
      console.error(`${MODULE} | could not restock "${actor.name}"`, err);
    }
  }
  if (restocked.length) {
    log(`restocked ${restocked.length}: ${restocked.join(", ")}`);
    ui.notifications.info(`Merchant Presets: ${restocked.length} shop(s) restocked for the new day.`);
  }
  return restocked.length;
}

/* ---------------------------------------------------------------- other customers (#226) */

/**
 * What other customers bought from `actor` between `from` and `to` (#226): stock leaves the shelf
 * over the hours it was open, and the coin goes into the till. Each open day rolls its kind of
 * day once; today's is kept on the shop, for its window and for a GM to override. Nothing is
 * written unless something sold or the day changed.
 */
async function drainShop(actor, from, to, calendar, level) {
  if (!level) return;
  const shop = safeShopOf(actor);
  const shelf = shelfKeyOf(actor);
  if (!shop || !shelf) return;
  const state = actor.flags[MODULE].customers ?? {};
  const start = Math.max(from, state.drainedTo ?? from);
  const spans = openSpansByDay(shop.hours, start, to, calendar);
  if (!spans.length) return;
  const world = worldTerms(key => game.settings.get(MODULE, key));
  const items = actor.items.map(i => i.toObject());
  // Nothing on the shelf they could buy: no table to fetch, no day to roll (#226 review).
  if (!items.some(i => isDrainable(i, { drawnBy: shelf, infiniteStock: world.infiniteStock }))) return;
  const table = await customersTable(shop);
  const today = Math.floor(to / secondsPerDay(calendar));
  let kept = state.day ?? null;
  let rolledToday = false;
  for (const span of spans) {
    const known = kept?.index === span.day ? kept.override ?? kept.rolled : null;
    if (known) span.result = known;
    else {
      span.result = await rollDay(table);
      // A day the GM set back to As rolled before it was ever rolled keeps the roll it now gets.
      if (span.day === today) {
        kept = { index: today, rolled: span.result, override: kept?.index === today ? kept.override ?? null : null };
        rolledToday = true;
      }
    }
  }
  const currencies = CONFIG.DND5E.currencies;
  const plan = planDrain({
    items, spans, perDay: openSecondsPerDay(shop.hours, calendar), from: start,
    tier: shop.tier, average: table ? tableAverage(table.results) : null, level, drawnBy: shelf, infiniteStock: world.infiniteStock,
    priceCpOf: (item, stock, quantity) => lineTotalCp(item, effectiveRates(world.rates, shop.terms, categoryFor(item, stock)).sellsAt.rate,
      stock.bundle, quantity, currencies)
  });
  const sold = plan.updates.length || plan.deletes.length;
  if (!sold && !rolledToday) return;
  if (plan.updates.length) await actor.updateEmbeddedDocuments("Item", plan.updates);
  if (plan.deletes.length) await actor.deleteEmbeddedDocuments("Item", plan.deletes);
  const coins = !world.infinitePurse && plan.earnedCp > 0 ? coinsFor(plan.earnedCp, currencies) : {};
  await actor.update({
    ...Object.fromEntries(Object.entries(coins).map(([k, n]) => [`system.currency.${k}`, (actor.system.currency?.[k] ?? 0) + n])),
    // The GM's Today pick as it stands now: the window may have written one while this ran.
    [`flags.${MODULE}.customers`]: { drainedTo: to, day: keptDay(actor.flags[MODULE].customers?.day ?? null, kept) }
  });
  if (sold) {
    await syncStockWeight(actor);
    log(`"${actor.name}": other customers bought ${plan.sold.map(s => `${s.quantity} ${s.name}`).join(", ")}`);
  }
}

/**
 * Wire restocking to the world clock. Only the active GM acts, and of their
 * tabs only the one that claims trades (`registerTradeDesk`), so two GMs or
 * two tabs restock once. It picks up from the last world time it processed
 * (`lastRestockTime`, which only it writes), so a stretch of clock that passed
 * while no tab held the claim (a handoff) is still gone through, not skipped
 * (#135 review). The switch is read on every tick: the migration can turn it
 * off mid-session when a 1.x merchant arrives.
 */
function registerRestock() {
  // "Never run" (0) starts from now, or the first tick would see a jump of the
  // whole world time and restock every shop at once.
  const loadedAt = game.time.worldTime;

  Hooks.on("updateWorldTime", async worldTime => {
    const restocks = game.settings.get(MODULE, "autoRestock");
    const level = LEVELS[game.settings.get(MODULE, "otherCustomers")] ?? 0;
    if (!restocks && !level) return;
    if (game.users.activeGM !== game.user || !claimsTrades(tradeClaim(), thisTab())) return;
    // Not without a clock (#149): a restock happens by hand, with Restock now. The time passed is
    // still marked gone through, so following the clock again doesn't replay it (#161 review).
    if (!worldFollowsClock()) {
      if (worldTime !== game.settings.get(MODULE, "lastRestockTime")) await game.settings.set(MODULE, "lastRestockTime", worldTime);
      return;
    }
    const from = game.settings.get(MODULE, "lastRestockTime") || loadedAt;
    if (worldTime === from) return;
    await game.settings.set(MODULE, "lastRestockTime", worldTime);
    // Rewinding the clock should not trigger a day's worth of restocks.
    if (worldTime > from) await scheduledRestocks(worldTime, from, { restocks, level });
  });
  // The switch is read per tick, so it can change mid-session; this only says how the world loaded.
  if (game.settings.get(MODULE, "autoRestock")) {
    log(worldFollowsClock() ? `automatic restocking active on the ${game.time.calendar.name ?? "world"} calendar`
      : "automatic restocking waits: shops don't follow the world clock");
  }
}

/* ---------------------------------------------------------------- nutrition */

/**
 * Teach Simple Nutrition 5e that ale and wine are drinks.
 *
 * Its water check is `WATER_IDENTIFIERS.has(item.system.identifier)`, read from
 * a live Set at call time, so adding our identifiers is enough — no patching.
 * The trade-off is forced by that module's own design: `getFoodCandidates`
 * rejects anything in the same Set, so a drink counts as water *instead of*
 * food, never both. From 1.2 each is worth its weight × WATER_GALLONS_PER_POUND
 * (a 0.5 lb mug of ale is 1/16 gallon); 1.0 and 1.1 count a pint per drink
 * (WATER_ITEM_AMOUNT). A Medium creature needs a gallon a day.
 */
async function registerDrinks() {
  if (!game.modules.get(NUTRITION_MODULE)?.active) return;
  if (!game.settings.get(MODULE, "drinksHydrate")) return;
  try {
    const url = foundry.utils.getRoute(`modules/${NUTRITION_MODULE}/scripts/config.mjs`);
    const cfg = await import(url);
    if (!(cfg?.WATER_IDENTIFIERS instanceof Set)) {
      throw new Error("WATER_IDENTIFIERS is not a Set — Simple Nutrition's config has changed shape");
    }
    for (const id of DRINK_IDENTIFIERS) cfg.WATER_IDENTIFIERS.add(id);
    log(`ale and wine now count as hydration (${DRINK_IDENTIFIERS.join(", ")})`);
  } catch (err) {
    console.warn(`${MODULE} | could not register drinks with ${NUTRITION_MODULE};`
      + " ale and wine will count as food instead", err);
  }
}

/** Can we feed characters through the active Simple Nutrition? (nutrition.mjs `mealsFeed`) */
const nutritionFeeds = () => mealsFeed(game.modules.get(NUTRITION_MODULE), foundry.utils.isNewerVersion);

/** Tell the GM once, at load, when a Simple Nutrition too old to feed is why meals do nothing. */
function warnOutdatedNutrition() {
  const sn = game.modules.get(NUTRITION_MODULE);
  if (!sn?.active || nutritionFeeds()) return;
  if (!game.settings.get(MODULE, "mealsFeed") && !game.settings.get(MODULE, "activityFeeds")) return;
  ui.notifications.warn(`Merchant Presets feeds characters through Simple Nutrition 5e ${NUTRITION_MINIMUM} `
    + `or later, but ${sn.version} is installed. Update it; until then meals and food eaten from the sheet `
    + "are not recorded.", { permanent: true });
}

/* -------------------------------------------------------------------- meals */

/**
 * Offer to eat a meal the moment it is bought.
 *
 * Meals are services: paying for one hands nothing over, because
 * the eating happens at the inn's table. Simple Nutrition 5e can only feed a
 * character from an item in their inventory, so without this the meal would
 * be money for nothing. Instead, when a preset merchant sells a good carrying
 * a `nutrition` flag, the buyer is asked whether to eat it now, and saying
 * yes credits today's food and water the way that module's own Eat dialog
 * would (see scripts/nutrition.mjs for the arithmetic, and the imports below
 * for its state helpers and condition ids). The flag is the whole contract, so
 * a meal copied onto a tavern of your own works the same way.
 *
 * Every client hears a trade (see `registerTradeListeners`); only the client
 * that asked for it acts, so one purchase gets one prompt. Players own their
 * own characters, so the flag write and the condition toggle need no GM. The
 * meal arrives as plain data (scripts/trade.mjs, #48).
 *
 * @param {import("./trade.mjs").ShopTrade} trade
 * @param {{askedHere: boolean}} where
 */
async function offerMeals(trade, { askedHere }) {
  if (!askedHere || trade.kind !== "buy") return;
  if (!nutritionFeeds()) return;
  if (!game.settings.get(MODULE, "mealsFeed")) return;
  const buyer = await fromUuid(trade.buyerUuid);
  if (buyer?.type !== "character") return;

  for (const entry of boughtWith(trade, "nutrition")) {
    await eatMeal(buyer, entry.item, entry.quantity)
      .catch(err => console.error(`${MODULE} | could not apply ${entry.item?.name}`, err));
  }
}

async function eatMeal(actor, item, quantity) {
  const base = `modules/${NUTRITION_MODULE}/scripts`;
  const [cfg, sn] = await Promise.all([
    import(foundry.utils.getRoute(`${base}/config.mjs`)),
    import(foundry.utils.getRoute(`${base}/nutrition/actor.mjs`))
  ]);
  for (const fn of ["getNutritionState", "setNutritionState", "getNutritionNeeds", "formatNutritionAmount"]) {
    if (typeof sn[fn] !== "function") throw new Error(`Simple Nutrition no longer exports ${fn}`);
  }

  const nutrition = goodFlag(item, "nutrition");
  const needs = sn.getNutritionNeeds(actor);
  const food = nutrition.food * quantity;
  const water = nutrition.water * quantity;
  const parts = [];
  if (food) parts.push(`Food ${sn.formatNutritionAmount("food", food)}${food >= needs.food ? " (a full day)" : ""}`);
  if (water) parts.push(`Drink ${sn.formatNutritionAmount("water", water)}${water >= needs.water ? " (a full day)" : ""}`);
  const label = quantity > 1 ? `${quantity} × ${item.name}` : item.name;

  const eat = await foundry.applications.api.DialogV2.confirm({
    window: { title: "Eat now?" },
    content: `<p>${actor.name} bought <strong>${label}</strong>. Eat it here?</p><p>${parts.join(" · ")}</p>`,
    yes: { label: "Eat", icon: "fa-solid fa-utensils" },
    no: { label: "Not now" },
    rejectClose: false
  });
  if (!eat) return;

  const result = await creditMeal(actor, cfg, sn, nutrition, quantity);
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor }),
    content: `<p><strong>${actor.name}</strong> eats: ${label}.</p><p>${parts.join(" · ")}</p>`
  });
  log(`${actor.name} ate ${label}: today's tally food ${result.state.food}, water ${result.state.water} (days)`);
}

/**
 * Add what was eaten to the actor's day in Simple Nutrition, clearing any
 * condition it now satisfies. Queued per actor (see oneAtATime): the tally is
 * read only once an earlier credit's write has landed, so two quick uses
 * cannot erase each other (#44). The condition check sits inside the queue
 * too, so a credit that clears Malnourished is seen by the next.
 */
function creditMeal(actor, cfg, sn, nutrition, quantity) {
  return oneAtATime(actor.uuid, async () => {
    const has = {
      malnourished: actor.hasConditionEffect(cfg.CONDITION_EFFECT_MALNOURISHED),
      dehydrated: actor.hasConditionEffect(cfg.CONDITION_EFFECT_DEHYDRATED)
    };
    const result = applyMeal(sn.getNutritionState(actor), sn.getNutritionNeeds(actor), nutrition, quantity, has);
    await sn.setNutritionState(actor, result.state);
    if (result.clearMalnutrition) await actor.toggleStatusEffect(cfg.CONDITION_MALNUTRITION, { active: false });
    if (result.clearDehydration) await actor.toggleStatusEffect(cfg.CONDITION_DEHYDRATION, { active: false });
    return result;
  });
}

/* ------------------------------------------------------- eating by activity */

/**
 * Count a good eaten or drunk through its own Consume activity.
 *
 * Simple Nutrition 5e only records nutrition from its own dialog; it watches
 * no item-use hook, so using the activity on a bottle of wine from the sheet
 * empties the bottle and feeds nobody (#19). This listens to
 * `dnd5e.postUseActivity`, which fires only on the using client — the one
 * that owns the character — and records what Simple Nutrition would have for
 * the same item, by its own rules. Scoped to this module's goods: every other
 * item is Simple Nutrition's business (Kapuzenjoe/simple-nutrition-5e#4).
 * From 1.1 Simple Nutrition records a use itself when its usage dialog's
 * Nutrition choice is set, so such a use is left to it (snRecordsUse, #316).
 *
 * dnd5e has already consumed the use and reduced the quantity by the time
 * this fires; a use with consumption unticked is not a meal.
 */
async function countActivityMeal(activity, usageConfig) {
  const item = activity?.item;
  const actor = item?.actor;
  if (!actor || actor.type !== "character") return;
  if (!item.getFlag(MODULE, "kind")) return;                // our goods only
  if (!nutritionFeeds()) return;
  if (!game.settings.get(MODULE, "activityFeeds")) return;
  if (!usageConsumes(usageConfig)) return;
  if (snRecordsUse(usageConfig)) return;                   // its own dialog choice counts it (#316)

  const base = `modules/${NUTRITION_MODULE}/scripts`;
  const [cfg, sn] = await Promise.all([
    import(foundry.utils.getRoute(`${base}/config.mjs`)),
    import(foundry.utils.getRoute(`${base}/nutrition/actor.mjs`))
  ]);
  const nutrition = nutritionOfItem({
    type: item.type,
    consumableType: item.system.type?.value,
    identifier: item.system.identifier,
    weightLb: weightInPounds(item.system.weight?.value ?? 0, item.system.weight?.units ?? "lb",
      game.dnd5e.utils.convertWeight, game.system.version, foundry.utils.isNewerVersion)
  }, cfg);
  if (!nutrition) return;

  const result = await creditMeal(actor, cfg, sn, nutrition, 1);
  const what = nutrition.water
    ? `Drink ${sn.formatNutritionAmount("water", nutrition.water)}`
    : `Food ${sn.formatNutritionAmount("food", nutrition.food)}`;
  ui.notifications.info(`${item.name} counted for ${actor.name}: ${what}`);
  log(`${actor.name} consumed ${item.name} by activity: today's tally food ${result.state.food}, `
    + `water ${result.state.water} (days)`);
}

function registerActivityMeals() {
  Hooks.on("dnd5e.postUseActivity", (activity, usageConfig) => {
    countActivityMeal(activity, usageConfig).catch(err => console.error(`${MODULE} |`, err));
  });
}

/* ------------------------------------------------------------------ animals */

const ANIMAL_FOLDER = "Purchased Animals";

/**
 * Put a bought animal in the world.
 *
 * The SRD has no animal items: a riding horse is a stat block in
 * dnd5e.actors24, the pack the shopkeepers are statted from. The goods the
 * stables sell are therefore loot placeholders at the SRD price, each carrying
 * an `actor` flag naming its stat block. When one is bought, the stat block is
 * copied into the world — one actor per animal, in a "Purchased Animals"
 * folder, owned by whoever owns the buying character — and the loot item
 * becomes the bill of sale, linking to the creatures it stands for.
 *
 * Every trade runs through a GM, so one is always online; the client that
 * carried the trade out does the creating, which players are not allowed to.
 * Nothing is placed on a scene: the GM drags the animal in from the sidebar.
 * Selling the deed back is money only — the animal stays for the GM to deal
 * with, since deleting actors unasked is not this module's business.
 *
 * @param {import("./trade.mjs").ShopTrade} trade
 * @param {{carriedOut: boolean}} where
 */
async function deliverAnimals(trade, { carriedOut }) {
  if (!carriedOut) return;
  if (!game.settings.get(MODULE, "animalsSpawn")) return;
  const bought = boughtWith(trade, "actor");
  if (!bought.length) return;

  const buyer = await fromUuid(trade.buyerUuid);
  const seller = await fromUuid(trade.shopUuid);
  if (!buyer) return;

  // Selling a deed to a merchant: the deed is the merchant's entry now.
  if (trade.kind === "sell") {
    const names = bought.map(e => e.item.name).join(", ");
    await ChatMessage.create({
      content: `<p><strong>${buyer.name}</strong> sold ${names} to ${seller?.name ?? "a merchant"}. `
        + `The animal is still in the <em>${ANIMAL_FOLDER}</em> folder for the GM to remove or keep.</p>`,
      whisper: game.users.filter(u => u.isGM).map(u => u.id)
    });
    return;
  }

  const folder = await ensureFolder(ANIMAL_FOLDER, "Actor");
  for (const entry of bought) {
    try {
      const uuids = await spawnAnimals(buyer, entry.item, entry.quantity, folder);
      await recordDeed(buyer, entry.item, uuids);
      const links = uuids.map(u => `@UUID[${u}]`).join(", ");
      await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor: buyer }),
        content: `<p><strong>${buyer.name}</strong> bought ${entry.quantity > 1 ? `${entry.quantity} × ` : ""}`
          + `${entry.item.name} from ${seller?.name ?? "a merchant"}: ${links}</p>`
      });
    } catch (err) {
      console.error(`${MODULE} | could not deliver ${entry.item.name}`, err);
    }
  }
}

async function spawnAnimals(buyer, good, quantity, folder) {
  const src = await fromUuid(goodFlag(good, "actor"));
  if (!src) throw new Error(`stat block ${goodFlag(good, "actor")} not found — is the dnd5e system's SRD installed?`);
  const data = game.actors.fromCompendium(src, { clearFolder: true, clearOwnership: true });
  data.folder = folder.id;
  data.ownership = { ...buyer.ownership };
  if (good.img) {
    data.img = good.img;
    foundry.utils.setProperty(data, "prototypeToken.texture.src", good.img);
  }
  foundry.utils.setProperty(data, "prototypeToken.actorLink", true);
  foundry.utils.setProperty(data, "prototypeToken.disposition", CONST.TOKEN_DISPOSITIONS.FRIENDLY);
  foundry.utils.setProperty(data, `flags.${MODULE}.boughtBy`, buyer.uuid);

  const created = await Actor.implementation.createDocuments(
    Array.from({ length: quantity }, () => foundry.utils.deepClone(data)));
  return created.map(a => a.uuid);
}

/** Mark the buyer's copy of the good as the deed for these animals. */
async function recordDeed(buyer, good, uuids) {
  const source = good._stats?.compendiumSource ?? good.uuid;
  const deed = buyer.items.find(i => i.name === good.name
    && (i._stats?.compendiumSource === source || i.getFlag(MODULE, "actor") === goodFlag(good, "actor")));
  if (!deed) return;
  const all = [...(deed.getFlag(MODULE, "animals") ?? []), ...uuids];
  const links = all.map(u => `@UUID[${u}]`).join(", ");
  const desc = deed.system.description?.value ?? "";
  const body = desc.replace(/<p class="mp-animals">.*?<\/p>/s, "");
  await deed.update({
    [`flags.${MODULE}.animals`]: all,
    "system.description.value": `${body}<p class="mp-animals">Your ${all.length > 1 ? "animals" : "animal"}: ${links}</p>`
  });
}

/* ------------------------------------------------------------- spellcasting */

/**
 * Say in chat which spell a bought spellcasting service casts, and for whom
 * (#70). The message text, and why it carries no price, is scripts/casting.mjs.
 *
 * Posted by the client that asked for the trade, like the meal prompt, so one
 * trade makes one message and no GM has to be at the table. On dnd5e 6 a named
 * service is the spell's own card, one per spell bought, with the tray the GM
 * applies its effects from (#87, #237). Otherwise it links its spell, fetched
 * here for the effects the GM may drag onto the target; a spell that cannot be
 * fetched is still announced, linked, without them.
 *
 * @param {import("./trade.mjs").ShopTrade} trade
 * @param {{askedHere: boolean, chatMode: number}} where  `chatMode` is the
 *   0-3 scale casting.mjs `chatRecipients` takes, from *Trades in chat*
 *   (`nativeChatMode`).
 */
async function announceSpellcasting(trade, { askedHere, chatMode }) {
  if (!askedHere) return;
  if (!game.settings.get(MODULE, "spellcastingToChat")) return;
  const bought = castsIn(trade);
  if (!bought.length) return;
  const seller = await fromUuid(trade.shopUuid);
  const buyer = await fromUuid(trade.buyerUuid);
  if (!seller || !buyer) return;

  const speaker = ChatMessage.getSpeaker({ actor: seller });
  const whisper = chatRecipients(chatMode, game.users.filter(u => u.isGM).map(u => u.id), trade.userId);
  const cards = spellCards(game.system?.version, foundry.utils.isNewerVersion);
  const casts = [];
  for (const { item, quantity } of bought) {
    const spell = goodFlag(item, "spell") ?? null;
    const doc = spell ? await fromUuid(spell).catch(() => null) : null;
    // A card that can't be built or posted (dnd5e changed its card data) still leaves the spell its line.
    const card = cards && doc ? await spellCardFor(doc, seller, { speaker, whisper, flavor: castFlavor(buyer.name, quantity) })
      .then(card => card && ChatMessage.create(card))
      .catch(err => { console.error(`${MODULE} | could not post the card for "${doc.name}"`, err); return null; }) : null;
    if (!card) casts.push({ name: item.name, quantity, spell, effects: actorEffects(doc?.effects) });
  }
  if (!casts.length) return;

  await ChatMessage.create({ speaker, whisper, content: castingMessage({ shop: seller.name, buyer: buyer.name, casts }) });
}

/**
 * dnd5e 6's card for a spell the shop cast (casting.mjs `spellCard`), built from a copy of the
 * spell owned by the shop and never saved, or null if the spell has no activity to show.
 */
async function spellCardFor(doc, shop, { speaker, whisper, flavor }) {
  const data = doc.toObject();
  data._id = foundry.utils.randomID();
  const copy = new Item.implementation(data, { parent: shop });
  const activity = castActivity(copy.system?.activities?.contents);
  if (!activity) return null;
  const card = {
    system: await copy.system.getCardData({ activity }),
    title: `${copy.name} - ${activity.name}`,
    type: activity.metadata?.usage?.messageType ?? "usage"
  };
  return spellCard({ card, data, effects: activityEffects(activity), flavor, speaker, whisper });
}

/* ------------------------------------------------------------ trade listeners */

/** The `tradeChat` setting as a chat mode (casting.mjs `chatRecipients`), for the messages beside the receipt: GM whisper is 3. */
const nativeChatMode = () => (game.settings.get(MODULE, "tradeChat") === "gm" ? 3 : 1);

/**
 * Run the meal, animal and spellcasting listeners for one trade. `askedHere`:
 * this is the client that asked for the trade (prompts and the casting message
 * go there, once). `carriedOut`: this is the client that made the writes
 * (documents are created there, once).
 */
function onTrade(trade, where) {
  for (const listener of [offerMeals, deliverAnimals, announceSpellcasting]) {
    listener(trade, where).catch(err => console.error(`${MODULE} |`, err));
  }
}

/** Hear every shop trade on every client: `merchant-presets.trade`, fired by `carryOutTrade`. */
function registerTradeListeners() {
  Hooks.on(TRADE_HOOK, (trade, { carriedOut } = {}) => {
    onTrade(trade, { askedHere: askedHere.delete(trade.tradeId), carriedOut: !!carriedOut, chatMode: nativeChatMode() });
  });
}

/* ---------------------------------------------------------------- trade desk */

/**
 * The GM-side trade (#102): the shop window asks, one GM tab carries it out.
 *
 * A player's `api.trade(request)` queries the active GM through
 * `CONFIG.queries`. Foundry sends a query to every tab that GM has open and
 * takes the first answer, so exactly one tab claims trades (the last one
 * opened, through a flag on the GM's user) and the rest never answer. That tab
 * runs trades one at a time, answers a repeated `tradeId` with its first
 * outcome, plans each with `planTrade` against fresh snapshots of the shop and
 * the character, and carries the plan out. Then it posts the receipt and fires
 * `merchant-presets.trade` on every client (trade-desk.mjs `hookPayload`).
 *
 * Known limit: when the claiming tab closes or crashes and its unload write
 * doesn't land, trades read as unconfirmed for up to about half a minute,
 * until another GM tab notices the silence and takes the claim
 * (`registerTradeDesk`). The window resends the same trade id, and a sealed
 * trade is recorded on the shop in the trade's last write, so whichever tab
 * answers the resend finds it there and nothing lands twice. The module
 * socket can't say who sent a message, so a player's client could forge a
 * trade hook or a claim heartbeat; neither moves goods or coin.
 */

const SOCKET = `module.${MODULE}`;
const runTrade = serial();
const tradeOutcomes = outcomes();
/** Trade ids this client asked for: the meal prompt and casting message belong to it. */
const askedHere = new Set();
/** This tab's id, for the trade claim. Made on first use: `foundry.utils` isn't there at import. */
let tabId = null;
const thisTab = () => (tabId ??= foundry.utils.randomID());
/** `planTrade`'s and the window's bundle resolver; empty until the dnd5e indexes load. */
let bundleOf = bundleResolver(new Map());

const tradeClaim = () => game.user.getFlag(MODULE, "tradeTab");
const claimTrades = () => game.user.setFlag(MODULE, "tradeTab", thisTab());

/**
 * Index every dnd5e Item pack by `system.quantity`, so `bundleOf` can read a
 * good's bundle off its compendium source without an async fetch: the SRD's
 * Arrows are 20 for 1 gp with no bundle flag of ours anywhere. With the shops
 * stocking from the sources (#251), the ticked packs too, so a book's reprint
 * of them is a bundle of 20 as well; with that off, no other pack's goods change.
 */
let bundleRun = 0;
async function loadBundles() {
  const run = ++bundleRun;
  const quantities = new Map();
  const sources = game.settings.get(MODULE, "stockFromSources")
    ? new Set(tickedSources(game.settings.get("dnd5e", "packSourceConfiguration") ?? {})) : new Set();
  for (const pack of game.packs ?? []) {
    if (pack.documentName !== "Item" || (pack.metadata?.packageName !== "dnd5e" && !sources.has(pack.collection))) continue;
    // One pack that can't be read is left out, as in readSources, rather than every bundle.
    let index;
    try { index = await pack.getIndex({ fields: ["system.quantity"] }); }
    catch (err) { console.warn(`${MODULE} | could not index ${pack.collection} for bundles; its goods are left as they are`, err); continue; }
    for (const entry of index) if (entry.system?.quantity > 1) quantities.set(entry.uuid, entry.system.quantity);
  }
  // Runs overlap (a setting change while the load at startup is still reading): only the latest call's answer stands.
  if (run === bundleRun) bundleOf = bundleResolver(quantities);
}

/** An actor named by a request's uuid, or null: the request is untrusted, so anything else is nobody. */
async function actorAt(uuid) {
  if (typeof uuid !== "string") return null;
  const doc = await fromUuid(uuid).catch(() => null);
  return doc?.documentName === "Actor" ? doc : null;
}

/** Whether `shop` is open by its own hours on the world clock. Trading hours off, or shops not following the clock (#149): always. */
function shopIsOpen(shop) {
  if (!worldFollowsClock() || !game.settings.get(MODULE, "tradingHours")) return true;
  const hours = safeShopOf(shop)?.hours ?? null;
  return isOpen(hours, minuteOfDay(game.time.calendar.timeToComponents(game.time.worldTime)), game.time.calendar.days);
}

/**
 * One actor's share of a plan: its items first, then its coin, with `also`
 * (the shop's trade record) in that same last update.
 */
async function applyUpdate(actor, update, also = {}) {
  if (update.itemUpdates.length) await actor.updateEmbeddedDocuments("Item", update.itemUpdates);
  if (update.itemCreates.length) await actor.createEmbeddedDocuments("Item", update.itemCreates, { keepId: true });
  if (update.itemDeletes.length) await actor.deleteEmbeddedDocuments("Item", update.itemDeletes);
  const changes = { ...(update.currency ? { "system.currency": update.currency } : {}), ...also };
  if (Object.keys(changes).length) await actor.update(changes);
}

/**
 * Validate, plan and carry out one trade, on the claiming GM tab. Never
 * throws: a write that fails reads as refused `error`, since the window must
 * not be told a half-made trade sealed.
 */
async function carryOutTrade(request, user) {
  const [shop, buyer] = await Promise.all([actorAt(request?.shopUuid), actorAt(request?.buyerUuid)]);
  // May this user trade here: reach from the buyer's tokens on every scene, as the GM sees them
  // now, not whatever the player's window thought (#166).
  const mode = shopAccess();
  const access = shop && buyer ? accessOf(shop, user, mode) : null;
  const visit = !!access && canVisit({ ...access, reach: mode === "reach" && !canVisit({ ...access, reach: false })
    && actorInReach(game.scenes, shop, buyer, CONST.GRID_TYPES?.GRIDLESS ?? 0) });
  const refused = checkParties({ user, shop, buyer, visit });
  if (refused) return { status: "refused", reason: refused };
  // Carried out already, maybe by a tab that has since lost the claim: its first outcome.
  const done = recordedOutcome(shop.flags?.[MODULE]?.trades, user.id, request.tradeId);
  if (done) return done;

  const planned = planTrade(request, {
    shop: shop.toObject(),
    buyer: buyer.toObject(),
    // The same terms the window billed from (trade-desk.mjs `worldTerms`).
    worldSettings: worldTerms(key => game.settings.get(MODULE, key)),
    currencies: CONFIG.DND5E.currencies,
    // The buyer's deal at this moment, read as the window read it (#111): a shop config that
    // can't be read has none, and planTrade refuses it anyway.
    deal: activeDeal(safeShopOf(shop) ?? { deals: [] }, buyer.uuid, game.time.worldTime),
    now: { isOpen: shopIsOpen(shop) },
    newId: () => foundry.utils.randomID(),
    bundleOf
  });
  if (!planned.ok) return resultOf(planned);

  const { plan } = planned;
  const result = resultOf(planned);
  // The record goes on the shop, in the very last write, so it's there only once the whole
  // trade is: a tab that dies part-way leaves no record, and the resend plans again.
  const record = { [`flags.${MODULE}.trades`]: withRecord(shop.flags?.[MODULE]?.trades,
    { userId: user.id, tradeId: plan.tradeId, result }) };
  const toShop = plan.updates.find(u => u.actorId === shop.id);
  const toBuyer = plan.updates.find(u => u.actorId !== shop.id);
  try {
    await applyUpdate(buyer, toBuyer);
    await applyUpdate(shop, toShop, record);
  } catch (err) {
    console.error(`${MODULE} | trade ${plan.tradeId} failed part-way; check ${shop.name} and ${buyer.name}`, err);
    ui.notifications.error(`A trade between ${buyer.name} and ${shop.name} failed part-way. Check both inventories.`);
    return { status: "refused", reason: "error" };
  }

  const trade = hookPayload(plan, { shopUuid: shop.uuid, buyerUuid: buyer.uuid, userId: user.id });
  try {
    game.socket.emit(SOCKET, { type: "trade", trade });
    Hooks.callAll(TRADE_HOOK, trade, { carriedOut: true });
    const whisper = recipients(game.settings.get(MODULE, "tradeChat"), game.users.filter(u => u.isGM).map(u => u.id));
    if (whisper) {
      await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor: shop }),
        content: receiptHtml(plan.chatCard, CONFIG.DND5E.currencies, {
          t: (key, data) => game.i18n.localize(`MERCHANT_PRESETS.Shop.${key}`, data),
          when: receiptWhen(game.time.worldTime),
          whispered: whisper.length > 0
        }),
        whisper
      });
    }
  } catch (err) {
    console.error(`${MODULE} | trade ${plan.tradeId} landed, but telling the table failed`, err);
  }
  return result;
}

/** A trade receipt's icons, drawn into its slots on every client as it renders (trade-desk.mjs `receiptIcons`). */
Hooks.on("renderChatMessageHTML", (message, html) => {
  const receipt = html?.querySelector?.(".message-content .mp-receipt");
  if (receipt?.querySelector(".mp-icon-slot")) receipt.innerHTML = receiptIcons(receipt.innerHTML);
});

/** "14 Mirtul · mid-morning" (design z5RBkd): the world's date and part of the day, as a receipt says when. None without a clock (#149). */
function receiptWhen(time) {
  if (!worldFollowsClock()) return "";
  try {
    const calendar = game.time.calendar;
    const c = calendar.timeToComponents(time);
    const month = calendar.months?.values?.[c.month];
    const date = month ? `${c.dayOfMonth + 1} ${game.i18n.localize(month.name)}` : calendar.format(time, "timestamp");
    const part = game.i18n.localize(`MERCHANT_PRESETS.Shop.Day.${partOfDay(c.hour, calendar.days.hoursPerDay)}`);
    return game.i18n.localize("MERCHANT_PRESETS.Shop.Receipt.When", { date, part });
  } catch { return ""; }
}

/**
 * The `CONFIG.queries` handler. A tab without the claim never answers, so the
 * server takes the claiming tab's answer; answering "no" from here would beat
 * it and refuse a trade that's about to go through.
 */
function handleTradeQuery(request, { user }) {
  if (!claimsTrades(tradeClaim(), thisTab())) return new Promise(() => {});
  if (typeof request?.tradeId !== "string" || !request.tradeId) return { status: "refused", reason: "invalid-request" };
  return tradeOutcomes.once(user.id, request.tradeId, () => runTrade(() => carryOutTrade(request, user)));
}

/**
 * The restock query's handler: a GM's "Restock now" (#110), carried out on the claiming tab's
 * trade queue, where trades and the scheduled restocks run, so it can't interleave with either
 * on the same shelf (#140 review). Like a trade, a tab without the claim never answers.
 */
async function handleRestockQuery(request, { user }) {
  if (!claimsTrades(tradeClaim(), thisTab())) return new Promise(() => {});
  const shop = user?.isGM ? await actorAt(request?.shopUuid) : null;
  // A restock that throws has stopped: answered as failed, logged here, never left to read as a
  // query that timed out and may still run (#140 review).
  const clock = request?.clock === "magic" ? "magic" : "restock";
  const restocked = shop ? await restock(shop, { clock }).catch(err => { console.error(`${MODULE} | restock of "${shop.name}" failed`, err); return null; }) : null;
  return { restocked };
}

/**
 * Restock `actor` now, as "Restock now" does: sent to the active GM's claiming tab (see
 * `handleRestockQuery`). `restocked` when it ran, `failed` when it couldn't (the claiming tab's
 * console says why), `no-answer` when no GM answered in time: it may be queued behind a
 * scheduled sweep, and still run.
 *
 * @param {Actor} actor
 * @param {{clock?: "restock"|"magic"}} [options]  which clock to restock (#234), the everyday one by default
 * @returns {Promise<{status: "restocked"|"failed"|"no-answer", restocked: string[]|null}>}
 */
async function requestRestock(actor, { clock = "restock" } = {}) {
  const gm = game.users.activeGM;
  if (!gm) return { status: "no-answer", restocked: null };
  try {
    const restocked = (await gm.query(RESTOCK_QUERY, { shopUuid: actor.uuid, clock }, { timeout: QUERY_TIMEOUT_MS }))?.restocked ?? null;
    return { status: restocked ? "restocked" : "failed", restocked };
  } catch (err) {
    console.warn(`${MODULE} | restock of "${actor.name}" unconfirmed:`, err.message);
    return { status: "no-answer", restocked: null };
  }
}

/**
 * The setup query's handler: a GM's *Set up shop…*, carried out on the claiming tab's trade queue.
 * Run from another tab, a scheduled restock on the claiming tab could land between the setup
 * clearing the shelf key and the new stock arriving, adopt the half-built shelf, and double it at
 * the next reroll (#136). Like a trade, a tab without the claim never answers.
 */
async function handleSetupQuery(request, { user }) {
  if (!claimsTrades(tradeClaim(), thisTab())) return new Promise(() => {});
  const shop = user?.isGM ? await actorAt(request?.shopUuid) : null;
  if (!shop || typeof request?.sourceUuid !== "string") return { lines: null };
  const keepIds = Array.isArray(request.keepIds) ? request.keepIds.filter(id => typeof id === "string") : [];
  // Answered as failed, logged here, as a restock that throws is (`handleRestockQuery`).
  const lines = await setUpShop(shop, request.sourceUuid, keepIds)
    .catch(err => { console.error(`${MODULE} | setting up "${shop.name}" as a shop failed`, err); return null; });
  return { lines };
}

/**
 * Set `actor` up as the merchant at `sourceUuid`, as *Set up shop…* does: sent to the active GM's
 * claiming tab (see `handleSetupQuery`). `done` with the stock lines it holds, `failed` when it
 * couldn't (the claiming tab's console says why), `no-answer` when no GM answered in time: it may
 * be queued behind a scheduled sweep, and still run.
 *
 * @param {Actor} actor
 * @param {string} sourceUuid  The chosen merchant in this module's compendium.
 * @param {string[]} keepIds  Physical items to keep as the NPC's gear.
 * @returns {Promise<{status: "done"|"failed"|"no-answer", lines: number|null}>}
 */
async function requestSetUp(actor, sourceUuid, keepIds = []) {
  const gm = game.users.activeGM;
  if (!gm) return { status: "no-answer", lines: null };
  try {
    const lines = (await gm.query(SETUP_QUERY, { shopUuid: actor.uuid, sourceUuid, keepIds: [...keepIds] },
      { timeout: QUERY_TIMEOUT_MS }))?.lines ?? null;
    return { status: lines === null ? "failed" : "done", lines };
  } catch (err) {
    console.warn(`${MODULE} | setting up "${actor.name}" as a shop unconfirmed:`, err.message);
    return { status: "no-answer", lines: null };
  }
}

/* ---------------------------------------------------------------- haggling (#112) */

/** Roll messages already spent on a haggle, in memory on the claiming tab (a reload forgets them; `since` still binds a roll to a card newer than it). */
const usedHaggleRolls = new Set();

/**
 * The haggle query's handler (#112): a GM's call for a haggle, or a player's roll on its card,
 * carried out on the claiming tab's trade queue, where every other write to a shop runs. Like a
 * trade, a tab without the claim never answers.
 */
function handleHaggleQuery(request, { user }) {
  if (!claimsTrades(tradeClaim(), thisTab())) return new Promise(() => {});
  if (request?.call) return runTrade(() => settled(callHaggle(request.call, user), "calling for a haggle"));
  if (request?.roll) return runTrade(() => settled(rollHaggle(request.roll, user), "settling a haggle roll"));
  return { status: "refused", reason: "missing" };
}

/** A haggle job that throws has stopped: answered as failed, logged here, as a restock that throws is (`handleRestockQuery`). */
const settled = (job, what) => job.catch(err => { console.error(`${MODULE} | ${what} failed`, err); return { status: "failed" }; });

const haggleText = (key, data) => game.i18n.localize(`MERCHANT_PRESETS.Haggle.${key}`, data);
const haggleSide = side => haggleText(side === "buy" ? "SidePrice" : "SideOffer");
/** A dnd5e skill's name ("Persuasion"): its config label, localized in case it's still a key. */
const skillName = id => game.i18n.localize(CONFIG.DND5E.skills[id]?.label ?? id);
/** The haggle card's chat message type (#235): its call in `system`, drawn on every client from templates/haggle-card.hbs. */
const HAGGLE_TYPE = `${MODULE}.haggle`;

/**
 * Register the haggle card's message type on dnd5e's `ChatMessageDataModel` (5.3.0 and later): each
 * client draws the card from the call (haggle.mjs `haggleCardView`, design XAkJh), so a GM reads the
 * GM line and the character's player its Roll buttons, and a change of state writes `system` only.
 * Defined at init because the base class is the system's.
 */
function registerHaggleMessage() {
  const { ChatMessageDataModel } = dnd5e.dataModels.abstract;
  class HaggleMessageData extends ChatMessageDataModel {
    static metadata = Object.freeze({
      ...ChatMessageDataModel.metadata,
      actions: { ...ChatMessageDataModel.metadata.actions, rollHaggle: rollOnCard },
      template: `modules/${MODULE}/templates/haggle-card.hbs`
    });

    static defineSchema() {
      const { NumberField, StringField } = foundry.data.fields;
      return {
        shopUuid: new StringField(), shopName: new StringField(), shopImg: new StringField(), when: new StringField(),
        actor: new StringField(), name: new StringField(),
        side: new StringField({ choices: ["buy", "sell"], initial: "buy" }),
        skill: new StringField({ nullable: true, initial: null }),
        dc: new NumberField({ integer: true }), ends: new NumberField({ nullable: true, initial: null }),
        state: new StringField({ choices: ["open", "lapsed", "rolled"], initial: "open" }),
        // Once rolled: what the roll was, and the result's `MERCHANT_PRESETS.Haggle.Result.<result>` (haggle.mjs `haggleCard`).
        total: new NumberField({ nullable: true, initial: null }), skillName: new StringField(),
        result: new StringField(), percent: new NumberField({ nullable: true, initial: null })
      };
    }

    async _prepareContext() {
      const call = this.toObject();
      const actor = typeof call.actor === "string" ? fromUuidSync(call.actor, { strict: false }) : null;
      // Past its end the buttons go; nothing sweeps the card itself, and a click still lapses it.
      const view = haggleCardView(call, game.time.worldTime, { isGM: game.user.isGM,
        owner: !!actor?.testUserPermission(game.user, "OWNER"), fromGM: !!this.parent.author?.isGM });
      const text = { "Haggle call": () => callText(call), "Lapsed": () => haggleText("Lapsed"), "Haggle result": () => rolledText(call) };
      return {
        shopImg: call.shopImg, shopName: call.shopName, when: call.when,
        whisper: haggleText("Whisper"), kicker: haggleText("Kicker"),
        lines: view.lines.map(pen => ({ pen, cls: pen === "Lapsed" ? "lapsed" : "line", text: text[pen]() })),
        gm: view.gm ? haggleText(view.gm, call) : null,
        rolls: view.rolls.map(skill => ({ skill, label: haggleText("Roll", { skill: skillName(skill) }) }))
      };
    }
  }
  CONFIG.ChatMessage.dataModels[HAGGLE_TYPE] = HaggleMessageData;
}

/**
 * A Roll button on a haggle card (`metadata.actions.rollHaggle`, `this` the card's `system`): roll the
 * skill through dnd5e on this client, then hand the roll's message to the desk (`rollHaggle`).
 */
async function rollOnCard(event, target) {
  const message = this.parent;
  const actor = fromUuidSync(this.actor, { strict: false });
  const skill = target.dataset.skill;
  if (!message.author?.isGM || !actor || !skill) return;
  const buttons = [...target.closest(".mp-haggle-card").querySelectorAll(".mp-haggle-roll")];
  buttons.forEach(b => { b.disabled = true; });
  try {
    const rolls = await actor.rollSkill({ skill });
    const rollId = rolls?.[0]?.parent?.id;
    if (!rollId) return;   // the roll dialog was closed
    const answer = await requestHaggle({ roll: { messageId: message.id, rollId } });
    if (answer?.status !== "rolled") ui.notifications.warn(haggleText(`Refusal.${answer?.reason ?? answer?.status ?? "unconfirmed"}`));
  } finally {
    // A settled card re-renders without its buttons; these are left enabled only for a retry.
    buttons.forEach(b => { b.disabled = false; });
  }
}

/** The rolled card's line (design `Haggle result`): the outcome, never the DC or the total. */
const rolledText = call => haggleText("Rolled", { character: call.name, shop: call.shopName, side: haggleSide(call.side),
  result: haggleText(`Result.${call.result}`, { percent: call.percent }) });
/** The open card's line (design `Haggle call`), naming the skill only when the GM chose one. */
const callText = ({ shopName, name, side, skill }) => skill
  ? haggleText("CallSkill", { shop: shopName, character: name, side: haggleSide(side), skillName: skillName(skill) })
  : haggleText("Call", { shop: shopName, character: name, side: haggleSide(side) });

/** Post a GM's call for a haggle: `{shopUuid, actorUuid, side, dc, skill}`, `skill` null (or left out) for the player's choice. */
async function callHaggle({ shopUuid, actorUuid, side, dc, skill } = {}, user) {
  skill ||= null;   // the form's "Player's choice" is empty
  const shopActor = user?.isGM ? await actorAt(shopUuid) : null;
  const actor = await actorAt(actorUuid);
  // Only a shop: `safeShopOf` reads any actor as one, and a deal written there would make it one.
  const shop = isShopActor(shopActor) ? safeShopOf(shopActor) : null;
  const worldTime = game.time.worldTime;
  const buys = !!shop && effectiveRates(worldTerms(k => game.settings.get(MODULE, k)).rates, shop.terms).buysAt.rate > 0;
  if (!shop || !actor || !validCall({ side, dc, skill }, buys) || !callable(shop, [actor], worldTime).length) {
    return { status: "refused", reason: "invalid-call" };
  }

  // A second call for the same character here lapses the first.
  for (const old of game.messages.filter(m => m.type === HAGGLE_TYPE && m.author?.isGM && m.system.state === "open"
    && m.system.shopUuid === shopActor.uuid && m.system.actor === actor.uuid)) await lapseCard(old);

  const ends = haggleEnds(shop.hours, worldTime, game.time.calendar.days, worldFollowsClock()).at;
  const call = { shopUuid: shopActor.uuid, shopName: shopActor.name, shopImg: shopActor.img ?? "", when: receiptWhen(worldTime),
    actor: actor.uuid, name: actor.name, side, skill, dc, ends, state: "open" };
  const owners = game.users.filter(u => !u.isGM && actor.testUserPermission(u, "OWNER")).map(u => u.id);
  const message = await ChatMessage.create({
    type: HAGGLE_TYPE,
    speaker: ChatMessage.getSpeaker({ actor: shopActor }),
    whisper: [...game.users.filter(u => u.isGM).map(u => u.id), ...owners],
    system: call
  });
  return { status: "called", messageId: message.id };
}

/** Lapse an open card: it keeps its call line and says it lapsed (design `Lapsed`). */
async function lapseCard(message) {
  await message.update({ "system.state": "lapsed" });
}

/**
 * Settle a player's roll on a call card: `{messageId, rollId}`, the card's and the roll's chat
 * message ids. The roll is read back from the chat message dnd5e made (haggle.mjs `checkRollMessage`).
 */
async function rollHaggle({ messageId, rollId } = {}, user) {
  const card = typeof messageId === "string" ? game.messages.get(messageId) : null;
  // Only a GM (or its author) can write a message's flags, so only a GM's card is a call: a player
  // could post one of their own with any DC.
  const call = card?.type === HAGGLE_TYPE && card.author?.isGM ? card.system.toObject() : null;
  const actor = call ? await actorAt(call.actor) : null;
  const shopActor = call ? await actorAt(call.shopUuid) : null;
  const shop = isShopActor(shopActor) ? safeShopOf(shopActor) : null;
  if (!call || !actor || !shop) return { status: "refused", reason: "missing" };
  if (!actor.testUserPermission(user, "OWNER")) return { status: "refused", reason: "owner" };

  const roll = typeof rollId === "string" ? game.messages.get(rollId) : null;
  const reason = checkRollMessage(roll && {
    id: roll.id, author: roll.author?.id, speakerActor: roll.speaker?.actor,
    type: roll.type, skill: roll.system?.skill, total: roll.rolls?.[0]?.total, timestamp: roll.timestamp
  }, { userId: user.id, actorId: actor.id, skills: allowedSkills(call), used: usedHaggleRolls, since: card.timestamp });
  if (reason) return { status: "refused", reason };
  usedHaggleRolls.add(roll.id);

  const total = roll.rolls[0].total;
  const rolled = { total, skill: roll.system.skill, skillName: skillName(roll.system.skill) };
  const result = resolveCall(call, shop, rolled, { worldTime: game.time.worldTime, calendar: game.time.calendar.days,
    hours: shop.hours, clock: worldFollowsClock() });
  if (result.state === "wrong-skill") return { status: "refused", reason: "wrong-skill" };
  if (result.state === "lapsed") {
    if (call.state === "open") await lapseCard(card);
    return { status: "refused", reason: "lapsed" };
  }
  if (result.deal) {
    const next = foundry.utils.deepClone(shop);
    // An ended deal of this character's may still be listed; deals are keyed by actor.
    next.deals = [...next.deals.filter(d => d.actor !== call.actor), result.deal];
    await shopActor.update({ [`flags.${MODULE}.shop`]: _replace(next) });
  }
  const { key, percent } = haggleCard({ side: call.side, outcome: result.outcome });
  await card.update({ "system.state": "rolled", "system.total": total, "system.skillName": rolled.skillName, "system.result": key, "system.percent": percent });
  return { status: "rolled", outcome: result.outcome };
}

/**
 * A haggle request, sent to the active GM's claiming tab (see `handleHaggleQuery`): `{call}` from
 * the GM, `{roll}` from the card. Resolves to its answer, `no-gm` without an active GM, refused
 * `no-permission` when this user's role can't query (as `trade` is), or `unconfirmed` when no
 * answer came in time.
 */
async function requestHaggle(request) {
  const gm = game.users.activeGM;
  if (!gm) return { status: "no-gm" };
  // Core refuses to send a query without this permission; caught, it would read as no answer (`trade`).
  if (!game.user.hasPermission("QUERY_USER")) return { status: "refused", reason: "no-permission" };
  try {
    return (await gm.query(HAGGLE_QUERY, request, { timeout: QUERY_TIMEOUT_MS })) ?? { status: "unconfirmed" };
  } catch (err) {
    console.warn(`${MODULE} | haggle unconfirmed:`, err.message);
    return { status: "unconfirmed" };
  }
}

/**
 * Ask the GM to carry out a trade: `{tradeId, kind, shopUuid, buyerUuid,
 * lines: [{itemId, quantity, expectedBundlePriceCp?}]}` (the contract on
 * #102). Resolves `{status: "sealed"|"refused"|"no-gm"|"unconfirmed", ...}`,
 * never rejects.
 */
async function trade(request) {
  const gm = game.users.activeGM;
  if (!gm) return clientOutcome(false);
  // Core refuses to send a query without this permission (Player by default, but a GM can raise
  // it). Caught as a failed query it would read as unconfirmed for ever, with no one told why.
  if (!game.user.hasPermission("QUERY_USER")) {
    ui.notifications.warn("Your role doesn't have permission to query users, which trading in a shop needs. "
      + "Ask the GM to grant it in Configure Permissions.");
    return { status: "refused", reason: "no-permission" };
  }
  if (typeof request?.tradeId === "string") askedHere.add(request.tradeId);
  try {
    return await gm.query(QUERY, request, { timeout: QUERY_TIMEOUT_MS });
  } catch (err) {
    console.warn(`${MODULE} | trade ${request?.tradeId} unconfirmed:`, err.message);
    return clientOutcome(true);
  }
}

/**
 * Wire the trade desk on this client: the socket every client hears trades
 * on, the bundle index, and on a GM's tab the trade claim. It's taken on load,
 * given up on close, and kept alive by a heartbeat on the socket; another tab
 * takes it once it's given up or its claimer goes quiet (`shouldReclaim`).
 */
function registerTradeDesk() {
  // When this tab last heard the claiming tab, or noticed a new claim: the
  // grace period a claimer gets before its silence counts.
  let lastAliveAt = Date.now();
  game.socket.on(SOCKET, message => {
    if (message?.type === "trade") Hooks.callAll(TRADE_HOOK, message.trade, { carriedOut: false });
    // Only the tab named in the claim counts: a stray or stale heartbeat mustn't hold it for a dead tab.
    if (message?.type === "claim-alive" && message.userId === game.user.id && message.tabId === tradeClaim()) {
      lastAliveAt = Date.now();
    }
  });
  loadBundles().catch(err => console.error(`${MODULE} | could not index the Item packs' bundles`, err));
  if (!game.user.isGM) return;

  const reclaim = () => claimTrades().catch(err => console.error(`${MODULE} | could not claim trades for this tab`, err));
  reclaim();
  globalThis.addEventListener?.("beforeunload", () => {
    if (claimsTrades(tradeClaim(), thisTab())) game.user.unsetFlag(MODULE, "tradeTab");
  });
  Hooks.on("updateUser", user => {
    if (user !== game.user) return;
    lastAliveAt = Date.now();
    if (tradeClaim() == null) reclaim();
  });
  const heartbeat = setInterval(() => {
    const claim = tradeClaim();
    if (claimsTrades(claim, thisTab())) {
      game.socket.emit(SOCKET, { type: "claim-alive", userId: game.user.id, tabId: thisTab() });
    } else if (shouldReclaim({ claim, tabId: thisTab(), lastAliveAt, now: Date.now() })) {
      lastAliveAt = Date.now();
      reclaim();
    }
  }, CLAIM_HEARTBEAT_MS);
  heartbeat.unref?.();   // plain Node (the tests): never keep the process alive for it
}

/* ----------------------------------------------------------- 1.x migration */

/**
 * The shipped merchant's own `flags.merchant-presets.shop` (#99), for
 * `restock.every` — the one field Item Piles never had. Resolved from
 * `packShopCandidates`, in preference order, returning the first that
 * actually names a shop (a #57 NPC's own compendium provenance points at
 * the SRD stat block it was instantiated from, not a shop, so that
 * candidate must be skipped rather than trusted outright — #100 review).
 * `undefined` when nothing resolves (a #57 source since deleted, say), so
 * the migration falls back to the schema default.
 *
 * @param {object} actorData  `actor.toObject()`.
 * @returns {Promise<object|undefined>}
 */
async function resolvePackShop(actorData) {
  for (const uuid of packShopCandidates(actorData)) {
    const doc = await foundry.utils.fromUuid(uuid).catch(() => null);
    const shop = doc?.flags?.["merchant-presets"]?.shop;
    if (shop) return shop;
  }
  return undefined;
}

/**
 * Bring one 1.x merchant into its 2.0 shop config (#100): the data half —
 * `flags.merchant-presets.shop` and each item's `.stock` — and the cut-over
 * half: Item Piles switched off everywhere it can still see the shop (#97) —
 * the actor, its prototype token, and every unlinked token, and its delta, on
 * every scene — plus the 2.0 sheet and the ownership default. Reads stored
 * flags directly, so it works with Item Piles inactive or uninstalled. Once
 * `flags.merchant-presets.shop` is current, a GM's own Item Piles retuning is
 * never read again: our schema is the source of truth from there on.
 *
 * Does nothing while `migrationGateOpen` is closed (#100 review). The shop
 * and item halves are independent writes: a shop config still invalid after
 * repair (`planActorUpdate`'s `shopError`) is logged but doesn't stop the
 * item half, which has nothing to do with it (#100 review).
 *
 * @param {Actor} actor
 * @returns {Promise<boolean>} whether anything was actually written
 */
async function migrateShop(actor) {
  // Never a compendium copy (same rule as isPreset): it proves nothing about
  // this world until it's imported, and createActor fires inside packs too.
  if (!migrationGateOpen || actor.pack || !isMigratable(actor)) return false;
  const data = actor.toObject();

  // This shop's tokens, every scene's: an unlinked one keeps a delta of its
  // own (items it traded, Item Piles settings re-tuned on it) that the base
  // actor's migration never reaches (#124), so even a shop whose own config
  // is current may still have a token to migrate.
  const scenes = game.scenes.map(scene => ({ scene, docs: scene.tokens.filter(t => t.actorId === actor.id) }));
  for (const s of scenes) s.tokens = s.docs.map(t => t.toObject());
  const tokens = scenes.flatMap(s => s.tokens);
  const unlinked = scenes.flatMap(s => s.docs).filter(t => !t.actorLink && t.actor);
  if (!needsMigration(data, tokens)
    && !unlinked.some(t => tokenNeedsMigration(t.toObject(), t.actor.toObject(), data))) return false;

  const packShop = await resolvePackShop(data);
  const { update, shopError, warnings } = planActorUpdate(data,
    { packShop, hasTokenOnScene: tokens.length > 0, worldId: game.world?.id ?? null, isPlayer, access: shopAccess() });
  if (shopError) console.error(`${MODULE} | ${shopError}`);
  for (const w of warnings) console.warn(`${MODULE} | ${w}`);

  // A 1.x merchant sitting in a world compendium or an Adventure only
  // proves "this world is upgrading from 1.x" once it's actually migrated,
  // which can be well after applyAutoRestockDefault's own first-load check
  // already found nothing (#100 review). Written before the actor's own
  // update below: if it fails, nothing is written for this actor at all —
  // the world's only evidence of it stays exactly as unmigrated as it was,
  // for a retry on the next load, rather than the actor's own write erasing
  // it a moment before the setting that depended on it could land.
  //
  // A fresh 2.0 world importing old 1.x content lands here too, and there's
  // no telling it from an upgrade (#120 review). Off is the safe guess: on
  // would reroll a GM's curated stock, off only leaves shops unrestocked.
  // So the GM is told, since they may want it back on.
  if (shouldForceAutoRestockOff(update, hasStoredAutoRestock())) {
    try { await game.settings.set(MODULE, "autoRestock", false); }
    catch (err) {
      migrationGateOpen = false;
      console.error(`${MODULE} | could not force the autoRestock default off; migration deferred to next load`, err);
      return false;
    }
    // Several merchants imported together each see no stored value before the
    // first write returns; the setting lands the same, but tell the GM once.
    if (!autoRestockNoticeShown) {
      autoRestockNoticeShown = true;
      ui.notifications.warn(`Merchant Presets: "${actor.name}" is a 1.x merchant, so automatic restocking `
        + "has been turned off to keep 1.x behaviour. Turn it back on in the module settings if you want it.");
    }
  }

  let changed = false;
  if (update) { await actor.update(update); changed = true; }

  const { updates: itemUpdates, errors: itemErrors } = planItemUpdates(data);
  if (itemUpdates.length) { await actor.updateEmbeddedDocuments("Item", itemUpdates); changed = true; }
  for (const { item, errors } of itemErrors) {
    console.error(`${MODULE} | invalid migrated stock config for "${item}" on "${actor.name}": ${errors.join("; ")}`);
  }

  // Each unlinked token's own half, through its synthetic actor so it lands in the delta, and
  // before Item Piles is switched off on it below: its own settings are read from there.
  for (const token of unlinked) {
    const plan = planTokenMigration(token.toObject(), token.actor.toObject(), actor.toObject());
    for (const w of plan.warnings) console.warn(`${MODULE} | ${w}`);
    for (const { item, errors } of plan.errors) {
      console.error(`${MODULE} | invalid migrated stock config for "${item}" on a token of "${actor.name}": ${errors.join("; ")}`);
    }
    // Known limit (#137 review): Foundry builds the token's actor by deep-merging the delta over
    // the base, so a key the token's config leaves out reads the base's. The one map where that
    // shows is `restock.quantities`: a token whose Item Piles table config omitted lines the
    // base lists keeps the base's formulas for them.
    if (plan.shop) { await token.actor.update({ [`flags.${MODULE}.shop`]: plan.shop }); changed = true; }
    if (plan.itemUpdates.length) { await token.actor.updateEmbeddedDocuments("Item", plan.itemUpdates); changed = true; }
  }

  for (const { scene, tokens: sceneTokens } of scenes) {
    const tokenUpdates = planTokenUpdates(sceneTokens);
    if (tokenUpdates.length) { await scene.updateEmbeddedDocuments("Token", tokenUpdates); changed = true; }
  }

  if (changed) log(`migrated "${actor.name}" to its 2.0 shop config`);
  return changed;
}

/**
 * Migrate every one of our shops still on a pre-2.0 config, or still Item
 * Piles' own merchant. Runs on `ready` and on `createActor`, not only once
 * per version, so a shop arriving later from a world compendium or an
 * Adventure — or a re-upgrade after a rollback — is caught too (#97).
 *
 * @returns {Promise<number>} how many shops changed
 */
async function migrateAll() {
  if (game.users.activeGM !== game.user) return 0;   // one GM does the writing
  let n = 0;
  for (const actor of game.actors) {
    try { if (await migrateShop(actor)) n++; }
    catch (err) { console.error(`${MODULE} | could not migrate "${actor.name}"`, err); }
  }
  return n;
}

/** Whether the world's settings storage already holds a value for
 *  `autoRestock` — a GM's own choice, on 1.x or 2.0, never overwritten by
 *  either the first-load default decision or `migrateShop`'s own (#100
 *  review). */
function hasStoredAutoRestock() {
  const key = `${MODULE}.autoRestock`;
  return !!game.settings.storage.get("world").find(s => s.key === key);
}

/**
 * Force `autoRestock` off on this world's first 2.0 load, if it's upgrading
 * from 1.x and the GM never touched the setting (#105): the setting's
 * default flips from off to on in 2.0, and leaving that unhandled would
 * silently turn restocking on under every world that left it unset.
 *
 * Decided once, on the first load where `autoRestockDecided` is unset, then
 * never re-evaluated: `worldHasLegacyShops` reads `game.actors` fresh every
 * call, and a #57 setup done on 2.0 (its own marker carries no version
 * until #119) would otherwise look like one more 1.x merchant on a later
 * reload and wrongly flip a fresh 2.0 world's default off. Awaited by the
 * caller, which closes `migrationGateOpen` if this throws: a migration that
 * ran anyway would erase the very signal this reads, before a retry on the
 * next load could capture it.
 */
async function applyAutoRestockDefault() {
  if (game.settings.get(MODULE, "autoRestockDecided")) return;
  const value = planAutoRestockDefault(hasStoredAutoRestock(), worldHasLegacyShops(game.actors));
  if (value !== null) await game.settings.set(MODULE, "autoRestock", value);
  await game.settings.set(MODULE, "autoRestockDecided", true);
}

/**
 * Turn other customers off on this world's first load with them, where shops are already trading
 * (#226): their shelves shouldn't start emptying on an upgrade nobody asked for. Decided once.
 */
async function applyCustomersDefault() {
  if (game.settings.get(MODULE, "otherCustomersDecided")) return;
  const key = `${MODULE}.otherCustomers`;
  const stored = !!game.settings.storage.get("world").find(s => s.key === key);
  const value = planCustomersDefault(stored, game.actors.some(a => a.flags?.[MODULE]?.shop || a.flags?.[MODULE]?.itemFlags));
  if (value !== null) await game.settings.set(MODULE, "otherCustomers", value);
  await game.settings.set(MODULE, "otherCustomersDecided", true);
}

/**
 * Stock from sources is on in a new world and off where shops are already trading (#251): their
 * shelves shouldn't start taking other packs' items on an upgrade nobody asked for. Decided once.
 * Writing false here doesn't open the turn-on prompt, which only a change to true does.
 */
async function applySourcesDefault() {
  if (game.settings.get(MODULE, "stockFromSourcesDecided")) return;
  const key = `${MODULE}.stockFromSources`;
  const stored = !!game.settings.storage.get("world").find(s => s.key === key);
  const value = planSourcesDefault(stored, game.actors.some(a => a.flags?.[MODULE]?.shop || a.flags?.[MODULE]?.itemFlags));
  if (value !== null) await game.settings.set(MODULE, "stockFromSources", value);
  await game.settings.set(MODULE, "stockFromSourcesDecided", true);
}

/* -------------------------------------------------------- setting up a shop */

/**
 * Turn any NPC into one of the shops (#57).
 *
 * A GM's own shopkeeper — Sister Garaele in Phandelver, say — keeps its name,
 * portrait, stat block and token and becomes the chosen merchant: stock,
 * buying rules, prices, purse and trading hours. The decisions are
 * scripts/shop.mjs's `planShop`; this carries them out, migrates the result
 * to the shop window, and rolls its first shelf from the chosen merchant's
 * stock table.
 *
 * @param {Actor} actor
 * @param {string} sourceUuid  The chosen merchant in this module's compendium.
 * @param {Iterable<string>} keepIds  Physical items to keep as the NPC's gear.
 * @returns {Promise<number>} how many stock lines the shop holds
 */
function setUpShop(actor, sourceUuid, keepIds) {
  // On the trade queue: a clock tick between clearing the shelf key and the new stock arriving
  // would adopt an empty shelf, and a trade would read a half-made shop (#135 review).
  return runTrade(() => setUpShopNow(actor, sourceUuid, keepIds));
}

async function setUpShopNow(actor, sourceUuid, keepIds) {
  const source = await foundry.utils.fromUuid(sourceUuid);
  if (!source) throw new Error(`merchant ${sourceUuid} not found`);
  const sourceData = source.toObject();
  // Every 2.0 pack merchant carries its own current flags.merchant-presets.shop
  // (#99); copy it wholesale rather than writing a bare {source, tier}
  // marker, which used to wipe the chosen merchant's terms, hours, restock
  // and won't-buy outright (#119 fix 3). Deriving it from the source's own
  // Item Piles data is a defensive fallback for a source that somehow still
  // lacks one.
  let sourceShop = sourceData.flags["merchant-presets"]?.shop;
  if (!hasCurrentShop(sourceData)) {
    const derived = derivedShop(sourceData);
    if (!derived.ok) throw new Error(`merchant ${sourceUuid} has no valid shop config: ${derived.errors.join("; ")}`);
    sourceShop = derived.shop;
  }
  const plan = planShop({ ...sourceData, uuid: source.uuid }, actor.toObject(), keepIds, sourceShop);

  // Hold the merchant while it is half built: the flag update below puts it on
  // a compendium table, and the updateActor hook would otherwise take it for
  // a fresh arrival and roll a shelf the stock has not reached yet.
  rewiring.add(actor.id);
  try {
    // Out of their containers before the containers go, since dnd5e may take
    // a container's contents with it.
    if (plan.updates.length) await actor.updateEmbeddedDocuments("Item", plan.updates);
    if (plan.deletes.length) await actor.deleteEmbeddedDocuments("Item", plan.deletes);
    await actor.update({
      "flags.item-piles.data": _replace(plan.pileData),
      [`flags.${MODULE}.purse`]: plan.moduleFlags.purse,
      [`flags.${MODULE}.itemFlags`]: plan.moduleFlags.itemFlags ? _replace(plan.moduleFlags.itemFlags) : null,
      [`flags.${MODULE}.containers`]: plan.moduleFlags.containers ? _replace(plan.moduleFlags.containers) : null,
      [`flags.${MODULE}.shop`]: _replace(plan.moduleFlags.shop),
      // A new shelf from a new table: the next restock adopts it afresh (#135 review).
      [`flags.${MODULE}.shelf`]: null,
      [`flags.${MODULE}.schedule`]: null,
      [`flags.${MODULE}.magicSchedule`]: null,
      [`flags.${MODULE}.lines`]: null,
      [`flags.${MODULE}.restockedAt`]: null,
      [`flags.${MODULE}.lastRestockAt`]: null,
      [`flags.${MODULE}.magicLastRestockAt`]: null,
      "system.currency": plan.currency
    });
    if (plan.creates.length) await actor.createEmbeddedDocuments("Item", plan.creates, { keepId: true });
    // Migrated to the shop window here (the plan copies the source's Item Piles data, switched
    // on for this), then the chosen merchant's table draws this shop's first shelf. Still held:
    // this user's own updates fire updateActor, whose arrival hook would otherwise roll the shelf
    // a second time (#138 review). Already on the trade queue, so the restock is called directly.
    await migrateShop(actor);
    await restockAll(actor);
  } finally {
    rewiring.delete(actor.id);
  }
  return actor.items.filter(i => !isGear(i)).length;
}

/** Ask which shop an NPC should become, then make it so. */
async function shopDialog(actor) {
  const pack = game.packs.get(`${MODULE}.merchants`);
  const shops = listShops(await pack.getIndex());
  const marker = actor.getFlag(MODULE, "shop");
  // A shipped merchant's own name preselects it, so an NPC that was never set
  // up as a shop before still opens on a sensible guess.
  const strippedName = actor.name.match(/^(.*) \((?:Village|Town|City)\)$/)?.[1];
  const current = shops.find(s => Object.values(s.tiers).includes(marker?.source))?.name
    ?? shops.find(s => s.name === strippedName)?.name;
  const tier = tierOf(actor);
  const esc = foundry.utils.escapeHTML;
  const name = esc(actor.name);

  const option = (value, label, selected) =>
    `<option value="${esc(value)}"${selected ? " selected" : ""}>${esc(label)}</option>`;
  const gear = keepableItems(actor.toObject()).map(i =>
    `<label class="checkbox"><input type="checkbox" name="keep.${i._id}" checked> ${esc(i.name)}</label>`).join("");

  const content = `
    <div class="form-group"><label>Shop</label>
      <select name="shop">${shops.map(s => option(s.name, s.name, s.name === current)).join("")}</select></div>
    <div class="form-group"><label>Settlement</label>
      <select name="tier">${TIERS.map(t => option(t, t, t === tier)).join("")}</select></div>
    ${gear ? `<fieldset><legend>Keep as ${name}'s own gear</legend>${gear}</fieldset>` : ""}
    <p class="notes">Replaces ${name}'s merchant settings, coin and stock. ${name}'s portrait, name,
      stat block and token are unchanged. Unticked items are deleted and can't be restored.</p>`;

  const result = await foundry.applications.api.DialogV2.wait({
    window: { title: `Set up ${actor.name} as a shop` },
    content,
    buttons: [
      { action: "apply", label: "Set up shop", icon: "fa-solid fa-store", default: true,
        callback: (_event, button) => foundry.utils.expandObject(
          new foundry.applications.ux.FormDataExtended(button.form).object) },
      { action: "cancel", label: "Cancel" }
    ],
    rejectClose: false
  });
  if (!result || result === "cancel") return;

  const shop = shops.find(s => s.name === result.shop);
  const uuid = shop?.tiers[result.tier];
  if (!uuid) {
    ui.notifications.error(`There is no ${result.shop} (${result.tier}) in the Merchants compendium.`);
    return;
  }
  const keepIds = Object.entries(result.keep ?? {}).filter(([, on]) => on).map(([id]) => id);
  const { status, lines } = await requestSetUp(actor, uuid, keepIds);
  if (status === "done") ui.notifications.info(`${actor.name} is now a ${shop.name} (${result.tier}): ${lines} stock lines.`);
  else if (status === "failed") ui.notifications.error(`${actor.name} couldn't be set up as a shop. The GM's console says why.`);
  else ui.notifications.warn(`No GM answered setting up ${actor.name} as a shop yet. It may still finish; check before trying again.`);
}

/** The Actors sidebar entry. Registered at init, before the sidebar first renders. */
function registerShopSetup() {
  Hooks.on("getActorContextOptions", (app, options) => {
    // Compendium extends DocumentDirectory too, so an Actor compendium fires
    // this hook as well — and an imported actor keeps its compendium id, so
    // resolving it against game.actors would act on the world copy from a
    // right-click in the pack. World directory only.
    if (app.collection !== game.actors) return;
    const actorOf = li => game.actors.get(li.closest("[data-entry-id]")?.dataset.entryId);
    options.push({
      label: "Set up as shop…",
      icon: "fa-solid fa-store",
      visible: li => game.user.isGM && actorOf(li)?.type === "npc",
      onClick: (_event, li) => {
        const actor = actorOf(li);
        if (actor) shopDialog(actor).catch(err => {
          console.error(`${MODULE} | could not set up "${actor.name}" as a shop`, err);
          ui.notifications.error(`Could not set up ${actor.name} as a shop: ${err.message}`);
        });
      }
    });
  });
}

/* ----------------------------------------------------------------- settings */

/**
 * A shop good's New mark goes as it sells out, or as anything but a restock refills it from 0: a
 * trade, the GM on the NPC sheet, a drop (#152). One place for every way a quantity moves.
 */
Hooks.on("preUpdateItem", (item, changes) => {
  const quantity = foundry.utils.getProperty(changes, "system.quantity");
  const setsNewAt = foundry.utils.hasProperty(changes, `flags.${MODULE}.newAt`);
  if (dropsNewMark(item, quantity, setsNewAt)) foundry.utils.setProperty(changes, `flags.${MODULE}.newAt`, null);
});

/** An Item Piles good dropped onto a shop takes its service and infinite settings now, not on the next load (#289). */
Hooks.on("preCreateItem", item => {
  if (!isMigratable(item.parent)) return;
  // The document, not the creation data: data written with dot-path keys reads only through it.
  const stock = dropStock(item.toObject(), item.parent);
  if (stock) item.updateSource({ [`flags.${MODULE}.stock`]: stock });
});

Hooks.once("init", () => {
  registerHaggleMessage();
  (CONFIG.queries ??= {})[QUERY] = handleTradeQuery;
  CONFIG.queries[RESTOCK_QUERY] = handleRestockQuery;
  CONFIG.queries[SETUP_QUERY] = handleSetupQuery;
  CONFIG.queries[HAGGLE_QUERY] = handleHaggleQuery;
  game.settings.register(MODULE, "stockMode", {
    name: "Shop stock",
    hint: "Unlimited: shops never run out of ordinary goods (poisons, scrolls, gunpowder and "
      + "firearms are always limited, and containers are always one-of). Finite: every good gets "
      + "a rolled stock count scaled to its price and the settlement size, and can sell out, so an "
      + "expensive item may not be in stock at all. Either way, a magic item is a rare find: on the "
      + "shelf at some restocks, one at a time.",
    scope: "world",
    config: true,
    type: String,
    choices: {
      unlimited: "Unlimited: shops never run out",
      finite: "Finite: rolled stock that can sell out (default)"
    },
    default: "finite"
  });

  game.settings.register(MODULE, "merchantPurse", {
    name: "Merchant coin",
    hint: "Finite: each shop has a purse scaled to its trade and settlement size (40 gp for a "
      + "village innkeeper, 12,500 for a city dock) and cannot buy beyond it, so a party with "
      + "3,000 gp of loot has to find a buyer who can afford it. Unlimited: any merchant can buy "
      + "anything, and the purse is decorative.",
    scope: "world",
    config: true,
    type: String,
    choices: {
      finite: "Finite: shops can run out of coin (default)",
      unlimited: "Unlimited: shops can always pay"
    },
    default: "finite"
  });

  // The world's default rates (#110), as percentages; a shop's own terms (its Settings tab) and
  // category rules override them. Read through trade-desk.mjs `worldTerms`, by the window and the
  // trade alike.
  game.settings.register(MODULE, "sellsAt", {
    name: "Shops sell at (%)",
    hint: "What a shop charges, as a percentage of an item's price, when its own terms are set to "
      + "World default (the shop window's Settings tab): 100 is list price, 120 a markup. Most "
      + "shipped merchants import on World default; a few set their own rates, and so do shops "
      + "imported or set up before 2.0. Open shop windows reprice at once.",
    scope: "world",
    config: true,
    type: new foundry.data.fields.NumberField({ required: true, nullable: false, min: 1, step: 1, initial: 100 }),
    default: 100
  });

  game.settings.register(MODULE, "buysAt", {
    name: "Shops buy at (%)",
    hint: "What a shop pays for what players sell it, as a percentage of the item's value, when "
      + "its own terms are set to World default: 50 is half. Most shipped merchants import on "
      + "World default. A shop never pays more than it would charge.",
    scope: "world",
    config: true,
    type: new foundry.data.fields.NumberField({ required: true, nullable: false, min: 0, step: 1, initial: 50 }),
    default: 50
  });

  game.settings.register(MODULE, "autoRestock", {
    name: "Shops restock on their schedule",
    hint: "Each shop restocks when its doors open on its due day, every few days by its kind "
      + "(an inn daily, a jeweler fortnightly), on Foundry's own calendar. A restock redraws only "
      + "what the shop's stock table put there; anything you added by hand stays, and a line you "
      + "hid or edited keeps your settings. Worlds upgrading from 1.x keep this off until you turn "
      + "it on.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  // #251: on in a new world, off where shops already trade (`applySourcesDefault`); read at each restock (`sourcesFor`).
  game.settings.register(MODULE, "stockFromSources", {
    name: "MERCHANT_PRESETS.Sources.Setting.Name",
    hint: "MERCHANT_PRESETS.Sources.Setting.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: (value, options, userId) => offerSourcesRestock(value, userId)
  });

  // Whether the stockFromSources default (#251) has been decided: once, at this world's first load with it.
  game.settings.register(MODULE, "stockFromSourcesDecided", {
    scope: "world", config: false, type: Boolean, default: false
  });

  game.settings.register(MODULE, "otherCustomers", {
    name: "Other customers",
    hint: "Between restocks, other people buy from each shop while it's open: stock leaves the shelf "
      + "and their coin goes into the till. Quiet is half as busy as Busy. Each shop has a kind of day "
      + "(a market day, a festival), shown in its window and changeable in its settings. Worlds that "
      + "already had shops start with this off.",
    scope: "world",
    config: true,
    type: String,
    choices: { off: "Off", quiet: "Quiet", busy: "Busy" },
    default: "busy"
  });

  // Whether the otherCustomers default (#226) has been decided: once, at this world's first load with it.
  game.settings.register(MODULE, "otherCustomersDecided", {
    scope: "world", config: false, type: Boolean, default: false
  });

  // Last world time a restock pass ran for, so a reload cannot re-fire one.
  game.settings.register(MODULE, "lastRestockTime", {
    scope: "world", config: false, type: Number, default: 0
  });

  // Whether the autoRestock default (#105) has already been decided.
  // Decided once, at this world's first 2.0 load, and never again: a 2.0
  // #57 setup (#57's own marker carries no version until #119 rebuilds it)
  // would otherwise read as one more 1.x merchant on a later reload, and
  // flip a genuinely fresh 2.0 world's default off (#100 review).
  game.settings.register(MODULE, "autoRestockDecided", {
    scope: "world", config: false, type: Boolean, default: false
  });

  game.settings.register(MODULE, "followClock", {
    name: "Shops follow the world clock",
    hint: "Trading hours, scheduled restocks, fresh stock and the dates on a bill all run on the "
      + "world clock. Auto follows it where anything keeps time: dnd5e's calendar is on, a calendar "
      + "module runs it, or a whole day has passed on the clock (combat alone doesn't count). Where "
      + "shops don't follow it, they're always open, restock only by hand, and put no date on a bill.",
    scope: "world",
    config: true,
    type: String,
    choices: { auto: "Auto", always: "Always", never: "Never" },
    default: FOLLOW_CLOCK_MODES[0]
  });

  game.settings.register(MODULE, "tradingHours", {
    name: "Shops keep their trading hours",
    hint: "Every merchant ships with hours and closes to players outside them, on Foundry's own "
      + "world clock, so any calendar that advances time works. A jeweler keeps 09:00 to 17:00, a "
      + "dock opens at 05:00, and a fence trades 20:00 to 04:00. Turn it off and every shop stays "
      + "open around the clock.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE, "ignoreStockWeight", {
    name: "Shop stock is not carried",
    hint: "A merchant's wares and till sit in its own inventory, so dnd5e has the shopkeeper "
      + "carrying the whole shelf: a city stable holds 14,775 lb against a capacity of 240. That "
      + "does nothing until you turn on dnd5e's Encumbrance variant, which then leaves every "
      + "shopkeeper permanently Exceeding Carrying Capacity. Turn this on to cancel the weight of "
      + "the stock and the purse, leaving the shopkeeper's own equipment to count normally. Off by default, because encumbrance is.",
    scope: "world",
    config: true,
    type: Boolean,
    default: false,
    onChange: () => syncStockWeightAll()
  });

  game.settings.register(MODULE, "drinksHydrate", {
    name: "Ale and wine slake thirst",
    hint: "With Simple Nutrition 5e installed, count ale and wine towards a character's water "
      + "instead of their food (that module treats an item as one or the other, never both). "
      + "One drink is worth a pint; a Medium creature needs a gallon a day. Takes effect on reload.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE, "mealsFeed", {
    name: "Meals feed the buyer",
    hint: "With Simple Nutrition 5e 1.0 or later installed, buying a meal at an inn asks the buyer whether to "
      + "eat it there and then, and credits today's food and drink by the meal's quality: a "
      + "squalid meal is a quarter of a Medium creature's day with nothing to drink, a modest one "
      + "a full day's food and a pint, an aristocratic one a feast. Meals are services, so no item "
      + "changes hands either way.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE, "activityFeeds", {
    name: "Eating from the sheet counts",
    hint: "With Simple Nutrition 5e 1.0 or later installed, using the Consume activity on ale, wine, bread or cheese "
      + "from a character sheet records the food or water, as if it had been consumed through Simple "
      + "Nutrition's own dialog. Off: only that dialog counts.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE, "animalsSpawn", {
    name: "Bought animals are added to the world",
    hint: "The SRD has no animal items (a riding horse is a stat block), so the goods a stable "
      + "sells are placeholders at the SRD price. With this on, buying one copies the SRD stat "
      + "block into the world as an actor in a \"Purchased Animals\" folder, owned by whoever owns "
      + "the buying character, and the item in their pack becomes the bill of sale linking to it. "
      + "Nothing is placed on a scene; drag the animal in from the sidebar.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE, "tradeChat", {
    name: "Trades in chat",
    hint: "Each trade made in the shop window posts one receipt in chat: what changed hands and for how "
      + "much. Public, whispered to the GMs, or off. Whispered also whispers the spellcasting "
      + "announcement; to turn that off, use its own setting below.",
    scope: "world",
    config: true,
    type: String,
    choices: { public: "Public (default)", gm: "Whispered to the GMs", off: "Off" },
    default: "public"
  });

  game.settings.register(MODULE, "spellcastingToChat", {
    name: "Bought spellcasting is announced in chat",
    hint: "Buying a spellcasting service moves gold and nothing else. With this on, the shop says in "
      + "chat which spell it casts and for whom, linking the spell and any effects to drag onto the "
      + "creature it was cast on; for a service sold by level it asks the buyer to name the spell. "
      + "Nothing is applied automatically. Whispered to the GMs when trades are.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.settings.register(MODULE, "shopAccess", {
    name: "Shop access",
    hint: "Within reach: a player opens a shop by double-clicking its token while a token of theirs "
      + "stands within 5 ft of it, and shops stay out of players' Actors sidebar. From anywhere: "
      + "placing a shop's token opens it to every player, from the sidebar too, for games played "
      + "without a map. A player you give a level of their own on a shop opens it from anywhere either way.",
    scope: "world",
    config: true,
    type: String,
    choices: { reach: "Within reach of a token (default)", anywhere: "From anywhere" },
    default: "reach",
    onChange: () => sweepAccess().catch(err => console.error(`${MODULE} |`, err))
  });

  registerShopSetup();
});

// After every module's `init`: the system has set its Token class, and no token is drawn yet, so
// the wraps reach every token's double-click (core binds them when a token is drawn).
Hooks.once("setup", () => {
  registerCounter();
  registerShelfCards();
});

/** The world's *Shop access* (#166): "reach" or "anywhere". */
function shopAccess() {
  try { return accessModeOf(game.settings.get(MODULE, "shopAccess")); } catch { return "reach"; }
}

/** Whether `actor` is one of this module's shops. */
const isShopActor = actor => !!actor?.flags?.[MODULE]?.shop;

/**
 * Open a shop at its counter (#166): double-clicking a shop's token, a player opens it when a
 * token of theirs stands within reach, and is told to step up otherwise. Core gates a double-click
 * on `Token#_canView` (Limited on the actor) before `_onClickLeft2` ever runs, and in reach mode a
 * shop is None to players, so both are wrapped, for shop tokens and players only: `_canView` gates
 * nothing but the double-click (placeable-object.mjs `_createInteractionManager`), so hover, the
 * HUD, control and configuring keep core's rules.
 */
function registerCounter() {
  if (!libWrapper || !CONFIG.Token?.objectClass) return;
  const TOKEN = "CONFIG.Token.objectClass.prototype";
  const atCounter = (token, user) => !user?.isGM && shopAccess() === "reach" && isShopActor(token.actor);
  libWrapper.register(MODULE, `${TOKEN}._canView`, function (wrapped, user, event) {
    if (!atCounter(this, user)) return wrapped(user, event);
    // Core's own guards, bar the permission (token.mjs `_canView`): not on another layer, while
    // placing a region, dragging, or measuring (#167 review).
    if (!this.layer?.active || canvas.regions?._placementContext || this.layer._draggedToken) return false;
    if (canvas.controls?.ruler?.active || (CONFIG.Canvas?.rulerClass?.canMeasure && event?.type === "pointerdown")) return false;
    return true;
  }, "MIXED");
  libWrapper.register(MODULE, `${TOKEN}._onClickLeft2`, function (wrapped, event) {
    if (!atCounter(this, game.user)) return wrapped(event);
    const shop = this.actor;
    if (canOpenOn(canvas.scene, shop, game.user, "reach", CONST.GRID_TYPES?.GRIDLESS ?? 0)) return shop.sheet?.render({ force: true });
    // A shop the GM switched off is no shop to step up to.
    if (!accessOf(shop, game.user, "reach").switchedOff) ui.notifications.info(game.i18n.localize("MERCHANT_PRESETS.Shop.Reach.TooFar"));
  }, "MIXED");
}

/**
 * A shop's goods on dnd5e's item card (#170): "Not Equipped" and proficiency are worked out against
 * the shop NPC, so a good a shop owns keeps only its attunement pill (shop-view.mjs
 * `shelfCardProperties`). dnd5e mixes `equippableItemCardProperties` into each item type's data
 * model, so it's wrapped per type, where it's there; a dnd5e without it keeps its own pills.
 */
function registerShelfCards() {
  if (!libWrapper) return;
  for (const [type, model] of Object.entries(CONFIG.Item?.dataModels ?? {})) {
    if (!model?.prototype || !("equippableItemCardProperties" in model.prototype)) continue;
    libWrapper.register(MODULE, `CONFIG.Item.dataModels.${type}.prototype.equippableItemCardProperties`, function (wrapped) {
      const properties = wrapped();
      return isShopActor(this.parent?.actor) ? shelfCardProperties(properties, this.parent) : properties;
    }, "WRAPPER");
  }
}

/**
 * Bring every shop's default ownership into line with *Shop access* (#166, reach.mjs
 * `accessOwnership`): when the GM switches it, and once a world loads. The active GM alone writes.
 */
async function sweepAccess() {
  if (game.users.activeGM !== game.user) return;
  const mode = shopAccess();
  const worldId = game.world?.id ?? null;
  for (const actor of game.actors.filter(isShopActor)) {
    const hasTokenOnScene = game.scenes.some(scene => scene.tokens.some(t => t.actorId === actor.id));
    const update = accessOwnership(actor.toObject(), { mode, hasTokenOnScene, worldId, isPlayer });
    if (update) await actor.update(update).catch(err => console.error(`${MODULE} |`, err));
  }
}

Hooks.once("ready", async () => {
  game.modules.get(MODULE).api = { registerDrinks, restock: async actor => (await requestRestock(actor)).restocked, requestRestock, scheduledRestocks, syncStockWeight, syncStockWeightAll,
    setUpShop: async (actor, sourceUuid, keepIds) => (await requestSetUp(actor, sourceUuid, keepIds)).lines, requestSetUp, migrateShop, migrateAll, trade, bundleOf: item => bundleOf(item),
    callHaggle: call => requestHaggle({ call }) };

  // Every client evaluates its own nutrition candidates, so this must run for
  // players too.
  registerDrinks();
  // The buyer's own client answers the meal prompt and posts the spellcasting
  // announcement, so trades are heard by players too.
  registerTradeListeners();
  registerActivityMeals();
  registerTradeDesk();

  if (!game.user.isGM) return;
  warnOutdatedNutrition();

  // The world's one-time autoRestock decision (#105), before any shop migrates. Awaited: a failed
  // write here must close migrationGateOpen before anything below can migrate a shop (#100 review).
  try { await applyAutoRestockDefault(); }
  catch (err) {
    migrationGateOpen = false;
    console.error(`${MODULE} | could not apply the autoRestock default; migration deferred to next load`, err);
  }

  // The world's one-time other customers decision (#226): Off where shops already trade. Not awaited
  // by anything that follows, so a failed write only leaves the decision to the next load.
  try { await applyCustomersDefault(); }
  catch (err) { console.error(`${MODULE} | could not apply the other customers default`, err); }

  // And the stock from sources one (#251), the same way.
  try { await applySourcesDefault(); }
  catch (err) { console.error(`${MODULE} | could not apply the stock from sources default`, err); }

  // A GM's arriving shop is taken in on one tab: the active GM's claiming tab, whichever GM brought
  // it, where setups, trades and the scheduled restocks run on one queue. Anywhere else, two tabs,
  // or an arrival and a restock, could each roll a shelf (#136, #157 review). Known limit: one that
  // arrives while the claim names a tab that's gone (up to CLAIM_STALE_MS) is taken in by the
  // load-time sweep below, at the next world load. Sweeping at the takeover instead can roll twice:
  // two tabs taking the claim at once each briefly read it as theirs, and a claimer that lost it
  // mid-setup is still building.
  const takesIn = userId => game.users.get(userId)?.isGM && game.users.activeGM === game.user && claimsTrades(tradeClaim(), thisTab());
  Hooks.on("createActor", (actor, _options, userId) => {
    if (!takesIn(userId)) return;
    arrive(actor).catch(err => console.error(`${MODULE} |`, err));
  });

  // Before any restock: a good the pack dropped would stop its shop restocking (#243).
  const retired = await retireGoodsAll();
  if (retired) log(`let go of goods no longer shipped on ${retired} shop(s)`);
  // The shops restock on their own schedule (#105).
  registerRestock();
  // A shop arriving is new to this world, whatever its flags say: one exported after it was made
  // visitable, or after the GM switched Players can visit on (#110), comes back with its ownership
  // cleared but its mark kept (#138 review, round 9; #140 review, round 6). Switched off, the
  // choice stays: hidden is right whatever ownership came along, a duplicate's included (round 8).
  Hooks.on("preCreateActor", actor => {
    const flags = actor.flags?.[MODULE];
    if (flags?.madeVisitable != null) actor.updateSource({ [`flags.${MODULE}.madeVisitable`]: null });
    if (flags?.visibility === true) actor.updateSource({ [`flags.${MODULE}.visibility`]: null });
    // A pack merchant arrives with its sheet (#199); a shop without one (a 1.x one, from an
    // Adventure say) gets it here, in a world compendium too, where it opens as a preview.
    const sheetClass = shopSheetOnArrival(actor);
    if (sheetClass) actor.updateSource({ "flags.core.sheetClass": sheetClass });
  });
  Hooks.on("createToken", token => {
    if (game.users.activeGM !== game.user) return;   // one GM does the writing
    makeVisitable(token).catch(err => console.error(`${MODULE} |`, err));
  });
  // A scene arriving with tokens already on it (an Adventure or scene import) fires createScene
  // alone, never createToken for them (#138 review).
  Hooks.on("createScene", scene => {
    if (game.users.activeGM !== game.user || scene.pack) return;
    for (const token of scene.tokens ?? []) makeVisitable(token).catch(err => console.error(`${MODULE} |`, err));
  });

  // Dragging in a shop the world already holds offers Replace Actor, and that is the default:
  // Foundry keeps the compendium id on import, then writes the compendium data over the existing
  // actor as an update (#66). Fresh pack data, still on its compendium stock table with no shelf
  // key, rolls its own shelf (`arrive`); an ordinary edit never re-rolls a shop.
  Hooks.on("updateActor", (actor, _changes, _options, userId) => {
    if (!takesIn(userId) || !rollsOnArrival(actor)) return;
    arrive(actor).catch(err => console.error(`${MODULE} |`, err));
  });
  releaseStraysAll().then(n => { if (n) log(`let go of stray kit ids on ${n} merchant(s)`); });
  migrateAll()
    .then(n => { if (n) log(`migrated ${n} shop(s) to their 2.0 config`); })
    // Replaced from the pack while the world was closed (#66): fresh pack data, never rolled.
    // One GM does it, as for the migration: two would each adopt and draw a shelf (#138 review).
    .then(() => {
      if (game.users.activeGM !== game.user) return;
      return Promise.all(game.actors.filter(rollsOnArrival).map(arrive));
    })
    // Every shop as *Shop access* has it now, not only when the GM switches it: the default is never
    // stored, so a shop an earlier build opened on placing its token would otherwise stay open to
    // every player in reach mode (#167 live check). It writes only what disagrees.
    .then(() => sweepAccess())
    .catch(err => console.error(`${MODULE} |`, err));

  log("ready");
});
/** Ids of the shops `arrive` is working on right now: a create and an update can come together. */
const arriving = new Set();

/**
 * A shop arriving: created in this world (dragged in from the pack, a world compendium or an
 * Adventure), or fresh pack data written over an existing actor by Replace Actor (#66). Migrated to
 * its shop window, let go of stray kit ids (#89, which would hide goods from the window), and, when
 * it's fresh pack data, given its own shelf by a first restock. Fresh pack data is still on its
 * compendium stock table with no shelf key; a shop that has either been rolled here or wired to a
 * world table by 1.x keeps the shelf it has.
 *
 * @param {Actor} actor
 */
async function arrive(actor) {
  // A shop being set up (`setUpShopNow`) is half built until it finishes, and migrates and rolls
  // its own shelf there (#138 review).
  if (actor.pack || arriving.has(actor.id) || rewiring.has(actor.id)) return;
  arriving.add(actor.id);
  try {
    await migrateShop(actor);
    // preCreateActor gives a new shop its sheet, but Replace Actor is an update that writes the
    // pack's flags, which carry none, over the actor's own (#66, #204 review).
    const sheetClass = shopSheetOnArrival(actor);
    if (sheetClass) await actor.update({ "flags.core.sheetClass": sheetClass });
    if (!isPreset(actor)) return;
    await releaseStrays(actor);
    // One from an older build, arriving after the load-time pass, before it ever restocks (#243).
    await retireGoods(actor);
    if (rollsOnArrival(actor)) await restockAll(actor, restock);
  } finally {
    arriving.delete(actor.id);
  }
}

/**
 * From anywhere only (#166's *Shop access*): make a hidden shop visitable when the GM places its
 * token (#104, decided on the issue): shops arrive hidden (ownership None) so an unplaced one stays
 * out of players' Actors sidebar, and a placed one opens for players on a double-click, which core
 * gates on Limited. A GM's own choice holds either way: any default ownership but None, or the
 * "Players can visit" switch (#110, `flags.merchant-presets.visibility`) once it's been set. In
 * reach mode a shop stays hidden: players open it at its counter (`registerCounter`).
 *
 * @param {TokenDocument} token
 */
async function makeVisitable(token) {
  const LIMITED = 1;   // CONST.DOCUMENT_OWNERSHIP_LEVELS
  if (shopAccess() !== "anywhere") return;
  // A token in a compendium scene (an Adventure being built) is on no world scene, though its
  // baseActor still resolves to the world actor by id (#138 review).
  if (token.parent?.pack) return;
  const actor = token.baseActor ?? token.actor;
  // Any shop the migration takes, not only one it already has: a 1.x merchant dropped straight onto
  // the canvas lands before its migration writes the 2.0 config (#138 review).
  if (!actor || actor.pack || !isMigratable(actor)) return;
  if (actor.flags?.[MODULE]?.visibility != null) return;
  // Once per shop, in this world: a GM who sets it back to None afterwards has decided, and None
  // set by hand looks exactly like the untouched default. A GM's own ownership, a player's own
  // level included, holds (#138 review).
  const worldId = game.world?.id ?? null;
  if (isMadeVisitable(actor, worldId) || isOwnershipChosen(actor, isPlayer)) return;
  await actor.update({ "ownership.default": LIMITED, [`flags.${MODULE}.madeVisitable`]: worldId });
}
