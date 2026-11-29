// Run: node ade/herdr/tests/session-panel.test.mjs   (pure logic of mods/session-panel/session-list.js)
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// The mod file is a plain `.js` module without a package.json next to it: load a `.mjs` copy.
const dir = mkdtempSync(join(tmpdir(), "session-list-"));
copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "../mods/session-panel/session-list.js"), join(dir, "session-list.mjs"));
const { agentLook, normalizeDir, variantOfConfigDir, shortId, ageText, inProject, visibleSessions, groupByAgent, openPlace, folderTree, flattenTree, displayPath, PRUNE_FOLDERS_SHOWN,
  sessionKey, blockedReason, deleteDetail, renameArgs, PRUNE_DAYS, pruneArgs, pruneSummary, pruneReport, DONE_MARK, hasDoneMark, withoutDoneMark,
  toggledDoneMark, doneName, MARKABLE_STATUSES, canMarkDone, markDoneBlocked, sessionDoneBlocked } = await import(join(dir, "session-list.mjs"));

const session = (app, id, cwd, updated, extra = {}) => ({ app, id, title: id, name: null, cwd, updated, config_dir: null, archived: false,
  open: null, can: { rename: true, delete: true }, resume: `cd ${cwd} && x`, ...extra });

// Ages.
const now = 1_000_000_000;
assert.equal(ageText(now - 5, now), "now");
assert.equal(ageText(now - 5 * 60, now), "5m");
assert.equal(ageText(now - 3 * 3600, now), "3h");
assert.equal(ageText(now - 2 * 86400, now), "2d");
assert.equal(ageText(now - 20 * 86400, now), "2w");
assert.equal(ageText(now - 100 * 86400, now), "3mo");
assert.equal(ageText(now - 800 * 86400, now), "2y");
assert.equal(ageText(now + 50, now), "now", "a clock ahead is now");
assert.equal(ageText(undefined, now), "");

// Project folders: the folder itself and below, not a sibling with the same prefix.
assert.equal(inProject("/w/app", "/w/app"), true);
assert.equal(inProject("/w/app/sub", "/w/app/"), true);
assert.equal(inProject("/w/app2", "/w/app"), false);
assert.equal(inProject("/w/app", null), false);
assert.equal(inProject("/x", "/"), true);

// Folders compare as absolute paths: `~` is the home folder, trailing slashes go.
assert.equal(normalizeDir("~/.claude", "/h"), "/h/.claude");
assert.equal(normalizeDir("~", "/h/"), "/h");
assert.equal(normalizeDir("/h/.claude-x/", "/h"), "/h/.claude-x");
assert.equal(normalizeDir("/", "/h"), "/");
assert.equal(normalizeDir(null, "/h"), null);

// Short ids.
assert.equal(shortId("0123456789abcdef"), "01234567");
assert.equal(shortId("abc"), "abc");
assert.equal(shortId(null), "");

// Filters: one list, newest first.
const list = [
  session("codex", "c1", "/w/app", 100),
  session("claude-code", "k1", "/w/app/sub", 300),
  session("claude-code", "k2", "/w/other", 200),
  session("pi", "p1", "/w/app", 400, { archived: true }),
  session("zed", "z1", "/w/app", 50),
];
assert.deepEqual(visibleSessions(list, { archived: false }).map((s) => s.id), ["k1", "k2", "c1", "z1"]);
assert.deepEqual(visibleSessions(list, { archived: true }).map((s) => s.id), ["p1"]);
assert.deepEqual(visibleSessions(list, { app: "claude-code", archived: false }).map((s) => s.id), ["k1", "k2"]);
assert.deepEqual(visibleSessions(list, { archived: false, project: "/w/app" }).map((s) => s.id), ["k1", "c1", "z1"], "subfolders count");
assert.deepEqual(visibleSessions([session("pi", "t", "~/w/app", 1)], { archived: false, project: "/h/w/app", homeDir: "/h" }).map((s) => s.id), ["t"]);
// Sections by harness: newest session first inside, sections by their newest session; Claude split by config dir only
// when the sessions span several.
let secs = groupByAgent(visibleSessions(list, { archived: false }), "/h");
assert.deepEqual(secs.map((g) => [g.key, g.variant, g.sessions.map((s) => s.id)]),
  [["claude-code", null, ["k1", "k2"]], ["codex", null, ["c1"]], ["zed", null, ["z1"]]]);
