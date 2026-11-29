// What the Files preview does with a file, and the tree/preview split. Pure (no herdr / gpui imports),
// so tests/file-preview.test.mjs can load it in node.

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
ls -t -- "$d" | tail -n +$((keep + 1)) | while IFS= read -r x; do rm -f -- "$d/$x"; done
printf '%s' "$n"`;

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
