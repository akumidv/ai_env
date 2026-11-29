// Run: node ade/herdr/tests/git-sections.test.mjs   (pure logic of mods/git-panel/sections.js)
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// The mod file is a plain `.js` module without a package.json next to it: load a `.mjs` copy.
const dir = mkdtempSync(join(tmpdir(), "git-sections-"));
copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "../mods/git-panel/sections.js"), join(dir, "sections.mjs"));
const { AUTO_OPEN_MAX, fileSections, defaultOpen, toggled, foldAll, sectionItems, sectionOfKey } = await import(join(dir, "sections.mjs"));
rmSync(dir, { recursive: true, force: true });

const file = (path) => ({ t: "file", path, add: 1, del: 0, tags: [] });
const rows = [file("a.txt"), { t: "hunk", text: "@@" }, { t: "add", n: 1, text: "x" }, file("b.txt"), { t: "meta", text: "Binary file changed" }, file("c.txt")];

// Rows → one section per file, its rows under it.
const sections = fileSections(rows);
assert.deepEqual(sections.map((s) => [s.file.path, s.rows.length]), [["a.txt", 2], ["b.txt", 1], ["c.txt", 0]]);
assert.deepEqual(fileSections([]), []);
assert.deepEqual(fileSections([{ t: "meta", text: "stray" }]), []);

// Small diffs open fully, larger ones start folded.
assert.equal(AUTO_OPEN_MAX, 5);
assert.deepEqual([...defaultOpen(sections)], [0, 1, 2]);
const many = fileSections(Array.from({ length: 6 }, (_, i) => file(`f${i}`)));
assert.equal(defaultOpen(many).size, 0);

// Toggle one; fold-all: anything open → all closed, else all open. Nothing is mutated.
const open = new Set([0, 2]);
assert.deepEqual([...toggled(open, 0)], [2]);
assert.deepEqual([...toggled(open, 1)].sort(), [0, 1, 2]);
assert.deepEqual([...open], [0, 2]);
assert.equal(foldAll(sections, open).size, 0);
assert.deepEqual([...foldAll(sections, new Set())], [0, 1, 2]);

// Items: a header per file, rows only under open files, stable keys; `shape` transforms the rows.
let items = sectionItems(sections, new Set([0]));
assert.deepEqual(items.map((x) => x.key), ["f:0", "r:0:0", "r:0:1", "f:1", "f:2"]);
assert.deepEqual(items.map((x) => x.row.t), ["section", "hunk", "add", "section", "section"]);
assert.deepEqual(items.filter((x) => x.row.t === "section").map((x) => x.row.open), [true, false, false]);
items = sectionItems(sections, new Set([0, 1]), (rs) => [{ t: "pair", n: rs.length }]);
assert.deepEqual(items.map((x) => x.key), ["f:0", "r:0:0", "f:1", "r:1:0", "f:2"]);
assert.deepEqual(items[1].row, { t: "pair", n: 2 });

// Header keys back to the file index.
assert.equal(sectionOfKey("f:12"), 12);
assert.equal(sectionOfKey("r:1:0"), null);
assert.equal(sectionOfKey("head"), null);

console.log("git-sections: ok");
