// Pure logic of the session list (docs/sessions.md "UI"): filters, grouping by folder, ages, the look of an agent.
// No Herdr imports, so tests/session-panel.test.mjs loads it under node.

// The app keys sessions.py knows (its AGENTS table), in the order the filter chips show them.
export const APPS = ["claude-code", "codex", "qwen", "pi", "opencode", "mcode"];

// App key -> the program table's key (programs.json / knownAgents(), Herdr's icons/<key>.svg).
export const PROGRAM_OF_APP = { "claude-code": "claude", codex: "codex", qwen: "qwen", pi: "pi", opencode: "opencode", mcode: "mcode" };

// Names for people when the program table has none.
export const APP_NAMES = { "claude-code": "Claude Code", codex: "Codex", qwen: "Qwen Code", pi: "Pi", opencode: "opencode", mcode: "MiniMax Code" };

// Where the harness deletes a session itself (sessions.py uses its native command); elsewhere the files go to our trash.
export const NATIVE_DELETE = new Set(["codex", "opencode"]);

// The icon of an agent: its program-table entry (knownAgents() or a pane's program), else Herdr's shipped icon, else the bot.
const SHIPPED_ICONS = { claude: "icons/claude.svg", codex: "icons/codex.svg", opencode: "icons/opencode.svg", pi: "icons/pi.svg" };
export function agentLook(app, programs) {
  const key = PROGRAM_OF_APP[app] ?? app;
  const entry = (programs ?? []).find((p) => p?.key === key && p.icon);
  if (entry) return { key, name: entry.name ?? APP_NAMES[app] ?? app, icon: entry.icon, tint: Boolean(entry.tint) };
  if (SHIPPED_ICONS[key]) return { key, name: APP_NAMES[app] ?? app, icon: SHIPPED_ICONS[key], tint: false };
  return { key, name: APP_NAMES[app] ?? app, icon: "icons/agent.svg", tint: true };
}

// A folder as an absolute path to compare: a leading `~` is the home folder, trailing slashes go. Null stays null.
export function normalizeDir(dir, homeDir) {
  if (!dir) return null;
  const home = (homeDir ?? "").replace(/\/+$/, "");
  const abs = dir === "~" ? home : dir.startsWith("~/") ? home + dir.slice(1) : dir;
  return abs.replace(/\/+$/, "") || "/";
}

// The Claude config variant of a session's config dir: `~/.claude-personal` -> "claude-personal" (the programs.json key and
// the terminal label's value, see variant.js); the default `~/.claude`, none or another app -> null.
export function variantOfConfigDir(configDir, homeDir) {
  const path = normalizeDir(configDir, homeDir);
  if (!path) return null;
  const name = path.split("/").pop() ?? "";
  if (!name.startsWith(".claude-")) return null;
  return name.slice(1);
}

// The id a row shows: its first 8 characters (the whole id is copied).
export const shortId = (id) => String(id ?? "").slice(0, 8);

// A session's age, short: now, 5m, 3h, 2d, 5w, 4mo, 2y. `updated` and `nowSec` are epoch seconds.
export function ageText(updated, nowSec) {
  if (!Number.isFinite(updated)) return "";
  const s = Math.max(0, nowSec - updated);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 14 * 86400) return `${Math.floor(s / 86400)}d`;
  if (s < 61 * 86400) return `${Math.floor(s / (7 * 86400))}w`;
  if (s < 365 * 86400) return `${Math.floor(s / (30 * 86400))}mo`;
  return `${Math.floor(s / (365 * 86400))}y`;
}

// True when `cwd` is the project folder or inside it.
export function inProject(cwd, project) {
  if (!project || !cwd) return false;
  const root = project.replace(/\/+$/, "") || "/";
  return cwd === root || cwd.startsWith(root === "/" ? "/" : root + "/");
}

// The sessions a view shows, newest first. `opts` = {app: a key or null (all), archived: bool, project: a folder or null
// (all folders), homeDir: to compare `~/…` and absolute dirs}.
export function visibleSessions(sessions, opts) {
  const project = normalizeDir(opts?.project, opts?.homeDir);
  return (sessions ?? []).filter((s) => Boolean(s.archived) === Boolean(opts?.archived)
    && (!opts?.app || s.app === opts.app)
    && (!project || inProject(normalizeDir(s.cwd, opts?.homeDir), project)))
    .sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
}

