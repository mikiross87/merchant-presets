import { test } from "node:test";
import assert from "node:assert/strict";
import { applyMeal, mealsFeed } from "../scripts/nutrition.mjs";

const needs = { food: 1, water: 1 };          // a Medium creature's day
const large = { food: 4, water: 4 };
const tiny = { food: 0.25, water: 0.25 };
const modest = { food: 1, water: 0.125 };
const squalid = { food: 0.25, water: 0 };

test("adds the meal's food and water to today's tally", () => {
  const r = applyMeal({ food: 0.5, water: 0.25 }, needs, modest, 1, {});
  assert.equal(r.state.food, 1.5);
  assert.equal(r.state.water, 0.375);
});

test("the tally is a fraction of the day's need, not pounds or gallons", () => {
  const big = applyMeal({ food: 0, water: 0 }, large, modest, 1, {});
  assert.equal(big.state.food, 0.25);
  assert.equal(big.state.water, 0.03125);
  const small = applyMeal({ food: 0, water: 0 }, tiny, { food: 0, water: 0.125 }, 1, {});
  assert.equal(small.state.water, 0.5);
});

test("a condition clears when the fraction reaches a whole day, whatever the size", () => {
  const r = applyMeal({ food: 0.75, water: 0 }, large, modest, 1, { malnourished: true });
  assert.equal(r.state.food, 1);
  assert.equal(r.clearMalnutrition, true);
  const short = applyMeal({ food: 0, water: 0 }, large, modest, 3, { malnourished: true });
  assert.equal(short.clearMalnutrition, false);
});

test("quantity multiplies", () => {
  const r = applyMeal({ food: 0, water: 0 }, needs, squalid, 4, {});
  assert.equal(r.state.food, 1);
});

test("clears malnutrition only once the day's food need is met, and records it", () => {
  const short = applyMeal({ food: 0, water: 0 }, needs, squalid, 1, { malnourished: true });
  assert.equal(short.clearMalnutrition, false);
  assert.equal(short.state.foodConditionRemoved, false);
  const full = applyMeal({ food: 0, water: 0 }, needs, modest, 1, { malnourished: true });
  assert.equal(full.clearMalnutrition, true);
  assert.equal(full.state.foodConditionRemoved, true);
});

test("clears dehydration the same way, independently", () => {
  const r = applyMeal({ food: 0, water: 0.875 }, needs, modest, 1, { dehydrated: true });
  assert.equal(r.clearDehydration, true);
  assert.equal(r.state.waterConditionRemoved, true);
  assert.equal(r.clearMalnutrition, false);
});

test("never clears a condition the actor does not have, and keeps an earlier marker", () => {
  const r = applyMeal({ food: 0, water: 0, foodConditionRemoved: true }, needs, modest, 1, {});
  assert.equal(r.clearMalnutrition, false);
  assert.equal(r.state.foodConditionRemoved, true);
});

test("a day's worth eaten a piece at a time reaches a whole day, whatever the need", () => {
  const wedge = { food: 0.5, water: 0 };
  const ale = { food: 0, water: 0.125 };
  let fed = { state: { food: 0, water: 0 } };
  for (let i = 0; i < 6; i++) fed = applyMeal(fed.state, { food: 3, water: 1 }, wedge, 1, { malnourished: true });
  assert.equal(fed.state.food, 1);
  assert.equal(fed.clearMalnutrition, true);
  let drunk = { state: { food: 0, water: 0 } };
  for (let i = 0; i < 6; i++) drunk = applyMeal(drunk.state, { food: 1, water: 0.75 }, ale, 1, { dehydrated: true });
  assert.equal(drunk.state.water, 1);
  assert.equal(drunk.clearDehydration, true);
  let thirds = { state: { food: 0, water: 0 } };
  for (let i = 0; i < 3; i++) thirds = applyMeal(thirds.state, { food: 3, water: 1 }, { food: 1, water: 0 }, 1, { malnourished: true });
  assert.equal(thirds.state.food, 1);
  assert.equal(thirds.clearMalnutrition, true);
  const third = applyMeal({ food: 0, water: 0 }, { food: 3, water: 1 }, { food: 1, water: 0 }, 1, {});
  assert.equal(third.state.food, 1 / 3);
});

test("a meal leaves the tally it provides nothing for untouched, even against a need of zero", () => {
  const bread = { food: 1, water: 0 };
  const r = applyMeal({ food: 0, water: 0.5 }, { food: 1, water: 0 }, bread, 1, {});
  assert.equal(r.state.water, 0.5);
});

