// Files opens a file in the central window (docs/right-panel.md "Editor and image viewer in the central window"): a
// `file-view` mod pane in the active tab. Pure (no herdr / gpui imports), so tests/file-center.test.mjs can load it.

export const VIEW_MOD = "file-view";

// What a file-view pane shows: its file and machine (null = this one).
export const viewKey = (path, on) => JSON.stringify([path, on ?? null]);

// The props of a new file-view pane; the optional ones only when set (Herdr stores props as given).
export function viewProps(path, on, { line, edit } = {}) {
  const out = { path, on: on ?? null };
  if (line) out.line = line;
  if (edit) out.edit = true;
  return out;
}

// Where the file goes in tab `tab`, from `panes` (herdr panes()) and `views` (Map pane id → viewKey of the file-view
// panes Files opened): {focus: pane} when a file-view pane there shows `key` already; {split: pane, direction: "down"}
// below the tab's last file-view pane (the terminal keeps its width); else {split, direction: "right"} beside the
// tab's focused terminal pane, its first one, or any pane; null for a tab with no panes.
export function centerTarget(panes, tab, key, views) {
  const here = panes.filter((p) => p.tab === tab), viewsHere = here.filter((p) => p.mod === VIEW_MOD);
  const same = viewsHere.find((p) => views.get(p.pane) === key);
  if (same) return { focus: same.pane };
  if (viewsHere.length) return { split: viewsHere[viewsHere.length - 1].pane, direction: "down" };
  const lead = here.find((p) => p.terminal && p.focused) ?? here.find((p) => p.terminal) ?? here[0];
  return lead ? { split: lead.pane, direction: "right" } : null;
}

// The file-view pane a split added to tab `tab`: one not in `before` (a Set of pane ids), or null.
export function addedView(before, panes, tab) {
  return panes.find((p) => p.tab === tab && p.mod === VIEW_MOD && !before.has(p.pane))?.pane ?? null;
}

// The path a name typed after + makes under `root` (the tree's folder): relative, without "..", "a/b.txt" puts it in
// folder a. Throws with the reason for a name it refuses.
export function newFilePath(root, name) {
  const rel = name.trim();
  if (!root) throw new Error("No folder to create the file in");
  if (!rel) throw new Error("Type a file name");
  if (rel.startsWith("/") || rel.startsWith("~")) throw new Error("Type a name relative to the tree's folder");
  if (rel.endsWith("/")) throw new Error("The name ends with a folder, not a file");
  const parts = rel.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.includes("..")) throw new Error("\"..\" is not allowed: the file stays under the tree's folder");
  return `${root === "/" ? "" : root.replace(/\/$/, "")}/${parts.join("/")}`;
}

// sh -c NEW_FILE new <path>: makes its folders and an empty file; exit 3 when the name exists already.
export const NEW_FILE = `
f=$1
[ -e "$f" ] || [ -L "$f" ] && exit 3
mkdir -p -- "$(dirname -- "$f")" || exit 1
set -C
: > "$f"`;
export const EXISTS_EXIT = 3;