// A stable key of a session row (ids are unique per app; Claude's per config dir).
export const sessionKey = (s) => `${s.app}:${s.config_dir ?? ""}:${s.id}`;

// Why an action is not offered (the tooltip of a dimmed button), or null when it is. `action` = "rename" | "delete".
export function blockedReason(session, action, agentName) {
  if (action === "delete" && session.open) return "Open in a terminal: close it first";
  if (session.can?.[action]) return null;
  if (action === "rename") return session.open ? `${agentName} cannot be renamed while it runs` : `${agentName} keeps no name we can change safely`;
  return `${agentName} sessions cannot be deleted from here`;
}

// The confirmation text of a delete: the session, its agent and folder, and where its files go.
export function deleteDetail(session, agentName, folder) {
  const where = NATIVE_DELETE.has(session.app)
    ? `${agentName} deletes it with its own command; this cannot be undone.`
    : "Its files move to ai_env/sessions/trash and can be restored from there by hand.";
  return `"${session.title}" (${agentName}) in ${folder || "an unknown folder"}. ${where}`;
}

// The arguments of `sessions.py rename` for a session: an open one is renamed live in its terminal.
export function renameArgs(session, name) {
  const target = session.open ? ["--terminal", session.open] : ["--id", session.id, ...(session.config_dir ? ["--config-dir", session.config_dir] : [])];
  return ["rename", "--app", session.app, ...target, "--name", name];
}

// ---- task done mark (docs/sessions.md "Task done mark"): `✓ ` before the session's name. The mark helpers and the
// canMarkDone / markDoneBlocked rule are a copy of mods/tab-bar/session-names.js (mod folders cannot import each other): keep
// them in step.

export const DONE_MARK = "✓ ";

// True when a name carries the done mark.
export function hasDoneMark(name) {
  return typeof name === "string" && name.startsWith(DONE_MARK.trim());
}

// The name without the done mark ("" when the mark was all of it).
export function withoutDoneMark(name) {
  return (name ?? "").trim().replace(/^✓\s*/u, "");
}

// The name with the mark flipped.
export function toggledDoneMark(name) {
  const base = (name ?? "").trim();
  return hasDoneMark(base) ? withoutDoneMark(base) : DONE_MARK + base;
}

// The name the row's done action gives a session: its name (else the title it shows) with the mark flipped; "" when nothing
// would be left (the action is then not offered).
export function doneName(session) {
  return toggledDoneMark(session.name ?? session.title);
}

// The statuses of a finished agent: the mark is set only then (not while it works or asks).
export const MARKABLE_STATUSES = new Set(["done", "idle", "sleeping"]);

// Whether the done mark may be set on an agent whose status is `status`; no status (not known) allows it.
export function canMarkDone(status) {
  return status == null || MARKABLE_STATUSES.has(status);
}

// Why the done mark cannot be set now, or null when it can. `statuses` = every status known for the agent (Herdr's and
// agent.state's; null entries are unknown): all of them must allow it.
export function markDoneBlocked(statuses) {
  const busy = (statuses ?? []).find((status) => !canMarkDone(status));
  if (!busy) return null;
  return `${busy === "blocked" ? "The agent is asking a question" : "The agent is working"}: it can be marked done once it has finished`;
}

// Why the row's done action cannot set the mark now, or null: only an open session whose agent works or asks (`statuses`, see
// markDoneBlocked) is held back. Removing the mark, and marking a session that is not open, are always allowed.
export function sessionDoneBlocked(session, statuses) {
  if (!session.open || hasDoneMark(session.name ?? session.title)) return null;
  return markDoneBlocked(statuses);
}

// ---- prune (the panel header's button; sessions.py prune, a dry run first)

// Sessions older than this many days in the archive are pruned with the empty ones (owner's choice, 2026-11-27).
export const PRUNE_DAYS = 90;