test("anything meets a need of zero", () => {
  const bread = { food: 1, water: 0 };
  const r = applyMeal({ food: 0, water: 0 }, { food: 0, water: 1 }, bread, 1, { malnourished: true });
  assert.equal(r.state.food, 1);
  assert.equal(r.clearMalnutrition, true);
});

test("only clears the condition for what the meal provides, as Simple Nutrition does", () => {
  const ale = { food: 0, water: 0.125 };
  const r = applyMeal({ food: 1, water: 0 }, needs, ale, 1, { malnourished: true });
  assert.equal(r.clearMalnutrition, false);
  assert.equal(r.state.foodConditionRemoved, false);
});

test("untouched state fields survive", () => {
  const r = applyMeal({ food: 0, water: 0, starvation: 3 }, needs, modest, 1, {});
  assert.equal(r.state.starvation, 3);
});

import { nutritionOfItem, snRecordsUse, usageConsumes } from "../scripts/nutrition.mjs";

const water = new Set(["water-pint", "ale", "wine-common"]);
// Simple Nutrition 1.0/1.1 count a pint per drink.
const sn11 = { WATER_IDENTIFIERS: water, WATER_ITEM_AMOUNT: 0.125 };
const ale = { type: "consumable", consumableType: "food", identifier: "ale", weightLb: 0.5 };
const bread = { type: "consumable", consumableType: "food", identifier: "bread", weightLb: 1 };

test("a registered drink is water, worth one pint, never food", () => {
  assert.deepEqual(nutritionOfItem(ale, sn11), { food: 0, water: 0.125 });
});

test("a registered drink is water by its weight under Simple Nutrition 1.2+ (#315)", () => {
  // 1.2 replaced WATER_ITEM_AMOUNT (a pint per drink) with WATER_GALLONS_PER_POUND (by weight).
  const sn12 = { WATER_IDENTIFIERS: water, WATER_GALLONS_PER_POUND: 0.125 };
  // Simple Nutrition credits a 0.5 lb mug of ale 0.0625 gal; we must credit the same.
  assert.deepEqual(nutritionOfItem(ale, sn12), { food: 0, water: 0.0625 });
  assert.deepEqual(nutritionOfItem(bread, sn12), { food: 1, water: 0 });
  // a weightless drink has no amount by weight; Simple Nutrition's own dialog decides that one
  assert.equal(nutritionOfItem({ ...ale, weightLb: 0 }, sn12), null);
});

test("other food consumables are food by weight", () => {
  assert.deepEqual(nutritionOfItem(bread, sn11), { food: 1, water: 0 });
});

test("things Simple Nutrition would not list are not nutrition", () => {
  assert.equal(nutritionOfItem({ ...bread, type: "loot" }, sn11), null);
  assert.equal(nutritionOfItem({ ...bread, consumableType: "potion" }, sn11), null);
  assert.equal(nutritionOfItem({ ...bread, weightLb: 0 }, sn11), null);
  assert.equal(nutritionOfItem({ ...bread, identifier: "waterskin" }, sn11), null);
  // loose water needs a waterskin around it; that is Simple Nutrition's call, not ours
  assert.equal(nutritionOfItem({ ...ale, identifier: "water-pint" }, sn11), null);
});

test("a use only counts when it actually consumed the item", () => {
  assert.equal(usageConsumes({}), true);
  assert.equal(usageConsumes({ consume: true }), true);
  assert.equal(usageConsumes({ consume: { resources: true } }), true);
  assert.equal(usageConsumes({ consume: { resources: [0] } }), true);
  assert.equal(usageConsumes({ consume: false }), false);
  assert.equal(usageConsumes({ consume: { resources: false } }), false);
  assert.equal(usageConsumes({ consume: { resources: [] } }), false);
});

test("a use Simple Nutrition records from its own dialog choice is left to it (#316)", () => {
  // Its onPostUseActivity credits food, water and both; we must not credit the same use again.
  assert.equal(snRecordsUse({ "simple-nutrition-5e": { nutrition: "food" } }), true);
  assert.equal(snRecordsUse({ "simple-nutrition-5e": { nutrition: "water" } }), true);
  assert.equal(snRecordsUse({ "simple-nutrition-5e": { nutrition: "both" } }), true);
  // "none", a skipped dialog, or its dialog integration turned off: nobody else counts it.
  assert.equal(snRecordsUse({ "simple-nutrition-5e": { nutrition: "none" } }), false);
  assert.equal(snRecordsUse({ "simple-nutrition-5e": { extra: 1 } }), false);
  assert.equal(snRecordsUse({}), false);
  assert.equal(snRecordsUse(undefined), false);
});

