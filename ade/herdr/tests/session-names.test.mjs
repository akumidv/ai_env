// Run: node ade/herdr/tests/session-names.test.mjs   (pure logic of mods/tab-bar/session-names.js)
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "session-names-"));
copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "../mods/tab-bar/session-names.js"), join(dir, "session-names.mjs"));
const { appKeyOf, followNames, trackLinks, shortPath, DROP_AFTER_MS, LIVE_RENAME_APPS, SESSION_APPS, DONE_MARK, IDLE_ONLY_RENAME_APPS, hasDoneMark,
  withDoneMark, withoutDoneMark, toggledDoneMark, canRenameNow, MARKABLE_STATUSES, canMarkDone, markDoneBlocked, doneToClear, sessionIdOf, copyIdTip } = await import(join(dir, "session-names.mjs"));

// App keys: the agent's report (aliased), else the program key; only the apps sessions.py lists.
const pane = (key, app = null, agent = true) => ({ app, program: { key, agent } });
assert.equal(appKeyOf(pane("claude", "claude-code")), "claude-code");
assert.equal(appKeyOf(pane("claude", null), "claude"), "claude-code", "agents()' report wins and is aliased");
assert.equal(appKeyOf(pane("qwen", "qwen-code")), "qwen");
assert.equal(appKeyOf(pane("codex")), "codex", "no report: the program key");
assert.equal(appKeyOf(pane("gemini", "gemini")), null, "an agent sessions.py does not know");
assert.equal(appKeyOf(pane("shell", null, false)), null, "no agent");
assert.equal(appKeyOf(null), null);
// A live session rename for every listed app but opencode (its tab is renamed alone).
assert.deepEqual([...SESSION_APPS].filter((a) => !LIVE_RENAME_APPS.has(a)), ["opencode"]);
assert.equal(LIVE_RENAME_APPS.has("codex"), true);

const tabs = new Map([["t1", { id: "tab1", name: "old", named: true }], ["t2", { id: "tab2", name: "2", named: true }]]);

// First sight is only recorded on a named tab.
let r = followNames({}, { t1: "inside", t2: null }, tabs, {}, 0);
assert.deepEqual(r.renames, []);
assert.deepEqual(r.seen, { t1: "inside", t2: null });

// A change to a name that differs from the tab's renames it; to null or to the tab's name does not.
r = followNames(r.seen, { t1: "renamed", t2: "2" }, tabs, {}, 0);
assert.deepEqual(r.renames, [{ id: "tab1", name: "renamed" }], "t2's new name equals its tab's");
r = followNames(r.seen, { t1: null, t2: "2" }, tabs, {}, 0);
assert.deepEqual(r.renames, []);
assert.deepEqual(r.seen, { t1: null, t2: "2" });

// An address no longer published drops out; when it comes back it is a first sight again.
r = followNames(r.seen, { t2: "2" }, tabs, {}, 0);
assert.deepEqual(r.seen, { t2: "2" });
r = followNames(r.seen, { t1: "back", t2: "2" }, tabs, {}, 0);
assert.deepEqual(r.renames, []);

// A rename this mod sent: recorded as seen, then a stale snapshot (the old name) waits instead of renaming back.
let seen = { t1: "mine", t2: "2" };
let pending = { t1: { name: "mine", until: 1000 } };
r = followNames(seen, { t1: "back", t2: "2" }, tabs, pending, 10);
assert.deepEqual(r.renames, [], "the snapshot predates the rename");
assert.deepEqual(r.pending, pending);
assert.equal(r.seen.t1, "mine");
r = followNames(r.seen, { t1: "mine", t2: "2" }, new Map([["t1", { id: "tab1", name: "mine", named: true }]]), r.pending, 20);
assert.deepEqual(r.renames, [], "caught up: no echo");
assert.deepEqual(r.pending, {});

// Claude kept another name (a collision): the tab takes it once it is published.
seen = { t1: "mine" };
pending = { t1: { name: "mine (2)", until: 1000 } };
r = followNames(seen, { t1: "older" }, tabs, pending, 10);
assert.deepEqual(r.renames, []);
r = followNames(r.seen, { t1: "mine (2)" }, new Map([["t1", { id: "tab1", name: "mine", named: true }]]), r.pending, 20);
assert.deepEqual(r.renames, [{ id: "tab1", name: "mine (2)" }]);