// The arguments of `sessions.py prune` for a folder (null: every folder, the All view); the confirmed run passes the same
// ones plus `--confirmed`.
export function pruneArgs(folder, homeDir, confirmed) {
  return ["prune", "--home", homeDir, ...(folder ? ["--cwd", folder] : []), "--days", String(PRUNE_DAYS), ...(confirmed ? ["--confirmed"] : [])];
}

// How many folders the All view's prune dialog names.
export const PRUNE_FOLDERS_SHOWN = 10;

// The confirm dialog of a dry run `{candidates: [{app, id, title, reason, updated, config_dir, can_delete, cwd?}], counts}` in
// `folder` (its label; null = all folders, then the count per folder, the biggest PRUNE_FOLDERS_SHOWN, from the candidates'
// `cwd` where the backend gives it): {count (what OK deletes; 0 = nothing to prune), title, detail}. `nameOf(app)` = the
// agent's name, `folderOf(cwd)` = a folder's label.
export function pruneSummary(dry, folder, nameOf, folderOf = (d) => d) {
  const candidates = dry?.candidates ?? [];
  const doable = candidates.filter((c) => c.can_delete);
  const empty = doable.filter((c) => c.reason === "empty").length;
  const old = doable.filter((c) => c.reason === "archived-old").length;
  const skipped = dry?.counts?.skipped ?? candidates.length - doable.length;
  const perAgent = new Map();
  for (const c of doable) perAgent.set(c.app, (perAgent.get(c.app) ?? 0) + 1);
  const agents = [...perAgent].map(([app, n]) => `${nameOf(app)} ${n}`).join(", ");
  const blocked = [...new Set(candidates.filter((c) => !c.can_delete).map((c) => nameOf(c.app)))];
  const native = [...new Set(doable.filter((c) => NATIVE_DELETE.has(c.app)).map((c) => nameOf(c.app)))];
  const where = native.length
    ? `${native.join(" and ")} delete${native.length > 1 ? "" : "s"} with ${native.length > 1 ? "their" : "its"} own command (cannot be undone); the others' files move to ai_env/sessions/trash.`
    : "Their files move to ai_env/sessions/trash and can be restored from there by hand.";
  const perFolder = new Map();
  for (const c of doable) if (c.cwd) perFolder.set(c.cwd, (perFolder.get(c.cwd) ?? 0) + 1);
  const folders = [...perFolder].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const byFolder = folders.slice(0, PRUNE_FOLDERS_SHOWN).map(([cwd, n]) => `${folderOf(cwd)} ${n}`).join(", ")
    + (folders.length > PRUNE_FOLDERS_SHOWN ? `, … (${folders.length - PRUNE_FOLDERS_SHOWN} more)` : "");
  const lines = [
    agents ? `By agent: ${agents}.` : null,
    !folder && byFolder ? `By folder: ${byFolder}.` : null,
    skipped ? `${skipped} skipped (cannot delete${blocked.length ? `: ${blocked.join(", ")}` : ""}).` : null,
    doable.length ? where : null,
  ].filter(Boolean);
  return {
    count: doable.length,
    title: `Delete ${empty} empty session${empty === 1 ? "" : "s"} and ${old} archived session${old === 1 ? "" : "s"} older than ${PRUNE_DAYS} days in ${folder ?? "all folders"}?`,
    detail: lines.join("\n"),
  };
}

// The toast after a confirmed prune `{deleted, skipped, failed: [{app, id, error}]}`.
export function pruneReport(done) {
  const failed = done?.failed ?? [];
  const parts = [`${done?.deleted ?? 0} deleted`, `${done?.skipped ?? 0} skipped`, `${failed.length} failed`];
  const body = [parts.join(", "), ...failed.slice(0, 3).map((f) => `${f.app} ${String(f.id).slice(0, 8)}: ${f.error}`)].join("\n");
  return { title: "Sessions pruned", body, level: failed.length ? "warning" : "success" };
}

// ---- sections by harness (the panel)

