// The tab bar's half of the session names (docs/sessions.md "Reverse direction", "Tab bar", "Task done mark"). Pure functions, no Herdr
// imports (tests/session-names.test.mjs).

// What the agents report (OSC 7501 `app`) when it differs from sessions.py's app key (its APP_ALIASES).
const APP_ALIASES = { claude: "claude-code", "qwen-code": "qwen", "pi-coding-agent": "pi" };
// The program table's key -> the app key (session-panel's PROGRAM_OF_APP, reversed).
const APP_OF_PROGRAM = { claude: "claude-code", codex: "codex", qwen: "qwen", pi: "pi", opencode: "opencode", mcode: "mcode" };
// The apps sessions.py lists.
export const SESSION_APPS = new Set(["claude-code", "codex", "qwen", "pi", "opencode", "mcode"]);
// The apps whose open session sessions.py renames live (docs/sessions.md, per-harness table); a tab of another app is renamed
// alone (opencode has no live rename).
export const LIVE_RENAME_APPS = new Set(["claude-code", "codex", "qwen", "pi", "mcode"]);

// The sessions.py app key of a pane's agent (`reported` = agents()' `app` for its terminal, else the pane's), or null.
export function appKeyOf(pane, reported) {
  if (!pane?.program?.agent) return null;
  const app = reported ?? pane.app;
  const key = app ? APP_ALIASES[app] ?? app : APP_OF_PROGRAM[pane.program.key] ?? null;
  return key && SESSION_APPS.has(key) ? key : null;
}

// Follows renames made inside the agents. `seen` = {address: last name seen}; `names` = shared("session.names")
// ({address: name or null}, published by agent-list every 15 s); `tabs` = Map address -> {id, name, named} of the tab whose
// lead agent runs there; `pending` = {address: {name, until}}: renames this mod sent, until the published name is `name` (what
// the harness kept) or `until` (ms) passes, so a snapshot taken before the rename does not rename the tab back.
// A first sight renames only a tab without a name of its own (a resumed session brings its name back); otherwise it is only
// recorded. A changed name that differs from the tab's gives a rename. Returns the new `seen`
// (addresses no longer published drop out), the renames to run ([{id, name}]) and the pending renames still waiting.
export function followNames(seen, names, tabs, pending, now) {
  const before = seen ?? {};
  const next = {};
  const renames = [];
  const waiting = {};
  for (const [address, wait] of Object.entries(pending ?? {}))
    if (wait.until > now && (names?.[address] ?? null) !== wait.name) {
      waiting[address] = wait;
      if (address in before) next[address] = before[address];
    }
  for (const [address, name] of Object.entries(names ?? {})) {
    if (waiting[address]) continue;
    next[address] = name ?? null;
    if (!name) continue;
    const tab = tabs?.get(address);
    const first = !(address in before);
    if (first ? tab && !tab.named : (before[address] ?? null) !== name && tab && tab.name !== name) renames.push({ id: tab.id, name });
  }
  return { seen: next, renames, pending: waiting };
}

// How long a linked tab may run no agent before its session name is dropped (an agent starting up can briefly look like none).
export const DROP_AFTER_MS = 8000;

// Tabs whose name came from their agent's session: `links` = {tabId: {name, gone}} (`gone`: since when no agent runs there,
// or null). `tabs` = [{id, name, named, terminal}] for every tab (`terminal`: its lead agent's, null when no agent runs);
// `seen` = followNames' seen names. A named tab whose lead agent's session has the same name is linked; a link ends when
// the tab is gone or renamed by hand. Once a linked tab has run no agent for DROP_AFTER_MS it is dropped: the caller gives
// it Herdr's automatic name again (`tab.rename {name: ""}`) so it shows its folder. Returns {links, drops: [tabId]}.
export function trackLinks(links, tabs, seen, now) {
  const next = {};
  const drops = [];
  for (const tab of tabs ?? []) {
    const link = links?.[tab.id];
    if (tab.terminal && tab.named && (seen?.[tab.terminal] ?? null) === tab.name) { next[tab.id] = { name: tab.name, gone: null }; continue; }
    if (!link || !tab.named || tab.name !== link.name) continue;
    if (tab.terminal) { next[tab.id] = { name: link.name, gone: null }; continue; }
    const gone = link.gone ?? now;
    if (now - gone >= DROP_AFTER_MS) drops.push(tab.id);
    else next[tab.id] = { name: link.name, gone };
  }
  return { links: next, drops };
}

// The label of a shell tab without a name: its folder, home as `~`, cut from the left so the last folder stays
// (`…rkspace/ai_env`); `max` = the characters kept after the `…`.
export function shortPath(cwd, homeDir, max = 22) {
  if (!cwd) return null;
  const home = (homeDir ?? "").replace(/\/+$/, "");
  const path = home && cwd === home ? "~" : home && cwd.startsWith(home + "/") ? "~" + cwd.slice(home.length) : cwd;
  return path.length <= max + 1 ? path : "…" + path.slice(-max);
}