// A pending rename for a terminal not published yet keeps its seen name; an expired one stops waiting.
r = followNames({ t9: "x" }, {}, tabs, { t9: { name: "x", until: 1000 } }, 10);
assert.deepEqual(r.seen, { t9: "x" });
r = followNames({ t1: "mine" }, { t1: "other" }, tabs, { t1: { name: "mine", until: 5 } }, 10);
assert.deepEqual(r.renames, [{ id: "tab1", name: "other" }], "after the wait, a different published name is a rename inside");
assert.deepEqual(r.pending, {});
// First sight on a tab without a name of its own (a resumed session after its tab dropped the name): the name comes back.
r = followNames({}, { t5: "resumed", t6: null }, new Map([["t5", { id: "tab5", name: "5", named: false }], ["t6", { id: "tab6", name: "6", named: false }]]), {}, 0);
assert.deepEqual(r.renames, [{ id: "tab5", name: "resumed" }]);

// Links: a named tab whose lead agent's session has its name is linked; it drops the name once no agent ran for DROP_AFTER_MS.
const tab = (id, name, named, terminal) => ({ id, name, named, terminal });
let l = trackLinks({}, [tab("a", "fix [x]", true, "t1"), tab("b", "mine", true, "t2"), tab("c", "plain", true, null)], { t1: "fix [x]", t2: "other" }, 0);
assert.deepEqual(l.links, { a: { name: "fix [x]", gone: null } }, "only the tab named like its session");
assert.deepEqual(l.drops, []);
l = trackLinks(l.links, [tab("a", "fix [x]", true, null)], {}, 1000);
assert.deepEqual(l.links, { a: { name: "fix [x]", gone: 1000 } }, "the agent exited: wait");
assert.deepEqual(l.drops, []);
l = trackLinks(l.links, [tab("a", "fix [x]", true, "t1")], {}, 3000);
assert.deepEqual(l.links.a.gone, null, "back within the wait (an agent starting up): kept");
l = trackLinks(l.links, [tab("a", "fix [x]", true, null)], {}, 4000);
l = trackLinks(l.links, [tab("a", "fix [x]", true, null)], {}, 4000 + DROP_AFTER_MS);
assert.deepEqual(l.drops, ["a"]);
assert.deepEqual(l.links, {});
// A name the person gave later, or a tab that is gone, ends the link; a plain shell tab is never linked.
l = trackLinks({ a: { name: "x", gone: null }, z: { name: "y", gone: null } }, [tab("a", "renamed by hand", true, null)], {}, 0);
assert.deepEqual(l, { links: {}, drops: [] });

// The folder label of a shell tab.
assert.equal(shortPath("/h/workspace/ai_env", "/h"), "~/workspace/ai_env");
assert.equal(shortPath("/h", "/h/"), "~");
assert.equal(shortPath("/h/workspace/projects/ai_env/ade/herdr", "/h"), "…jects/ai_env/ade/herdr");
assert.equal(shortPath("/h/workspace/projects/ai_env/ade/herdr", "/h").length, 23);
assert.equal(shortPath("/opt/x", "/h"), "/opt/x");
assert.equal(shortPath(null, "/h"), null);
// Task done mark: `✓ ` before the name; adding is idempotent, removing takes the mark and its spaces.
assert.equal(DONE_MARK, "✓ ");
assert.equal(withDoneMark("fix [x]"), "✓ fix [x]");
assert.equal(withDoneMark(" ✓ fix "), "✓ fix", "already marked");
assert.equal(withoutDoneMark("✓ fix [x]"), "fix [x]");
assert.equal(withoutDoneMark("✓fix"), "fix");
assert.equal(withoutDoneMark("✓ "), "", "the mark was all of it");
assert.equal(withoutDoneMark("plain"), "plain");
assert.equal(toggledDoneMark("fix"), "✓ fix");
assert.equal(toggledDoneMark("✓ fix"), "fix");
assert.equal(hasDoneMark("✓ fix"), true);
assert.equal(hasDoneMark("fix ✓"), false);
assert.equal(hasDoneMark(null), false);
// Idle-only harnesses rename only at rest; the others at any time.
assert.deepEqual([...IDLE_ONLY_RENAME_APPS].sort(), ["codex", "mcode", "qwen"]);
assert.equal(canRenameNow("qwen", "working"), false);
assert.equal(canRenameNow("codex", "blocked"), false);
assert.equal(canRenameNow("mcode", "done"), true);
assert.equal(canRenameNow("qwen", "idle"), true);
assert.equal(canRenameNow("claude-code", "working"), true);