// The panel's sections: one per agent, Claude split by config dir when the sessions span more than one (its variant, see
// variantOfConfigDir; null = the default ~/.claude). [{key, app, variant, sessions}], newest session first inside; sections
// ordered by their newest session. `key` names the section in the collapsed prefs.
export function groupByAgent(sessions, homeDir) {
  const claudeDirs = new Set((sessions ?? []).filter((s) => s.app === "claude-code").map((s) => normalizeDir(s.config_dir, homeDir) ?? ""));
  const split = claudeDirs.size > 1;
  const sections = new Map();
  const sorted = [...(sessions ?? [])].sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
  for (const s of sorted) {
    const variant = split && s.app === "claude-code" ? variantOfConfigDir(s.config_dir, homeDir) : null;
    const key = variant ? `${s.app}:${variant}` : s.app;
    if (!sections.has(key)) sections.set(key, { key, app: s.app, variant, sessions: [] });
    sections.get(key).sessions.push(s);
  }
  return [...sections.values()];
}

// Where an open session runs, for its mark's tooltip: "<space> / <tab>" from spaces() and panes(), else its address
// (a terminal of another profile's window). `spaces` = spaces(), `panes` = panes().
export function openPlace(address, spaces, panes) {
  const pane = (panes ?? []).find((p) => p.terminal === address);
  for (const space of spaces ?? []) {
    const tab = pane && space.tabs?.find((t) => t.id === pane.tab);
    if (tab) return `${space.name} / ${tab.name}`;
  }
  return address;
}

// ---- the All view: sessions of every folder as a folder tree

// A folder as the tree shows it: home as `~`, no trailing slash; null for none.
export function displayPath(cwd, homeDir) {
  const path = normalizeDir(cwd, homeDir);
  if (!path) return null;
  const home = normalizeDir(homeDir, homeDir);
  return home && path === home ? "~" : home && path.startsWith(home + "/") ? "~" + path.slice(home.length) : path;
}

// The All view's tree: every session under its folder's node; a node = {key (its display path), label, count (sessions in
// its subtree), newest (epoch s), sessions (its own, newest first), children}. A chain of folders with one child and no
// sessions of their own is one node (`~/workspace/acme/app`); siblings are ordered by their newest session. Sessions
// without a folder go to "(unknown folder)".
export function folderTree(sessions, homeDir) {
  const root = { key: "", label: "", children: new Map(), sessions: [] };
  for (const s of sessions ?? []) {
    const path = displayPath(s.cwd, homeDir);
    const parts = !path ? ["(unknown folder)"] : path === "/" ? ["/"] : path.startsWith("/") ? ["/", ...path.slice(1).split("/")] : path.split("/");
    let node = root;
    for (const part of parts) {
      const key = node.key ? (node.key === "/" ? "/" + part : `${node.key}/${part}`) : part;
      if (!node.children.has(part)) node.children.set(part, { key, label: part, children: new Map(), sessions: [] });
      node = node.children.get(part);
    }
    node.sessions.push(s);
  }
  const finish = (node) => {
    let children = [...node.children.values()].map(finish);
    let label = node.label;
    let key = node.key;
    let own = node.sessions;
    while (!own.length && children.length === 1 && label) { // fold a single-child chain into one node
      const only = children[0];
      label = label === "/" ? "/" + only.label : `${label}/${only.label}`;
      key = only.key; own = only.sessions; children = only.children;
    }
    own = [...own].sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
    children.sort((a, b) => b.newest - a.newest);
    const count = own.length + children.reduce((n, c) => n + c.count, 0);
    const newest = Math.max(own[0]?.updated ?? 0, ...children.map((c) => c.newest));
    return { key, label, count, newest, sessions: own, children };
  };
  return finish(root).children;
}

// The rows of a folder tree as drawn: [{kind: "folder", node, depth, open} | {kind: "session", session, depth}], a folder's
// sessions before its subfolders. Only open folders' contents are listed (a closed one costs one row). `isOpen(node, depth)`.
export function flattenTree(nodes, isOpen, depth = 0, out = []) {
  for (const node of nodes ?? []) {
    const open = Boolean(isOpen(node, depth));
    out.push({ kind: "folder", node, depth, open });
    if (!open) continue;
    for (const s of node.sessions) out.push({ kind: "session", session: s, depth: depth + 1 });
    flattenTree(node.children, isOpen, depth + 1, out);
  }
  return out;
}