// ---- Task done mark (docs/sessions.md "Task done mark"): `✓ ` before the tab's and the session's name.

export const DONE_MARK = "✓ ";
// The apps whose live rename sessions.py refuses while the agent works (docs/sessions.md, per-harness table): a rename that
// clears the mark waits until the agent is idle or done.
export const IDLE_ONLY_RENAME_APPS = new Set(["codex", "qwen", "mcode"]);

// True when a name carries the done mark.
export function hasDoneMark(name) {
  return typeof name === "string" && name.startsWith(DONE_MARK.trim());
}

// The name with the done mark (unchanged when it has one).
export function withDoneMark(name) {
  const base = (name ?? "").trim();
  return hasDoneMark(base) ? base : DONE_MARK + base;
}

// The name without the done mark ("" when the mark was all of it).
export function withoutDoneMark(name) {
  return (name ?? "").trim().replace(/^✓\s*/u, "");
}

// The name with the mark flipped: the tab button and `tab-bar.done`.
export function toggledDoneMark(name) {
  return hasDoneMark((name ?? "").trim()) ? withoutDoneMark(name) : withDoneMark(name);
}

// Whether a session rename of `app` can run now, its agent's Herdr status being `status`: idle-only harnesses refuse while the
// agent works or asks.
export function canRenameNow(app, status) {
  return !IDLE_ONLY_RENAME_APPS.has(app) || status === "idle" || status === "done";
}

// The statuses of a finished agent: it answered (`done`, `idle`) or rests after /compact (`sleeping`). The mark is set only then.
export const MARKABLE_STATUSES = new Set(["done", "idle", "sleeping"]);

// Whether the done mark may be set on an agent whose status is `status` (Herdr's, or agent.state's): not while it works or asks.
// No status (a tab without an agent, a status not known) allows it. Removing the mark is always allowed: callers ask only
// when they would set it.
export function canMarkDone(status) {
  return status == null || MARKABLE_STATUSES.has(status);
}

// Why the done mark cannot be set now (a tooltip, a toast), or null when it can. `statuses` = every status known for the
// agent (Herdr's and agent.state's; null entries are unknown): all of them must allow it.
export function markDoneBlocked(statuses) {
  const busy = (statuses ?? []).find((status) => !canMarkDone(status));
  if (!busy) return null;
  return `${busy === "blocked" ? "The agent is asking a question" : "The agent is working"}: it can be marked done once it has finished`;
}

// The automatic clear: a marked tab loses the mark when its lead agent works again. The mark is set only on a finished agent
// (canMarkDone), so a marked tab whose agent is `working` was written to after the mark. `stamps` = {tabId: {since}} (the
// agent's agent.state `since` when the mark was first seen, or when the tab bar set it); `tabs` = [{id, name, status, since}]
// for the tabs to watch (`status`: the lead agent's Herdr status, null without an agent; `since`: its shared("agent.state")
// stamp, null when not published). A marked tab is cleared when its agent is `working`, or when its state stamp moved on (a
// whole turn fell between two polls; done and idle share a stamp, so looking at an answer does not count). A stamp seen later
// than the mark becomes the baseline. Returns {stamps, clear: [tabId]}; tabs no longer marked, or without an agent, drop out.
export function doneToClear(stamps, tabs) {
  const next = {};
  const clear = [];
  for (const tab of tabs ?? []) {
    if (!hasDoneMark(tab.name) || !tab.status) continue;
    const mark = stamps?.[tab.id];
    const since = Number.isFinite(tab.since) ? tab.since : null;
    const base = mark?.since ?? null;
    if (tab.status === "working" || (base !== null && since !== null && since !== base)) clear.push(tab.id);
    else next[tab.id] = { since: base ?? since };
  }
  return { stamps: next, clear };
}

// The harness session id of the agent in `terminal`, from shared("session.ids") (`ids` = {address: {app, id}}, published by
// agent-list after each snapshot), or null: nothing published for it, or published for another app than `app` (the lead pane's
// appKeyOf; the snapshot can be 15 s old, so an agent just swapped in the terminal is not given its predecessor's id). The id is
// the form the Sessions panel's rows copy (sessions.py's own, open sessions match on it).
export function sessionIdOf(ids, terminal, app) {
  if (!terminal || !app || !ids || typeof ids !== "object") return null;
  const entry = ids[terminal];
  if (!entry || entry.app !== app || typeof entry.id !== "string" || !entry.id) return null;
  return entry.id;
}

// The copy button's tooltip: what a click copies, or that it was just copied.
export function copyIdTip(id, copied) {
  return copied ? `Copied session id ${id}` : `Copy session id\n${id}`;
}
