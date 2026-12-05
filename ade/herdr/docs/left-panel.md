# Left panel (sidebar)

Rules and design procedure: [../AGENTS.md](../AGENTS.md). Status of this doc: **built** = Herdr's shipped behaviour
(and, below, what is deployed), **accepted** = designed and accepted by the owner 2026-11-25 (decisions below).
Phase 1 and the sidebar half of phase 2 are **built** (`mods/space-tree`, see "Phase 1 as built" and "Phase 2 (sidebar) as built");
the tab-bar half of phase 2 is **built** too (see [central-window.md](central-window.md)); phase 3 was **dropped** by the owner (2026-11-25).

## Now

Layout block `sidebar` (268 px, rail below 160 px) = `brand` (`workspace-chrome`) + `spaces` + `agents` + `sidebar-footer`
(`workspace-chrome` with `footer: true`). `spaces` is replaced in `my-main` by the clone `space-tree` (phase 1); the others are
**shipped** mods, replaced on every Herdr start, none cloned yet. The next bullet describes the shipped `spaces`.

- `spaces` (`~/.config/herdr-app/mods/spaces/main.js`, 573 lines): a row per space — colored avatar (`space.colors`), name,
  git tail (repo · branch ↑ahead ↓behind, only where unusual), worktrees nested under their main checkout
  (`ordered()` really moves them with `space.move`). **Already grouped by machine** once a non-local machine exists:
  a header per machine ("This computer" first; connected dot, fold, `+` new space there, reconnect / login guidance).
  Git is read ref-only on purpose (no worktree scan), refreshed by folder watches, agent turn ends and a 60 s fallback.
  The row shows no agent state ("Agent state lives in the agents list").
- `agents`: priority list (Needs you / Done / Working / Idle) or grouped by space; sub-agents as a tree; durations since the last change.
- `workspace-chrome`: brand and footer chrome; owns the shared icon set `mods/workspace-chrome/*.svg`.
- `machine-add`: the dialog for adding machines.

Data (see `herdr.d.ts`): `spaces()` → `SpaceInfo {id, name, folder, machine|null, branch, active, status, tabs[]}`;
`TabInfo {status, working_since, changed_at, …}`; `panes()` → `PaneInfo {terminal, cwd, status, program{agent,icon}, …}`;
`agents()`; `machines()`; `hc machine ls --json`. Status vocabulary from Herdr: `working | blocked | done | idle`
(`blocked` = the agent asks / needs a confirmation, `done` = finished while you were not looking, `idle` = seen);
aggregated blocked > done > working > idle.

## Design (accepted) — machine → group → space

Goal (owner, 2026-11-25): the hierarchy *machine → group → space*, the local computer being a machine like the others; per space,
next to the branch, the **changed-files count** and **dots for the running agents (tabs)** with their activity as icons and colors;
warn in **red when the prompt cache is about to expire**, and show in **blue** when a session asks a question and in **yellow** when it waits for a prompt;
the same status in the central window's tabs.

```
▾ 🖥 This computer                      ◷1 ?1 ●2        machine: worst status inside
   ▾ client-x                            ?1 ●1           group
      [A] client-x-data feat/x ↑2  ±7  ● ◷ ○ ○         space: branch, ±files, one mark per agent
      └─ wt-fix                         ±0  ●           worktree, nested (visual only)
   ▾ tools
      [H] ai_env                        ±12 ?
▸ 🖧 devbox (connected)                 ●3
```

- **Clone** `spaces` as a new mod (working name `space-tree`) and point the layout's `spaces` block at it. Keep the machine header code
  (reconnect, login, folding) as it is.
- **Groups are a view concept and manual.** `shared("space.groups")` = `{<machine|"local">: [{id, name, folded, spaces: [spaceId…]}]}`; ids of
  closed spaces are pruned (as `space.colors` is). A space in no group goes to an implicit "Ungrouped" at the top. Groups never call `space.move`.
  Order inside a group = the global space order filtered. **The shipped physical reordering of worktrees (`ordered()` → `space.move`) is dropped**:
  worktree nesting under its main checkout stays but is render-only.
- **Managing groups**: `+` on a machine header creates one, drag a space onto a group header, double-click renames, **drag a group header onto another
  group's header of the same machine to put it right before that one** (onto the machine header: to the end). The shipped
  `menu` mod's space menu cannot be extended, so a "Move to group" entry would need an own small overlay — dropped, dragging a space onto a group is enough.
