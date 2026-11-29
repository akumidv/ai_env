// Run: node ade/herdr/tests/file-translate.test.mjs   (mods/file-panel/translate.js: utf8Bytes and the TRANSLATE cache script,
// with a fake `qwen` on PATH: no real model call)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const source = join(dirname(fileURLToPath(import.meta.url)), "../mods/file-panel/translate.js");
const dir = mkdtempSync(join(tmpdir(), "file-translate-"));
copyFileSync(source, join(dir, "translate.mjs"));
const { PROMPT, TRANSLATE, NOT_CACHED_EXIT, STOPPED_EXIT, utf8Bytes } = await import(join(dir, "translate.mjs"));

try {
  assert.equal(utf8Bytes("abc"), 3);
  assert.equal(utf8Bytes("абв"), 6);
  assert.equal(utf8Bytes("€"), 3);
  assert.equal(utf8Bytes("😀"), 4);
  assert.equal(utf8Bytes("a😀б"), 7);

  // Fake qwen: counts its runs, upper-cases stdin, fails on demand.
  const bin = join(dir, "bin"), runs = join(dir, "runs"), temp = join(dir, "tmp");
  spawnSync("mkdir", ["-p", bin, temp]);
  writeFileSync(join(bin, "qwen"), `#!/bin/sh
echo run >> "${runs}"
echo "⚠ SAFE MODE — all customizations disabled" >&2
[ -n "\${FAIL:-}" ] && { echo "boom" >&2; exit 3; }
[ -n "\${EMPTY:-}" ] && exit 0
[ -n "\${SLOW:-}" ] && sleep "\$SLOW"
tr a-z A-Z
`);
  chmodSync(join(bin, "qwen"), 0o755);
  const env = (extra) => ({ ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: temp, ...extra });
  const args = (text, mode, action, slot) => ["-c", TRANSLATE, "translate", action, PROMPT, slot, mode, text];
  const go = (text, extra = {}, mode = "text", action = "run", slot = ":doc") =>
    spawnSync("sh", args(text, mode, action, slot), { encoding: "utf8", env: env(extra) });
  const count = () => { try { return spawnSync("wc", ["-l", runs], { encoding: "utf8" }).stdout.trim().split(" ")[0] | 0; } catch { return 0; } };

  let r = go("hello", {}, "text", "cached"); // cache only: no qwen run
  assert.equal(r.status, NOT_CACHED_EXIT);
  assert.equal(count(), 0);
  r = go("hello");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "HELLO");
  assert.equal(count(), 1);
  r = go("hello"); // cached: qwen not run again
  assert.equal(r.stdout, "HELLO");
  assert.equal(count(), 1);
  r = go("hello", {}, "text", "cached");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "HELLO");
  r = go("hello!"); // changed text: translated again
  assert.equal(r.stdout, "HELLO!");
  assert.equal(count(), 2);

  // A local file goes by its path: same content, same cache entry as the text form; new content, a new run.
  const file = join(dir, "doc.md");
  writeFileSync(file, "hello");
  r = go(file, {}, "file");
  assert.equal(r.stdout, "HELLO");
  assert.equal(count(), 2);
  writeFileSync(file, "hello file");
  r = go(file, {}, "file");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "HELLO FILE");
  assert.equal(count(), 3);
  r = go(join(dir, "missing.md"), {}, "file");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /cannot read/);

  r = go("fails", { FAIL: "1" });
  assert.equal(r.status, 3);
  assert.match(r.stderr, /boom/);
  assert.doesNotMatch(r.stderr, /SAFE MODE/);
  r = go("empty", { EMPTY: "1" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /returned nothing/);

  // A new run for the same file stops the one still working on its older text; another file's run is left alone.
  const { spawn } = await import("node:child_process");
  const slow = spawn("sh", args("old text", "text", "run", ":doc"), { env: env({ SLOW: "5" }) });
  const other = spawn("sh", args("other file", "text", "run", ":other"), { env: env({ SLOW: "1" }) });
  const ended = (p) => new Promise((ok) => p.on("exit", (code) => ok(code)));
  await new Promise((ok) => setTimeout(ok, 500));
  r = go("new text");
  assert.equal(r.stdout, "NEW TEXT");
  assert.equal(await ended(slow), STOPPED_EXIT);
  assert.equal(await ended(other), 0);

  // Only the good translations are cached; no temp or pid files left behind.
  assert.deepEqual(readdirSync(join(temp, "herdr-translate")).length, 5);
  assert.ok(readdirSync(join(temp, "herdr-translate")).every((n) => /^[0-9a-f]{40}\.md$/.test(n)));
  console.log("file-translate: ok");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