secs = groupByAgent([
  session("claude-code", "a", "/w", 5, { config_dir: "~/.claude" }),
  session("claude-code", "b", "/w", 9, { config_dir: "/h/.claude-personal" }),
  session("claude-code", "c", "/w", 1, { config_dir: "/h/.claude" }),
  session("codex", "x", "/w", 7),
], "/h");
assert.deepEqual(secs.map((g) => [g.key, g.variant, g.sessions.map((s) => s.id)]),
  [["claude-code:claude-personal", "claude-personal", ["b"]], ["codex", null, ["x"]], ["claude-code", null, ["a", "c"]]]);
assert.deepEqual(groupByAgent([], "/h"), []);

// Where an open session runs.
const sp = [{ name: "ai_env", tabs: [{ id: "tb1", name: "fix [x]" }] }];
assert.equal(openPlace("t3", sp, [{ terminal: "t3", tab: "tb1" }]), "ai_env / fix [x]");
assert.equal(openPlace("t9", sp, [{ terminal: "t3", tab: "tb1" }]), "t9", "another window's terminal: its address");

// Keys, looks, variants.
assert.equal(sessionKey(session("claude-code", "k1", "/", 1, { config_dir: "/h/.claude" })), "claude-code:/h/.claude:k1");
assert.deepEqual(agentLook("qwen", [{ key: "qwen", name: "Qwen Code", icon: "program-icons/qwen.svg", tint: true }]),
  { key: "qwen", name: "Qwen Code", icon: "program-icons/qwen.svg", tint: true });
assert.equal(agentLook("claude-code", []).icon, "icons/claude.svg");
assert.deepEqual(agentLook("mcode", null), { key: "mcode", name: "MiniMax Code", icon: "icons/agent.svg", tint: true });
assert.equal(variantOfConfigDir("/h/.claude-personal", "/h"), "claude-personal");
assert.equal(variantOfConfigDir("/h/.claude-work/", "/h"), "claude-work");
assert.equal(variantOfConfigDir("/h/.claude", "/h"), null);
assert.equal(variantOfConfigDir("~/.claude", "/h"), null);
assert.equal(variantOfConfigDir("~/.claude-personal", "/h"), "claude-personal");
assert.equal(variantOfConfigDir(null, "/h"), null);
assert.equal(variantOfConfigDir("/h/.codex", "/h"), null);

// What is offered, and why not.
assert.equal(blockedReason(session("pi", "p", "/", 1), "rename", "Pi"), null);
assert.match(blockedReason(session("pi", "p", "/", 1, { open: "t3" }), "delete", "Pi"), /close it first/);
assert.match(blockedReason(session("mcode", "m", "/", 1, { can: { rename: false, delete: false } }), "rename", "MiniMax Code"), /MiniMax Code/);
assert.match(blockedReason(session("mcode", "m", "/", 1, { can: { rename: false, delete: false } }), "delete", "MiniMax Code"), /cannot be deleted/);

// The delete confirmation names the session, agent and folder, and says where the files go.
const ours = deleteDetail(session("claude-code", "k", "/w", 1, { title: "Fix login" }), "Claude Code", "~/w");
assert.match(ours, /"Fix login" \(Claude Code\) in ~\/w/);
assert.match(ours, /trash/);
assert.match(deleteDetail(session("codex", "c", "/w", 1), "Codex", "~/w"), /own command; this cannot be undone/);

// Rename: an open session live by its terminal, a closed one by id (Claude's with its config dir).
assert.deepEqual(renameArgs(session("pi", "p1", "/", 1, { open: "t7" }), "new"), ["rename", "--app", "pi", "--terminal", "t7", "--name", "new"]);
assert.deepEqual(renameArgs(session("claude-code", "k1", "/", 1, { config_dir: "/h/.claude" }), "n"),
  ["rename", "--app", "claude-code", "--id", "k1", "--config-dir", "/h/.claude", "--name", "n"]);
