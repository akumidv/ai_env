// Run: node ade/herdr/tests/file-xfer.test.mjs   (mods/file-panel/xfer.js: one file moved between this computer and
// another one, both directions, against a fake `hc` — a machine whose disk is a folder here. No real machine is touched.)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const source = join(dirname(fileURLToPath(import.meta.url)), "../mods/file-panel/xfer.js");
// The mod file is a plain `.js` module without a package.json next to it: load a `.mjs` copy.
const dir = mkdtempSync(join(tmpdir(), "file-xfer-"));
copyFileSync(source, join(dir, "xfer.mjs"));
const { CHUNK, MAX_XFER_BYTES, PART_SUFFIX, CLASH_TRIES, TOO_BIG, XFER, MISSING_EXIT, baseName, side, chunkCount,
  partOf, clashCandidates, bytesLabel, plan, xferArgv, runXfer, sizeOf } = await import(join(dir, "xfer.mjs"));

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

// The fake `hc` knows the two commands xfer.sh uses. `--on <m>` means "the machine whose disk is <FAKE_HOME>/<m>", so
// every absolute path in the program's argv (and in dd's if=) is moved under that folder; without it, here. Bytes move
// through real pipes, so the chunk sequence, the first-chunk write and the appends are exercised as they run.
// FAKE_FAIL_CALL=N refuses the N-th call (exit 7); FAKE_COUNT names the file that counts them.
const FAKE = `#!/bin/sh
[ -n "$FAKE_LOG" ] && printf '%s\\n' "$*" >> "$FAKE_LOG"
if [ -n "$FAKE_FAIL_CALL" ]; then
  n=$(cat "$FAKE_COUNT" 2>/dev/null || echo 0); n=$((n + 1)); printf '%s' "$n" > "$FAKE_COUNT"
  [ "$n" = "$FAKE_FAIL_CALL" ] && { echo "fake hc: call $n refused" >&2; exit 7; }
fi
cmd=$1; shift
where() { case "$1" in /*) if [ -n "$on" ]; then printf '%s/%s%s' "$FAKE_HOME" "$on" "$1"; return; fi ;; esac; printf '%s' "$1"; }
if [ "$cmd" = file ]; then
  sub=$1; shift; on=
  while [ "$1" = --on ]; do on=$2; shift 2; done
  [ "$sub" = write ] || { echo "fake hc: only file write" >&2; exit 64; }
  t=$(where "$1")
  mkdir -p -- "$(dirname -- "$t")" || exit 1
  cat > "$t"
  exit 0
fi
[ "$cmd" = exec ] || { echo "fake hc: only exec and file write" >&2; exit 64; }
on=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --on) on=$2; shift 2 ;;
    -i) shift ;;
    --) shift; break ;;
    *) break ;;
  esac
done
for a in "$@"; do
  case "$a" in
    /*) set -- "$@" "$(where "$a")" ;;
    if=/*) set -- "$@" "if=$(where "\${a#if=}")" ;;
    *) set -- "$@" "$a" ;;
  esac
  shift
done
exec "$@"`;

const bin = join(dir, "bin");
mkdirSync(bin, { recursive: true });
const home = join(dir, "home"), alpha = join(dir, "alpha"), beta = join(dir, "beta");
for (const d of [home, alpha, beta]) mkdirSync(d, { recursive: true });
writeFileSync(join(bin, "hc"), FAKE);
chmodSync(join(bin, "hc"), 0o755);

// The mod's exec, with the fake on PATH.
const io = (extra = {}) => ({
  exec: async (command, args) => {
    const r = spawnSync(command, args, { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_HOME: dir, ...extra } });
    if (r.error) throw r.error;
    return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  },
});

const CHUNK_SMALL = 1000;
const failsAt = (n, tag) => ({ FAKE_FAIL_CALL: String(n), FAKE_COUNT: join(dir, `count-${tag}`) });

