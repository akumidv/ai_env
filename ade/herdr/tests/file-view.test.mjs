// Run: node ade/herdr/tests/file-view.test.mjs   (mods/file-view: its copies of file-panel's edit.js and preview.js, and
// zoom.js, the image viewer's scale)
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const mods = join(dirname(fileURLToPath(import.meta.url)), "../mods");
// Mods cannot import each other: file-view keeps byte-identical copies of file-panel's modules.
for (const name of ["edit.js", "preview.js"])
  assert.ok(readFileSync(join(mods, "file-panel", name)).equals(readFileSync(join(mods, "file-view", name))),
    `file-view/${name} must be a byte-identical copy of file-panel/${name}`);

const dir = mkdtempSync(join(tmpdir(), "file-view-"));
copyFileSync(join(mods, "file-view/zoom.js"), join(dir, "zoom.mjs"));
const Z = await import(join(dir, "zoom.mjs"));
rmSync(dir, { recursive: true, force: true });

// ---- fitScale: the smaller ratio, never above 1; 1 while a size is unknown ----
assert.equal(Z.fitScale({ width: 2000, height: 1000 }, { width: 1000, height: 1000 }), 0.5);
assert.equal(Z.fitScale({ width: 1000, height: 2000 }, { width: 1000, height: 500 }), 0.25);
assert.equal(Z.fitScale({ width: 100, height: 100 }, { width: 1000, height: 1000 }), 1, "a small image keeps its size");
assert.equal(Z.fitScale(null, { width: 10, height: 10 }), 1);
assert.equal(Z.fitScale({ width: 10, height: 10 }, null), 1);
assert.equal(Z.fitScale({ width: 100000, height: 100000 }, { width: 1, height: 1 }), Z.ZOOM_MIN);

// ---- zoomed: one step, stops at 100 % when it crosses it, clamped ----
assert.equal(Z.zoomed(1, 1), 1.25);
assert.equal(Z.zoomed(1, -1), 0.8);
assert.equal(Z.zoomed(0.9, 1), 1, "crossing 100 % stops there");
assert.equal(Z.zoomed(1.1, -1), 1);
assert.equal(Z.zoomed(Z.ZOOM_MAX, 1), Z.ZOOM_MAX);
assert.equal(Z.zoomed(Z.ZOOM_MIN, -1), Z.ZOOM_MIN);
assert.equal(Z.percent(0.5), "50 %");
assert.equal(Z.percent(1.25), "125 %");
console.log("file-view: ok");
