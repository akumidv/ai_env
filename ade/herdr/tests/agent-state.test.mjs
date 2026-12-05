// Run: node ade/herdr/tests/agent-state.test.mjs   (pure logic of mods/space-tree/agent-state.js, fake agents and clock)
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// The mod file is a plain `.js` module without a package.json next to it: load a `.mjs` copy.
const dir = mkdtempSync(join(tmpdir(), "agent-state-"));
copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "../mods/space-tree/agent-state.js"), join(dir, "agent-state.mjs"));
const { CACHE_WARN_MS, CACHE_EXPIRED_MS, cacheLevel, trackSince, publishState, worstOf, quietAfterCompact, COMPACT_GRACE_MS, headerState, autoCompactCommand, AUTO_COMPACT_MS, trackAutoSent, compactMarkers } = await import(join(dir, "agent-state.mjs"));

const MIN = 60000;
const agent = (address, status) => ({ address, status });

// A new status gets a new stamp, an unchanged one keeps it, done <-> idle does not restart.
let r = trackSince(undefined, [agent("t1", "working"), agent("t2", "done")], 1000);
assert.equal(r.changed, true);
assert.deepEqual(r.since, { t1: { s: "working", at: 1000 }, t2: { s: "idle", at: 1000 } });
const first = r.since;
r = trackSince(first, [agent("t1", "working"), agent("t2", "idle")], 5000);
assert.equal(r.changed, false, "unchanged and done<->idle write nothing");
assert.equal(r.since, first, "the same object comes back when nothing changed");
r = trackSince(first, [agent("t1", "idle"), agent("t2", "idle")], 9000);
assert.equal(r.changed, true);
assert.deepEqual(r.since.t1, { s: "idle", at: 9000 });
assert.equal(r.since.t2, first.t2, "other stamps are kept");
r = trackSince(r.since, [agent("t1", "working"), agent("t2", "idle")], 10000);
assert.deepEqual(r.since.t1, { s: "working", at: 10000 }, "back to working restarts");

// Gone terminals: kept while young, kept when the list is empty (start-up), pruned when old.
const old = { t9: { s: "idle", at: 0 }, t1: { s: "idle", at: 0 } };
r = trackSince(old, [agent("t1", "idle")], 40 * 86400000);
assert.equal(r.changed, true);
assert.deepEqual(Object.keys(r.since), ["t1"]);
r = trackSince(old, [], 40 * 86400000);
assert.equal(r.changed, false, "an empty list prunes nothing");
r = trackSince(old, [agent("t1", "idle")], 1000);
assert.equal(r.changed, false, "a young gone terminal stays");
assert.ok("t9" in r.since);
assert.equal(trackSince("junk", [], 1).changed, true, "a broken value is replaced");

// Cache levels at the thresholds.
assert.equal(CACHE_WARN_MS, 40 * MIN);
assert.equal(CACHE_EXPIRED_MS, 60 * MIN);
assert.equal(cacheLevel("working", 0, 99 * MIN), null);
for (const status of ["idle", "done", "blocked"]) {
  assert.equal(cacheLevel(status, 0, CACHE_WARN_MS - 1), null);
  assert.equal(cacheLevel(status, 0, CACHE_WARN_MS), "warn");
  assert.equal(cacheLevel(status, 0, 60 * MIN - 1), "warn");
  assert.equal(cacheLevel(status, 0, 60 * MIN), "expired");
}

// Published state: Herdr's own status, the stamp, the level, sorted keys.
const stamps = { t2: { s: "idle", at: 0 }, t1: { s: "working", at: 0 } };
const state = publishState(stamps, [agent("t2", "done"), agent("t1", "working")], 50 * MIN);
assert.deepEqual(Object.keys(state), ["t1", "t2"]);
assert.deepEqual(state.t1, { status: "working", since: 0, cache: null });
assert.deepEqual(state.t2, { status: "done", since: 0, cache: "warn" });
assert.equal(JSON.stringify(publishState(stamps, [agent("t1", "working"), agent("t2", "done")], 50 * MIN)), JSON.stringify(state));

