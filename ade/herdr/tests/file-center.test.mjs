// Run: node ade/herdr/tests/file-center.test.mjs   (mods/file-panel/center.js: where Files opens a file in the central
// window, the new file's path, and its creation script in sh)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const source = join(dirname(fileURLToPath(import.meta.url)), "../mods/file-panel/center.js");
const dir = mkdtempSync(join(tmpdir(), "file-center-"));
copyFileSync(source, join(dir, "center.mjs"));
const C = await import(join(dir, "center.mjs"));

try {
  // ---- viewKey / viewProps ----
  assert.equal(C.viewKey("/a/x.md"), C.viewKey("/a/x.md", null));
  assert.notEqual(C.viewKey("/a/x.md", "box"), C.viewKey("/a/x.md", null));
  assert.deepEqual(C.viewProps("/a/x.md", undefined), { path: "/a/x.md", on: null });
  assert.deepEqual(C.viewProps("/a/x.md", "box", { line: 4, edit: true }), { path: "/a/x.md", on: "box", line: 4, edit: true });
  assert.deepEqual(C.viewProps("/a/x.md", null, { line: undefined, edit: false }), { path: "/a/x.md", on: null });

  // ---- centerTarget ----
  const term = (pane, tab, focused = false) => ({ pane, tab, terminal: `t-${pane}`, focused });
  const view = (pane, tab) => ({ pane, tab, terminal: null, mod: "file-view", focused: false });
  const none = new Map();
  // Only terminals: beside the focused one, else the first.
  assert.deepEqual(C.centerTarget([term("p1", "A"), term("p2", "A", true), term("p3", "B", true)], "A", "k", none), { split: "p2", direction: "right" });
  assert.deepEqual(C.centerTarget([term("p1", "A"), term("p2", "A")], "A", "k", none), { split: "p1", direction: "right" });
  // A file-view pane in the tab: below the last one; one in another tab does not count.
  const panes = [term("p1", "A", true), view("v1", "A"), view("v2", "A"), view("v3", "B")];
  assert.deepEqual(C.centerTarget(panes, "A", "k", none), { split: "v2", direction: "down" });
  // The same file already shown in this tab: focus it; shown only in another tab: not.
  assert.deepEqual(C.centerTarget(panes, "A", "k", new Map([["v1", "k"]])), { focus: "v1" });
  assert.deepEqual(C.centerTarget(panes, "A", "k", new Map([["v3", "k"]])), { split: "v2", direction: "down" });
  // A tab with only another mod's pane, and an unknown tab.
  assert.deepEqual(C.centerTarget([{ pane: "m1", tab: "A", terminal: null, mod: "board" }], "A", "k", none), { split: "m1", direction: "right" });
  assert.equal(C.centerTarget(panes, "Z", "k", none), null);

  // ---- addedView ----
  assert.equal(C.addedView(new Set(["p1", "v1"]), [term("p1", "A"), view("v1", "A"), view("v9", "A")], "A"), "v9");
  assert.equal(C.addedView(new Set(["p1"]), [term("p1", "A"), view("v9", "B")], "A"), null);

  // ---- newFilePath ----
  assert.equal(C.newFilePath("/r", "x.txt"), "/r/x.txt");
  assert.equal(C.newFilePath("/r/", " a/b.txt "), "/r/a/b.txt");
  assert.equal(C.newFilePath("/r", "./a//b.txt"), "/r/a/b.txt");
  assert.equal(C.newFilePath("/", "x"), "/x");
  assert.throws(() => C.newFilePath(null, "x"), /No folder/);
  assert.throws(() => C.newFilePath("/r", "  "), /Type a file name/);
  assert.throws(() => C.newFilePath("/r", "/etc/x"), /relative/);
  assert.throws(() => C.newFilePath("/r", "~/x"), /relative/);
  assert.throws(() => C.newFilePath("/r", "a/"), /folder/);
  assert.throws(() => C.newFilePath("/r", "a/../../x"), /\.\./);

  // ---- NEW_FILE ----
  const make = (path) => spawnSync("sh", ["-c", C.NEW_FILE, "new", path], { encoding: "utf8" });
  const made = join(dir, "tree/a b/c.txt");
  assert.equal(make(made).status, 0);
  assert.equal(readFileSync(made, "utf8"), "", "an empty file, its folders made");
  writeFileSync(made, "kept");
  assert.equal(make(made).status, C.EXISTS_EXIT, "an existing name is refused");
  assert.equal(readFileSync(made, "utf8"), "kept", "and left as it was");
  assert.equal(make(join(dir, "tree")).status, C.EXISTS_EXIT, "a folder's name too");
  assert.ok(!existsSync(join(dir, "tree/x")));
  console.log("file-center: ok");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
