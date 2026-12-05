// Run: node ade/herdr/tests/file-preview.test.mjs   (pure logic of mods/file-panel/preview.js, its image copy scripts in
// sh, and previewImage for a local and a remote file with a stand-in for herdr's exec / writeTextFile)
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const source = join(dirname(fileURLToPath(import.meta.url)), "../mods/file-panel/preview.js");
// The mod file is a plain `.js` module without a package.json next to it: load a `.mjs` copy.
const dir = mkdtempSync(join(tmpdir(), "file-preview-"));
copyFileSync(source, join(dir, "preview.mjs"));
const { previewKind, renders, withoutCode, COPY_IMAGE, REMOTE_IMAGE, STORE_IMAGE, REMOTE_CHUNK, MAX_REMOTE_IMAGE, TOO_LARGE, PREVIEW_DIR, previewImage, SPLIT_DEFAULT, SPLIT_MIN_PX, treeHeight, treeShare, treeHeightFor, collapse, collapsedSide } = await import(join(dir, "preview.mjs"));

try {
  // previewKind / renders: images, binaries with no preview, text (Markdown and HTML render).
  for (const p of ["/a/x.png", "/a/X.JPG", "/a/x.jpeg", "/a/x.gif", "/a/x.webp", "/a/x.bmp", "/a/x.svg", "/a/x.ico"]) assert.equal(previewKind(p), "image", p);
  for (const p of ["/a/x.pdf", "/a/x.docx", "/a/x.zip", "/a/x.mp4", "/a/x.woff2"]) assert.equal(previewKind(p), "none", p);
  for (const p of ["/a/x.md", "/a/x.html", "/a/x.htm", "/a/x.js", "/a/Makefile", "/a/png"]) assert.equal(previewKind(p), "text", p);
  assert.ok(renders("/a/x.md") && renders("/a/x.HTML") && renders("/a/x.htm"));
  assert.ok(!renders("/a/x.js") && !renders("/a/x.html.bak"));

  // withoutCode: script and style blocks go, the rest stays; an unclosed block drops the rest.
  assert.equal(withoutCode("<p>a</p><script src=x>var a = '<p>';</script><p>b</p>"), "<p>a</p><p>b</p>");
  assert.equal(withoutCode("<STYLE>p{}</STYLE ><p>c</p><Script>x()</SCRIPT>d"), "<p>c</p>d");
  assert.equal(withoutCode("<p>no code</p>"), "<p>no code</p>");
  assert.equal(withoutCode("<p>a</p><script>never closed"), "<p>a</p>");
  assert.equal(withoutCode("<p>a</p><style>x</style"), "<p>a</p>");
  assert.equal(withoutCode("x".repeat(200000) + "<script>y</script>z").length, 200001, "linear on a long page");

  // treeHeight / treeShare: each side keeps SPLIT_MIN_PX; a bad saved value falls back to the default.
  assert.equal(treeHeight(0.5, 400), 200);
  assert.equal(treeHeight(0, 400), SPLIT_MIN_PX);
  assert.equal(treeHeight(1, 400), 400 - SPLIT_MIN_PX);
  assert.equal(treeHeight(undefined, 400), Math.round(SPLIT_DEFAULT * 400));
  assert.equal(treeHeight(NaN, 400), Math.round(SPLIT_DEFAULT * 400));
  assert.equal(treeHeight(0.5, 100), 50, "too small for both minimums: halves");
  assert.equal(treeHeight(0.5, -10), 0);
  assert.equal(treeShare(100, 400), 0.25);
  assert.equal(treeShare(10, 400), SPLIT_MIN_PX / 400, "a drag past the minimum saves the minimum");
  assert.equal(treeShare(100, 0), SPLIT_DEFAULT);

  // collapse / treeHeightFor: either side collapses to the divider; the other chevron restores; bad saved values mean none.
  assert.equal(collapse(null, "tree"), "tree");
  assert.equal(collapse(null, "preview"), "preview");
  assert.equal(collapse("tree", "preview"), null, "▼ with the tree collapsed restores both");
  assert.equal(collapse("preview", "tree"), null, "▲ with the preview collapsed restores both");
  assert.equal(collapse("tree", "tree"), "tree", "collapsing a collapsed side changes nothing");
  assert.equal(collapse("bogus", "tree"), "tree");
  assert.equal(collapsedSide("tree"), "tree");
  assert.equal(collapsedSide(true), null);
  assert.equal(collapsedSide(undefined), null);
  assert.equal(treeHeightFor("tree", 0.5, 400), 0);
  assert.equal(treeHeightFor("preview", 0.5, 400), 400);
  assert.equal(treeHeightFor("preview", 0.5, -5), 0);
  assert.equal(treeHeightFor(null, 0.5, 400), 200);
  assert.equal(treeHeightFor("x", 0.5, 400), 200);

  // COPY_IMAGE: copies once per path + mtime, touches a reused copy, keeps the newest <keep>, exit 2 when missing.
  const files = join(dir, "files"), previews = join(dir, "app/ai_env/preview");
  execFileSync("mkdir", ["-p", files]);
  const copy = (f, keep = 3) => spawnSync("sh", ["-c", COPY_IMAGE, "copy", f, previews, String(keep), "png"], { encoding: "utf8" });
  const img = join(files, "a b.png");
  writeFileSync(img, "one");
  const first = copy(img);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /^\d+\.png$/);
  assert.ok(existsSync(join(previews, first.stdout)));
  assert.equal(copy(img).stdout, first.stdout, "same path and mtime: the same copy");
  writeFileSync(img, "two");
  utimesSync(img, new Date(), new Date(Date.now() + 5000));
  const second = copy(img);
  assert.notEqual(second.stdout, first.stdout, "a new mtime: a new copy");
  for (let i = 0; i < 4; i++) {
    const other = join(files, `o${i}.png`);
    writeFileSync(other, String(i));
    assert.equal(copy(other).status, 0);
  }
  const kept = readdirSync(previews);
  assert.equal(kept.length, 3, `only the newest copies stay: ${kept}`);
  assert.ok(!kept.some((n) => n.startsWith(".")), "no temporary file left");
  assert.equal(copy(join(files, "missing.png")).status, 2);

  // REMOTE_IMAGE: the name stem as COPY_IMAGE hashes it, the size, exit 3 over the cap; chunks in base64 that join.
  const remote = (...args) => spawnSync("sh", ["-c", REMOTE_IMAGE, "remote", ...args], { encoding: "utf8", maxBuffer: 64 << 20 });
  const big = join(files, "big.png"), bytes = randomBytes(2 * REMOTE_CHUNK + 7);
  writeFileSync(big, bytes);
  const named = remote("name", big, String(MAX_REMOTE_IMAGE));
  assert.equal(named.status, 0, named.stderr);
  const [stem, size] = named.stdout.split(" ");
  assert.equal(`${stem}.png`, copy(big, 50).stdout, "the remote name is the local copy's name");
  assert.equal(Number(size), bytes.length);
  assert.equal(remote("name", big, String(bytes.length - 1)).status, 3, "over the cap");
  assert.equal(remote("name", join(files, "missing.png"), "10").status, 2);
  const parts = [0, 1, 2].map((i) => remote("data", big, String(REMOTE_CHUNK), String(i)).stdout);
  assert.ok(parts.every((b64) => !b64.includes("\n")), "one line each");
  assert.ok(Buffer.from(parts.join(""), "base64").equals(bytes), "the chunks' base64 joins into the file");

  // previewImage with exec / writeTextFile stand-ins (`on` is ignored: the "remote" file is local here).
  const app = join(dir, "app2"), calls = [];
  const io = {
    appHome: () => app,
    exec: async (cmd, args, opts = {}) => {
      calls.push({ mode: args[3], on: opts.on ?? null });
      const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 << 20 });
      return { code: r.status, stdout: r.stdout, stderr: r.stderr };
    },
    writeTextFile: async (path, text, expected) => {
      assert.equal(expected, null);
      assert.ok(!existsSync(path), `writeTextFile(…, null) refuses an existing ${path}`);
      writeFileSync(path, text);
      return null;
    },
  };
  const local = await previewImage(big, null, io);
  assert.match(local, new RegExp(`^${PREVIEW_DIR}/\\d+\\.png$`));
  assert.ok(readFileSync(join(app, local)).equals(bytes));
  rmSync(join(app, local));
  writeFileSync(join(app, PREVIEW_DIR, `${stem}.0.b64`), "left by a broken run");
  calls.length = 0;
  const shown = await previewImage(big, "box", io);
  assert.equal(shown, local, "a remote image gets the same name");
  assert.ok(readFileSync(join(app, shown)).equals(bytes), "decoded from the chunks");
  assert.deepEqual(readdirSync(join(app, PREVIEW_DIR)).filter((n) => n.endsWith(".b64") || n.startsWith(".")), [], "no part or temporary file left");
  assert.equal(calls.filter((c) => c.mode === "data").length, 3);
  assert.ok(calls.filter((c) => c.mode === "name" || c.mode === "data").every((c) => c.on === "box"), "the remote steps run on the machine");
  assert.ok(calls.filter((c) => c.mode === "have" || c.mode === "decode").every((c) => c.on === null), "the store steps run here");
  calls.length = 0;
  assert.equal(await previewImage(big, "box", io), shown);
  assert.equal(calls.filter((c) => c.mode === "data").length, 0, "a copy already here is not sent again");
  const empty = join(files, "empty.png");
  writeFileSync(empty, "");
  assert.equal(readFileSync(join(app, await previewImage(empty, "box", io))).length, 0, "an empty file");
  await assert.rejects(previewImage(join(files, "missing.png"), "box", io), /File not found/);
  await assert.rejects(previewImage(join(files, "missing.png"), null, io), /File not found/);
  // Over the cap: the name step says so (the real cap is MAX_REMOTE_IMAGE).
  const capped = { ...io, exec: (cmd, args, opts) => io.exec(cmd, args[3] === "name" ? [...args.slice(0, 5), "1"] : args, opts) };
  await assert.rejects(previewImage(big, "box", capped), (e) => e.message === TOO_LARGE);
  assert.equal(TOO_LARGE, "Image too large for a remote preview");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log("file-preview: ok");
