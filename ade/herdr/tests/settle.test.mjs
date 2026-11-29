// Run: node ade/herdr/tests/settle.test.mjs   (pure logic of mods/tab-bar/settle.js)
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "settle-"));
copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "../mods/tab-bar/settle.js"), join(dir, "settle.mjs"));
const { tabsToSettle, settledLast, SETTLE_AFTER_MS } = await import(join(dir, "settle.mjs"));

const now = 100 * SETTLE_AFTER_MS;
const old = now - SETTLE_AFTER_MS; // exactly 3 h ago: old enough
const fresh = now - SETTLE_AFTER_MS + 1;
const tab = (id, extra = {}) => ({ id, active: false, settled: false, changed_at: old, ...extra });
const opts = { owned: null, now, startedAt: now };

// The plain case: idle agents, no change for 3 h.
assert.deepEqual(tabsToSettle([{ id: "s1", tabs: [tab("a")] }], { a: ["idle"] }, opts), ["a"]);
// Every space counts, in order; several agents must all rest.
assert.deepEqual(tabsToSettle([{ id: "s1", tabs: [tab("a")] }, { id: "s2", tabs: [tab("b")] }], { a: ["idle", "idle"], b: ["idle"] }, opts), ["a", "b"]);

// An agent at work, asking, or with an answer not seen yet keeps the tab.
for (const busy of ["working", "blocked", "done"])
  assert.deepEqual(tabsToSettle([{ id: "s1", tabs: [tab("a")] }], { a: ["idle", busy] }, opts), [], busy);

// A change within 3 h keeps it; a tab Herdr saw no change in counts from the tab bar's start.
assert.deepEqual(tabsToSettle([{ id: "s1", tabs: [tab("a", { changed_at: fresh })] }], { a: ["idle"] }, opts), []);
assert.deepEqual(tabsToSettle([{ id: "s1", tabs: [tab("a", { changed_at: null })] }], { a: ["idle"] }, opts), [], "started just now");
assert.deepEqual(tabsToSettle([{ id: "s1", tabs: [tab("a", { changed_at: null })] }], { a: ["idle"] }, { ...opts, startedAt: old }), ["a"]);

// Never the shown tab of a space, never one already settled, never one without agents.
assert.deepEqual(tabsToSettle([{ id: "s1", tabs: [tab("a", { active: true }), tab("b", { settled: true }), tab("c")] }], { a: ["idle"], b: ["idle"] }, opts), []);

// Profiles: only this window's spaces; anything but an array means profiles are off.
const two = [{ id: "s1", tabs: [tab("a")] }, { id: "s2", tabs: [tab("b")] }];
const st = { a: ["idle"], b: ["idle"] };
assert.deepEqual(tabsToSettle(two, st, { ...opts, owned: ["s2"] }), ["b"]);
assert.deepEqual(tabsToSettle(two, st, { ...opts, owned: [] }), []);
assert.deepEqual(tabsToSettle(two, st, { ...opts, owned: undefined }), ["a", "b"]);
assert.deepEqual(tabsToSettle(null, null, opts), []);

// The bar's order: settled tabs last, each group in its own order.
const order = settledLast([tab("a", { settled: true }), tab("b"), tab("c", { settled: true }), tab("d")]).map((x) => x.id);
assert.deepEqual(order, ["b", "d", "a", "c"]);
assert.deepEqual(settledLast(null), []);

console.log("settle: ok");
