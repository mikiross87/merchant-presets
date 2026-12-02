import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorld, loadRuntime } from "./foundry-stub.mjs";

// The #112 haggle card's chrome, driven through the real merchant-presets.mjs: a GM's call posts
// a card that heads like a trade receipt (design XAkJh), the shop speaking, whispered, under the
// "Haggle" strip. The call's rules are tools/haggle.test.mjs's.

async function setUp() {
  const world = createWorld();
  await loadRuntime(world);
  const shop = world.merchant("Armourer_Blacksmiths_Town_");
  shop.name = "Smith & <Sons>";
  shop.img = "icons/smith.webp";
  world.actors.push(shop);
  const aria = world.character("aria", { owners: ["p1"] });
  aria.name = "Aria";
  globalThis.game.messages = [];
  globalThis.foundry.utils.escapeHTML = text => String(text).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const api = globalThis.game.modules.get("merchant-presets").api;
  return { world, shop, aria, api };
}

test("a haggle call posts a whispered merchant-presets.haggle message that holds the call in system (#235)", async () => {
  const { world, shop, aria, api } = await setUp();
  const answer = await api.callHaggle({ shopUuid: shop.uuid, actorUuid: aria.uuid, side: "buy", skill: null, dc: 14 });
  assert.equal(answer.status, "called", JSON.stringify(answer));
  const [card] = world.calls.messages;
  // Drawn on every client from `system` (templates/haggle-card.hbs), so nothing is written to content.
  assert.equal(card.type, "merchant-presets.haggle");
  assert.equal(card.content, undefined);
  assert.equal(card.flags?.["merchant-presets"]?.haggle, undefined);
  // The call keeps what the head needs, so a lapsed or rolled card is drawn the same way.
  assert.equal(card.system.shopName, "Smith & <Sons>");
  assert.equal(card.system.shopImg, "icons/smith.webp");
  assert.equal(typeof card.system.when, "string");
  assert.equal(card.system.actor, aria.uuid);
  assert.equal(card.system.state, "open");
  assert.equal(card.system.dc, 14);
  assert.ok(card.whisper.includes("p1"), "whispered to the character's player");
});

test("the haggle message type is registered at init on dnd5e's chat message model (#235)", async () => {
  await setUp();
  const model = globalThis.CONFIG.ChatMessage.dataModels["merchant-presets.haggle"];
  assert.ok(model, "registered");
  assert.ok(model.prototype instanceof globalThis.dnd5e.dataModels.abstract.ChatMessageDataModel);
  assert.equal(model.metadata.template, "modules/merchant-presets/templates/haggle-card.hbs");
  assert.equal(typeof model.metadata.actions.rollHaggle, "function");
});
