// Copy of workingFolder — keep identical. The working folder W of a space (docs/left-panel.md "Working folder of a space").
// Verbatim copies (mod folders cannot import each other): mods/status-bar, mods/git-panel, mods/file-panel,
// mods/session-panel, mods/panel-shell, mods/add-menu — each as working-folder.js. Change all of them; tests/working-folder.test.mjs
// checks they are identical. No Herdr imports: it runs under node, and Herdr's reads are passed in.

// A space's own folder when someone chose it: `space.folder` is set only by `space.new {folder}` (empty means that
// machine's home). Home here is this computer's home (`home()`); a remote space's home is not known without asking it,
// so a remote folder equal to that machine's home still counts as chosen.
const trimmed = (path) => (path && path !== "/" ? path.replace(/\/+$/, "") : path);

// True when W is the live folder of the space's first terminal (its `folder` is empty, "~" or the home folder): the case
// whose folder callers reduce to its git toplevel (workingRoot). False when W is the `folder` the space was made with.
export function fromTerminal(space, home) {
  const folder = trimmed(space?.folder ?? "");
  return !folder || folder === "~" || folder === trimmed(home);
}

// W of `space` as { cwd, on }: `space.folder` unless empty or home; else the live folder of the terminal Herdr shows
// first (the first terminal pane of `space.tabs[0]`, else of any of its tabs, in `panes` order — the terminal Herdr
// names the space after), else the folder itself (null: home). `on` = the space's machine (null: this computer).
// `panes` = panes(), read once by the caller. Pure: the git toplevel of a terminal's folder is workingRoot's part.
export function workingFolder(space, panes, home) {
  if (!space) return { cwd: null, on: null };
  const on = space.machine ?? null;
  if (!fromTerminal(space, home)) return { cwd: space.folder, on };
  const tabs = (space.tabs ?? []).map((tab) => tab.id);
  const live = (panes ?? []).filter((pane) => pane.terminal && pane.cwd && tabs.includes(pane.tab));
  const first = live.find((pane) => pane.tab === tabs[0]) ?? live[0];
  return { cwd: first?.cwd || (space.folder && space.folder !== "~" ? space.folder : null), on };
}

// W with a terminal's folder taken at its git toplevel (when it is in a repo), as { cwd, on }. `exec` = Herdr's exec,
// passed in. A folder the space was made with stays as chosen; no repo or an unreachable machine leaves the folder.
export async function workingRoot(space, panes, home, exec) {
  const loc = workingFolder(space, panes, home);
  if (!loc.cwd || !fromTerminal(space, home)) return loc;
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: loc.cwd, on: loc.on }).catch(() => null);
  const root = top?.code === 0 ? top.stdout.trim() : "";
  return root ? { cwd: root, on: loc.on } : loc;
}
