// Run: node ade/herdr/tests/space-menu.test.mjs   (mods/space-menu/move.js: moving a space to another profile)
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "space-menu-"));
copyFileSync(join(here, "../mods/space-menu/move.js"), join(dir, "move.mjs"));
const { ownerIn, targetsFor, movedText } = await import(join(dir, "move.mjs"));
rmSync(dir, { recursive: true });

const text = JSON.stringify({ default: "main", extra: 1, spaces: { a: "ai" } });
assert.equal(ownerIn(text, "a"), "ai");
assert.equal(ownerIn(text, "b"), "main");
assert.equal(ownerIn("nope", "a"), null);
assert.deepEqual(targetsFor(text, "a", ["dev", "ai"]), ["dev", "main"]);
assert.deepEqual(targetsFor(text, "b", ["dev"]), ["ai", "dev"]);
assert.equal(targetsFor("[]", "a", []), null);
const moved = JSON.parse(movedText(text, "b", "dev"));
assert.deepEqual(moved, { default: "main", extra: 1, spaces: { a: "ai", b: "dev" } });
assert.throws(() => movedText("{bad", "b", "dev"));
console.log("space-menu: ok");
