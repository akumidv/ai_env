// Run: node ade/herdr/tests/working-folder.test.mjs   (mods/*/working-folder.js: workingFolder and its verbatim copies)
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const COPIES = ["status-bar", "git-panel", "file-panel", "session-panel", "panel-shell", "add-menu"];
const source = readFileSync(join(here, "../mods/status-bar/working-folder.js"), "utf8");
for (const mod of COPIES) {
  assert.equal(readFileSync(join(here, `../mods/${mod}/working-folder.js`), "utf8"), source, `mods/${mod}/working-folder.js differs from the others`);
  assert.ok(source.includes(`mods/${mod}`), `the copies' header does not list mods/${mod}`);
}

const dir = mkdtempSync(join(tmpdir(), "working-folder-"));
copyFileSync(join(here, "../mods/status-bar/working-folder.js"), join(dir, "working-folder.mjs"));
const { workingFolder, fromTerminal, workingRoot } = await import(join(dir, "working-folder.mjs"));
rmSync(dir, { recursive: true, force: true });

const HOME = "/home/u";
const space = (extra) => ({ id: "s1", folder: "", machine: null, tabs: [{ id: "t1" }, { id: "t2" }], ...extra });
const panes = [
  { pane: "p0", terminal: "x", tab: "t9", cwd: "/elsewhere" },          // another space's tab
  { pane: "p1", terminal: null, mod: "files", tab: "t1", cwd: null },  // a mod pane in the first tab
  { pane: "p2", terminal: "a", tab: "t1", cwd: "/home/u/repo/src" },
  { pane: "p3", terminal: "b", tab: "t1", cwd: "/home/u/other" },
  { pane: "p4", terminal: "c", tab: "t2", cwd: "/home/u/second" },
];

// ---- the folder the space was made with wins
assert.deepEqual(workingFolder(space({ folder: "/home/u/proj" }), panes, HOME), { cwd: "/home/u/proj", on: null });
assert.deepEqual(workingFolder(space({ folder: "/srv/app", machine: "box" }), panes, HOME), { cwd: "/srv/app", on: "box" }, "a remote space: on its machine");
assert.equal(fromTerminal(space({ folder: "/home/u/proj" }), HOME), false);

// ---- empty or home: the first terminal of the first tab, live
for (const folder of ["", HOME, HOME + "/", "~", undefined]) {
  assert.equal(fromTerminal(space({ folder }), HOME), true, `folder ${JSON.stringify(folder)} counts as unset`);
  assert.deepEqual(workingFolder(space({ folder }), panes, HOME), { cwd: "/home/u/repo/src", on: null }, `folder ${JSON.stringify(folder)}: the first terminal`);
}
assert.deepEqual(workingFolder(space({ tabs: [{ id: "t2" }, { id: "t1" }] }), panes, HOME), { cwd: "/home/u/second", on: null }, "tabs[0] decides, not panes order");
assert.deepEqual(workingFolder(space({ tabs: [{ id: "t3" }, { id: "t2" }] }), panes, HOME), { cwd: "/home/u/second", on: null }, "no terminal in tabs[0]: the first of another tab");
assert.deepEqual(workingFolder(space({ folder: HOME, tabs: [{ id: "t3" }] }), panes, HOME), { cwd: HOME, on: null }, "no terminal at all: the folder (home)");
assert.deepEqual(workingFolder(space({ folder: "~", tabs: [] }), panes, HOME), { cwd: null, on: null }, "\"~\" is not a path to run in");
assert.deepEqual(workingFolder(space({ machine: "box" }), panes, HOME), { cwd: "/home/u/repo/src", on: "box" });
assert.deepEqual(workingFolder(null, panes, HOME), { cwd: null, on: null });
assert.deepEqual(workingFolder(space({ folder: HOME }), null, HOME), { cwd: HOME, on: null }, "no panes read");

// ---- workingRoot: git toplevel for a terminal's folder only
const calls = [];
const exec = (top) => async (cmd, args, opts) => { calls.push([cmd, args, opts]); if (top instanceof Error) throw top; return top; };
const ok = (out) => exec({ code: 0, stdout: out + "\n", stderr: "" });
assert.deepEqual(await workingRoot(space(), panes, HOME, ok("/home/u/repo")), { cwd: "/home/u/repo", on: null });
assert.deepEqual(calls.at(-1), ["git", ["rev-parse", "--show-toplevel"], { cwd: "/home/u/repo/src", on: null }]);
assert.deepEqual(await workingRoot(space({ machine: "box" }), panes, HOME, ok("/home/u/repo")), { cwd: "/home/u/repo", on: "box" }, "git runs on the space's machine");
assert.deepEqual(calls.at(-1)[2], { cwd: "/home/u/repo/src", on: "box" });
assert.deepEqual(await workingRoot(space(), panes, HOME, exec({ code: 128, stdout: "", stderr: "not a git repository" })), { cwd: "/home/u/repo/src", on: null }, "not a repo: the folder");
assert.deepEqual(await workingRoot(space(), panes, HOME, exec(new Error("machine away"))), { cwd: "/home/u/repo/src", on: null }, "git cannot run: the folder");
const before = calls.length;
assert.deepEqual(await workingRoot(space({ folder: "/home/u/repo/sub" }), panes, HOME, ok("/home/u/repo")), { cwd: "/home/u/repo/sub", on: null }, "a chosen folder stays as chosen");
assert.deepEqual(await workingRoot(space({ folder: "~", tabs: [] }), panes, HOME, ok("/x")), { cwd: null, on: null }, "no folder: nothing to ask");
assert.equal(calls.length, before, "no git for a chosen folder or none");
console.log("working-folder: ok");
