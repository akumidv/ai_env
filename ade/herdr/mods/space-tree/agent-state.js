// Agent state: when each agent's status last changed, and from that the prompt-cache level.
// Pure functions, no Herdr imports, so they run under node (ade/herdr/tests/agent-state.test.mjs).
// The model is in docs/left-panel.md ("Agent state model"). shared("agent.since") and
// shared("agent.state") are written by the sidebar mod only; this file just computes them.

// The prompt cache is assumed to live an hour: warn at 40 min of not working, expired at 60.
export const CACHE_WARN_MS = 40 * 60 * 1000;
export const CACHE_EXPIRED_MS = 60 * 60 * 1000;
// After a manual `/compact`, `/clear` or a new session the context is small, so a cold prompt cache costs next to
// nothing. A PostCompact hook (manual only) and a SessionStart hook (startup|clear) leave a marker (the time, per
// terminal); an agent that went to rest at most this long after the marker, or was already resting, has no cache
// chip until it works again. The marker hides rest, never a question: a covered agent sleeps whether or not its rest
// was seen — a compact is the owner's own "I was here", so an agent that finished and was compacted is resting, not
// waiting (owner, 2026-12-05, for the `done` case: the hourglass after a `/compress` read as a missed reply).
export const COMPACT_GRACE_MS = 60 * 1000;
// A gone terminal's stamp is kept this long (it may come back after a restart).
const FORGET_MS = 30 * 86400000;

// done and idle count as one: looking at a finished agent turns done into idle, and looking is not
// the agent doing anything (same rule as the shipped `agents` mod).
const folded = (status) => (status === "done" ? "idle" : status);

// null while working or under 40 min since the last change, then "warn", then "expired".
export function cacheLevel(status, at, now) {
  if (status === "working") return null;
  const idle = now - at;
  if (idle >= CACHE_EXPIRED_MS) return "expired";
  return idle >= CACHE_WARN_MS ? "warn" : null;
}

// True when an agent resting since `at` (ms) is covered by the compact marker `marker` (ms, or undefined).
export function quietAfterCompact(status, at, marker) {
  if (!Number.isFinite(marker) || status === "working" || status === "blocked") return false;
  return at <= marker + COMPACT_GRACE_MS;
}

// One machine's marker listing (`<terminal id> <epoch seconds>` per line, as the sidebar's `exec` prints its
// folder) keyed by the agent address it covers: the bare id on this computer, `<machine>/<id>` on another —
// the address `agents()` gives and `publishState` looks a marker up by. `machine` = null here.
export function compactMarkers(stdout, machine) {
  const out = {};
  for (const line of String(stdout ?? "").split("\n")) {
    const m = /^(\S+) (\d+)$/.exec(line.trim());
    if (m) out[machine ? `${machine}/${m[1]}` : m[1]] = Number(m[2]) * 1000;
  }
  return out;
}

// `known` = shared("agent.since") {<address>: {s, at}}, `list` = agents(). Returns the next map and
// whether it differs: a new status gets a new `at`, an unchanged one keeps its stamp. Terminals that
// are gone and old are dropped, except while the list is empty (right after a start).
export function trackSince(known, list, now) {
  const base = known && typeof known === "object" && !Array.isArray(known) ? known : {};
  const next = {};
  let changed = base !== known;
  for (const a of list) {
    const s = folded(a.status);
    const old = base[a.address];
    if (old && old.s === s && Number.isFinite(old.at)) next[a.address] = old;
    else {
      next[a.address] = { s, at: now };
      changed = true;
    }
  }
  const listed = new Set(list.map((a) => a.address));
  for (const [address, stamp] of Object.entries(base)) {
    if (listed.has(address)) continue;
    if (list.length && now - (stamp?.at ?? 0) > FORGET_MS) changed = true;
    else next[address] = stamp;
  }
  return { since: changed ? next : known, changed };
}