import { oneAtATime } from "../scripts/nutrition.mjs";

// Foundry applies a flag update locally only once the server answers, so a
// second read that starts before then sees the tally without the first credit.
function slowActor() {
  const actor = { flag: { food: 0, water: 0 } };
  actor.write = state => new Promise(resolve => setTimeout(() => { actor.flag = state; resolve(); }, 10));
  return actor;
}

test("credits for one actor started together all land (#44)", async () => {
  const actor = slowActor();
  const credit = () => oneAtATime("Actor.tess", async () => {
    await actor.write(applyMeal(actor.flag, needs, squalid, 1, {}).state);
  });
  await Promise.all([credit(), credit(), credit(), credit()]);
  assert.equal(actor.flag.food, 1);
});

test("a credit that fails does not hold up the ones queued behind it", async () => {
  const failed = oneAtATime("Actor.tess", async () => { throw new Error("server went away"); });
  const next = oneAtATime("Actor.tess", async () => "fed");
  await assert.rejects(failed, /server went away/);
  assert.equal(await next, "fed");
});

test("different actors do not wait for each other", async () => {
  const order = [];
  const slow = oneAtATime("Actor.a", () => new Promise(resolve => setTimeout(() => { order.push("a"); resolve(); }, 20)));
  const quick = oneAtATime("Actor.b", async () => { order.push("b"); });
  await Promise.all([slow, quick]);
  assert.deepEqual(order, ["b", "a"]);
});

test("meals feed only through an active Simple Nutrition 1.0 or later", () => {
  // foundry.utils.isNewerVersion, for plain dotted versions.
  const newer = (a, b) => {
    const [x, y] = [a, b].map(v => v.split(".").map(Number));
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
    return false;
  };
  assert.equal(mealsFeed({ active: true, version: "1.2.0" }, newer), true);
  assert.equal(mealsFeed({ active: true, version: "0.9.3" }, newer), false);
  assert.equal(mealsFeed({ active: false, version: "1.2.0" }, newer), false);
  assert.equal(mealsFeed(undefined, newer), false);
});

import * as weightRules from "../scripts/nutrition.mjs";

// dnd5e's convertWeight by version. 5.3/6.0 take `to` as a string and return a number. 6.1 takes
// an options object and returns { value, units }; the old form still works there but logs two
// deprecations that dnd5e 6.3 turns into failures (#305).
const KG = 2.20462;
const toLb = (value, from) => (from === "kg" ? value * KG : value);
// foundry.utils.isNewerVersion for plain dotted versions.
const isNewerVersion = (a, b) => a.localeCompare(b, undefined, { numeric: true }) > 0;
function dnd5e60() {
  return (value, from, to) => {
    if (typeof to !== "string") throw new TypeError("dnd5e 6.0 takes `to` as a string");
    return toLb(value, from);
  };
}
function dnd5e61() {
  const deprecations = [];
  const convertWeight = (value, from, options) => {
    if (typeof options === "string") { deprecations.push("to parameter"); options = { to: options }; }
    if (options?.legacy !== false) { deprecations.push("legacy return"); return toLb(value, from); }
    return { value: toLb(value, from), units: options.to };
  };
  return { convertWeight, deprecations };
}

test("a weight in pounds comes out right on dnd5e 6.1+ without the deprecated call form (#305)", () => {
  const { weightInPounds } = weightRules;
  const dnd5e = dnd5e61();
  assert.equal(weightInPounds(1, "kg", dnd5e.convertWeight, "6.1.2", isNewerVersion), KG);
  assert.equal(weightInPounds(0.5, "lb", dnd5e.convertWeight, "6.3.0", isNewerVersion), 0.5);
  assert.deepEqual(dnd5e.deprecations, []);
});

test("a weight in pounds still comes out right on dnd5e 5.3 and 6.0 (#305)", () => {
  const { weightInPounds } = weightRules;
  assert.equal(weightInPounds(1, "kg", dnd5e60(), "6.0.6", isNewerVersion), KG);
  assert.equal(weightInPounds(0.5, "lb", dnd5e60(), "5.3.0", isNewerVersion), 0.5);
});
