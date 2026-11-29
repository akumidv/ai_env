// Run: node ade/herdr/tests/git-split.test.mjs   (pure logic of mods/git-panel/split.js)
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// The mod file is a plain `.js` module without a package.json next to it: load a `.mjs` copy.
const dir = mkdtempSync(join(tmpdir(), "git-split-"));
copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "../mods/git-panel/split.js"), join(dir, "split.mjs"));
const { SPLIT, MIN_PANE, OLD_KEYS, withoutOldKeys, savedShare, collapsedSide, foldAfter, listHeight, startDrag, dragHeight, dragShare } = await import(join(dir, "split.mjs"));
rmSync(dir, { recursive: true, force: true });

// Each view keeps its own share and collapsed side under its own prefs keys.
assert.deepEqual(Object.keys(SPLIT), ["files", "history", "compare"]);
const keys = Object.values(SPLIT).flatMap((s) => [s.share, s.fold]);
assert.equal(new Set(keys).size, 6);
for (const s of Object.values(SPLIT)) assert.ok(s.def > 0 && s.def < 1);

// The old px keys are dropped on load; the rest stays.
assert.deepEqual(withoutOldKeys({ filesH: 240, historyH: 300, compareH: 200, size: 13, filesShare: 0.5 }), { size: 13, filesShare: 0.5 });
assert.deepEqual(withoutOldKeys(undefined), {});
assert.deepEqual(OLD_KEYS, ["filesH", "historyH", "compareH"]);

// The saved share wins; unset, reset (null) or out of range gives the default.
assert.equal(savedShare({}, "files"), SPLIT.files.def);
assert.equal(savedShare(undefined, "history"), SPLIT.history.def);
assert.equal(savedShare({ filesShare: null }, "files"), SPLIT.files.def);
assert.equal(savedShare({ filesShare: 0.6 }, "files"), 0.6);
assert.equal(savedShare({ filesShare: 0.6 }, "compare"), SPLIT.compare.def);
assert.equal(savedShare({ compareShare: 0 }, "compare"), SPLIT.compare.def);
assert.equal(savedShare({ compareShare: 1.2 }, "compare"), SPLIT.compare.def);
assert.equal(savedShare({ compareShare: "0.5" }, "compare"), SPLIT.compare.def);

// Collapsed side: "list", "diff" or null (anything else is null).
assert.equal(collapsedSide({}, "files"), null);
assert.equal(collapsedSide({ filesCollapsed: "list" }, "files"), "list");
assert.equal(collapsedSide({ historyCollapsed: "diff" }, "history"), "diff");
assert.equal(collapsedSide({ compareCollapsed: true }, "compare"), null);
// ▲ hides the list, ▼ the diff; with one side hidden the other chevron restores both.
assert.equal(foldAfter(null, "list"), "list");
assert.equal(foldAfter(null, "diff"), "diff");
assert.equal(foldAfter("list", "diff"), null);
assert.equal(foldAfter("diff", "list"), null);
assert.equal(foldAfter("list", "list"), "list");

// A share of the room in px, each side at least MIN_PANE; a room too small for both gives each half.
assert.equal(listHeight(0.5, 400), 200);
assert.equal(listHeight(0.05, 400), MIN_PANE);
assert.equal(listHeight(0.99, 400), 400 - MIN_PANE);
assert.equal(listHeight(0.5, 100), 50);
assert.equal(listHeight(0.5, 0), 0);

// A drag follows the pointer from where it was pressed, inside [MIN_PANE, room - MIN_PANE].
const d = startDrag("files", 200, 600, 500);
assert.deepEqual(d, { view: "files", y: 500, from: 200, room: 600, h: 200, moved: false });
assert.equal(dragHeight(d, 500), 200);
assert.equal(dragHeight(d, 550), 250);
assert.equal(dragHeight(d, 470.4), 170);
assert.equal(dragHeight(d, 0), MIN_PANE);
assert.equal(dragHeight(d, 5000), 600 - MIN_PANE);
// The share saved on release is the clamped height over the room.
assert.equal(dragShare({ ...d, h: 300 }), 0.5);
assert.equal(dragShare({ ...d, h: 10 }), MIN_PANE / 600);
assert.equal(dragShare({ ...d, room: 0 }), SPLIT.files.def);
// A collapsed side starts the drag at 0 (list hidden) or the whole room (diff hidden): the first move expands it.
assert.equal(dragHeight(startDrag("history", 0, 500, 100), 180), 80);
assert.equal(dragHeight(startDrag("history", 0, 500, 100), 110), MIN_PANE);
assert.equal(dragHeight(startDrag("compare", 500, 500, 100), 0), 400);
// No room measured yet: the height stays where it started.
assert.equal(dragHeight(startDrag("compare", 120, 0, 0), 300), 120);

console.log("git-split: ok");
