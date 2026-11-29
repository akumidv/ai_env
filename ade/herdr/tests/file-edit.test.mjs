// Run: node ade/herdr/tests/file-edit.test.mjs   (mods/file-panel/edit.js: when the open file can be edited, drafts,
// what a fresh read of the disk means for a draft, and the selection kept across a rebuilt editor)
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const source = join(dirname(fileURLToPath(import.meta.url)), "../mods/file-panel/edit.js");
const dir = mkdtempSync(join(tmpdir(), "file-edit-"));
copyFileSync(source, join(dir, "edit.mjs"));
const E = await import(join(dir, "edit.mjs"));

try {
  // ---- editBlock ----
  const ok = { on: null, kind: "text", error: null, loaded: true, truncated: false, translated: false };
  assert.equal(E.editBlock(ok), null);
  assert.match(E.editBlock({ ...ok, on: "box" }), /another machine/);
  assert.match(E.editBlock({ ...ok, kind: "image" }), /text files/);
  assert.match(E.editBlock({ ...ok, error: "File not found" }), /Nothing/);
  assert.match(E.editBlock({ ...ok, loaded: false }), /Nothing/);
  assert.match(E.editBlock({ ...ok, truncated: true }), /Too large/);
  assert.match(E.editBlock({ ...ok, translated: true }), /original/);

  // ---- nextDraft ----
  assert.equal(E.nextDraft("a", "a"), null);
  assert.deepEqual(E.nextDraft("a", "ab"), { base: "a", text: "ab" });

  // ---- diskChange ----
  const d = { base: "old", text: "mine" };
  assert.equal(E.diskChange(d, "mine"), "saved");
  assert.equal(E.diskChange(d, "old"), "same");
  assert.equal(E.diskChange(d, "theirs"), "conflict");
  assert.equal(E.diskChange(d, null), "conflict");

  // ---- clampRange ----
  assert.equal(E.clampRange(null, 5), null);
  assert.deepEqual(E.clampRange({ start: 2, end: 4 }, 10), { start: 2, end: 4 });
  assert.deepEqual(E.clampRange({ start: 8, end: 12 }, 5), { start: 5, end: 5 });
  assert.deepEqual(E.clampRange({ start: -1, end: 3 }, 5), { start: 0, end: 3 });
  console.log("file-edit: ok");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
