// Run: node ade/herdr/tests/status-bar.test.mjs   (pure logic of mods/status-bar/status.js: fake git output, agents)
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// The mod file is a plain `.js` module without a package.json next to it: load a `.mjs` copy.
const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "status-bar-"));
copyFileSync(join(here, "../mods/status-bar/status.js"), join(dir, "status.mjs"));
const {
  parseGitStatus, gitKey, isForeign, profileAgents, stateOf, countAgents, nextAgent, AGENT_COLOR,
} = await import(join(dir, "status.mjs"));

const MIN = 60000;

// ---- git porcelain v2
const porcelain = [
  "# branch.oid 0123456789abcdef0123456789abcdef01234567",
  "# branch.head main",
  "# branch.upstream origin/main",
  "# branch.ab +2 -3",
  "1 .M N... 100644 100644 100644 aaa bbb src/a.js",
  "2 R. N... 100644 100644 100644 aaa bbb R100 new.js\told.js",
  "u UU N... 100644 100644 100644 100644 aaa bbb ccc conflict.js",
  "? untracked.txt",
  "",
].join("\n");
assert.deepEqual(parseGitStatus(porcelain), { branch: "main", ahead: 2, behind: 3, dirty: 4 });
assert.deepEqual(parseGitStatus("# branch.oid (initial)\n# branch.head feature/x\n"), { branch: "feature/x", ahead: 0, behind: 0, dirty: 0 }, "no upstream");
assert.deepEqual(parseGitStatus("# branch.oid abc\n# branch.head (detached)\n1 M. N... a b c d e f\n"), { branch: "(detached)", ahead: 0, behind: 0, dirty: 1 });
assert.deepEqual(parseGitStatus("# branch.head main\n# branch.ab junk\n! ignored.txt\n"), { branch: "main", ahead: 0, behind: 0, dirty: 0 }, "a bad ab line and ignored entries count nothing");
assert.equal(parseGitStatus(""), null, "no header");
assert.equal(parseGitStatus("fatal: not a git repository"), null);
assert.equal(parseGitStatus(undefined), null);

// ---- where git runs: the active space's working folder (tests/working-folder.test.mjs); its key
{
  assert.notEqual(gitKey({ cwd: "/a", on: null }), gitKey({ cwd: "/b", on: null }), "another folder asks git again");
  assert.notEqual(gitKey({ cwd: "/a", on: null }), gitKey({ cwd: "/a", on: "box" }), "another machine asks git again");
  assert.equal(gitKey({ cwd: "/a", on: null }), gitKey({ cwd: "/a", on: null }));
}

// ---- agents of this profile
const agent = (address, space, status, extra = {}) => ({ address, space, status, program: { key: "claude", agent: true }, app: "claude-code", focused: false, ...extra });
const list = [
  agent("t1", "s1", "working"),
  agent("t2", "s1", "blocked"),
  agent("t3", "s2", "done"),
  agent("t4", "s9", "blocked"), // another profile's space
  agent("t5", "s2", "blocked"),
  agent("t6", "s1", "idle", { program: { key: "shell", agent: false } }), // not an agent program
  agent("t7", "s2", "idle"),
];

// The copy of agent-list's isForeign is identical to its source.
const source = readFileSync(join(here, "../mods/agent-list/foreign.js"), "utf8");
const copy = readFileSync(join(here, "../mods/status-bar/status.js"), "utf8");
const fn = (text) => /export function isForeign[\s\S]*?\n}\n/.exec(text)[0];
assert.equal(fn(copy), fn(source), "isForeign is a verbatim copy of mods/agent-list/foreign.js");
assert.equal(isForeign(null, "s1"), false);
assert.equal(isForeign(["s1"], "s9"), true);

const addresses = (xs) => xs.map((a) => a.address);
assert.deepEqual(addresses(profileAgents(list, ["s1", "s2"])), ["t1", "t2", "t3", "t5", "t7"], "foreign spaces and non-agents out");
assert.deepEqual(addresses(profileAgents(list, null)), ["t1", "t2", "t3", "t4", "t5", "t7"], "profiles off: every agent program");
assert.deepEqual(profileAgents(list, []), [], "owns nothing");

// The state comes from agent.state when present (space-tree's model), else Herdr's status.
const states = { t3: { status: "idle", since: 0, cache: "warn" }, t7: { status: "idle", since: 0, cache: "expired" }, t1: { status: "working", since: 0, cache: null } };
assert.deepEqual(stateOf(list[2], states), states.t3);
assert.deepEqual(stateOf(list[1], states), { status: "blocked", since: 0, cache: null });
assert.deepEqual(stateOf(list[1], undefined), { status: "blocked", since: 0, cache: null });

const mine = profileAgents(list, ["s1", "s2"]);
assert.deepEqual(countAgents(mine, states), { working: 1, blocked: 2, done: 0, cache: 2 }, "t3 is idle by its state; warn and expired both count");
assert.deepEqual(countAgents(mine, {}), { working: 1, blocked: 2, done: 1, cache: 0 });
assert.deepEqual(countAgents([], states), { working: 0, blocked: 0, done: 0, cache: 0 });

// Cycling: after the focused one, wrapping; the first when the anchor is not of that kind; null when none.
assert.equal(nextAgent(mine, "blocked", states, undefined).address, "t2");
assert.equal(nextAgent(mine, "blocked", states, "t2").address, "t5");
assert.equal(nextAgent(mine, "blocked", states, "t5").address, "t2", "wraps");
assert.equal(nextAgent(mine, "blocked", states, "t1").address, "t2", "anchor of another kind");
assert.equal(nextAgent(mine, "cache", states, "t3").address, "t7");
assert.equal(nextAgent(mine, "cache", states, "t7").address, "t3");
assert.equal(nextAgent(mine, "done", states, null), null, "t3 is idle by its state");
assert.equal(nextAgent(mine, "done", {}, null).address, "t3");
assert.equal(nextAgent([agent("t2", "s1", "blocked")], "blocked", {}, "t2").address, "t2", "a single one stays");
assert.deepEqual(AGENT_COLOR, { working: "working", blocked: "done", done: "working", cache: "blocked" });

console.log("status-bar: ok");