- **Rail** (narrow sidebar): machine and group marks only, tinted by their worst status while folded (see "Header marks only while folded" below).
- **`±N` changed files** (dropped: the shipped row already shows the changed-files count, e.g. 9 on akmon; the design below is kept only as history): `git status --porcelain` count, per visible repo, throttled and triggered by the same events as the git tail
  (agent turn end, folder watch); never a periodic scan of every space. The shipped code avoids worktree scans deliberately.
- **Agent marks**: every pane with `program.agent` in any tab of the space, drawn with the same glyph as in the tab bar, at most 6, then `+n`.

### Agent state model (shared with the central window)

One glyph block (`stateMarks` in `mods/space-tree/main.js`, copied verbatim into `tab-bar`) used by the sidebar and by `tab-bar`, so the glyphs are identical;
the state itself is computed by `mods/space-tree/agent-state.js`. All of it comes from Herdr's own status plus one timer — no status line, no hooks,
no files outside Herdr.

| State | Source | Glyph | Color |
|---|---|---|---|
| working | `status=working` | spinner (exists) | `t.working` |
| asks (question / confirmation) | `blocked` | `?` in a ring, pulsing | blue, strong (`t.done`) |
| waits for prompt | `done` | hourglass (`mods/space-tree/hourglass.svg`): the best time to answer | yellow (`t.working`) |
| idle, seen | `idle` | hourglass, the same as `done` (not in tabs) | yellow (`t.working`) |
| sleeping (fresh context) | `sleeping`: quiet after a manual `/compact`, `/clear` or a new session, whether or not its rest was seen (below) | empty ring | light blue (`t.accent`) |
| cache chip | not working for ≥ 40 min | an SVG clock alone (the agents list below shows the minutes) | red (`t.blocked`) |
| cache expired | not working for ≥ 60 min | filled dot in the sleeping ring's footprint (no clock, no time) | red (`t.blocked`) |

Colours come from `theme()`: Herdr's own `t.blocked` is a red and `t.done` the only strong blue (`t.accent` is a grey-blue), so the *asks* state
deliberately does not use `t.blocked`; red is kept for the cache chip.

