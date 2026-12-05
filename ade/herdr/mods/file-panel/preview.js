// What the Files preview does with a file, and the tree/preview split. Pure (no herdr / gpui imports; previewImage takes
// them as arguments), so tests/file-preview.test.mjs can load it in node. mods/file-view keeps a byte-identical copy (mods
// cannot import each other; tests/file-view.test.mjs checks the copy).

export const MD = /\.(md|mdx|markdown)$/i;
export const HTML = /\.html?$/i;
// The formats the app's image loader reads; previewed from a copy under the app folder (COPY_IMAGE).
export const IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg|ico)$/i;
// Files that are never read as text: no preview, the header's Open shows them.
export const NO_PREVIEW = /\.(pdf|docx?|xlsx?|pptx?|od[tsp]|epub|zip|gz|tgz|xz|bz2|zst|7z|rar|tar|jar|whl|exe|dll|so|dylib|o|a|class|pyc|wasm|bin|iso|dmg|mp3|wav|ogg|flac|m4a|mp4|mov|mkv|webm|avi|ttf|otf|woff2?|tiff?|psd|heic|avif|sqlite3?|db)$/i;

// "image" | "none" | "text"; Markdown and HTML are text with a rendered view (renders()).
export function previewKind(path) {
  return IMAGE.test(path) ? "image" : NO_PREVIEW.test(path) ? "none" : "text";
}

export const renders = (path) => MD.test(path) || HTML.test(path);

// TextView.html has no CSS and runs no scripts: drop <script> and <style> blocks so their code does not
// show as page text. One forward pass (QuickJS interrupts long regex backtracking).
export function withoutCode(html) {
  const lower = html.toLowerCase();
  let out = "", at = 0;
  for (;;) {
    const script = lower.indexOf("<script", at), style = lower.indexOf("<style", at);
    const start = script < 0 ? style : style < 0 ? script : Math.min(script, style);
    if (start < 0) return out + html.slice(at);
    out += html.slice(at, start);
    const end = lower.indexOf(start === script ? "</script" : "</style", start);
    if (end < 0) return out;
    const close = lower.indexOf(">", end);
    at = close < 0 ? html.length : close + 1;
  }
}

// `image()` loads only from the app folder, so an image is copied to PREVIEW_DIR there first.
export const PREVIEW_DIR = "ai_env/preview", PREVIEW_KEEP = 20;

// Drops all but the newest <keep> files of "$d" (ls -t: a touched copy counts as new).
const PRUNE = `ls -t -- "$d" | tail -n +$((keep + 1)) | while IFS= read -r x; do rm -f -- "$d/$x"; done`;

// sh -c COPY_IMAGE copy <file> <preview folder> <keep> <ext>; prints the copy's name, exit 2 = no such file.
// The name hashes the path and mtime: an edited image gets a new name, because the image loader caches
// by path. A copy already there is touched instead, so "newest" means "last shown"; the newest <keep> stay.
export const COPY_IMAGE = `
f=$1; d=$2; keep=$3; ext=$4
[ -f "$f" ] || exit 2
m=$(stat -c %Y -- "$f" 2>/dev/null || stat -f %m -- "$f") || exit 1
n=$(printf '%s\\n%s' "$f" "$m" | cksum | cut -d' ' -f1).$ext
mkdir -p -- "$d" || exit 1
if [ -f "$d/$n" ]; then touch -- "$d/$n"; else cp -- "$f" "$d/.$n.tmp" && mv -f -- "$d/.$n.tmp" "$d/$n" || exit 1; fi
${PRUNE}
printf '%s' "$n"`;

// ---- an image on another machine (docs/right-panel.md "Editor and image viewer in the central window") -------------
// The machine sends it as base64 through exec (REMOTE_IMAGE); the text is written into the preview folder as
// <name>.<i>.b64 parts and decoded there (STORE_IMAGE) into <name>.<ext>, the same name COPY_IMAGE gives a local file.
// exec returns at most 8 MiB of output, so the file goes in REMOTE_CHUNK pieces: a multiple of 3 bytes, so the pieces'
// base64 joins into one valid text, and 1 MiB of base64 each.
export const MAX_REMOTE_IMAGE = 10 * 1000 * 1000, REMOTE_CHUNK = 3 * 256 * 1024;
export const TOO_LARGE = "Image too large for a remote preview";

// sh -c REMOTE_IMAGE remote name <file> <max bytes>: prints "<name stem> <size>" (the stem as COPY_IMAGE hashes it);
// sh -c REMOTE_IMAGE remote data <file> <chunk bytes> <index>: the index-th chunk in base64 on one line.
// Exit 2: no such file, 3: larger than <max bytes>.
export const REMOTE_IMAGE = `
mode=$1; f=$2
[ -f "$f" ] || exit 2
if [ "$mode" = name ]; then
  s=$(wc -c < "$f" | tr -d ' ') || exit 1
  [ "$s" -le "$3" ] || exit 3
  m=$(stat -c %Y -- "$f" 2>/dev/null || stat -f %m -- "$f") || exit 1
  printf '%s %s' "$(printf '%s\\n%s' "$f" "$m" | cksum | cut -d' ' -f1)" "$s"
  exit 0
fi
if base64 -w0 < /dev/null > /dev/null 2>&1; then enc() { base64 -w0; }; else enc() { base64 | tr -d '\\n'; }; fi
dd if="$f" bs="$3" skip="$4" count=1 2>/dev/null | enc`;

