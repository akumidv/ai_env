// Run: node ade/herdr/tests/tab-drag.test.mjs   (pure logic of mods/tab-bar/drag.js)
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "tab-drag-"));
copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "../mods/tab-bar/drag.js"), join(dir, "drag.mjs"));
const { DRAG_START_PX, dragStarted, dropSlot, clampSlot, moveBy } = await import(join(dir, "drag.mjs"));

// A press becomes a drag only once the pointer moved DRAG_START_PX either way.
assert.equal(dragStarted(100, 100), false);
assert.equal(dragStarted(100, 100 + DRAG_START_PX - 1), false);
assert.equal(dragStarted(100, 100 + DRAG_START_PX), true);
assert.equal(dragStarted(100, 100 - DRAG_START_PX), true);
assert.equal(dragStarted(100, 110, 20), false, "own threshold");

// The left half of tab 2 is the gap before it, the right half the gap after it.
assert.equal(dropSlot(2, 0, 100), 2);
assert.equal(dropSlot(2, 49.9, 100), 2);
assert.equal(dropSlot(2, 50, 100), 3);
assert.equal(dropSlot(2, 100, 100), 3);
assert.equal(dropSlot(0, 10, 100), 0, "before the first tab");
assert.equal(dropSlot(2, 10, 0), 2, "a tab not laid out yet: before it");

// Slots stay between the tabs that are not settled.
assert.equal(clampSlot(-1, 4), 0);
assert.equal(clampSlot(2, 4), 2);
assert.equal(clampSlot(6, 4), 4, "over the settled chips: after the last tab");

// Moves, as tab.move {by}: tabs a b c d, `from` the dragged one.
assert.equal(moveBy(1, 1), 0, "the gap before itself");
assert.equal(moveBy(1, 2), 0, "the gap after itself");
assert.equal(moveBy(1, 0), -1, "b before a");
assert.equal(moveBy(1, 3), 1, "b after c");
assert.equal(moveBy(1, 4), 2, "b to the end");
assert.equal(moveBy(3, 0), -3, "d to the front");
assert.equal(moveBy(0, 4), 3, "a to the end");

// Every slot puts the tab where the marker showed: simulate tab.move {by} on a list.
const names = ["a", "b", "c", "d"];
const move = (list, from, by) => { const out = [...list]; const [x] = out.splice(from, 1); out.splice(from + by, 0, x); return out; };
for (let from = 0; from < names.length; from++) for (let slot = 0; slot <= names.length; slot++) {
  const want = [...names.slice(0, slot), "*", ...names.slice(slot)].filter((x, i, all) => x !== names[from]).map(x => x === "*" ? names[from] : x);
  assert.deepEqual(move(names, from, moveBy(from, slot)), want, `from ${from} to slot ${slot}`);
}
console.log("tab-drag: ok");