// The mark is set only on a finished agent (done, idle, sleeping); no agent or an unknown status allows it.
assert.deepEqual([...MARKABLE_STATUSES].sort(), ["done", "idle", "sleeping"]);
for (const status of ["done", "idle", "sleeping", null, undefined]) assert.equal(canMarkDone(status), true, String(status));
for (const status of ["working", "blocked"]) assert.equal(canMarkDone(status), false, status);
assert.equal(markDoneBlocked([]), null, "a tab without an agent");
assert.equal(markDoneBlocked(["idle", "sleeping"]), null);
assert.equal(markDoneBlocked(["done", null]), null, "agent.state not published yet");
assert.match(markDoneBlocked(["working", "idle"]), /^The agent is working: .*finished/, "every known status must allow it");
assert.match(markDoneBlocked(["idle", "blocked"]), /^The agent is asking a question: /);

// The automatic clear: a marked tab is cleared when its agent works again (it was marked at rest), or when its state stamp
// moved on; the first stamp seen, or the one the tab bar stored when it set the mark, is the baseline.
const marked = (id, status, since, name = "✓ fix") => ({ id, name, status, since });
let d = doneToClear({}, [marked("a", "idle", 10), marked("c", "idle", 10, "plain"), marked("e", null, null)]);
assert.deepEqual(d, { stamps: { a: { since: 10 } }, clear: [] }, "only a marked tab with an agent");
d = doneToClear(d.stamps, [marked("a", "done", 10), marked("b", "sleeping", 20)]);
assert.deepEqual(d, { stamps: { a: { since: 10 }, b: { since: 20 } }, clear: [] }, "looking at an answer keeps it");
d = doneToClear(d.stamps, [marked("a", "working", 10), marked("b", "idle", 20)]);
assert.deepEqual(d, { stamps: { b: { since: 20 } }, clear: ["a"] }, "the agent works again");
d = doneToClear(d.stamps, [marked("b", "done", 35)]);
assert.deepEqual(d.clear, ["b"], "a whole turn between two polls: the state stamp moved on");
// Written to before the first poll saw the mark: cleared at once (no waiting for the next turn).
assert.deepEqual(doneToClear({}, [marked("a", "working", 40)]), { stamps: {}, clear: ["a"] });
// The stamp stored when the tab bar set the mark: a whole turn before the first poll still clears it.
assert.deepEqual(doneToClear({ a: { since: 10 } }, [marked("a", "done", 30)]).clear, ["a"]);
// No stamp published: only `working` clears; a stamp seen later becomes the baseline.
d = doneToClear({}, [marked("a", "idle", null)]);
assert.deepEqual(d, { stamps: { a: { since: null } }, clear: [] });
d = doneToClear(d.stamps, [marked("a", "idle", 50)]);
assert.deepEqual(d, { stamps: { a: { since: 50 } }, clear: [] });
// The mark removed by hand, or the agent gone: dropped.
assert.deepEqual(doneToClear({ a: { since: 1 } }, [marked("a", "idle", 1, "fix")]), { stamps: {}, clear: [] });
assert.deepEqual(doneToClear({ a: { since: 1 } }, [marked("a", null, null)]), { stamps: {}, clear: [] });
// The copy button's id: the lead terminal's published entry, only for the lead pane's app.
const ids = { t1: { app: "claude-code", id: "0b7c-uuid" }, t2: { app: "codex", id: "" }, t3: { app: "qwen", id: 42 } };
assert.equal(sessionIdOf(ids, "t1", "claude-code"), "0b7c-uuid");
assert.equal(sessionIdOf(ids, "t1", "codex"), null, "another agent now runs there");
assert.equal(sessionIdOf(ids, "t1", null), null, "no agent in the tab");
assert.equal(sessionIdOf(ids, "t9", "claude-code"), null, "not published");
assert.equal(sessionIdOf(ids, null, "claude-code"), null, "no terminal");
assert.equal(sessionIdOf(ids, "t2", "codex"), null, "empty id");
assert.equal(sessionIdOf(ids, "t3", "qwen"), null, "not a string");
assert.equal(sessionIdOf(null, "t1", "claude-code"), null, "nothing published yet");
assert.equal(sessionIdOf("x", "t1", "claude-code"), null);
// Its tooltip: the whole id, before and after the copy.
assert.equal(copyIdTip("0b7c-uuid", false), "Copy session id\n0b7c-uuid");
assert.equal(copyIdTip("0b7c-uuid", true), "Copied session id 0b7c-uuid");
console.log("session-names: ok");