// After a compact: resting within the grace of the marker (or before it) is quiet, work or asks never.
const MARK = 1000 * MIN;
assert.equal(quietAfterCompact("done", MARK + 5000, MARK), true);
assert.equal(quietAfterCompact("idle", MARK - 3 * 60 * MIN, MARK), true, "already resting before the marker");
assert.equal(quietAfterCompact("idle", MARK + COMPACT_GRACE_MS + 1, MARK), false, "rested again after later work");
assert.equal(quietAfterCompact("working", MARK, MARK), false);
assert.equal(quietAfterCompact("blocked", MARK, MARK), false, "a question is never hidden");
assert.equal(quietAfterCompact("done", 0, undefined), false);
// A covered agent sleeps, seen rest or unseen reply alike; only a question or work is never hidden.
const quiet = publishState(
  { t1: { s: "idle", at: MARK + 2000 }, t2: { s: "idle", at: 0 }, t3: { s: "idle", at: MARK + 11000 }, t4: { s: "idle", at: MARK + 30 * MIN } },
  [agent("t1", "idle"), agent("t2", "done"), agent("t3", "done"), agent("t4", "done")],
  MARK + 90 * MIN,
  { t1: MARK, t3: MARK, t4: MARK },
);
assert.deepEqual(quiet.t1, { status: "sleeping", since: MARK + 2000, cache: null }, "idle after the marker sleeps");
assert.deepEqual(quiet.t3, { status: "sleeping", since: MARK + 11000, cache: null }, "a reply right after a compact sleeps too, no chip (owner, 2026-12-05)");
assert.deepEqual(quiet.t4, { status: "done", since: MARK + 30 * MIN, cache: "expired" }, "done well after the marker: the agent worked again, the normal chip");
assert.equal(publishState({ t3: { s: "idle", at: MARK + 11000 } }, [agent("t3", "done")], MARK + 11000 + CACHE_WARN_MS, { t3: MARK }).t3.cache, null, "no chip past 40 min");
assert.equal(publishState({ t3: { s: "idle", at: MARK + 11000 } }, [agent("t3", "working")], MARK + 90 * MIN, { t3: MARK }).t3.status, "working", "work is never hidden");
assert.equal(publishState({ t3: { s: "blocked", at: MARK + 11000 } }, [agent("t3", "blocked")], MARK + 90 * MIN, { t3: MARK }).t3.cache, "expired", "a question keeps its chip");
assert.equal(worstOf([quiet.t1, { status: "sleeping", since: 0, cache: null }]).status, "sleeping", "all asleep: the aggregate sleeps");
assert.equal(worstOf([quiet.t1, { status: "idle", since: 0, cache: null }]).status, "idle", "one awake agent wakes the aggregate");
assert.equal(worstOf([quiet.t1, quiet.t4]).status, "done", "a reply no marker covers leads over a sleeper");
assert.equal(quiet.t2.status, "done", "no marker, no change");
assert.equal(quiet.t2.cache, "expired");

// Marker listings are keyed by the agent's address: a bare terminal id here, machine-qualified there (each
// machine's hook writes into its own folder, the ids of two machines are not one namespace).
assert.deepEqual(compactMarkers("t1 100\nt2 200\n", null), { t1: 100000, t2: 200000 });
assert.deepEqual(compactMarkers("t1 100\n", "hostshield"), { "hostshield/t1": 100000 });
assert.deepEqual(compactMarkers("junk\nt3 -5\nt4 x\n", null), {}, "a line that is not an id and a number is skipped");
assert.deepEqual(compactMarkers("", "ai"), {});
assert.deepEqual(compactMarkers(undefined, null), {});
// A remote agent's rest is covered by its own machine's marker: sleeping, not the hourglass that waits.
const remote = publishState({ "hostshield/t1": { s: "idle", at: MARK + 2000 }, "hostshield/t2": { s: "idle", at: MARK + 2000 } },
  [agent("hostshield/t1", "idle"), agent("hostshield/t2", "idle")], MARK + 90 * MIN, { "hostshield/t1": MARK });
assert.deepEqual(remote["hostshield/t1"], { status: "sleeping", since: MARK + 2000, cache: null });
assert.deepEqual(remote["hostshield/t2"], { status: "idle", since: MARK + 2000, cache: "expired" }, "an agent of another machine is left alone");
// The local map is not disturbed by a remote one, and t1 here is not the t1 of hostshield.
assert.deepEqual({ ...compactMarkers("t1 100\n", null), ...compactMarkers("t1 200\n", "hostshield") }, { t1: 100000, "hostshield/t1": 200000 });

// Aggregation: asks > waits > working > idle, the chip rides along (expired before warn, older first).
assert.equal(worstOf([]), null);
const st = (status, since = 0, cache = null) => ({ status, since, cache });
assert.deepEqual(worstOf([st("idle"), st("working"), st("done"), st("blocked")]), st("blocked"));
assert.deepEqual(worstOf([st("idle"), st("working")]), st("working"));
assert.deepEqual(worstOf([st("blocked"), st("idle", 5, "warn")]), st("blocked", 5, "warn"), "chip of another agent is kept");
assert.deepEqual(worstOf([st("idle", 5, "warn"), st("done", 9, "expired"), st("idle", 2, "expired")]), st("done", 2, "expired"));

