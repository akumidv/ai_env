// Run: node ade/herdr/tests/pane-header.test.mjs   (pure logic of mods/pane-header/pair-buttons.js: the pane headers' pair buttons)
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "pane-header-"));
copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "../mods/pane-header/pair-buttons.js"), join(dir, "pair-buttons.mjs"));
const { pairButtons } = await import(join(dir, "pair-buttons.mjs"));

const keys = (bs) => bs.map((b) => b.key);
const pair = { tab: "tb2", dir: "right" };

// No pair: the main area's header opens the tab picker in each direction, only when the space has another tab.
const pick = pairButtons(null, "tb1", 2);
assert.deepEqual(keys(pick), ["right", "down"]);
assert.deepEqual(pick.map((b) => b.command), ["tab-bar.pair-right", "tab-bar.pair-down"]);
assert.deepEqual(pick.map((b) => b.current), [false, false]);
assert.deepEqual(pick.map((b) => b.icon), ["mods/pane-header/split-right.svg", "mods/pane-header/split-down.svg"]);
assert.deepEqual(pick.map((b) => b.tip), ["Show another tab beside", "Show another tab below"]);
assert.deepEqual(pairButtons(null, "tb1", 0), [], "no other tab: nothing to pick");
assert.deepEqual(pairButtons(undefined, "tb1", undefined), []);
assert.deepEqual(pairButtons(null, "tb1", 2, true), [], "the companion's header without a pair: nothing");

// The companion is the shown tab (shown alone): as without a pair (the picker replaces or ends it).
assert.deepEqual(keys(pairButtons(pair, "tb2", 2)), ["right", "down"]);
assert.equal(pairButtons(pair, "tb2", 2)[0].current, false);
assert.deepEqual(pairButtons(pair, "tb2", 2, true), []);
assert.deepEqual(keys(pairButtons({ tab: "tb2", dir: "sideways" }, "tb1", 2)), ["right", "down"], "a malformed pair counts as none");

// A pair shown beside: the current orientation (accent) swaps, the other turns, then separate; the same commands on both headers.
const main = pairButtons(pair, "tb1", 2);
assert.deepEqual(keys(main), ["right", "down", "separate"]);
assert.deepEqual(main.map((b) => b.command), ["tab-bar.pair-right", "tab-bar.pair-down", "tab-bar.pair-separate"]);
assert.deepEqual(main.map((b) => b.current), [true, false, false]);
assert.equal(main[2].icon, "mods/tab-bar/unlink.svg");
assert.match(main[0].tip, /^Swap places: show the companion here and this tab beside it/);
assert.equal(main[1].tip, "Stack them: the companion below the shown tab");
assert.equal(main[2].tip, "Separate the tabs");
const stacked = pairButtons({ tab: "tb2", dir: "down" }, "tb1", 1);
assert.deepEqual(stacked.map((b) => b.current), [false, true, false]);
assert.equal(stacked[0].tip, "Side by side: the companion beside the shown tab");
assert.match(stacked[1].tip, /this tab below it/);
const companion = pairButtons(pair, "tb1", 1, true);
assert.deepEqual(keys(companion), ["right", "down", "separate"]);
assert.deepEqual(companion.map((b) => b.command), main.map((b) => b.command));
assert.match(companion[0].tip, /^Swap places: show this tab in the main area/);

console.log("pane-header: ok");