assert.deepEqual(renameArgs(session("qwen", "q1", "/", 1), "n"), ["rename", "--app", "qwen", "--id", "q1", "--name", "n"]);
// Prune: 90 days, the same arguments dry and confirmed.
assert.equal(PRUNE_DAYS, 90);
assert.deepEqual(pruneArgs("/w/app", "/h/.config/herdr-app", false), ["prune", "--home", "/h/.config/herdr-app", "--cwd", "/w/app", "--days", "90"]);
assert.deepEqual(pruneArgs("/w/app", "/a", true).slice(-1), ["--confirmed"]);
const names = { "claude-code": "Claude Code", codex: "Codex", mcode: "MiniMax Code" };
const cand = (app, reason, can_delete) => ({ app, id: app + reason, title: "(empty)", reason, updated: 1, config_dir: null, can_delete });
let sum = pruneSummary({ candidates: [cand("claude-code", "empty", true), cand("claude-code", "archived-old", true), cand("codex", "empty", true),
  cand("mcode", "empty", false)], counts: { empty: 3, "archived-old": 1, skipped: 1 } }, "~/w/app", (a) => names[a]);
assert.equal(sum.count, 3);
assert.equal(sum.title, "Delete 2 empty sessions and 1 archived session older than 90 days in ~/w/app?");
assert.match(sum.detail, /By agent: Claude Code 2, Codex 1\./);
assert.match(sum.detail, /1 skipped \(cannot delete: MiniMax Code\)\./);
assert.match(sum.detail, /Codex deletes with its own command \(cannot be undone\); the others' files move to ai_env\/sessions\/trash\./);
sum = pruneSummary({ candidates: [cand("mcode", "empty", false)], counts: { empty: 1, "archived-old": 0, skipped: 1 } }, "~/w", (a) => names[a]);
assert.equal(sum.count, 0, "only undeletable ones: nothing to prune");
assert.equal(pruneSummary({ candidates: [], counts: {} }, "~/w", (a) => a).count, 0);
assert.match(pruneSummary({ candidates: [cand("claude-code", "empty", true)] }, "~/w", (a) => names[a]).detail, /move to ai_env\/sessions\/trash and can be restored/);
let rep = pruneReport({ deleted: 3, skipped: 1, failed: [] });
assert.deepEqual(rep, { title: "Sessions pruned", body: "3 deleted, 1 skipped, 0 failed", level: "success" });
rep = pruneReport({ deleted: 1, skipped: 0, failed: [{ app: "codex", id: "0123456789", error: "busy" }] });
assert.equal(rep.level, "warning");
assert.equal(rep.body, "1 deleted, 0 skipped, 1 failed\ncodex 01234567: busy");
// Prune in the All view: no --cwd, "in all folders", the biggest folders named.
assert.deepEqual(pruneArgs(null, "/a", false), ["prune", "--home", "/a", "--days", "90"]);
const many = Array.from({ length: 12 }, (_, i) => ({ ...cand("codex", "empty", true), id: `x${i}`, cwd: `/h/p${String(i).padStart(2, "0")}` }));
many.push({ ...cand("codex", "empty", true), id: "y", cwd: "/h/p05" });
sum = pruneSummary({ candidates: many }, null, (a) => names[a], (cwd) => displayPath(cwd, "/h"));
assert.equal(sum.title, "Delete 13 empty sessions and 0 archived sessions older than 90 days in all folders?");
assert.equal(PRUNE_FOLDERS_SHOWN, 10);
assert.match(sum.detail, /By folder: ~\/p05 2, ~\/p00 1, ~\/p01 1, .*~\/p09 1, … \(2 more\)\./);
assert.doesNotMatch(pruneSummary({ candidates: many }, "~/p05", (a) => names[a]).detail, /By folder/, "one folder: no folder list");

// The All view's folder tree.
assert.equal(displayPath("/h/workspace/x/", "/h"), "~/workspace/x");
assert.equal(displayPath("~", "/h"), "~");
assert.equal(displayPath("/opt/y", "/h"), "/opt/y");
assert.equal(displayPath(null, "/h"), null);
const at = (id, cwd, updated) => session("pi", id, cwd, updated);
const tree = folderTree([
  at("q1", "/h/workspace/acme/app/alpha", 50),
  at("q2", "/h/workspace/acme/app/beta", 70),
  at("q3", "/h/workspace/acme/app/alpha", 90),
  at("o1", "/opt/tool", 10),
  at("u1", null, 5),
], "/h");
const shape = (nodes) => nodes.map((n) => [n.label, n.key, n.count, n.newest, n.sessions.map((s) => s.id), shape(n.children)]);
assert.deepEqual(shape(tree), [
  ["~/workspace/acme/app", "~/workspace/acme/app", 3, 90, [], [
    ["provider", "~/workspace/acme/app/alpha", 2, 90, ["q3", "q1"], []],
    ["beta", "~/workspace/acme/app/beta", 1, 70, ["q2"], []],
  ]],
  ["/opt/tool", "/opt/tool", 1, 10, ["o1"], []],
  ["(unknown folder)", "(unknown folder)", 1, 5, ["u1"], []],
], "single-child chains folded, folders by newest session");
// A folder with sessions of its own is not folded into its only child.
assert.deepEqual(shape(folderTree([at("a", "/h/w", 2), at("b", "/h/w/sub", 1)], "/h")),
  [["~/w", "~/w", 2, 2, ["a"], [["sub", "~/w/sub", 1, 1, ["b"], []]]]]);
assert.deepEqual(folderTree([], "/h"), []);
// Rows of the tree: only open folders list their contents; a folder's sessions come before its subfolders.
const rows = flattenTree(tree, (node, depth) => depth === 0 || node.label === "provider");
assert.deepEqual(rows.map((r) => [r.kind, r.kind === "folder" ? r.node.label : r.session.id, r.depth]), [
  ["folder", "~/workspace/acme/app", 0], ["folder", "provider", 1], ["session", "q3", 2], ["session", "q1", 2],
  ["folder", "beta", 1],
  ["folder", "/opt/tool", 0], ["session", "o1", 1],
  ["folder", "(unknown folder)", 0], ["session", "u1", 1],
]);
assert.deepEqual(flattenTree(tree, () => false).length, 3, "all closed: one row per top folder");
// Task done mark: the name (else the title) with `✓ ` flipped; renamed like any rename (closed by id, open live).
assert.equal(DONE_MARK, "✓ ");
assert.equal(toggledDoneMark("fix"), "✓ fix");
assert.equal(toggledDoneMark("✓ fix"), "fix");
assert.equal(withoutDoneMark("✓fix"), "fix");
assert.equal(hasDoneMark("✓ fix"), true);
assert.equal(hasDoneMark(null), false);
assert.equal(doneName(session("pi", "q", "/w", 1, { name: null, title: "First prompt" })), "✓ First prompt", "no name: the title shown");
assert.equal(doneName(session("pi", "q", "/w", 1, { name: "✓ fix", title: "✓ fix" })), "fix");
assert.equal(doneName(session("pi", "q", "/w", 1, { name: "✓", title: "✓" })), "", "nothing left: not offered");
assert.deepEqual(renameArgs(session("claude-code", "k", "/w", 1, { config_dir: "~/.claude" }), "✓ fix"),
  ["rename", "--app", "claude-code", "--id", "k", "--config-dir", "~/.claude", "--name", "✓ fix"]);
assert.deepEqual(renameArgs(session("qwen", "q", "/w", 1, { open: "t7" }), "✓ fix"), ["rename", "--app", "qwen", "--terminal", "t7", "--name", "✓ fix"]);
// Marking an open session waits until its agent has finished; a closed session, and removing the mark, are always allowed.
assert.deepEqual([...MARKABLE_STATUSES].sort(), ["done", "idle", "sleeping"]);
assert.equal(canMarkDone("sleeping"), true);
assert.equal(canMarkDone(null), true, "status not known");
assert.equal(canMarkDone("blocked"), false);
assert.equal(markDoneBlocked(["idle", null]), null);
const openOne = session("claude-code", "o", "/w", 1, { open: "t3", name: "fix" });
assert.match(sessionDoneBlocked(openOne, ["working", "working"]), /^The agent is working: .*finished/);
assert.match(sessionDoneBlocked(openOne, ["idle", "blocked"]), /^The agent is asking a question: /, "every known status must allow it");
assert.equal(sessionDoneBlocked(openOne, ["done", "sleeping"]), null);
assert.equal(sessionDoneBlocked(openOne, [null, null]), null, "a terminal of another window: not known, allowed");
assert.equal(sessionDoneBlocked({ ...openOne, name: "✓ fix" }, ["working", "working"]), null, "Mark not done stays allowed");
assert.equal(sessionDoneBlocked({ ...openOne, name: null, title: "✓ fix" }, ["working"]), null, "the title carries the mark: removing it");
assert.equal(sessionDoneBlocked(session("pi", "c", "/w", 1), []), null, "a closed session");
console.log("session-panel: ok");