// A machine / group / Ungrouped header shows its aggregate only while folded; expanded, its spaces show their own.
const busy = worstOf([st("idle"), st("working")]);
assert.deepEqual(headerState(busy, true), st("working"), "a folded header shows the aggregate");
assert.equal(headerState(busy, false), null, "an expanded header shows no mark");
assert.equal(headerState(worstOf([st("blocked", 3, "expired")]), false), null, "not even an ask or a cache chip");
assert.equal(headerState(worstOf([]), true), null, "a folded header with no agents shows nothing");

// Mods cannot import each other: tab-bar keeps a verbatim copy of space-tree's agent state marks block.
const mods = join(dirname(fileURLToPath(import.meta.url)), "../mods");
const marksBlock = (file) => /^const MARK_SIZE[\s\S]*?^function stateColor/m.exec(readFileSync(join(mods, file), "utf8"))?.[0];
assert.ok(marksBlock("space-tree/main.js"), "space-tree/main.js has the agent state marks block");
assert.equal(marksBlock("tab-bar/main.js"), marksBlock("space-tree/main.js"), "tab-bar's marks block must equal space-tree's");

console.log("agent-state: ok");

// Auto-compact 5 min before the cache expires: a resting agent of a known harness (here or on another machine),
// once per rest, not when covered.
{
  const a = (key, status = "idle", address = "t1") => ({ address, status, program: { key } });
  const at = 1000, late = at + AUTO_COMPACT_MS;
  assert.equal(AUTO_COMPACT_MS, 55 * MIN);
  assert.equal(autoCompactCommand(a("claude"), at, late - 1, undefined, undefined), null, "not yet");
  assert.equal(autoCompactCommand(a("claude"), at, late, undefined, undefined), "/compact");
  assert.equal(autoCompactCommand(a("codex", "done"), at, late, undefined, undefined), "/compact");
  assert.equal(autoCompactCommand(a("qwen"), at, late, undefined, undefined), "/compress");
  assert.equal(autoCompactCommand(a("pi"), at, late, undefined, undefined), null, "unknown harness");
  assert.equal(autoCompactCommand(a("claude", "working"), at, late, undefined, undefined), null);
  assert.equal(autoCompactCommand(a("claude", "blocked"), at, late, undefined, undefined), null);
  assert.equal(autoCompactCommand(a("qwen", "idle", "hostshield/t1"), at, late, undefined, undefined), "/compress", "an agent on another machine too");
  assert.equal(autoCompactCommand(a("claude", "idle", "hostshield/t1"), at, late, late, undefined), null, "its machine's marker covers it");
  // Which program a remote terminal runs is that machine's table, not ours: the report it sends with its state names it.
  assert.equal(autoCompactCommand({ address: "hostshield/t1", status: "idle", program: null, app: "qwen-code" }, at, late, undefined, undefined), "/compress", "no program, only the report");
  assert.equal(autoCompactCommand({ address: "t9", status: "idle", program: { key: "claude-dev" }, app: "claude-code" }, at, late, undefined, undefined), "/compact", "a Claude config variant, by its report");
  assert.equal(autoCompactCommand({ address: "t9", status: "idle", program: null, app: null }, at, late, undefined, undefined), null, "neither key nor report");
  assert.equal(autoCompactCommand(a("claude"), at, late, undefined, { works: 0, last: null }), null, "already sent");
  assert.equal(autoCompactCommand(a("claude"), at, late, at, undefined), null, "a compact marker covers it");
  assert.equal(autoCompactCommand(a("claude"), at, at + CACHE_EXPIRED_MS, undefined, undefined), null, "cache already gone");
}
{
  let e = { works: 0, last: null };
  assert.equal(trackAutoSent(e, "idle", 5), e, "resting keeps it");
  e = trackAutoSent(e, "working", 10);
  assert.deepEqual(e, { works: 1, last: 10 }, "the compact's own work");
  assert.equal(trackAutoSent(e, "working", 10), e, "same stretch counts once");
  assert.equal(trackAutoSent(e, "idle", 20), e);
  assert.equal(trackAutoSent(e, "working", 30), undefined, "a prompt re-arms");
  assert.equal(trackAutoSent(undefined, "working", 1), undefined);
}
console.log("auto-compact ok");
