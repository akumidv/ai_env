// Download and upload in Files (docs/right-panel.md "Download and upload in Files"): one primitive for a file on this
// computer and a file on another one, in both directions — `on` is a machine name or null for this computer, and both
// sides of one call can be either. Pure (no herdr imports; `io.exec` is passed in), so
// tests/file-xfer.test.mjs runs real copies against a fake `hc`.
//
// Why the bytes stay out of JS: a mod's `exec` hands stdout back as a *string* (invalid UTF-8 would not survive) and hc
// cuts a command's output at 8 MiB, refusing more than 8 MB piped in (measured 2026-12-05). So every step is a local
// `sh -c XFER` that moves one CHUNK-sized piece of the file through `hc` itself, redirecting bytes to and from files;
// hc's own 8 MB limit is what sets CHUNK. A machine name reaches hc as `--on <m>`; this computer is the same command
// without the flag, which is the "one approach" the owner asked for.

// Raw bytes per hc call, under its 8 MiB ceiling on both stdout and piped stdin.
export const CHUNK = 6 * 1024 * 1024;
// A longer copy is a mistake in this panel, not a job for it (hc moves 1.5-4 MB/s).
export const MAX_XFER_BYTES = 500 * 1000 * 1000;
// The run writes this next to the final name and renames it at the end, so a broken one never leaves
// half a file under the name the person asked for.
export const PART_SUFFIX = ".herdr-part";
// How many names a clash tries before it gives up ("f.png", "f (2).png", …).
export const CLASH_TRIES = 20;

// The run's own ceiling is named in the message, not the module default (a caller may lower it).
export const TOO_BIG = (bytes, max = MAX_XFER_BYTES) => `Too large for Files to copy (${bytesLabel(bytes)}; up to ${bytesLabel(max)})`;

// sh -c XFER <mode> [--on <machine>] <a> <chunk bytes> <index> <b>
// The machine flag comes first and only some modes have one, so a local run simply leaves it out.
//   size  <a>              : <a>'s byte size on that machine (exit 2 when there is no such file)
//   free  <a>              : 1 when <a> is not taken there, else 0
//   part  <a>              : makes <a>'s folders and <a> itself empty (overwrites an older part)
//   pull  <a> <i> <b>      : appends the index-th chunk of <a> (that machine) to <b> (a file here)
//   push  <a> <i> <b>      : appends the index-th chunk of <a> (a file here) to <b> (that machine)
//   mv    <a> <b>          : renames <a> into <b> there
//   rm    <a>              : drops <a> there (a part a broken run left)
// $ON is unquoted on purpose: it is empty or the two words "--on <machine>", and a machine name has no spaces.
export const XFER = `
mode=$1; shift
on=
if [ "$1" = --on ]; then on=$2; shift 2; fi
a=$1; n=$2; i=$3; b=$4
ON=; [ -z "$on" ] || ON="--on $on"
case "$mode" in
size) hc exec $ON -- sh -c '[ -f "$1" ] || exit 2; wc -c < "$1" | tr -d " \\t\\n"' sh "$a" ;;
free) hc exec $ON -- sh -c '[ -e "$1" ] && echo 0 || echo 1' sh "$a" ;;
part) hc file write $ON "$a" < /dev/null ;;
pull) if [ "$i" = 0 ]; then hc exec $ON -- dd if="$a" bs="$n" skip=0 count=1 status=none > "$b"
      else hc exec $ON -- dd if="$a" bs="$n" skip="$i" count=1 status=none >> "$b"; fi ;;
push) if [ "$i" = 0 ]; then dd if="$a" bs="$n" skip=0 count=1 status=none | hc file write $ON "$b"
      else dd if="$a" bs="$n" skip="$i" count=1 status=none | hc exec $ON -i -- sh -c 'cat >> "$1"' sh "$b"; fi ;;
mv)   hc exec $ON -- mv -f "$a" "$b" ;;
rm)   hc exec $ON -- rm -f "$a" ;;
*)    exit 64 ;;
esac`;

export const MISSING_EXIT = 2;
const CALL_TIMEOUT = 20000, CHUNK_TIMEOUT = 120000;

const last = (p) => p.lastIndexOf("/");
export const baseName = (p) => p.slice(last(p) + 1);

// A file to move and the machine it is on: {path, on}, `on` null for this computer.
export const side = (path, on = null) => ({ path, on: on ?? null });

export const chunkCount = (bytes, chunk = CHUNK) => Math.max(1, Math.ceil(bytes / chunk));

// The part file a run writes before renaming it into `path`.
export const partOf = (path) => path + PART_SUFFIX;

// "<name> (<i>)<ext>" for i = 2…, the asked name first; a leading dot is part of the name, not an extension.
export function clashCandidates(path, tries = CLASH_TRIES) {
  const at = last(path), dir = path.slice(0, at + 1), base = path.slice(at + 1);
  const dot = base.startsWith(".") ? -1 : base.lastIndexOf(".");
  const stem = dot < 0 ? base : base.slice(0, dot), ext = dot < 0 ? "" : base.slice(dot);
  return [path, ...Array.from({ length: tries - 1 }, (_x, k) => `${dir}${stem} (${k + 2})${ext}`)];
}