// sh -c STORE_IMAGE store have <preview folder> <keep> <name stem> <ext>: exit 0 (and touches it) when <stem>.<ext> is
// there, else 1; makes the folder and drops parts a broken run left. store decode …: joins <stem>.<i>.b64 in order,
// decodes them into <stem>.<ext>, removes the parts, keeps the newest <keep>; prints the copy's name.
export const STORE_IMAGE = `
mode=$1; d=$2; keep=$3; n=$4; ext=$5
mkdir -p -- "$d" || exit 1
if [ "$mode" = have ]; then
  rm -f -- "$d/$n".*.b64
  [ -f "$d/$n.$ext" ] || exit 1
  touch -- "$d/$n.$ext"; exit 0
fi
i=0; : > "$d/.$n.b64.tmp" || exit 1
while [ -f "$d/$n.$i.b64" ]; do cat -- "$d/$n.$i.b64" >> "$d/.$n.b64.tmp" || exit 1; i=$((i + 1)); done
rm -f -- "$d/$n".*.b64
if base64 -d < /dev/null > /dev/null 2>&1; then dec=-d; else dec=-D; fi
base64 "$dec" < "$d/.$n.b64.tmp" > "$d/.$n.$ext.tmp" && mv -f -- "$d/.$n.$ext.tmp" "$d/$n.$ext"; ok=$?
rm -f -- "$d/.$n.b64.tmp" "$d/.$n.$ext.tmp"
[ "$ok" = 0 ] || exit 1
${PRUNE}
printf '%s' "$n.$ext"`;

// The app-folder path image() shows for `path` (on machine `on`, null here): a local file through COPY_IMAGE, a remote
// one through REMOTE_IMAGE + STORE_IMAGE (sent only when its copy is not here yet). `io` = {exec, writeTextFile, appHome}
// from "herdr". Throws "File not found", TOO_LARGE or the step's error.
export async function previewImage(path, on, io) {
  const ext = path.split(".").pop().toLowerCase(), dir = `${io.appHome()}/${PREVIEW_DIR}`;
  const failed = (r, what) => new Error(r.code === 2 ? "File not found" : r.code === 3 ? TOO_LARGE : (r.stderr || "").trim() || `${what} exited with ${r.code}`);
  if (!on) {
    const r = await io.exec("sh", ["-c", COPY_IMAGE, "copy", path, dir, String(PREVIEW_KEEP), ext], { timeout: 10000 });
    if (r.code !== 0 || !r.stdout) throw failed(r, "copy");
    return `${PREVIEW_DIR}/${r.stdout.trim()}`;
  }
  const named = await io.exec("sh", ["-c", REMOTE_IMAGE, "remote", "name", path, String(MAX_REMOTE_IMAGE)], { on, timeout: 15000 });
  const [stem, size] = named.stdout.trim().split(" ");
  if (named.code !== 0 || !stem) throw failed(named, "the remote check");
  const store = (mode) => io.exec("sh", ["-c", STORE_IMAGE, "store", mode, dir, String(PREVIEW_KEEP), stem, ext], { timeout: 10000 });
  if ((await store("have")).code === 0) return `${PREVIEW_DIR}/${stem}.${ext}`;
  for (let i = 0; i * REMOTE_CHUNK < Number(size) || i === 0; i++) {
    const part = await io.exec("sh", ["-c", REMOTE_IMAGE, "remote", "data", path, String(REMOTE_CHUNK), String(i)], { on, timeout: 60000 });
    if (part.code !== 0) throw failed(part, "base64");
    await io.writeTextFile(`${dir}/${stem}.${i}.b64`, part.stdout, null);
  }
  const r = await store("decode");
  if (r.code !== 0 || !r.stdout) throw failed(r, "decode");
  return `${PREVIEW_DIR}/${r.stdout.trim()}`;
}

// ---- the split between the tree and the preview (moved only by dragging the divider) ----------

export const SPLIT_DEFAULT = 0.45, SPLIT_MIN_PX = 60;

// The tree's height in px for a saved share of `room` (the height both sides share), keeping each side
// at least SPLIT_MIN_PX; a room too small for both gives each half.
export function treeHeight(share, room) {
  const s = Number.isFinite(share) ? share : SPLIT_DEFAULT;
  if (room < 2 * SPLIT_MIN_PX) return Math.max(0, Math.floor(room / 2));
  return Math.min(room - SPLIT_MIN_PX, Math.max(SPLIT_MIN_PX, Math.round(s * room)));
}

// The share to save after a drag that left the tree `px` high.
export function treeShare(px, room) {
  return room > 0 ? treeHeight(px / room, room) / room : SPLIT_DEFAULT;
}

// Either side can be collapsed to the divider: `collapsed` is null, "tree" or "preview" (prefs.collapsed).
export const COLLAPSIBLE = ["tree", "preview"];
export const collapsedSide = (value) => (COLLAPSIBLE.includes(value) ? value : null);

// The tree's height for the saved state: 0 with the tree collapsed, all of `room` with the preview collapsed.
export function treeHeightFor(collapsed, share, room) {
  const side = collapsedSide(collapsed);
  return side === "tree" ? 0 : side === "preview" ? Math.max(0, room) : treeHeight(share, room);
}

// A divider chevron pressed for `side` ("tree" = ▲, "preview" = ▼): collapses that side, or restores both
// when the other side is the collapsed one (collapsing a side that already is changes nothing).
export function collapse(collapsed, side) {
  const now = collapsedSide(collapsed);
  return now && now !== side ? null : side;
}
