// Run: node ade/herdr/tests/git-compare.test.mjs   (pure logic of mods/git-panel/compare.js)
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// The mod file is a plain `.js` module without a package.json next to it: load a `.mjs` copy.
const dir = mkdtempSync(join(tmpdir(), "git-compare-"));
copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "../mods/git-panel/compare.js"), join(dir, "compare.mjs"));
const { QUICK, FILTER_FROM, basePref, resolvePick, sameRef, remoteNames, pickerItems, compareLabels } = await import(join(dir, "compare.mjs"));
rmSync(dir, { recursive: true, force: true });

// Old prefs.base values become quick picks; a ref name stays.
assert.equal(basePref(undefined), QUICK.default);
assert.equal(basePref(null), QUICK.default);
assert.equal(basePref("default"), ":default");
assert.equal(basePref("current"), ":current");
assert.equal(basePref("remote"), ":remote");
assert.equal(basePref("develop"), "develop");
assert.equal(basePref("origin/feature"), "origin/feature");
assert.equal(basePref(":remote"), ":remote");

// Quick picks resolve each time; a picked ref that is gone falls back to the default.
const env = { local: "develop", remote: "origin/develop", current: "feat" };
assert.deepEqual(resolvePick(":default", env), { ref: "develop", label: "develop", missing: null });
assert.deepEqual(resolvePick(":current", env), { ref: "HEAD", label: "feat", missing: null });
assert.deepEqual(resolvePick(":current", { ...env, current: null }), { ref: "HEAD", label: "HEAD", missing: null });
assert.deepEqual(resolvePick(":remote", env), { ref: "origin/develop", label: "origin/develop", missing: null });
assert.deepEqual(resolvePick(":remote", { local: "main" }), { ref: "main", label: "main", missing: null });
assert.deepEqual(resolvePick(":default", { remote: "origin/main" }), { ref: "origin/main", label: "origin/main", missing: null });
assert.deepEqual(resolvePick(":default", {}), { ref: "HEAD", label: "HEAD", missing: null });
assert.deepEqual(resolvePick("release/1", env), { ref: "release/1", label: "release/1", missing: null });
assert.deepEqual(resolvePick("gone", { ...env, exists: () => false }), { ref: "develop", label: "develop", missing: "gone" });

// The same side: names, HEAD = the current branch; local and remote of one name are different sides.
assert.ok(sameRef("main", "main"));
assert.ok(sameRef("HEAD", "feat", "feat"));
assert.ok(sameRef("feat", "HEAD", "feat"));
assert.ok(sameRef("refs/heads/main", "main"));
assert.ok(!sameRef("main", "origin/main"));
assert.ok(!sameRef("HEAD", "main", "feat"));
assert.ok(sameRef("HEAD", "HEAD", null));
assert.ok(!sameRef("HEAD", "main", null));

// Remote refs without the */HEAD alias.
assert.deepEqual(remoteNames(["refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/up/x/y", ""]), ["origin/main", "up/x/y"]);

// Picker rows: quick picks, then local and remote branches; the active one marked.
let items = pickerItems({ pick: ":default", ...env, locals: ["feat", "develop"], remotes: ["origin/develop"] });
assert.deepEqual(items.map((i) => [i.kind, i.label]), [
  ["quick", "default branch (develop)"], ["quick", "current (feat)"], ["quick", "default on remote (origin/develop)"],
  ["title", "Local branches"], ["ref", "feat"], ["ref", "develop"], ["title", "Remote branches"], ["ref", "origin/develop"]]);
assert.deepEqual(items.filter((i) => i.active).map((i) => i.value), [":default"]);
assert.ok(items.every((i) => i.kind === "title" || !i.disabled));
// On the default branch "current" is the same base: disabled with a tooltip.
items = pickerItems({ pick: "develop", local: "develop", remote: null, current: "develop", locals: ["develop"] });
const cur = items.find((i) => i.value === QUICK.current);
assert.equal(cur.disabled, true);
assert.match(cur.tip, /You are on develop, the default branch/);
assert.equal(items.find((i) => i.value === "develop").active, true);
assert.ok(!items.some((i) => i.value === QUICK.remote));
// No default branch at all: no default quick pick.
assert.ok(!pickerItems({ current: "x", locals: ["x"] }).some((i) => i.value === QUICK.default));
// The filter narrows the branches (case-insensitive), keeps the quick picks, drops empty groups.
items = pickerItems({ pick: ":default", ...env, locals: ["feat/A", "develop"], remotes: ["origin/develop"], filter: " FEAT " });
assert.deepEqual(items.filter((i) => i.kind !== "quick").map((i) => i.label), ["Local branches", "feat/A"]);
assert.equal(FILTER_FROM, 15);

// The words of a comparison.
const w = compareLabels("feat", "develop");
assert.equal(w.title, "feat → develop");
assert.equal(w.counts(3, 1), "3 commits only in feat · 1 only in develop");
assert.equal(w.counts(1, 0), "1 commit only in feat · 0 only in develop");
assert.deepEqual(w.modes.map((m) => m[0]), ["merge", "fork", "full"]);
assert.match(w.modes[0][2], /What develop would change if feat were merged into it \(a trial merge: nothing is touched\)/);
assert.match(w.modes[1][2], /feat's own changes since it forked from develop/);
assert.match(w.modes[2][2], /The whole difference between the two tips/);

console.log("git-compare: ok");