export function bytesLabel(bytes) {
  if (bytes >= 1000 * 1000) return `${(bytes / (1000 * 1000)).toFixed(bytes >= 10 * 1000 * 1000 ? 0 : 1)} MB`;
  if (bytes >= 1000) return `${Math.round(bytes / 1000)} KB`;
  return `${bytes} B`;
}

// The steps that move `size` bytes from `src` into `dstPart` (the destination's part file, same machine as `dst`).
// A download pulls each chunk out of the other machine straight into the local part file; an upload pushes chunks of
// the local file; a local copy pushes them here. Both sides remote is not offered (it would need a staging file).
export function plan(src, dstPart, size, { chunk = CHUNK } = {}) {
  if (src.on && dstPart.on) throw new Error("Between two other machines is not offered");
  const count = chunkCount(size, chunk), steps = [];
  const add = (mode, on, a, i, b) => steps.push({ mode, on, a, b, n: chunk, i, bytes: Math.min(chunk, Math.max(0, size - i * chunk)) });
  if (!dstPart.on) for (let i = 0; i < count; i++) add("pull", src.on, src.path, i, dstPart.path);
  else for (let i = 0; i < count; i++) add("push", dstPart.on, src.path, i, dstPart.path);
  return steps;
}

// The argv of one step, for exec("sh", …) run here.
export function xferArgv(step) {
  return ["-c", XFER, "xfer", step.mode, ...(step.on ? ["--on", step.on] : []), step.a ?? "", String(step.n ?? 0), String(step.i ?? 0), step.b ?? ""];
}

// A chunk step may run minutes on a slow link; the one-call modes are asked to answer at once.
const runStep = (io, step) => io.exec("sh", xferArgv(step), { timeout: step.mode === "pull" || step.mode === "push" ? CHUNK_TIMEOUT : CALL_TIMEOUT });
// One call of a mode that needs no chunk (`b` is the second path of mv).
const run = (io, mode, on, a, b) => runStep(io, { mode, on, a, b: b ?? "" });
const failed = (r, what) => new Error(`${what}: ${(r.stderr || "").trim() || `exit ${r.code}`}`.slice(0, 300));

/**
 * Copies one file: `src` {path, on} → `dst` {path, on} (its directory must be the folder to put it in, its name the
 * name to give it). Takes a free name when that one is taken, writes the part file, renames it at the end.
 * `io` = {exec} from "herdr"; `onStep(bytesDone, total)` reports progress. `chunk` and `max` are the run's own limits
 * (the module's constants by default; a test lowers them rather than writing 500 MB). Resolves {path, bytes} of the
 * file written, rejects with the reason (a part a failed run left is removed).
 */
export async function runXfer(src, dst, io, { onStep, chunk = CHUNK, max = MAX_XFER_BYTES } = {}) {
  const size = await sizeOf(src, io);
  if (size === null) throw new Error(`No such file: ${src.path}`);
  if (size > max) throw new Error(TOO_BIG(size, max));
  const path = await freeName(dst, io);
  const part = partOf(path);
  const clean = async () => { await run(io, "rm", dst.on, part).catch(() => {}); };
  const steps = plan(src, side(part, dst.on), size, { chunk });
  try {
    const started = await run(io, "part", dst.on, part);
    if (started.code !== 0) throw failed(started, "cannot create the file");
    let done = 0;
    for (const step of steps) {
      const r = await runStep(io, step);
      if (r.code !== 0) throw failed(r, step.mode === "pull" ? "cannot read the file" : "cannot write the file");
      done += step.bytes;
      onStep?.(done, size);
    }
    const made = await sizeOf(side(part, dst.on), io);
    if (made !== size) throw new Error(`Copied ${bytesLabel(made ?? 0)} of ${bytesLabel(size)}: the copy was left as ${baseName(part)}`);
    if ((await run(io, "mv", dst.on, part, path)).code !== 0) throw new Error(`Cannot name the file ${baseName(path)}`);
    return { path, bytes: size };
  } catch (e) {
    await clean();
    throw e instanceof Error ? e : new Error(String(e?.message ?? e));
  }
}

/** The file's byte size, or null when it is not there. */
export async function sizeOf(at, io) {
  const r = await run(io, "size", at.on, at.path);
  if (r.code === MISSING_EXIT) return null;
  if (r.code !== 0) throw failed(r, "cannot read this file");
  const bytes = Number.parseInt(r.stdout.trim(), 10);
  if (!Number.isFinite(bytes)) throw new Error(`Cannot read this file's size (${r.stdout.slice(0, 60)})`);
  return bytes;
}

/** The first of `dst`'s candidate names nothing holds on that machine. */
export async function freeName(dst, io) {
  for (const path of clashCandidates(dst.path)) {
    const r = await run(io, "free", dst.on, path);
    if (r.code === 0 && r.stdout.trim() === "1") return path;
  }
  throw new Error(`Every name up to "${baseName(clashCandidates(dst.path)[CLASH_TRIES - 1])}" is taken`);
}

/** Drops the part file a run that died left behind (best effort). */
export const abandon = (io, dst) => run(io, "rm", dst.on, partOf(dst.path)).catch(() => {});