// shared("agent.state") {<address>: {status, since, cache}} for the listed agents, keys sorted so
// an unchanged state compares equal as text. `status` is Herdr's own, except under a compact marker: a covered agent
// (seen rest or an unseen reply, `idle` or `done`) is published as "sleeping" with no cache chip. `compacted` = {<address>: marker ms}.
export function publishState(since, list, now, compacted = {}) {
  const out = {};
  for (const a of [...list].sort((x, y) => (x.address < y.address ? -1 : 1))) {
    const at = since[a.address]?.at ?? now;
    if (!quietAfterCompact(a.status, at, compacted[a.address])) out[a.address] = { status: a.status, since: at, cache: cacheLevel(a.status, at, now) };
    else out[a.address] = { status: "sleeping", since: at, cache: null };
  }
  return out;
}

// What an aggregate (space, group, machine) shows: the most urgent interaction among `states`
// (asks > waits > working > idle > sleeping: not in URGENCY, so a lead only when all sleep) plus the cache chip
// of the one that lost it first. Null for none.
const URGENCY = { blocked: 4, done: 3, working: 2, idle: 1 };
export function worstOf(states) {
  let lead = null;
  let chip = null;
  for (const st of states) {
    if (!lead || (URGENCY[st.status] ?? 0) > (URGENCY[lead.status] ?? 0)) lead = st;
    if (!st.cache) continue;
    if (!chip || (st.cache === "expired" && chip.cache === "warn") || (st.cache === chip.cache && st.since < chip.since)) chip = st;
  }
  return lead && { status: lead.status, since: chip ? chip.since : lead.since, cache: chip ? chip.cache : null };
}

// What a machine, group or Ungrouped header shows of its aggregate (owner, 2026-11-27): the aggregate only while the
// header is folded. Expanded, its spaces right below show their own marks, and a second mark on the header reads as
// one more agent somewhere. Null = no mark (and, on the rail, no tint).
export function headerState(aggregate, folded) {
  return folded ? aggregate : null;
}

// Auto-compact before the prompt cache runs out: a resting agent that has not worked for this long gets its harness's
// compact command, so its context is small when the cache expires and the next turn is cheap. The marker the compact
// leaves (PostCompact hook, in that machine's own folder) then shows it as sleeping, not as an expired cache.
export const AUTO_COMPACT_MS = CACHE_EXPIRED_MS - 5 * 60 * 1000;
// Keyed both by the program table's key and by what the agent reports about itself (`app`, "qwen-code"). The key is not
// always one of the three below — a variant home of Claude is not in the table, and on another machine an agent often
// runs in a terminal whose argv is only a shell (seen 2026-12-05, `hostshield/t1`: argv ["/bin/bash"], foreground
// `node /usr/bin/qwen`) — while its report names the harness whatever the terminal was started as.
const COMPACT_COMMAND = {
  claude: "/compact", "claude-code": "/compact",
  codex: "/compact",
  qwen: "/compress", "qwen-code": "/compress",
};

// The command to send an agent now, or null: only a resting (idle or done) agent of a known harness, once until the
// owner prompts again (`sent` = an entry from `trackAutoSent`), and not one a compact marker already covers. Agents of
// another machine are sent too (owner, 2026-12-05): `hc send` takes `machine/t7`, and since the markers are read per
// machine its compact is shown quiet like a local one — before, an auto-compact there could only grow an expired chip.
// `a` = {address, status, program, app}.
export function autoCompactCommand(a, since, now, marker, sent) {
  const command = COMPACT_COMMAND[a.program?.key] ?? COMPACT_COMMAND[a.app];
  if (!command) return null;
  if (a.status !== "idle" && a.status !== "done") return null;
  if (now - since < AUTO_COMPACT_MS || now - since >= CACHE_EXPIRED_MS) return null;
  if (sent || quietAfterCompact(a.status, since, marker)) return null;
  return command;
}

// What was sent to an agent, until the owner prompts it again. `entry` = {works, last} (undefined: nothing sent), `status` /
// `at` = its current status and stamp. The first working stretch after the send is the compact itself; a second one is
// a prompt of the owner, which re-arms the agent (returns undefined). Anything else keeps the entry.
export function trackAutoSent(entry, status, at) {
  if (!entry || status !== "working" || entry.last === at) return entry;
  return entry.works >= 1 ? undefined : { works: entry.works + 1, last: at };
}