- **Cache timer (simplified, owner's decision):** the time since the agent's status last changed *away from* `working`
  (the last reply / the moment it started to wait). Back to `working` → the timer is cleared and the chip hidden. No thresholds beyond the
  two constants above (`CACHE_WARN_MS = 40 min`, `CACHE_EXPIRED_MS = 60 min`, one place in the code), no TTL detection, no transcripts. It applies to **every** agent
  with `program.agent`, not only Claude. The 40 / 60 min assume the 1 h cache; a 5 min cache has lapsed long before the chip shows — accepted.
- `done` ↔ `idle` (looking at a finished agent) does **not** restart the timer (same rule as the shipped `agents` mod's `track`).
- `/compact` is not special: it runs as `working`, and the timer restarts when it stops.
- **One indicator per agent (owner's choice 2026-11-26; before, glyph and chip showed side by side and read as two agents):**
  asks (`?`) or working (spinner) first, else the cache chip, else waits (yellow hourglass, `done` or `idle`) or sleeps (light blue ring, `t.accent`); a tab shows nothing for idle agents with the cache fine.
  The same single mark is used for a tab, a group and a machine header (their aggregate from `worstOf`; a header shows it only while folded, see below); the rail shows a dot only when something speaks.
- Aggregation up (space → group → machine): cache chip (red) > asks > waits > working > idle > sleeping. A space whose agents
  all sleep is dimmed: grey name, faded avatar (grey number on the rail); one awake agent lights it up again (added 2026-11-26).
- **Prepare to stop (built; owner accepted 2026-11-26: prompt in the profile config, `working` only, no interrupt).** The agents list's header has an archive button.
  A click asks for confirmation ("N working agents will get the checkpoint prompt, then /compact"); *Start* sends the profile's prompt (`<home>/profile.stop_prompt`, a file the owner writes by hand,
  else a built-in default) with `hc send <terminal> <text>` to every agent that is `working`, is Claude Code (`program.key === "claude"`), is on this computer and in a
  space this window owns. Not `blocked` ones (the text would answer their question), not idle / done ones, not other harnesses. Nothing is interrupted: Claude Code queues the text
  until the turn ends. Every 2 s `advance()` (`mods/agent-list/stop.js`) moves each agent on: *saving* (resting 10 s = the checkpoint turn is over; work or a question restarts the
  timer; 20 min limit) -> `hc send <terminal> /compact` -> *compacting* -> *ready* (the compact marker file below, else work followed by 10 s of rest; 5 min limit -> failed).
  The strip under the header shows `n/m ready` and each agent's phase; *Cancel* only stops the following steps (what was sent stays sent). The state lives in the mod (this window only),
  nothing is written to shared state. Not verified with a real run yet.
- **Claude config variants (built 2026-11-27; owner: claude-personal recognised in its tab, another colour, resumed).**
  Claude reports `claude-code` whatever its config dir, and its process is `claude` either way, so neither Herdr's program table
  nor `programs.json` can tell them apart. A `SessionStart` hook (both config dirs, README "Claude config variants") labels the
  terminal `ai_env.claude=<config dir name without the dot>` and removes the label under the default `~/.claude`.
  `variant.js` (one copy each in `agent-list` and `tab-bar`, kept identical, test `tests/variant.test.mjs`) maps the terminals
  that run Claude now (`program.key === "claude"`; a stale label after Claude quit is ignored) to their variant, and the
  variant's look is the `programs.json` entry with that key from `knownAgents()` (`name`, `tile`; teal when there is none).
  The tab icon and the agents list icon sit on that tile, the tooltip names the variant. The same entry gives the **+** menu its
  "Claude (personal)" item (`run: ["claude-personal"]`, the shell function); being personal it lives in `ai_env/programs.local.json`,
  merged into each home's `programs.json` by `herdr_sync.py deploy`. The hooks are in `claude-hooks.json`, merged into every Claude config dir. Not marked: the sidebar's spaces (no program icon there).
- **Resume after a restart (built 2026-11-27; owner: automatic on window start, per profile, survives a crash; Claude Code, Codex, Qwen Code, pi, opencode, MiniMax Code (`mcode`)).**
  herdr-core keeps a terminal (`keep`) across its own restart (a crash, a reboot, the window closed together with the core) but
  gives it a fresh shell, so the agent in it is gone. `mods/agent-list/sessions.py` (stdlib Python, run by the mod with `exec`) fixes that:
  - *Snapshot*, every 15 s while the window is open: for each terminal of this window's profile (owner of its space by `profiles.json`,
    as space-tree decides; `herdr.space` or `herdr.panel-shell` label; a home without `profile.name` owns all) where an agent runs
    (the foreground is not a shell and the program reports `status.app` or its command line names a known agent: opencode reports nothing,
    qwen runs as `node /usr/bin/qwen` and reports `qwen-code`): `{app, argv, cwd, pid, shell_pid, session, config_dir, env, where, space, name}` (`name` = the session's manual name or null, read from
    its harness's store as [sessions.md](sessions.md) lists them; the mod publishes them as `session.names` for the tab bar),
    `env` = the agent's own variables of its process (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `QWEN_HOME`, `PI_CODING_AGENT_DIR`, `OPENCODE_DB`, …)
    in `~/.config/herdr-app/ai_env/sessions/<profile>.json`. Written continuously, so a crash loses at most 15 s. A new agent
    (quit and started again, `/clear`, another session) simply replaces the terminal's entry.
  - *Session ids*: Claude Code — a `SessionStart` hook (every source) stores its input in `ai_env/sessions/claude/<terminal>.json`
    (README "Resume after a restart"), used when written after the process started; else Claude's own `<config dir>/sessions/<pid>.json`.
    `CLAUDE_CONFIG_DIR` comes from the process environment (`~/.claude-personal`). Codex — the newest interactive rollout in
    `${CODEX_HOME:-~/.codex}/sessions/` for the cwd written since the process started (none until the first message). Qwen Code — the newest
    `${QWEN_HOME:-~/.qwen}/projects/*/chats/<id>.jsonl` for the cwd; pi — the newest session file (`--session-dir`, `$PI_CODING_AGENT_SESSION_DIR`,
    else `${PI_CODING_AGENT_DIR:-~/.pi/agent}/sessions`) whose header is for the cwd; opencode — the newest top-level row of its SQLite `session`
    table for the cwd (`$OPENCODE_DB`, else `${XDG_DATA_HOME:-~/.local/share}/opencode/opencode.db`, read-only); MiniMax Code — the newest top-level
    row of `local_runtime_sessions` for the cwd (`${MINIMAX_DATA_DIR:-${MAVIS_DATA_DIR:-~/.minimax}}/v2/sqlite/runtime-state.sqlite`, read-only). Always only what was written
    since the process started. Other agents: no id.
  - *Restore*, 3 s after the window starts, before the first snapshot: an entry is resumed when its terminal is live, a shell runs there and
    that shell is **another process** than the agent's (`shell_pid`): the core restarted it. The same shell means the owner quit the agent,
    so nothing happens; a running agent or another program is left alone. The line goes in with `hc send`:
    `cd <cwd> && [<its env>] bash -ic 'exec "$0" "$@"' <agent> <its flags> <resume>` (the bash wrapper, `PROJECT_ENV`, added 2026-11-29: `~/.bashrc` loads the project's `.env`, README "Project .env") with `claude … --resume <id>` (no transcript = fresh), `codex resume <id>`,
    `qwen … --resume <id>`, `pi … --session <id>`, `opencode … --session <id>`, `mcode … --session <id>` (session-choosing flags dropped, `node <script>` becomes the
    agent's command; the table is `AGENTS` in sessions.py), any other agent its own argv (fresh). It waits up to 60 s for the core and the shells. A claim file
    (`sessions/claims/<terminal>-<shell pid>`) makes one window the only sender. A toast lists what was resumed.
  - Until the agent is back, the snapshot keeps an entry whose terminal shows a new shell, so a second crash right after a restore loses nothing.
  - Limits: two agents of the same kind (other than Claude) in one folder can swap ids; non-reporting programs (vim, servers) are not restored.
- **After a manual `/compact`, `/clear` or a new session an agent is quiet (built; `/clear` and new sessions added 2026-11-26; manual only and replies kept 2026-11-27).** A compacted or fresh context is small, so a cold
  prompt cache costs next to nothing (a reused terminal keeps its old `since`, so without this a new session showed the red chip at once).
  A `PostCompact` hook and a `SessionStart` hook with matcher `startup|clear` of Claude Code write the epoch seconds to `~/.config/herdr-app/ai_env/compacted/<HC_TERMINAL_ID>` (the terminal id the hook inherits; an agent's `address` is that bare id
  for terminals on this computer). The `PostCompact` hook writes only when its stdin JSON says `"trigger": "manual"` (Claude Code's field, `manual` for `/compact`, `auto` for auto-compaction and idle compaction).
  **Why manual only:** an auto-compaction happens in the middle of a running task; the agent goes on working and its reply right after is news, not a fresh start
  (seen 2026-11-27: a session replied 11 s after an auto-compact marker and was shown asleep, with no hourglass and later no chip).
  `space-tree` reads the folder every 30 s (one `exec`, never from render) and `publishState` (`agent-state.js`, `quietAfterCompact`) covers an agent
  that has been resting since at most 60 s after the marker (or before it). **A covered agent sleeps, seen rest or unseen reply alike** (owner, 2026-12-05: an agent that
  answered and was compacted by hand afterwards is resting, and the hourglass that stayed on it read as a reply nobody had seen): a covered `done` and a covered `idle` are both published as
  `sleeping` (a light blue empty ring (`t.accent`), no chip; `idle` became `sleeping` before this, on 2026-11-26). A `done` no marker covers — the agent worked again after it, or rested long
  after — keeps the hourglass and the normal chip.
  `resume` is left out on purpose: a resumed context is large and its cache is cold, so the chip is real news there. Any later work changes the stamp and ends the quiet. A question
  (`blocked`) and `working` are never touched. The hook commands are in [`claude-hooks.json`](../claude-hooks.json) (README "Compact marker"; test `tests/claude_hooks_test.py`). Qwen Code's `/compress` leaves the same marker through its own `PostCompact` hook ([`qwen-hooks.json`](../qwen-hooks.json), added 2026-12-01). **Auto-compact (built 2026-12-01; agents on other machines included 2026-12-05):** at 55 min of rest, `space-tree` sends `/compact` (`/compress` for Qwen) once until the owner prompts again (`autoCompactCommand`, `trackAutoSent`, `agent-state.js`; README "Auto-compact").
- **Codex leaves the same marker (built 2026-12-06, from the owner's report the same day).** Codex was the one harness
  nothing marked: the compact command is sent to it (`COMPACT_COMMAND.codex = "/compact"`, which codex 0.174.0 does have), its context
  really shrinks — and the sidebar never heard about it. Seen in a local Codex space on 2026-12-05, whose rollout carries two
  `"type": "compacted"` events: the agent went on showing its chip, and the 55-minute auto-compact ended in the red expired chip
  the marker is supposed to prevent.
  Codex speaks Claude Code's hook schema — `PostCompact` with `trigger: "manual" | "auto"` on stdin, `SessionStart` whose matcher
  filters `source` (`startup | resume | clear | compact | fork`) — and keeps its hooks in `$CODEX_HOME/hooks.json`, which `deploy`
  merges into with the same `merged_settings` / `own_hooks` as the other two (the JSON shape is identical, our commands are
  recognised by the same `MARKERS`). A home is enough for the pair, an existing `hooks.json` is not — Codex writes none until
  something is hooked, and a home without it is exactly where the marker was missing; `deploy` creates the file there (and reads a
  missing live file as empty, which it had never needed to do before).
  **Why `hooks.json` rather than `[hooks]` in `config.toml`:** a layer that has both makes codex print a warning on every start,
  and `config.toml` is a file codex rewrites itself (its `/statusline` picker did exactly that on 2026-12-05).
  **The trigger is not filtered (owner's choice, 2026-12-06).** A manual `/compact` and codex's own compaction both leave the marker.
  Claude's and Qwen's hooks stay manual-only: there an auto-compaction happens inside a running task, and a session was seen replying
  11 s after one and being shown asleep (above). Codex compacts at the start of a turn, when the agent is `working` and
  `quietAfterCompact` refuses the marker anyway, so marking `auto` too can only help — after any compaction the context is small and
  the cold-cache warning would be noise.
- **What a Codex marker still needs from the owner.** Codex runs a hook only once it is trusted: `[hooks.state."<source>:<event>:<group>:<handler>"].trusted_hash`,
  reviewed in the app's `/hooks`. After a deploy he trusts it once per machine, and again whenever our command text changes (a new hash)
  or when another tool's groups shift the indexes under ours — the same file is where the owner's other IDE keeps its hooks, so ours are
  appended at the end of each event, which leaves the indexes that file already had. `features.hooks` is Stable and on by default
  (0.174.0), nothing to enable. Hook commands run unsandboxed as `sh -c <command>` with the event JSON on stdin, so `HC_TERMINAL_ID`
  reaches them the way it reaches Claude's; that inheritance is implied by the shell rather than promised in the docs, and the first
  compaction in a Herdr terminal is the proof. Deployed by `herdr_sync.py deploy --agent-only`, so a server with no Herdr app marks its
  Codex compacts too.
- **An agent on another machine is quiet after its own `/compact` or `/clear` (built 2026-12-05).** The hook runs where the agent runs, so a remote agent's marker sits in
  **that machine's** `~/.config/herdr-app/ai_env/compacted`, and reading this computer alone left `/compress` on a remote space unmarked: the agent kept the hourglass that waits and
  grew the red chip after 40 min (owner, 2026-12-05, seen on a remote Qwen space). `pollCompacted` now asks every machine whose layout is `ready` (`exec` with `on`, the folder being that
  machine's own `$HOME`, since the path is the hook's literal one and profiles change `HERDR_APP_HOME`, not `HOME`), one read per machine per round, a machine whose read is in flight is not
  asked again, and a failed read keeps that machine's last answer. Markers are keyed by the agent's `address` — a bare id here, `<machine>/<id>` there (`compactMarkers`, `agent-state.js`; the two
  machines' id spaces are separate, so the key carries the machine) — and merged into one map for `publishState`, which is unchanged.
  **Auto-compact follows the agents onto other machines (built 2026-12-05, the owner's decision).** It used to skip `machine/…` addresses
  (`autoCompactCommand`), which was written while a remote marker could not be seen: the compact would have left the agent with an expired chip anyway. With the markers read
  per machine that reason is gone, so a resting remote agent of a known harness gets its `/compact` (`/compress`) as a local one does — `hc send` takes `machine/t7`, and the
  machine's own hook leaves the marker the sidebar now reads, so the send ends in a sleeping ring, not in a red chip. Which harness it is comes from `COMPACT_COMMAND`, keyed by both the program table's key and the agent's own report
  (`AgentInfo.app`, "qwen-code") — the key is not always one of the three: a variant home of Claude is not in the table, and an agent on another machine often runs in a terminal whose
  argv is only a shell (seen 2026-12-05, `hostshield/t1`: `argv` `["/bin/bash"]`, foreground `node /usr/bin/qwen`), while its report names the harness whatever it was started as.
  A send that does not arrive (the machine went away,
  `hc` answers a non-zero code or rejects) forgets its `autoSent` entry and is tried again no sooner than `AUTO_COMPACT_RETRY` (60 s), so the 5-minute window cannot turn into
  one `hc` process per tick; an agent whose space another window owns is never sent (the `space.owned` filter is unchanged).

### Data flow

Everything lives in the sidebar mod; nothing is written outside Herdr.

1. Every 250 ms tick of the mod's poll (`checkNew`, also with the rail collapsed; not from `render`) the sidebar mod reads `agents()` and keeps `shared("agent.since")` = `{<terminal address>: {s, at}}`:
   `s` = the status with `done` folded into `idle`, `at` = ms when it last changed. A new status → new `at`; unchanged → kept. Saved by Herdr in
   `shared.json`, so it survives a mod reload and a Herdr restart; an agent first seen already waiting starts counting from that sight
   (under-estimates after a restart — accepted). Entries of terminals that are gone and old are pruned.
2. It publishes `setShared("agent.state", {<address>: {status, since, cache: null|"warn"|"expired"}})`; `tab-bar` and the sidebar rows only read it.
   The sidebar mod is always shown, so the timer runs even with the rail collapsed (same pattern as `panel-shell.addrs`).
3. Remote machines: addresses carry the `machine/` prefix and `agents()` includes them — no extra work.

### Phases

1. **Built** — `space-tree`: machine → group → space, groups in `shared`, drag onto a group, worktree nesting render-only.
2. `agent.since` / `agent.state`, state glyphs, marks in the space row (**built**, sidebar half); glyphs and cache chip in `tab-bar` (**built**, see [central-window.md](central-window.md)).
3. **Dropped** (owner, 2026-11-25): `±N` (Herdr's row already shows the changed-files count), the "Move to group" overlay (drag is enough), a sound for the cache chip (not wanted).

### Phase 1 as built (`mods/space-tree`)

A clone of the shipped `spaces` (icons still come from the shipped `mods/workspace-chrome/`), referenced by the `spaces` block of `my-main`.

- **Tree**: a header per machine, **always** (also "This computer" alone), with the shipped header features (connected dot, fold, `+` new space,
  reconnect, login guidance, rail tooltips) and a new folder-plus control = new group. Under it Ungrouped (first, header only when the machine
  has groups), then the groups; a space is indented under a group header. Worktree rows nest under their main checkout **inside one
  group** (`nest()`, render-only); `ordered()`/`orderingDue`/`this.ordering` and every physical `space.move` for nesting are gone.
- **`space.groups`**: shape as designed; single writer (`editGroups`); pruned in `render()` like `space.colors`. Group id = `g<time base36>`.
- **Group header**: click folds (stored in the group), double-click renames inline (a retained `InputState` + `Input` in the header; Enter
  or losing focus saves, Escape cancels), `✕` deletes (spaces become ungrouped; shown only while the pointer is over the header, hidden it keeps
  its width so the row does not shift), the new-group control creates "Group" / "Group 2" … and
  starts the rename at once.
- **Drag**: onto a group header or the Ungrouped header → moves the space into it; onto a row → reorders with `space.move` as before, and if that
  row is in another group the space joins that group first. Restricted to the same machine. While a grouped space is dragged, an empty
  Ungrouped header is shown as a drop place. Dragging a **group header** reorders the groups (see phase 2 below).
- **Rail**: machine mark, one mark per group (chevron + initial, tooltip with the name, click folds), the compact space cells; a folded group
  hides its spaces; no Ungrouped mark.

Deviations from the design, and why:
- **Prune only settled machines**: ids of a remote machine's spaces are dropped from `space.groups` only while that machine's layout is
  `ready` (local always), and nothing is pruned while `spaces()` is empty. A machine that is away or loading lists no spaces, and pruning
  then would wipe the owner's manual groups.
- **Delete is a `✕` control**, not a right-click (a right-click is conventionally a menu; a "Move to group" menu was dropped).
- **Drop onto a row of another group** also regroups (design only named the header); it follows from "order inside a group = the global order".
- Not verified on the running app (the owner works in it): drag onto a header, inline rename (focus handoff of the text field), fold, delete.
  Static review, `herdr-app check` and a screenshot of the idle sidebar only.

### Phase 2 (sidebar) as built (`mods/space-tree`)

- **Group sort by drag**: press a group header and release over another group's header of the same machine → the dragged group goes right before
  it in the machine's array in `space.groups` (`moveGroup`, written through `editGroups`; a move that changes nothing writes nothing). Drop on the
  **machine header** = end of the machine's groups. Dropping on Ungrouped, on itself, on a row or on another machine does nothing. Drop place: a 2 px accent
  line on top of the target header (as a space drag draws it on a row), a thick accent border on the machine header, the dragged header at half opacity.
  A group drag never calls `space.move`; a drag that moved over another header does not fold on release; the ✕ and the rename field do not start a drag.
  No group drag in the rail.
- **`agent-state.js`** (pure, no Herdr imports; test: `ade/herdr/tests/agent-state.test.mjs`, run with `node`): `CACHE_WARN_MS` / `CACHE_EXPIRED_MS` (the only
  place of the 45 / 60 min), `trackSince` (the `agent.since` rule above, prunes gone terminals older than 30 days and never while `agents()` is empty),
  `publishState` (`agent.state`), `worstOf` (aggregation).
- **Writers**: `syncAgents()` in `space-tree/main.js` runs in `init`, then on the existing 250 ms `checkNew` tick; it writes `agent.since` and `agent.state`
  only when the text changed (so in practice on a status change, and when an agent crosses 45 or 60 min). A separate 30 s timer only redraws so the chip's
  minutes advance. `render` reads, never writes (except the pruning it already did). Only this mod writes both keys; `tab-bar` only reads `agent.state`.
- **Marks** (`stateGlyph`, `cacheChip`, `stateMarks`, `stateColor` — one block with a "copy verbatim into tab-bar" banner): in a space row, after the git tail, one mark per
  agent (`agents()` entries with `program.agent` in that space, any tab), at most 6 then `+n`; the row height is unchanged. Asks pulse via `.loop("opacity")`.
  A **folded** machine or group header shows the aggregate of its spaces: the most urgent interaction (asks > waits > working) **and**, beside it, the cache chip of the
  agent that has been silent longest — a superset of "cache chip > asks > …", so an ask is never hidden behind a chip. A header stays quiet while all it holds is idle
  with no chip. Rail: space cells carry their own dot; a folded machine or group mark is tinted by the aggregate (cache red > blue (asks) > yellow (working, waits) > dim).
  - **Header marks only while folded (owner, 2026-11-27; built).** An expanded machine, group or Ungrouped header draws no status mark and, on the rail, no tint;
    the mark comes back as soon as the header is folded. Ungrouped never folds, so it never shows one. Space rows and rail space cells are unchanged.
    Why: an expanded "AI Tools" group showed a working spinner on its header, which duplicated the space row right below it and read as one more agent
    somewhere that was being missed. Code: `headerState(aggregate, folded)` in `agent-state.js` (the machine's fold is `machines.folded`, a group's is
    its `folded` in `space.groups`); covered by `tests/agent-state.test.mjs`.
- **Not built, dropped**: `±N` changed files, "Move to group" overlay, cache sound (phase 3).

Deviations from the design, and why:
- **250 ms poll instead of "every render and a 30 s timer"**: render must not write (see Gotchas), and the poll is the mod's existing hook for watching Herdr's
  state; the thresholds are checked on every tick, so the chip appears within a quarter of a second of the 40th minute.
- **The aggregate keeps the interaction glyph beside the chip** (see above) instead of letting the chip replace it.
- **Idle aggregates are not drawn** on machine / group headers (a mark on every header is noise); a space row always shows its agents, idle ones as yellow hourglasses.
- **No aggregate on an expanded header** (owner, 2026-11-27): only a folded machine / group header shows one, so a mark is never drawn twice (header and row).
- **Not verified on the running app** (the owner works in it): the group drag itself (press, hover, drop, no fold after a drag), and a real `blocked` / `done` / 47 min
  agent. The glyphs, chips and aggregates were seen in a screenshot of a temporary build that fed fake states to the render (reverted); the state rules by the node test.

### Decisions (owner, 2026-11-25)

1. Groups: manual only — accepted.
2. Cache thresholds: dropped; only the time since the last status update, chip at 45 min — accepted (replaces the % of TTL idea); moved to 40 min by the owner on 2026-11-26.
3. Physical worktree reordering of `ordered()` dropped in favour of visual nesting — accepted.
4. Transcripts in Herdr terminals: no action; the earlier inheritance of `CLAUDE_CODE_CHILD_SESSION` was a one-off (Herdr was started once from inside a Claude session). Not needed for this design either.
5. The status line is not touched.

## Working folder of a space (accepted 2026-11-27, built 2026-11-27)

Owner's model: one space = one folder (one repo). Another repo is another space. Herdr's own state is used, with no copy of ours (see
[../AGENTS.md](../AGENTS.md) "Herdr's own state first"). Not yet checked on the running app (built and `herdr-app check`ed only).

- **The working folder `W(space)`** is `space.folder` (Herdr's "where its new terminals start", set only by `space.new {folder}`).
  If that is empty or the home folder, `W` is the live folder of the terminal Herdr shows first (the first pane of `tabs[0]`), taken
  at its git toplevel when it is in a repo. That is the terminal Herdr itself names the space after and takes `space.branch` from.
  Nothing is stored.
  - Code: `working-folder.js`, one pure function `workingFolder(space, panes, home)` → `{cwd, on}` (`on` = `space.machine`), plus
    `fromTerminal(space, home)` (whether `W` came from the terminal) and `workingRoot(space, panes, home, exec)`, which takes a
    terminal's folder at its git toplevel (`git rev-parse --show-toplevel` on the space's machine; `exec` is passed in, so the file
    has no Herdr import). A folder the space was made with stays as chosen, even inside a repo; no repo or a machine away leaves
    the folder as it is.
  - "First pane of `tabs[0]`" is its first terminal pane in `panes()` order. A first tab with no terminal (a mod tab) gives way to
    the first terminal of the other tabs; with no terminal at all, `W` is `space.folder` itself (home). Home is this computer's
    `home()` (or `~`); a remote space made in that machine's home counts as a chosen folder, because its home is not known without
    asking that machine.
- **Initialised at creation.** Every "New space" in `space-tree` (the machine row's `+`, the empty machine's "New space here", the
  header's `+`):
  - first asks for the folder with `pickFolder({prompt: "Create space"})`;
  - then runs `space.new {folder, machine: ""}`;
  - cancelling the picker creates nothing.
  A space Herdr created another way (its own keys, `hc`, the tab bar's menu) gets whatever Herdr chose, and the fallback above
  covers the home case.
- **Who uses `W`:**
  - the status bar's git block (`workingFolder`: git status works from any subfolder);
  - Changes (`workingFolder`, then its own `rev-parse`) and Files (`workingRoot`). They always show `W` (owner's choice b: no
    following the focused pane or a dock terminal into another folder). Files' "follow pane" button is now "back" (to `W`);
  - the Sessions panel's "This folder" (`workingRoot`; a remote space has none: sessions are this computer's);
  - the dock: a new dock terminal starts in `W`, and the `cd` button goes to `W` (`workingRoot`).

  The file is copied verbatim into each of these mods (mod folders cannot import each other): `mods/{status-bar,git-panel,
  file-panel,session-panel,panel-shell}/working-folder.js`, marked "copy of workingFolder — keep identical".
  `tests/working-folder.test.mjs` checks that the copies are identical and tests the functions.
- **Deviations from the design:**
  - *No default folder in the picker.* Herdr's `pickFolder` takes only `{prompt}`, so it cannot start at the focused terminal's
    folder; it opens where the system picker opens.
  - *No picker for another machine.* `pickFolder` browses this computer only. The machine row's `+` of a remote machine, and the
    header's `+` while a space of another machine is active, create the space as before, without a folder (`W` then comes from
    the fallback). If the picker itself fails, the space is also created as before.
  - *The tab bar's `+`* opens `add-menu`, our clone of the shipped `new-menu`: its new tabs get `folder: W` and its "New space"
    asks for the folder first ([central-window.md](central-window.md#our-own--menu-accepted-2026-11-27-built-2026-11-27), built 2026-11-27).
  - `panel-shell.addrs` now has no reader (nothing follows focus any more); panel-shell still writes it. Dropping the key is open.
- **Changing it later** is not built. Herdr has no command for it. A "Recreate space in folder…" (a new `space.new {folder,
  name}`, its terminals adopted with `hc label <t> herdr.space=… herdr.tab=…`, the old space closed) is an idea to verify first.

## Gotchas (this area)

- A space row selects on mouse-up over the same row. Nothing may change the layout above the rows between press and release (any redraw can land in between: the 250 ms `checkNew`, an agent state write): the Ungrouped drop header appears only once a real drag starts (`dragging`), otherwise a first click on a space was lost (fixed 2026-11-26).
- The shipped `spaces` ran `space.move` writes from `ordered()` on every change (a sync conflict can lose a write, hence its ≥ 1 s retry); `space-tree` has none of that. Do not add writes in `render` except pruning `space.groups` / `space.colors`; `agent.since` / `agent.state` are written from `syncAgents` (poll), never from `render`.
- A machine away: git calls reject; keep the last shown value and mark the place `unsure`, retry later (shipped behaviour — keep it).
- At most 6 git places are looked at at once (`AT_ONCE`): a few hundred spaces exhaust a macOS app's open files and a machine core's 16 execs.
- Collapsed rail is decided by the sidebar's width (< 160 px), not by a flag.