try {
  // ---- pure helpers ----------------------------------------------------------------------------------------------
  assert.equal(chunkCount(0), 1);
  assert.equal(chunkCount(CHUNK), 1);
  assert.equal(chunkCount(CHUNK + 1), 2);
  assert.equal(chunkCount(2400, CHUNK_SMALL), 3);
  assert.equal(chunkCount(2000, CHUNK_SMALL), 2); // an exact multiple takes no empty last chunk
  assert.equal(partOf("/a/f.png"), `/a/f.png${PART_SUFFIX}`);
  assert.equal(baseName("/a/b/f.png"), "f.png");
  assert.deepEqual(clashCandidates("/a/f.png", 3), ["/a/f.png", "/a/f (2).png", "/a/f (3).png"]);
  assert.deepEqual(clashCandidates("/a/.gitignore", 2), ["/a/.gitignore", "/a/.gitignore (2)"]); // a leading dot is no extension
  assert.deepEqual(clashCandidates("/a/Makefile", 2), ["/a/Makefile", "/a/Makefile (2)"]);
  assert.deepEqual(clashCandidates("/a/weird.name.tar.gz", 2), ["/a/weird.name.tar.gz", "/a/weird.name.tar (2).gz"]);
  assert.deepEqual(clashCandidates("/a/f.png", 1), ["/a/f.png"]);
  assert.equal(clashCandidates("/a/f.png").length, CLASH_TRIES);
  assert.equal(bytesLabel(999), "999 B");
  assert.equal(bytesLabel(1500), "2 KB");
  assert.equal(bytesLabel(1234567), "1.2 MB");
  assert.equal(bytesLabel(20000000), "20 MB");
  assert.match(TOO_BIG(600000000), /500 MB/);
  assert.equal(MAX_XFER_BYTES, 500 * 1000 * 1000);
  assert.equal(MISSING_EXIT, 2);

  // plan: one side is always this computer; the chunks add up to the file; both sides remote is refused.
  const onAlpha = side("/a/x.bin", "alpha"), here = side("/home/x.bin", null), onBeta = side("/b/x.bin", "beta");
  assert.deepEqual(plan(onAlpha, here, 2400, { chunk: CHUNK_SMALL }).map((s) => [s.mode, s.on, s.a, s.i, s.b, s.bytes]),
    [["pull", "alpha", "/a/x.bin", 0, "/home/x.bin", 1000], ["pull", "alpha", "/a/x.bin", 1, "/home/x.bin", 1000],
      ["pull", "alpha", "/a/x.bin", 2, "/home/x.bin", 400]]);
  assert.deepEqual(plan(here, onBeta, 500, { chunk: CHUNK_SMALL }).map((s) => [s.mode, s.on, s.a, s.i, s.b, s.bytes]),
    [["push", "beta", "/home/x.bin", 0, "/b/x.bin", 500]]);
  assert.equal(plan(here, onBeta, 2400, { chunk: CHUNK_SMALL }).reduce((n, s) => n + s.bytes, 0), 2400);
  assert.throws(() => plan(onAlpha, onBeta, 10), /two other machines/);
  assert.deepEqual(xferArgv({ mode: "size", on: "alpha", a: "/x", b: "" }), ["-c", XFER, "xfer", "size", "--on", "alpha", "/x", "0", "0", ""]);
  assert.deepEqual(xferArgv({ mode: "free", on: null, a: "/x", b: "" }), ["-c", XFER, "xfer", "free", "/x", "0", "0", ""]);

  // A file that is deliberately not text: nulls and bytes that are not UTF-8, a name with a space.
  const blob = Buffer.concat([Buffer.from([0, 1, 2, 255, 254, 0, 63]), randomBytes(2393)]);
  assert.equal(blob.length, 2400);
  const local = join(home, "my file.bin");
  writeFileSync(local, blob);
  writeFileSync(join(home, "tiny.txt"), "hi");
  assert.equal(await sizeOf(side(join(home, "tiny.txt")), io()), 2);
  assert.equal(await sizeOf(side(join(home, "nope.txt")), io()), null);
  await assert.rejects(runXfer(side(join(home, "nope.txt")), side("/data/nope.txt", "alpha"), io()), /No such file/);

  // ---- upload: this computer -> a machine ------------------------------------------------------------------------
  const up = await runXfer(side(local), side("/data/my file.bin", "alpha"), io(), { chunk: CHUNK_SMALL });
  assert.deepEqual([up.path, up.bytes], ["/data/my file.bin", 2400]);
  assert.equal(sha(readFileSync(join(alpha, "data/my file.bin"))), sha(blob));
  assert.ok(!existsSync(join(alpha, `data/my file.bin${PART_SUFFIX}`)), "the part file is gone");

  // The name is taken: the copy lands beside it as " (2)"; the first file is untouched.
  const again = await runXfer(side(local), side("/data/my file.bin", "alpha"), io(), { chunk: CHUNK_SMALL });
  assert.equal(again.path, "/data/my file (2).bin");
  assert.equal(sha(readFileSync(join(alpha, "data/my file (2).bin"))), sha(blob));
  assert.equal(sha(readFileSync(join(alpha, "data/my file.bin"))), sha(blob));

  // ---- download: a machine -> this computer ----------------------------------------------------------------------
  const down = await runXfer(side("/data/my file.bin", "alpha"), side(join(home, "copy.bin")), io(), { chunk: CHUNK_SMALL });
  assert.equal(down.path, join(home, "copy.bin"));
  assert.equal(sha(readFileSync(down.path)), sha(blob));
  assert.ok(!existsSync(`${down.path}${PART_SUFFIX}`), "no part left here");

  // ---- a copy on this computer: the same primitive, no --on in any of its calls -----------------------------------
  await runXfer(side(local), side(join(home, "sub/again.bin")), io({ FAKE_LOG: join(dir, "local.log") }), { chunk: CHUNK_SMALL });
  assert.equal(sha(readFileSync(join(home, "sub/again.bin"))), sha(blob));
  assert.ok(!readFileSync(join(dir, "local.log"), "utf8").includes("--on"), "a local copy asks no machine");

  // ---- refused sizes and broken runs ------------------------------------------------------------------------------
  await assert.rejects(runXfer(side(local), side("/data/x.bin", "beta"), io(), { chunk: CHUNK_SMALL, max: 1000 }),
    /Too large for Files to copy \(2 KB; up to 1 KB\)/);
  assert.ok(!existsSync(join(beta, "data")), "refused before anything was made");

  await assert.rejects(runXfer(side(local), side("/data/up.bin", "beta"), io(failsAt(5, "up")), { chunk: CHUNK_SMALL }), /refused/);
  assert.ok(!existsSync(join(beta, "data/up.bin")), "nothing named");
  assert.ok(!existsSync(join(beta, `data/up.bin${PART_SUFFIX}`)), "the part a broken upload left is removed");

  await assert.rejects(runXfer(side("/data/my file.bin", "alpha"), side(join(dir, "gone", "x.bin")), io(failsAt(5, "down")), { chunk: CHUNK_SMALL }), /refused/);
  assert.ok(!existsSync(join(dir, "gone/x.bin" + PART_SUFFIX)), "the part a broken download left is removed");
  assert.ok(!existsSync(join(dir, "gone/x.bin")), "nothing named here either");

  // A machine that answers nothing at all fails on its first call, before anything is written.
  await assert.rejects(runXfer(side(local), side("/data/never.bin", "beta"), io(failsAt(1, "dead")), { chunk: CHUNK_SMALL }), /refused/);
  assert.ok(!existsSync(join(beta, "data/never.bin" + PART_SUFFIX)));
} catch (e) {
  console.error(`file-xfer: FAIL ${e?.stack ?? e}`);
  rmSync(dir, { recursive: true, force: true });
  process.exit(1);
}
rmSync(dir, { recursive: true, force: true });
console.log("file-xfer: ok");
