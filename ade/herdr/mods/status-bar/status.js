// Pure logic of the status bar (docs/central-window.md "Status bar"). No Herdr imports, so it runs under node
// (ade/herdr/tests/status-bar.test.mjs); main.js reads Herdr and files and feeds them here.

// ---- Git of the active space -------------------------------------------------------------------

// `git status --porcelain=v2 --branch` output -> { branch, ahead, behind, dirty }. `branch` is the head's name,
// "(detached)" without one; ahead/behind are 0 without an upstream; `dirty` counts changed, renamed,
// unmerged and untracked entries (what the Changes panel lists). Null for text that has no branch header.
export function parseGitStatus(text) {
  if (typeof text !== "string") return null;
  let branch = null, ahead = 0, behind = 0, dirty = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("# branch.head ")) branch = line.slice("# branch.head ".length).trim();
    else if (line.startsWith("# branch.ab ")) {
      const ab = /^\+(\d+) -(\d+)$/.exec(line.slice("# branch.ab ".length).trim());
      if (ab) { ahead = Number(ab[1]); behind = Number(ab[2]); }
    } else if (/^[12u?] /.test(line)) dirty++;
  }
  return branch ? { branch, ahead, behind, dirty } : null;
}


// What identifies the git the bar shows (the active space's working folder, working-folder.js): a change asks git again
// at once.
export const gitKey = (loc) => JSON.stringify([loc.cwd, loc.on]);

// ---- Agents of this profile ----------------------------------------------------------------------

// ---- Copied verbatim from mods/agent-list/foreign.js (mod folders cannot import each other; keep the
// ---- copies identical). `owned` = shared("space.owned"), written by space-tree from its profile filter
// ---- (profile.js visibleSpaces): the ids this window owns, null/undefined when profiles are off.
export function isForeign(owned, spaceId) {
  return Array.isArray(owned) && !owned.includes(spaceId);
}
// ---- end of the copy

// The agents this window counts: agent programs (as space-tree and tab-bar count them) of spaces this
// profile owns, in agents() order.
export function profileAgents(list, owned) {
  return list.filter((a) => a.program?.agent && !isForeign(owned, a.space));
}

// An agent's state: shared("agent.state")'s entry (space-tree's model), else Herdr's own status.
export function stateOf(agent, states) {
  return states?.[agent.address] ?? { status: agent.status, since: 0, cache: null };
}

// Whether `agent` belongs to `kind`: "blocked" (needs you), "done", "working" by its state's status;
// "cache" when its cache is warn or expired.
export function isKind(agent, kind, states) {
  const st = stateOf(agent, states);
  return kind === "cache" ? st.cache === "warn" || st.cache === "expired" : st.status === kind;
}

// { working, blocked, done, cache } counts over `list` (already the profile's agents).
export function countAgents(list, states) {
  const counts = { working: 0, blocked: 0, done: 0, cache: 0 };
  for (const a of list) for (const kind of Object.keys(counts)) if (isKind(a, kind, states)) counts[kind]++;
  return counts;
}

// The agent to focus for a click on `kind`: the one after `anchor` (an address) among the matching
// agents of `list`, wrapping; the first when `anchor` is not one of them. Null when none matches.
export function nextAgent(list, kind, states, anchor) {
  const matches = list.filter((a) => isKind(a, kind, states));
  if (!matches.length) return null;
  const at = matches.findIndex((a) => a.address === anchor);
  return matches[(at + 1) % matches.length];
}

// Theme key per count in the agents block, as in the sidebar's agent-state model (docs/left-panel.md):
// blue (t.done) for asks, yellow (t.working, the sidebar's hourglass) for waits, red (t.blocked, Herdr's red) only for
// the cache chip.
export const AGENT_COLOR = Object.freeze({ working: "working", blocked: "done", done: "working", cache: "blocked" });
