# Shop design (#109)

`shop.pen` is the design for the 2.0 shop window and its trade flows. Open it in [Pencil](https://pencil.dev). #103 builds against this file and this README. The file is the spec; changes to the design happen here first, then in code.

`design/` is excluded from `module.zip`.

## Canvas layout

The canvas has six pages, one per surface (#330). A frame's page says what kind of thing it draws:

| Page | Frames | Rows |
|---|---|---|
| Components | The reusable parts: 00 Components, 00 Window Parts, 00 Settings Parts | one |
| Shop window | Whole windows on the Buy or Sell tab | Storefront (bands 01, 20) · Sell (02) · Closed (04) · Inn and service shops (05, 15) · Compendium preview (16) |
| Settings (GM) | Whole windows on the Settings tab | One per section, in the nav's order: Details · Terms · Deals · Won't buy · Hours · Restock · Customers · Till. A frame sits in the row of the section its nav shows active |
| Narrow | The 480 px windows | Storefront (06, 17) · Sell (11) · Settings (11) |
| Cards & boards | What isn't a whole window: popovers, dialogs, chat cards and the state boards | Popovers and dialogs (01 Terms of Trade, 07 Buyer Picker, 18 Call form) · Trade States (08) · Sell Trade States and the no-clock bill (12, 13) · Deals (10) · Chat cards (07, 21) · Haggle chat card (18) |
| Explore | Ideas, not agreed design (see below) | |

Every page is laid out the same way. A row holds one subject. In a row, frames run left to right in band order, each light master followed by its dark instance (and any other instance of it), 80 px apart. Rows are 120 px apart, and every row starts at x 0. The layer order is the reading order.

**Adding a screen:** give it the next band number (25) and a row in the table below. Put it on the page for its surface, at the right end of the row for its subject, or in a new row at the bottom when it's a new subject. A new state of an existing screen keeps that screen's band number.

A **band** is the number a frame's name starts with. It tags the feature that added the frame, and code comments, `fixtures.mjs` and issues refer to frames by it, so it never changes. Since #330 it no longer says where a frame sits: one band's frames can be on several pages (band 20 has its Settings frames on *Settings (GM)* and its storefront on *Shop window*).

| Band | Frames |
|---|---|
| 00 | Components: the reusable parts and the price states; Window Parts; Settings Parts |
| 01 | Storefront — Light / Dark / Player (Light); Terms of Trade popover, light and dark |
| 02 | Sell — Light / Dark |
| 03 | Settings (GM) — Light / Dark; Settings (GM) · Restock — Light / Dark |
| 04 | Closed — Light / Dark |
| 05 | Inn — Light / Dark |
| 06 | Storefront — Narrow (Light) / (Dark); Storefront — Narrow · Bill open (Light) / (Dark) |
| 07 | Buyer Picker and Trade Chat Card, light and dark |
| 08 | Trade States boards, light and dark |
| 09 | Settings (GM) · Won't buy — Light / Dark; Settings (GM) · Hours — Light / Dark |
| 10 | Deals boards, light and dark: the deal form, an ended deal, a bill at a deal's price |
| 11 | Sell — Narrow (Light) / (Dark); Settings (GM) — Narrow (Light) / (Dark) |
| 12 | Sell Trade States boards, light and dark |
| 13 | No world clock (#149): Settings (GM) · No world clock — Light / Dark; below it, the Bill and receipt boards with no dates, light and dark |
| 14 | Settings (GM) · Till (#147) — Light / Dark; Settings (GM) · Till, unlimited coin — Light / Dark |
| 15 | Service shops (#151): Temple & Faith Store — Light / Dark (spellcasting: named spells by name with their level and school, level services "any Level N spell", "Cast for Aria" on the bill); Stable — Light / Dark (tack and mounts as goods, "Joins Aria" on the bill). The Dock follows the Stable's rows |
| 16 | Compendium preview (#199): Compendium Preview — Light / Dark (the Buy tab of a merchant opened inside a compendium); Compendium Preview · Settings — Light / Dark |
| 17 | Compendium preview, narrow (#199): Compendium Preview — Narrow (Light) / (Dark) |
| 18 | Haggling (#112): Settings (GM) · Deals — Light / Dark (**Call for a haggle** beside **Add deal**); Call form — Light / Dark (built like the deal form: Character, Side, Skill with "Player's choice" as the default, DC with the shopkeeper's passive Insight); below them, the Haggle chat card board, light and dark: the call open as the player sees it at the player's choice (**Roll Persuasion**, **Roll Deception**, **Roll Intimidation**) and at a skill the GM chose (one **Roll Deception**), open as a GM sees it (the GM line "DC 14"), rolled (the GM line names the skill: "Deception 16 vs DC 14"), and lapsed. The Settings frame draws the GM's window, as every Settings frame does |
| 19 | Restock quantities (#190): Settings (GM) · Restock, own table — Light / Dark: a GM's own stock table assigned (**Change** and **Reset** on the table card), **New lines** set to 1d4, and the quantity list scrolled to its end, where a line the GM added (Shovel) shows the New lines formula as its placeholder. The preset state of the same card and list (**Change** only, New lines blank) is drawn in bands 03, 09 and 13. Beside them, Settings (GM) · Restock, formula refused — Light / Dark (#229): a formula that doesn't roll keeps what was typed, outlined in `danger`, with "… doesn't roll a number" under it in `danger-ink`, on New lines ("2d") and on a list line ("1d2-"). The schedule's Dice… formula is refused the same way |
| 20 | Other customers (#226): Settings (GM) · Customers — Light / Dark (**Customers** in the section nav, between Restock and Till, in every Settings frame): the world's level (Off / Quiet / Busy, set in the module's settings), today's card (the kind of day, its trade multiplier, the line players see in the ledger hand, and the table it was rolled on), **Today** to override it (**As rolled** by default), and the busy-day table card (**Change**, as the stock table's). Beside them, Settings (GM) · Customers, off — Light / Dark: the world is Off, and the section says nothing sells between restocks. Below, Storefront · Today's trade — Light / Dark: the hero's **Day Chip** (the kind of day, on the today line above the name beside "Fresh stock today"; off in every other frame) with its line on hover |
| 21 | Spellcasting chat card (#87, #237): Spellcasting · Chat Card — Light / Dark. A bought named service is announced as dnd5e 6's own usage card for the spell, spoken by the shop: Raise Dead as a GM sees it (the spell's description, materials and pills, and the **Effects** tray with **Apply**), and Identify bought twice (no effects, so no tray). The only part this module draws is the flavor line under the shop's name: "Cast for **Aria**", "Cast twice for **Aria**". Players see the same card without the tray. The rest is dnd5e's card, measured from dnd5e 6.0.6 in both themes; Pencil has no small caps or dashed strokes, so the sender's small caps and the dashed rules are drawn plain. Level services and dnd5e 5.3 keep today's message |
| 22 | Magic clock (#234): Settings (GM) · Restock, magic — Light / Dark. A shop with magic lines shows a switch, **Everyday** \| **Magic**, at the top of Restock (in the schedule pills' style), and every frame that draws Restock shows it at Everyday. The Magic side is the same section for the shop's second table: its own table card ("Armourer & Blacksmiths · Magic (Town)", 27 goods), the magic lines at their #233 odds (`1d6-5` in a Town), the schedule at **Dice…** with the formula field drawn ("Days, as a dice formula", `3d6+14`), its own last and next restock, and **Restock now**. No till note: only the everyday restock refills the till. Players see the magic finds with their *New* marks |
| 23 | Shop details (#283, #284): Settings (GM) · Details — Light / Dark (**Details** first in the section nav, in every Settings frame; the tab still opens on Terms): **Settlement** as Village / Town / City pills in the schedule pills' style, and **Description** as a plain text field, paragraphs split by a blank line. Players see the size chip and the description as the header shows them. The labels reuse existing text: dnd5e's *Details* and *Description*, and *Settlement* from *Set up as shop…* |
| 24 | Stock from your sources (#251): Settings (GM) · Restock, your sources — Light / Dark, the Everyday side with the world setting on. Under **New lines**, one row stands for every item a restock draws from the sources ticked in dnd5e's Configure Sources: its label, a single quantity formula (`1d4`) that applies to each drawn item, and how many slots this restock fills. It isn't a good, so **Find** doesn't list it. Under it, a muted line names the ticked Item packs that route goods to this shop, by each pack's own label (data, not wording), and a settings icon at its end opens Configure Sources. A curated line whose source is unticked, with no reprint in a ticked book, stays in the list with its name in `text-secondary` and the reason in place of its field (Bell). A reprinted line keeps its name and formula, so it draws as any other. The Magic side is drawn as its own pair (AOQGD/K2uMrf): the same row without the formula field (a magic find is one copy), its line reading how many goods were drawn, and a dropped magic line (Shortsword +1). Its wording is AI-drafted (text-drafts §8a), at the maintainer's request. The offer to restock every shop when the setting is turned on, and the warning for a shop left empty, are Foundry's own dialog and notification, so they have no frame |
| X | Explore page: ideas, not agreed design (see below) |

Every window mockup except **01 Storefront — Player (Light)** draws the GM's window (the popover, picker, chat card and trade-state frames draw no window): three tabs, the third badged `GM`, and the NPC sheet button in the window bar. That one frame draws the same window as a player gets it, with two tabs and no NPC sheet button.

**Edit the light frames only.** Each light frame is a reusable master. Every dark frame is an instance of its light frame with the theme set to dark, and the Player storefront is an instance of **01 Storefront — Light** with the Settings tab and the NPC sheet button switched off. An edit to a light frame reaches its dark twin and the player view on its own. That's why the screens show up in Pencil's component list beside the parts in band 00. A new screen follows the same pattern: build the light frame, mark it reusable, and add the dark frame as an instance with `theme: {mode: "dark"}`.

The six 920 px screens draw their window bar, hero and tabs as instances of the **Window Parts** components, and every Bill of Sale draws its heading from **Slip Head** and its button from **Seal Button**. A screen overrides only what differs: its active tab, the Inn's name and portrait, the Closed chip, or the slip's kicker. The narrow screen's header is built differently and stays its own drawing.

The fifteen Settings masters draw their section nav as an instance of **Section Nav** (Settings Parts, #330). The component has no section active; each screen switches its own on, and the compendium preview hides *Players can visit* and *Reset to preset*. A new section is one new item in the component, which puts it in every Settings frame; a new Settings screen starts from a copy of a master and moves the active override to its own item.

### Explore page

Ideas and rough mocks go on the **Explore** page. Nothing there is agreed design, and #103 doesn't build from it.

- **Place:** on the Explore page, laid out by the same rule as the other pages.
- **Name:** `X<band> <Screen> · <idea> (#issue)`, e.g. `X02 Sell · Haggle (#112)`.
- **Build:** light only, not reusable. Start from a detached copy of the master: its contents as a plain frame, not an instance, so you can add and remove nodes. Through Pencil's `execute` API that's `Insert(document, Get(masterId))` with `reusable` and `id` removed. Its window parts stay live instances.
- **Accepted:** move it to its page and row (with its band's number, or the next new one), make it a reusable master with a dark instance, and write the decision here.
- **Rejected:** delete the frame and record why under the relevant section's "Rejected" list. Git history keeps the drawing.

Draw explorations on their own branch, so a PR of agreed design doesn't carry half-finished ideas.

## Source of truth

The shop sits beside dnd5e's own sheets, so its tokens are dnd5e's, measured from the installed stylesheets. The design does not invent a palette.

- dnd5e **6.0.5** `dnd5e.css`: the `@scope (.theme-light)` and `@scope (.theme-dark)` blocks, plus `:root`.
- Foundry **14.368** `public/css/foundry2.css`: text and status colours.

| Design token | Light | Dark | Build with (CSS variable) |
|---|---|---|---|
| `surface-app` | `#f1ebe8` parchment | `#0d0b0b` (+ denim texture) | `--dnd5e-application-background` |
| `surface-card` | `#ffffff` | `#252830` | `--dnd5e-background-card` |
| `surface-row-alt` | `#f1ebe8` | `#212329` | `--dnd5e-color-table-row-even` |
| `text-primary` | `#191813` | `#ffffff` | `--color-text-primary` |
| `text-secondary` | `#666666` | `#999999` | `--color-text-secondary` |
| `text-title` | `#191813` | `#9f9275` | `--color-text-title` |
| `accent-gold` | `#9f9275` | `#9f9275` | `--dnd5e-color-gold` |
| `border` | `#9f9275` | `#242731` | `--dnd5e-border-gold` |
| `border-faint` | `#bbbbbb` | `#434857` | `--dnd5e-border-dotted` |
| `header-1` / `header-2` | `#401f25` / `#741b2b` | `#491d25` / `#311b1f` | `--dnd5e-card-header-1/2` |
| `success` | `#26b231` | `#26b231` | `--color-level-success` |
| `warning` | `#ee9b3a` | `#ee9b3a` | `--color-level-warning` |
| `danger` | `#ce0707` | `#ce0707` | `--color-level-error` |
| `text-on-dark` | `#ffffff` | `#ffffff` | `--color-text-light-0` |
| `text-on-dark-muted` | `#c9c7b8` | `#c9c7b8` | `--color-text-light-heading` |
| `accent-on-dark` | `#e3ce9e` | `#e3ce9e` | `--dnd5e-color-gold` under `.dnd5e-flag-high-contrast` only |
| `text-on-dark-soft` | `#efe6d8` | `#efe6d8` | `--color-light-2` |
| `seal-mark` | `#e7d1b1` | `#e7d1b1` | `--color-light-3` |
| `chat-ink` | `#191813` | `#cfd2da` | dnd5e chat card text (band 21 only) |
| `chat-glyph` | `#191813` | `#9f9275` | dnd5e activity icon (band 21 only) |
| `chat-rule` | `#434857` | `#434857` | dnd5e card's dashed rules (band 21 only) |
| `chat-pill-edge` / `chat-pill-ink` | `#666666` / `#4e4e4e` | `#434857` / `#cfd2da` | dnd5e card pills (band 21 only) |
| `chat-wash` | transparent | `#ffffff08` | dnd5e card description (band 21 only) |
| `chat-well` | `#3d3d3d` | `#0d0b0b` | behind dnd5e's item and effect icons (band 21 only) |
| `chat-button` / `chat-button-edge` | `#0000000d` / `#999999` | `#242731` / `#333742` | dnd5e's **Apply** button (band 21 only) |

Notes:

- The three `on-dark` tokens (`text-on-dark`, `text-on-dark-muted`, `accent-on-dark`) colour text and icons on fills that are dark in both themes: the maroon header and its chips, the chat card's strip, the primary and seal buttons, the `GM` badge, and selected pills and rows. Shapes and translucent tints still carry their hex values.
- dnd5e only defines `#e3ce9e` in its high-contrast sheet, so the build needs a module variable for `accent-on-dark`.
- `text-on-dark-soft` (the shop description) and `seal-mark` (the wax seal's mark) were drawn as `#e8dcd6` and `#f3dcb0`, which have no source. Decided 2026-09-25 (#125): snap both to the nearest Foundry colour. Foundry's sci-fi theme overrides `--color-light-2/3` with blues. The standard light and dark themes don't.
- The light app background is a paper texture over parchment, and the dark one is a denim texture over `#0d0b0b`. Both textures are transparent overlays, so the mockups use the base colours. The build uses the variable, which brings the texture with it.
- The `chat-*` tokens are dnd5e 6.0.6's chat card, measured from the rendered card (computed styles) in both themes. They draw band 21, which is dnd5e's own card; the module's CSS never uses them.
- `surface-row-alt` in dark is `color-mix(in oklab, #252830, black 10%)`, rounded.

## Typography

| Role | Font | Build with |
|---|---|---|
| Titles, shop name, section headers | Modesto Condensed (Foundry core ships it; dnd5e's fallback is Palatino) | `--dnd5e-font-modesto` |
| Body, item names | Roboto | `--dnd5e-font-roboto` |
| Prices, quantities, compact labels | Roboto Condensed | `--dnd5e-font-roboto-condensed` |
| The ledger hand (`font-slip`): the Bill of Sale's lines and date, footnotes, and plain readings such as "½ of value" | Crimson Pro, italic | A module `@font-face`: the module bundles it |

Neither Foundry nor dnd5e ships Crimson Pro. Decided 2026-09-25 (#125): the module bundles it (SIL OFL 1.1, so the licence ships with the font files) rather than substituting. Foundry's Amiri has no italic, and dnd5e's Roboto Slab is upright, so either would lose the ledger hand.

Pencil only offers Google Fonts, so the mockups draw titles in **Alegreya SC Bold**. It was picked by comparison with a render of Foundry's own `modesto-condensed-bold.woff2`. It's wider than Modesto, so allow for the build's titles to come out narrower than the mockups.

## Coins

Prices show coin glyphs, not "12.5 gp". The glyphs are dnd5e's `icons/currency/{copper,silver,electrum,gold,platinum}.webp`, by mikiko.art under **CC BY-NC-SA 4.0**.

- The build reads each coin's icon and conversion rate from `CONFIG.DND5E.currencies` (#101), so homebrew currencies work and the art is loaded from dnd5e, never bundled.
- `design/assets/` holds copies for the mockups only; attribution as above.

## The merchant is the NPC

Decided 2026-09-24: **the shop is the NPC actor, nothing more.** Import the Apothecary and that NPC is the shop: its name is the title, its image is the portrait, its coins are the till. A GM who wants a person behind the counter renames the NPC and gives it a portrait. There is no separate shopkeeper and no module actor type.

- **Title:** the actor's name. A trailing size tier such as "(Town)" moves out of the title into its own chip.
- **Portrait (#285):** the actor's image as dnd5e's NPC sheet draws it: a 180 px circle with a 6 px `accent-gold` ring and a soft black shadow (76 px with a 3 px ring in a narrow window). Clicking it opens the image full size.
- **Voice: impersonal, always.** "Buys at ½ of value", "Won't buy food", "You receive", "The till holds 212 gp". Never a pronoun, and never the actor's name as a speaker, so the text stays right however the GM renames the shop.

Rejected:
- A linked shopkeeper NPC. Chosen briefly, then dropped by the owner: renaming the NPC covers it, with no links to maintain.
- A module-defined "Shop" actor type. dnd5e's items and currency expect dnd5e's own actor types, and it would force a world migration.
- Portrait (#285): a 112 px circle (a smaller step than the sheet's look), and the PC sheet's 180×230 card (a hero ~140 px taller). Mocked in the Explore lane, then deleted.

## Opening the shop (#104)

The shop window **is the NPC's sheet**. It's registered as an actor sheet (never the default), and each shop sets itself to use it (`flags.core.sheetClass`). Core's own double-click, the sidebar and the token HUD all open it, with no patching.

- **Players** need Limited permission, because core only opens a sheet on double-click for Limited or above. The GM tab's **"Players can visit"** switch sets it; off hides the shop entirely.
- **GM:** the same window plus the Settings tab. An **NPC sheet** button in the window bar opens dnd5e's own sheet for stats.

## Compendium preview (#199, band 16)

A merchant opened inside a compendium (ours, or a world compendium a shop was exported to) opens the shop window as a read-only preview. The GM can see what a shop sells, at what terms and hours, before importing it.

- **Buy tab:** the pack's stock, as the compendium rolled it, with no add buttons. The bill's place holds the **Compendium preview** card: the goods are a sample roll, importing rolls the shop's own stock for its size, nothing can be bought or sold here, then **Import shop** and a pointer to drag and drop.
- **Import shop** imports the merchant into the Actors directory, which rolls its stock as any import does, closes the preview and opens the imported shop's window.
- **No trading:** no purse panel (no *Buying as*), no Sell tab, no bill and no seal.
- **Settings (GM):** readable, not editable. A note heads the form, and every control is at 0.45 opacity as in band 13. *Add rule*, *Add deal*, *Restock now* and *Reset to preset* are gone, and so is *Players can visit*, which is world state. The stock table link still opens the table.
- **Narrow (band 17):** no buyer strip. The card becomes a dock in the bill dock's place: the kicker, one line on the sample roll, and *Import shop*, always visible.
- **Players** who can open the compendium get the Buy tab preview without *Import shop*.
- The stock drawn is what a pack snapshot can hold: no *New* badges and nothing sold out, since the pack copy has never restocked or sold anything.

## Buying as (#103)

The purse panel in the header reads **BUYING AS · Aria ▾** above the coins. The picker lists:

- **player:** only the actors this user owns, each with its purse total ("Fighter 5 · 78 gp 5 sp"); actors with no currency are dimmed ("no purse"). The assigned character is the default.
- **GM:** a search field, then player characters, then other actors. Coins come from, and goods go to, whoever is picked.

## Item and shop images

The mockups use the real `img` of each good and each shop (`merchantImage`). Those are Foundry core icons, licensed for use inside Foundry, so they aren't committed. Run `design/fetch-icons.sh` once after cloning; it copies them from a local Foundry install into the gitignored `design/assets/items/`. Without it, the rows show empty icon frames.

## The Bill of Sale (basket)

The basket is a **Bill of Sale**: a parchment slip with ledger lines, dotted leaders, a double rule over the sum, and a wax-seal button ("Seal the bargain · 30 gp"). The same slip turns around on the Sell tab: "She buys", "She pays you".

- Each line: quantity × name, the line total in coins, then the unit price and a stepper.
- Under the sum: the buyer's purse after the bargain, so nobody has to do coin arithmetic.
- Nothing under the seal on a purchase. A sale says what the till drops to, since the till caps what the shop can pay. Rejected (#179): "Exact change is counted from your coins." under a purchase, which told the buyer nothing they needed.
- The heading shows the world date and time of day, from the world clock. Where shops don't follow the world clock (#149), it shows no date, and neither do the SEALED stamp and the chat receipt (band 13).
- Idea, not yet decided: the slip's name could follow the shop kind, such as "Your tab" at an inn or tavern and "Offering" at a temple.

## Terms of trade

Prices on screen **always include the shop's terms**. Terms show in three places, from general to specific:

1. **Header chip**, e.g. "Sells at list · Buys at ½". This is the shop-wide rule (`buyPriceModifier` / `sellPriceModifier`). It opens the Terms of Trade panel.
2. **Terms of Trade panel:** the sell and buy rates with a worked example, any category overrides (Valuables at full value), and what the merchant won't buy (from its item filters). Every line comes from the shop's data. Nothing is flavour-invented.
3. **The row:** only when an item's price differs from its list price. The list price is struck through above the adjusted one, with a tag:
   - amber `+25%` for a markup
   - green `−10%` for a discount
   - green `Full value` for a category override
   - neutral `per 10` for a bundle (`quantityForPrice`)
   - neutral `½` on the Sell tab, where every row shows the offer ratio. Its tooltip gives what one is worth at list ("Worth 15 gp", "Worth 50 gp each" when several are held), and so does the "Your deal" tag that replaces it ("Your deal · worth 15 gp"). The row's meta line doesn't repeat the worth: it is the same line a Buy row shows (#177)

   A shop-wide markup is not struck on every row. The chip carries it, so the list doesn't turn into a wall of strikethroughs. Rows are struck only when their price differs from what the chip says.

On the Sell tab, a side card states the ratio ("She pays ½ of value") and how much of the merchant's purse is left, since a finite purse caps a sale. Items the merchant won't take are listed separately with the reason ("Won't buy food") rather than hidden.

Prices that come out fractional show in mixed coins, e.g. 10 gp at +25% is 12 gp 5 sp. The rounding rule itself is #101's.

## GM Settings tab (#110, #111)

A third tab, **Settings**, marked with a `GM` badge. Only GMs see it. Players' clients never receive the shop's config.

- **Left:** the sections: Terms, Deals, Won't buy, Hours, Restock. "Reset to preset" sits at the bottom.
- **Terms:** "Sells at" and "Buys at" as percentages, each with its plain reading ("list price", "½ of value") and a "World default" box. A live example underneath ("Longsword (15 gp) sells for 15 gp · buys back for 7 gp 5 sp") recomputes as the GM types. Category rules are listed here, with "+ Add rule".
- **Deals:** one card per character, holding the adjustment tag (green), the GM's note, the end ("Until the shop closes", "No end"), and edit and delete. The footer states the cap: no deal can make selling pay more than buying.
- **Right, "Players see":** a live preview. "Everyone" shows the terms chip and a sample row. "Only Aria" shows a deal as that character sees it: the chip reads "Your price −10%", and the row shows the list price struck through with a `−10%` tag (15 gp → 13 gp 5 sp).
- **Won't buy:** checkboxes in three columns, "Item types" then "Kinds of goods". Players see the Sell tab: a refused good stays listed, dimmed, with the reason on its second line.
- **Hours:** "Keeps trading hours", then the open and close times with a plain reading ("12 hours a day"). Players see the chip at an open hour and at a closed one.
- **No world clock** (#149, band 13): where shops don't follow the world clock, Hours and Restock each open with a note saying so and where to change it, and their controls stay visible but disabled; *Restock now* still works. The shop is always open: no hours chip, no Closed card, no "Fresh stock today".
- The page scrolls as one, so a frame jumped to a section also shows the start of the next one.
- **Deals board (band 10):** the add/edit form is the shop's own dialog (Character, Buying and Selling with a plain reading, Ends, and a GM-only note with the console warning). An ended deal stays, dimmed, "Ended at closing, 13 Mirtul", until the GM edits or removes it. On the character's bill, each line carries the green deal tag beside its name, and "Your deal saves you 3 gp." sits under the sum.
- World-wide defaults (rates, trade chat mode) stay in Foundry's Configure Settings.

## Restock (#105)

Restocking is **on by default and runs on a schedule per shop**. A restock replaces only the goods it drew itself; goods the GM added by hand stay.

- **GM (Settings → Restock):**
  - the stock table (for the Town smith: 49 goods, each at a rolled quantity such as 2d6+4)
  - **Restocks every N days when the shop opens.** A dropdown plus quick pills: Daily · 3 days · 7 days · 14 days · Dice… (e.g. 1d4+2) · Never. Underneath, the preset default ("Town smith: 7 days (Village: 14)").
  - what a restock does: **Re-roll the shelf** (the default) or **Top up** (only drawn goods that sold out come back)
  - the till refill (800 gp for the Town smith)
  - the last and next restock ("Next: 21 Mirtul at 7:00, in 7 days")
  - **Restock now**
- **Players:**
  - a "Fresh stock today" chip on the today line above the shop name, and a **New** badge on goods that were sold out before the restock; both clear at closing
  - the closed card shows the next restock date

Preset schedules by trade are listed on #105. Days follow the world calendar, not calendar weeks.

## Services and unidentified items

- **Services** (the Inn mockup, with the real Town inn data): meals and lodging rows carry a neutral `Service` tag, and "Always" in place of a stock count. Free goods (Water) show "Free" in green. On the Bill of Sale, a service line has an icon and a short note beside its stepper: "Feeds Aria" for meals, "From tonight" for a room, where the stepper counts nights.
- **Unidentified items** (Sell tab, #102): listed under "Won't buy" as **Unidentified Ring · The Arcane Store casts Identify for 150 gp.**, with "Unidentified" in the warning colour. No offer is ever shown.

## Trade states

The Bill of Sale carries the whole trade. The "Trade States" board shows it in each state; the Sell tab mirrors each one.

| State | The slip shows | The seal button |
|---|---|---|
| Sealing | ledger dimmed, steppers inert | "Counting coin…" with a spinner, disabled |
| Sealed | a red "SEALED" stamp with the date; "Paid"; the purse as it is now; what landed in the pack | replaced by "Keep shopping" |
| Can't afford | the sum in red; "Aria is short by 346 gp 5 sp" instead of the purse-after line | "Not enough coin", disabled |
| No GM connected | an amber notice: trades run on the GM's client, and the bill is kept until one connects | "Waiting for a GM", disabled |
| Till too low (selling) | the sum in red; a red notice: "The till holds 40 gp…"; no purse-after line | "The till can't cover this", disabled |
| Stock changed | an amber notice at the top; the sold-out line struck and dimmed; the sum recomputed | active, with the new sum |

The Sell Trade States board (band 12) draws where the Sell tab differs: its Sealed slip reads "Received", shows the purse now, and says where the goods went ("…are with Armourer & Blacksmith now").

A disabled seal always says why, in the button itself. The slip never shows a purse-after figure for a trade that can't happen.

**Closed:** the stock stays visible but dimmed, with no add buttons. The slip becomes a "Shutters are down" card showing when it opens ("Opens at 7:00, in about 4 hours") and the hours table (open, close, restock).

## Trade chat card

A 300 px message in the chat log, in the same parchment. It has:

- the shop as speaker (image, name, in-world date)
- a visibility pill: "Public" or "GM only"
- a maroon strip: "Aria bought" or "Aria sold"
- one line per item: icon, "qty × name", coins
- a rule, then "Paid" or "Received" with the total, which ends the card

Rejected (#179): a footnote under the total ("Exact change, counted from Aria's coins.", "At ½ of value. The till holds 154 gp 5 sp."). The strip already says who bought or sold, and the till's balance is none of the chat's business.

The world setting from #102 chooses off, GM only or public.

## Window sizes

- Shop window: 920 × 769 by default (680 before #285's portrait); the GM Settings tab asks for 849 tall. Columns: 180 (categories or sections), flexible (stock or form), 280 (slip or preview).
- **Narrow (below about 760 px; drawn at 480 px):**
  - the header shrinks to portrait, name and short chips; the description moves behind an info button
  - the buyer and the purse move to a strip under the header
  - the category column becomes a dropdown
  - rows already on the bill show a filled check instead of "+"
  - the Bill of Sale docks at the bottom as a summary bar (the lines as text, the sum, an expand chevron) with the seal button always visible
  - the chevron opens the dock into the whole slip (lines with steppers, the sum, the purse after, the seal); the list shrinks above it, and the chevron turns down to close it
  - Sell shows the till as a one-line strip at the top of the list (kicker, coins, meter)
  - Settings turns its section list into a dropdown like the categories, puts "Players can visit" at the top of the form, and docks "Players see" at the bottom as a collapsed bar, like the bill

## Components

Reusable in `shop.pen` (the Components frame):

- Coin Price: amount plus coin glyph
- Button Primary (maroon)
- Button Secondary
- Quantity Stepper
- Item Row: art, name, meta, stock, a price block with an optional struck list price, a terms tag and a second coin, and an add button
- Slip Head: the Bill of Sale's kicker, title and date
- Seal Button: the wax seal pinned left and the label centred in the space beside it; the waiting and refusal states override the fill, stroke, icon and label colour

Reusable in the Window Parts frame:

- Window Bar: title, the NPC sheet button and close
- Hero: portrait; the today line ("Fresh stock today" and the day chip, each only when it applies, the line gone when neither does); name; description; the chips row (open, size, terms); and the purse panel. The today line came with #285's larger portrait, which left the name too little room beside the chip
- Tabs: Buy, Sell and Settings with its `GM` badge; Buy active

Reusable in the Settings Parts frame:

- Section Nav: the *Players can visit* switch, the eight sections (none active) and *Reset to preset*. An instance makes a section active by overriding its item's fill, stroke and left rule, its icon's fill and its label's weight

The rest of the window (category nav, the Bill of Sale's lines, notices, the Terms popover, the Settings form, the chat card) is built from these and the tokens above.

## Motion

Short, and only where something changed hands.

- **Adding to the bill:** the new line slides in and fades in over 150 ms. The sum counts up over 300 ms.
- **Sealing:** on press, the wax seal presses down (scale 0.92, 120 ms). While the GM's client answers, the spinner turns. On success, the SEALED stamp lands (scale 1.3 → 1, rotation 20° → 14°, 180 ms, ease-out). The purse figures count to their new values over 400 ms.
- **Stock changed:** the struck line flashes amber once, over 400 ms.
- **`prefers-reduced-motion`:** all of the above become instant state changes. The spinner becomes the static "Counting coin…" text.

