// Run: node ade/herdr/tests/variant.test.mjs   (mods/agent-list/variant.js and its copies in mods/tab-bar and mods/session-panel)
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const a = readFileSync(join(here, "../mods/agent-list/variant.js"), "utf8").split("\n").slice(1).join("\n");
const b = readFileSync(join(here, "../mods/tab-bar/variant.js"), "utf8").split("\n").slice(1).join("\n");
assert.equal(a, b, "the two copies of variant.js differ (beyond the first comment line)");
const c = readFileSync(join(here, "../mods/session-panel/variant.js"), "utf8").split("\n").slice(1).join("\n");
assert.equal(a, c, "session-panel's copy of variant.js differs (beyond the first comment line)");

const dir = mkdtempSync(join(tmpdir(), "variant-"));
copyFileSync(join(here, "../mods/agent-list/variant.js"), join(dir, "variant.mjs"));
const { VARIANT_LABEL, FALLBACK_TILE, variantsByAddress, variantLook } = await import(join(dir, "variant.mjs"));

const term = (address, key, value) => ({ address, program: { key }, labels: value === undefined ? {} : { [VARIANT_LABEL]: value } });
const got = variantsByAddress([
  term("t1", "claude", "claude-personal"),
  term("t2", "shell", "claude-personal"),   // Claude quit, the label stayed: ignored
  term("t3", "claude", ""),                 // removed
  term("t4", "claude", "claude"),           // the default dir named explicitly
  term("t5", "claude", undefined),
  term("vps/t6", "claude", "claude-work"),
]);
assert.deepEqual([...got], [["t1", "claude-personal"], ["vps/t6", "claude-work"]]);
assert.deepEqual(variantsByAddress(null), new Map());

const known = [{ key: "claude", name: "Claude Code", tile: "#1c1d21" }, { key: "claude-personal", name: "Claude (personal)", tile: "#0f766e" }];
assert.deepEqual(variantLook("claude-personal", known), { key: "claude-personal", name: "Claude (personal)", tile: "#0f766e" });
assert.deepEqual(variantLook("claude-work", known), { key: "claude-work", name: "claude-work", tile: FALLBACK_TILE });
assert.deepEqual(variantLook("claude-personal", null).tile, FALLBACK_TILE);
console.log("variant: ok");
