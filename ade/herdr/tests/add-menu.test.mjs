// Run: node ade/herdr/tests/add-menu.test.mjs   (mods/add-menu/menu.js: tab.new in W, "New space" with a folder picker,
// the agents and the "Tools" groups)
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "add-menu-"));
copyFileSync(join(here, "../mods/add-menu/menu.js"), join(dir, "menu.mjs"));
const { tabNewArgs, createSpace, projectEnvArgv, menuGroups, TOOL_IDS } = await import(join(dir, "menu.mjs"));
rmSync(dir, { recursive: true, force: true });

// ---- tab.new: the space's working folder, as-is (a remote space's folder is a path on that machine)
assert.deepEqual(tabNewArgs("s1", "/home/u/repo"), { space: "s1", folder: "/home/u/repo" });
assert.deepEqual(tabNewArgs("s1", "/srv/app", { name: "Claude", argv: ["claude"] }), { name: "Claude", argv: ["claude"], space: "s1", folder: "/srv/app" });
assert.deepEqual(tabNewArgs("s1", null, { name: "Claude", argv: ["claude"] }), { name: "Claude", argv: ["claude"], space: "s1" }, "no W: Herdr chooses");
assert.deepEqual(tabNewArgs(undefined, null), { space: undefined }, "no active space: as the shipped menu");

// ---- an agent through bash -ic, so ~/.bashrc loads the project's .env (this computer only)
assert.deepEqual(projectEnvArgv(["claude", "--model", "opus"]), ["bash", "-ic", 'exec "$0" "$@"', "claude", "--model", "opus"]);
assert.deepEqual(projectEnvArgv(["claude"], true), ["claude"], "a remote space: as is");
assert.deepEqual(projectEnvArgv([]), [], "no argv: nothing to wrap");
assert.equal(projectEnvArgv(undefined), undefined);

// ---- New space
const recorder = (pick) => {
  const log = [];
  return { log, deps: { pick: async (opts) => { log.push(["pick", opts]); return pick(); }, run: (cmd, args) => log.push(["run", cmd, args]), close: () => log.push(["close"]) } };
};
let r = recorder(() => "/home/u/proj");
await createSpace(null, r.deps);
assert.deepEqual(r.log, [["pick", { prompt: "Create space" }], ["close"], ["run", "space.new", { folder: "/home/u/proj", machine: "" }]], "local: picker, then the space in that folder");

r = recorder(() => null);
await createSpace(null, r.deps);
assert.deepEqual(r.log, [["pick", { prompt: "Create space" }], ["close"]], "cancel: nothing created");

r = recorder(() => { throw new Error("no portal"); });
await createSpace(null, r.deps);
assert.deepEqual(r.log, [["pick", { prompt: "Create space" }], ["close"], ["run", "space.new", { machine: "" }]], "picker fails: a space as before");

r = recorder(() => "/never");
await createSpace("box", r.deps);
assert.deepEqual(r.log, [["close"], ["run", "space.new", { machine: "box" }]], "remote machine: no picker, as before");

// ---- the agents and the "Tools" groups (knownAgents() lists both, the menu splits them by key)
const p = (key, installed) => ({ key, name: key, run: [key], installed });
const names = rows => rows.map(r => [r.program.key, r.number]);
assert.deepEqual(TOOL_IDS, ["lazygit", "fresh", "revdiff", "lazyvim"]);
let g = menuGroups([p("claude", true), p("lazygit", true), p("codex", false), p("fresh", false), p("qwen", true),
  p("revdiff", false), p("pi", false), p("lazyvim", true), p("kiro", false)]);
assert.deepEqual(names(g.agents), [["claude", 1], ["qwen", 2], ["codex", null], ["pi", null]], "agents: installed, then two not installed");
assert.deepEqual(names(g.tools), [["lazygit", 3], ["lazyvim", 4], ["fresh", null], ["revdiff", null]], "tools: numbered after the agents");
assert.deepEqual(g.numbered.map(x => x.key), ["claude", "qwen", "lazygit", "lazyvim"]);

g = menuGroups([p("claude", true), p("lazygit", true), p("codex", false), p("fresh", false)], true);
assert.deepEqual(names(g.agents), [["claude", 1]], "check failed: installed only");
assert.deepEqual(names(g.tools), [["lazygit", 2]]);

g = menuGroups([p("claude", true), p("codex", true)]);
assert.deepEqual(g.tools, [], "no tool entries: no Tools group");
assert.deepEqual(menuGroups([]), { agents: [], tools: [], numbered: [] });

const many = Array.from({ length: 8 }, (_, i) => p("a" + i, true));
g = menuGroups([...many, p("lazygit", true), p("fresh", true)]);
assert.deepEqual(names(g.tools), [["lazygit", 9], ["fresh", null]], "keys stop at 9");
assert.equal(g.numbered.length, 9);
console.log("add-menu: ok");
