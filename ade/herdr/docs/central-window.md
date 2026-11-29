# Central window

Rules and design procedure: [../AGENTS.md](../AGENTS.md). Status: **built** — *Now*, the status glyphs and the quick rename by the icon (2026-11-25); **built** — the status bar (2026-11-26); **built** — tab and session names (2026-11-27, live check pending; the Sessions button was removed, owner 2026-11-27); **built** — settled tabs (2026-11-27, live check pending); **built** — copy session id, visible tab drag, moving tabs by key (2026-11-27, live check pending); **built** — two tabs side by side (2026-11-27, live check pending; the pair controls in the pane headers and the companion's header, 2026-11-27).

## Now

Layout column `work` = `tabs` (42 px, mod `tab-bar`, `window_drag`) + `work-body` (`main` + the right panel, see [right-panel.md](right-panel.md)) + `status` (28 px, mod `status-bar`).
`main` is the block showing the active tab (`content.tab: "active"`) with the pane chrome: header mod `pane-header` (30 px, always), 10 px radius, 8 px gap,
focus ring in `accent`. It sits in `main-split` (column) → `main-row` (row) beside the slot `companion-right`, with the slot `companion-down` under the row:
the companion of [Two tabs side by side](#two-tabs-side-by-side-accepted-2026-11-27-built-2026-11-27), hidden while there is none. Weight: main-split 3 / panel 2.

- `tab-bar` (`mods/tab-bar/main.js`) — a clone of the shipped `tabs` (0.1.18): the Files / Changes toggles are gone (the right panel is fixed) and `+`
  sits right after the last tab. `+` opens `add-menu` (our clone of the shipped `new-menu`), whose new tabs start in the space's working folder `W` ([below](#our-own--menu-accepted-2026-11-27-built-2026-11-27)). Per tab: program icon of its lead pane (first agent pane, else first pane), name (follows the agent's live title when
  the tab is unnamed, `clean()` strips status glyphs; an unnamed tab with no agent shows its folder, `~`-relative and cut from the left:
  `…jects/ai_env/ade/herdr`, 22 characters after the `…`), `Z` when zoomed, the agents' **status** marks; on the active tab the ✓ (task done; on a marked tab an archive button that closes it and archives its session instead), copy session id and close buttons.
  A click on the icon or a double-click on the name renames in place, drag moves (`tab.move {by}`, with a ghost and an insertion marker), right-click → shipped `menu` popup,
  wheel / swipe switches tabs, window buttons on Windows/macOS.
- `status-bar` (`mods/status-bar/main.js`, pure logic in `status.js`, test `node tests/status-bar.test.mjs`) — a clone of the shipped `workspace-status` (0.1.18):
  machine, git of the active space, this profile's agents by status, the focused Claude agent's limits, palette hint; design in [Status bar](#status-bar-accepted-2026-11-26).
  The profile filter reads `shared("space.owned")` (space-tree) with a verbatim copy of `isForeign` from `agent-list/foreign.js`.
- `pane-header` (`mods/pane-header/main.js`) — a clone of the shipped `pane` (0.1.18); only its split buttons differ: they are the pair controls of
  [two tabs side by side](#two-tabs-side-by-side-accepted-2026-11-27-built-2026-11-27), plus *Separate the tabs*; a copy with props `{companion: true}` is the companion's header.
  The terminal rendering is Herdr's own. `tab-bar` and `panel-shell` still draw the shipped `mods/pane/close.svg`.

Data: the active space's `TabInfo[]` (`status`, `named`, `zoomed`, `working_since`, `changed_at`), `panes()` for the lead pane's `program`, `title`, `terminal`, `cwd`, `agents()` + `shared("agent.state")` for the status marks, `shared("session.names")` for renames inside the agents, `shared("session.ids")` for the copy button.

## Status in tabs and quick rename (built 2026-11-25)

### The same agent status as in the sidebar

The tab shows the glyphs of the agent-state model in [left-panel.md](left-panel.md#agent-state-model-shared-with-the-central-window):
interaction glyph (working spinner / asks `?` / waits = yellow hourglass) and a separate red cache mark (a clock from 40 min since the agent stopped working, a filled dot from 60 min).
A tab's state = `worstOf` over its agents (the `agents()` entries with `program.agent` in that tab): cache chip > asks > waits > working, the glyph first, then the chip.
`tab-bar` only **reads** `shared("agent.state")` (an agent not stamped yet shows by Herdr's own status); it writes no shared key and reads no files (since 2026-11-27 apart from [two tabs side by side](#two-tabs-side-by-side-accepted-2026-11-27-built-2026-11-27): the key `tab-bar.split`, the layout file, Herdr's document and the other windows' `view.json`, from a timer). Its other `exec` is the session rename after a quick rename (an event, never `render()`).

As built:
- **Two copies of one block.** Mod folders cannot import each other, so the glyph block (`stateGlyph`, `cacheChip`, `stateMarks`, `stateColor`) and `worstOf` / `URGENCY`
  are copied into `tab-bar/main.js` under a banner naming the source (`space-tree/main.js`, `space-tree/agent-state.js`). Change them in `space-tree` first and copy;
  `stateMarks` and `stateColor` are copied but unused in the tab bar. The tab composes its own `tabMarks` (below).
- **Idle (seen) agents show nothing in a tab** — decided: no ring, tabs stay quiet. An idle agent whose cache chip is due shows the chip alone.
- **Minutes advance** through a 30 s `cx.notify()` timer in `tab-bar` (skipped while `checking()`); the state itself still comes from the sidebar's 250 ms poll.
- The `on_size_change` → `scroll_to_item(active)` hook is kept, so a widening tab does not push the active one out of view.

### Quick rename by the icon

The owner names tabs with a **marker + a short description**. A single click on the program icon, or a double-click on the tab's name, starts an inline rename of **that** tab (the active one or not):
a retained `InputState` + `Input` replaces the name (150 px, accent border), prefilled with the name shown — a named tab's own name, an unnamed tab's clean label —
with all of it selected. Enter or losing focus saves through `tab.rename {id, name}`, Escape cancels. The same pattern as the group rename in `space-tree`
(focus asked again on the next render, `renaming` cleared first so the blur it causes is a no-op).

As built:
- The icon is a small `cursor_pointer` handle with a hover background and the tooltip "Rename tab". Its press stops before the tab: no drag starts, and the release
  does not `tab.select` (selecting could move focus to the terminal and so blur the field at once), so the clicked tab is **not** activated. The field's own press behaves the same.
- An empty or unchanged name writes nothing (unchanged would turn a live-titled tab into a named one); to return to Herdr's automatic name use the shipped double-click prompt and clear it.
- The rename is dropped if its tab or space disappears while it is open.
- `clean()` is applied only to an unnamed tab's live agent title, never to `tab.name` of a named tab, so a leading marker (`🔴`, `●`, `[ ! ]`) is kept — checked with node.
- A double-click on the name starts the same inline rename (2026-11-27; it replaced Herdr's own prompt, which is prefilled with `tab.name`, the harness's
  name for a live-titled tab). The second press sets `quiet` and clears `pressed`, so its release neither selects nor moves the tab; the first click of the pair still selects it.
  Herdr's prompt stays in the tab's right-click menu; to return to Herdr's automatic name, clear the name there.
- Not built, not decided: the marker palette (a row of the owner's markers, `shared("tab-bar.markers")`); the owner types the marker.

## Status bar (built 2026-11-26)

Goal: the bottom bar shows what no other place in the window shows and turns its labels into actions; account-wide
limits move here from the Claude Code status line when Claude runs inside Herdr.

Mod `status-bar` (clone of the shipped `workspace-status`), in `my-main.json` block `status`. Left to right:

1. **Machine** — as now.
2. **Git of the space's working folder** — `⎇ branch ↑a ↓b ● n`. Own `exec git status --porcelain=v2 --branch` in the
   folder Files and Changes show: the active space's working folder `W` on its machine (`space.folder` when the space was
   made with one, else its first terminal's live folder;
   [left-panel.md](left-panel.md#working-folder-of-a-space-accepted-2026-11-27-built-2026-11-27)), whatever pane has focus.
   The helper is `workingFolder` in `status-bar/working-folder.js`, a verbatim copy of the one in the right panel's mods
   (`tests/working-folder.test.mjs`). Git is asked again at once when that folder or machine changes (another space, or a
   `cd` of the first terminal) and every 10 s while the window is visible (`cx.timer`, never from `render`). Until git
   answers for the shown folder, and outside a repo, the block is hidden (`space.branch` is not used: it is the branch
   of the space's first terminal, which `W` need not be). Click on the branch → right panel + `git-panel.branches`; on `● n` → `git-panel.changes`
   (`layout.show {id:"panel"}`, `layout.select {stack:"panel-body", child:"changes"}`, then the command).
3. **Agents of this profile by status** — `● 2 working · ● 1 needs you · ● 1 done · ◷ 1`; colours from the theme.
   Click on "needs you" / "done" / `◷` → `agent.focus` on the next such agent (cycles). `◷` counts agents whose
   `shared("agent.state")` entry has `cache` `warn`/`expired` (written by `space-tree`). Agents are filtered by the
   window's profile with the same rule as `space-tree`.
4. **Limits of the focused agent's harness** — shown only for a harness that has them:
   - Claude Code (`program.key === "claude"` or `app === "claude-code"`): `❄ .8× → 4h53m · work 1.2× · 🐇1.1× ·
     5h 31% 1h23m · wk 47% 6d19h [→81%]` — the account-wide part of today's Claude status line, same glyphs and colours,
     of that agent's own account. The mode part (`❄ .8× → 4h53m`, the `burn` and `next` segments) is there only inside
     a mode the harness-status-line analyzer has promoted (here an eco window); with no promoted mode, the usual case
     while the analyzer's profile is flat, the block starts at `work`.
   - Focus not on an agent → the last focused agent of this window; none yet → the block is hidden.
   - Other harnesses → hidden for now (Codex shows its own limits natively; Qwen / MiniMax have no limit data).
5. **Palette hint** — as now.

### Data contract with harness-status-line (accepted 2026-11-26)

The Claude status-line script stays the only place that computes and formats limits, burn mode, work, speed and
forecast; the bar only lays out what it gets. Format owner: harness-status-line
([docs/architecture.md](../../../harness-status-line/docs/architecture.md)). Inside Herdr (below) the script writes,
atomically (temp + `mv`), on every fresh computation of the line:

- `/tmp/claude-sl-$UID/terminals/<HC_TERMINAL_ID>.json` — `{"v":1, "t":<epoch>, "account":"<label>", "dir":"<abs
  account cache dir>"}`; `account` is `default` or the suffix after `~/.claude-` (`personal`), `dir` is the account's
  tmpfs cache dir (`/tmp/claude-sl-$UID` for the default account, `…/<ACCT>` otherwise).
- `<dir>/summary.json` — `{"v":1, "t":<epoch>, "account":"<label>", "segments":[{"id", "text", "tone", "tip"}…]}`;
  `id` ∈ `burn` (mode icon + `burn×`), `next` (time to the next mode), `work`, `spd`, `five`, `wk`, `forecast`, in
  display order, each present only when the line would show it (`burn` and `next` only while a mode is promoted);
  `text` without ANSI; `tone` ∈ `none` / `dim` / `good` (green) / `cool` (cyan) / `warn` (orange) / `bad` (red) /
  `mode-eco` / `mode-peak` — the same thresholds as the line, decided by the script; `tip` an optional one-line
  explanation. The script no longer emits `mode-normal`; the bar's `TONE_KEY` keeps it for one release (decision 5 of
  harness-status-line's `docs/analysis-model-a2.md`).

The bar maps the focused agent's address → `terminals/<address>.json` → `summary.json`, so every agent shows the
limits of its own account (`claude` vs `claude-personal`). It reads only local agents for now (a remote space's
agent → block hidden). Older than 10 min → dimmed with the age in the tooltip; older than 1 h → hidden.

### Claude status line inside Herdr (accepted 2026-11-26)

`statusline-command.sh` treats itself as inside Herdr when `HC_TERMINAL_SOCKET` and `HC_TERMINAL_ID` are set (set by
herdr-core in every terminal it runs; observed, not in Herdr's guide) and `HSL_FULL` is not `1`. Then it writes the
two files above and prints only the per-session part: model/effort, `agent:`/`wt:`, `ctx` + `◷` cache TTL,
`t/s [session]`, git, cwd. The account-wide part (burn mode, next mode, work, speed, 5h, wk + forecast) moves to the
bar. Outside Herdr, or with `HSL_FULL=1`, it prints everything as before and writes nothing new. The fallback block
without `rate_limits` stays as is. One script, nothing differs at deploy time.

As built (deviations and additions):
- Agent counts: "needs you" uses `t.done`, "done" the yellow hourglass (`t.working`, as in the sidebar; changed 2026-11-26), `◷` uses `t.blocked` — red stays for the cache, as in the sidebar
  (one constant, `AGENT_COLOR` in `mods/status-bar/status.js`). With nothing to count the block says `N idle` / `no agents`.
- Profile filter: reads `shared("space.owned")` written by `space-tree` + a verbatim copy of `isForeign` from
  `mods/agent-list/foreign.js` (a test keeps the copy identical) instead of re-reading the profile file.
- An account's `summary.json` is written by whichever of its sessions rendered last; a value marked `≥` (stale, from
  that session's last response) can therefore replace a fresher one until another session renders.
- Tests: `ade/herdr/tests/status-bar.test.mjs`; `harness-status-line/tests/statusline_herdr_test.py`.

Not decided: Qwen / MiniMax provider load (`work× spd× day Σ` from the collector's `rt-<host>`) in block 4; remote agents.

## Gotchas (this area)

- A mod's `init` is `init(props, cx)`; `init(cx)` gets the props as `cx` and fails only in the live window — `herdr-app check` passes because `checking()` returns before `cx` is used. Check `herdr-app status` → `errors` after a deploy.
- A tab that changes width (a new status mark) can push the active tab out of view: keep the `on_size_change` → `scroll_to_item(active)` hook for tabs up to the active one.
- Do not read files or run `exec` from `render()` of the tab bar; it re-renders on every pane change.
- A new tab/pane that must not take the owner's focus while testing: use `space.new {focus:false}` / existing tabs, not `tab.select`.

## Tab and session names (built 2026-11-27)

The quick rename by the icon also renames the agent's session, and a rename inside the agent renames the tab. Owner doc: [sessions.md](sessions.md) (design, per-harness table, backend `sessions.py`).

As built (pure logic in `mods/tab-bar/session-names.js`, test `node tests/session-names.test.mjs`; live check pending):
- **Lead agent and its app key.** The tab's lead agent is its first agent pane. Its `sessions.py` app key is `agents()`' `app` for that
  terminal (aliased as `sessions.py`'s `APP_ALIASES`: `claude` → `claude-code`, `qwen-code` → `qwen`, `pi-coding-agent` → `pi`), else the
  program key (`claude`, `codex`, `qwen`, `pi`, `opencode`, `mcode`); an agent outside those six counts as none.
- **Tab → session.** `finishRename` runs `tab.rename` as before; when the lead pane is a known agent with a live rename (`LIVE_RENAME_APPS`: all but opencode,
  whose tab is renamed alone, silently) it then runs
  `sessions.py rename --app A --terminal <lead terminal> --name <the whole name>` (`cx.spawn`, 30 s timeout: `hc send` waits up to 15 s on a draft).
  A failure (exit 1) is a 6 s warning toast "Session not renamed" with stderr; the tab keeps its new name.
- **Session → tab** (`followSessionNames`, every 5 s, not on render): reads `shared("session.names")` (agent-list, every 15 s), maps each
  address to the tab whose lead agent runs there (every space, not only the shown one) and runs `tab.rename` when a name changed to one
  that differs from the tab's `name`. First sight: see below; a null name never renames. Addresses no longer published drop out.
- **Session first sight.** A name seen for the first time for a terminal is only recorded on a tab with a name of its own; a tab without
  one (`named: false`) takes it, so a session resumed in a tab that dropped its name gets it back.
- **Agent exits → the folder** (`trackLinks`, same 5 s timer): a named tab whose lead agent's session has that same name is *linked*
  (a name from the session, or one the tab bar sent). When no agent has run in it for 8 s (`DROP_AFTER_MS`: an agent starting up can
  briefly look like none) it gets `tab.rename {name: ""}`, Herdr's automatic name, and so shows its folder. A link ends when the tab is
  renamed by hand or closed; a name given to a plain shell tab is never linked and stays.
- **No echo.** A rename the tab bar sent is recorded as seen and *pending* until the published name equals what the harness kept
  (`{"name"}` of the rename's output) or 60 s pass; a snapshot older than the rename therefore does not rename the tab back. If the
  harness kept another name (Claude changes a name another live session holds), the tab takes it once published. A failed rename drops the
  pending entry and records the published name as seen.
- ~~Sessions button~~ left of `+` (a popup of `session-panel` for the active tab's agent): **removed** (owner 2026-11-27); the right
  panel's Sessions tab is enough.
- Deviation: the reverse direction runs on a 5 s timer instead of on each render (no commands from `render()`), so a rename inside an
  agent reaches its tab within 15–20 s.
- **Task done mark** (built 2026-11-27, live check pending; design and deviations in [sessions.md](sessions.md#task-done-mark-accepted-2026-11-27-built-2026-11-27)):
  the shown tab has a ✓ button (`mods/workspace-chrome/check.svg`) left of its copy-id button, and the mod command
  `tab-bar.done` toggles the shown tab. Both put `✓ ` before the name the tab shows (the command also takes it off) through the linked
  rename (`renameLinked`: `tab.rename`, then `sessions.py rename --terminal`). It changes only the name: the tab is neither settled nor
  deselected (owner, 2026-11-27; until then setting it also ran `tab.settle {id}`, which put the shown tab away). The mark is set
  only once the tab's lead agent has finished (`done`, `idle`, `sleeping`; `markDoneBlocked`): while it is `working` or `blocked` the
  button is dimmed with the reason as its tooltip, and `tab-bar.done` shows it as a toast instead; removing the mark is always allowed,
  and a tab without an agent is marked as before. The 5 s timer (`followDoneMarks`, before the reverse direction) clears the mark when
  the tab's lead agent works again (`doneToClear`; no arming any more: a marked agent seen `working` was written to after the mark),
  and runs the session renames that wait for an idle-only harness (`IDLE_ONLY_RENAME_APPS`: codex, qwen, mcode) to finish its turn.
  **Archive button** (owner, 2026-11-27): on the shown tab whose name carries the mark (`hasDoneMark`) the ✓ button gives way to an
  archive button (`mods/workspace-chrome/archive.svg`, the removed settle button's icon; tooltip "Archive: close this finished tab and
  archive its session") that runs `tab.close {id}` and, 2 s later (the agent has exited by then), `sessions.py archive` for the tab's
  session ([sessions.md](sessions.md), the Sessions panel's Archive; a failure is a toast). Owner, 2026-11-27: it first settled the
  tab, then only closed it; the point is a real archive. A tab whose session id is not known (no `session.ids` entry) is only closed. The mark is taken
  off by the Sessions panel's "Mark not done", by `tab-bar.done`, or by itself when the agent works again.

## Settled tabs (accepted 2026-11-27, built 2026-11-27)

Owner's choice: option 3, both manual and automatic, using Herdr's own `tab.settle` / `tab.unsettle` (`TabInfo.settled`,
`settled_at`). The state is per screen. Herdr brings a settled tab back by itself when it is shown or when an agent in it needs the person.

- **Manual:** "Settle" in the tab's right-click menu, and a key.
- **Automatic:** settle a tab when its agents are not working or blocked, their last answer was seen (`idle`, not `done`), and nothing
  changed in it for **3 hours** (`changed_at`). Unsettling is left to Herdr.
- **Look:** settled tabs move to the end of the tab bar as dimmed icon-only chips (the tooltip gives the name). A click shows the tab, and
  Herdr unsettles it.
- Not the same as the owner's "task done" mark (the `✓ ` prefix; since 2026-11-27 it no longer settles the tab, owner): that is about the session's task.
  See [sessions.md](sessions.md#task-done-mark-accepted-2026-11-27-built-2026-11-27).

As built (pure logic in `mods/tab-bar/settle.js`, test `node tests/settle.test.mjs`; live check pending):

- **Manual, deviation:** the shipped `menu` has no Settle item and its items are fixed in its code, so a menu item needs a clone of
  `menu` (160 lines to keep in step with Herdr) for one line. Instead the shown tab had a **Settle button** (the archive icon); it was
  **removed** (owner 2026-11-27: its place went to the copy session id button). A tab is settled by the key, by itself (the ✓ mark did too until the owner dropped it, 2026-11-27);
  the right-click menu stays Herdr's. Key: the mod command `tab-bar.settle` runs `tab.settle`
  without an id (Herdr's shown tab). Suggested binding, not in the repo (the owner's `keys.json`): `"global": { "alt-shift-s":
  "tab-bar.settle" }` (alt-shift-s is free in the current keys).
- **Automatic:** every 60 s (a `cx.timer`, not from render) `tabsToSettle` picks the tabs to settle: not settled yet, not their space's
  shown tab (`active`), in a space this window owns (`shared("space.owned")` when it is an array, else every space), with at least one
  agent and none of them `working`, `blocked` or `done` (Herdr's `agents()` status, not `agent.state`), and `changed_at` at least 3 h ago.
  Additions: a tab with no agent is never settled by itself (a shell's output is not a change Herdr records in `changed_at`); a null
  `changed_at` (no change since the app started) counts from the tab bar's start, so after a restart stale tabs settle 3 h later.
- **Look:** settled tabs are drawn after the others (each group in its own order), before `+`: a chip at
  opacity 0.5 (full on hover) with the lead pane's program icon on the variant's tile (a terminal icon for a tab without one), 8 px gap
  before the first chip, tooltip `<name> · settled — click to show`. A click runs `tab.select {id}` (Herdr unsettles it); a right-click
  opens the same menu as a tab; chips take no part in dragging. The active-tab scroll index counts in the drawn order.

## Copy session id (built 2026-11-27)

Owner's decision (2026-11-27): the shown tab's settle button gives way to a **copy session id** button; the tab's buttons are now
✓ (task done; an archive button that closes the tab and archives its session once it is marked, owner 2026-11-27), copy id, `×`.

As built (pure logic `sessionIdOf`, `copyIdTip` in `mods/tab-bar/session-names.js`, test `node tests/session-names.test.mjs`; live check pending):
- **Source:** shared `session.ids` = `{address: {app, id}}`, a new key written by `agent-list` after each snapshot (15 s) from
  `sessions.py snapshot`'s new `ids` (only terminals whose session is known); `session.names` keeps its shape. The id is the one
  `sessions.py` resolves for the open session (Claude's session uuid, Codex's thread id, …), the same form the Sessions panel's rows copy
  (`list`'s `id`; an open row is matched on it).
- **Which id:** the tab's lead agent pane's terminal; the entry counts only when its `app` equals the pane's app key (`appKeyOf`), so an
  agent just swapped in the terminal (the snapshot can be 15 s old) gets no stale id.
- **Shown** only on the active tab with a known id: no agent, an agent outside the six apps, or a session not resolved yet (Codex, Qwen,
  pi write their file on the first message) means no button.
- **Click:** `cx.write_to_clipboard(id)` (the whole id, as the Sessions panel); the icon (`mods/tab-bar/copy.svg`) turns green
  (`t.ansi2`) for 1.5 s and the tooltip reads `Copied session id <id>` (before: `Copy session id` + the id).

## Tab drag (built 2026-11-27)

Owner's decision (2026-11-27): the drag that reorders tabs shows what it does. The mod's own handler, not Herdr's: a press on a
tab and a release elsewhere ran `tab.move {id, index}` with no feedback.

As built (pure logic `mods/tab-bar/drag.js`, test `node tests/tab-drag.test.mjs`; live check pending):
- **Start:** a press on a tab is recorded (shown index, id, window x, x inside the tab); the bar then follows the pointer anywhere in
  the window (`on_window_mouse_move`, attached only while a press is held) and the press becomes a drag after 4 px (`DRAG_START_PX`).
  A press on the icon or the rename field never drags (as before).
- **Look:** the dragged tab is dimmed (opacity 0.35); a **ghost** (its icon on the variant's tile and name, accent border, shadow)
  follows the pointer along the bar where it was grabbed (an absolute child of the bar: gpui-kit has no drag preview for a mod's own
  elements, so the ghost stays inside the tab bar's block); the cursor is a closed hand.
- **Insertion marker:** a 2 px vertical bar in `t.accent` in the gap where the tab will land: the left half of a tab is the gap before
  it, the right half the gap after it (`dropSlot`). It is not drawn in the two gaps beside the dragged tab (no move).
- **Settled chips** are not drop targets (they were not before): a pointer over them means after the last tab (`clampSlot`).
- **Drop:** the release anywhere in the window (`on_window_mouse_up`) runs `tab.move {id, by}` (`moveBy`); `by` counts the tabs that
  are not settled, as `tab.next` does, so settled tabs between them in Herdr's order do not shift the result (the old `index` counted
  them). A release where nothing reports it ends the drag on the next pointer move without the button. A plain click still selects.

## Moving tabs by key (built 2026-11-27)

Herdr's own `tab.move {by: -1 | 1}` (skips settled tabs, wraps) is used directly; no mod command. The repo does not manage
`keys.json` (only `herdr_profile.py launch` rebinds the profile keys), so the binding is the owner's; suggested, free in the current
keys and next to `alt-left/right` (`pane.go`) and `alt-shift-h/l` (`pane.swap`):

```json
"global": {
  "alt-shift-left":  { "command": "tab.move", "args": { "by": -1 } },
  "alt-shift-right": { "command": "tab.move", "args": { "by": 1 } }
}
```

## Our own + menu (accepted 2026-11-27, built 2026-11-27)

Owner's choice (1). The tab bar's `+` opens the shipped `new-menu` popup (Terminal, the agents, New space, worktrees). That popup
runs `tab.new {space, argv}` with no folder, so a new tab starts in the focused pane's folder. Its "New space" asks no folder.

- The menu is cloned into `mods/add-menu` with `mod.clone` (Herdr rewrites the clone's asset prefixes). The header says which Herdr
  version it was cloned from.
- `tab.new` gets `folder: W(space)`, the space's working folder ([left-panel.md](left-panel.md) "Working folder of a space"),
  through the same `working-folder.js` copy as the other mods.
- "New space" asks for the folder first, as in `space-tree` (`pickFolder`, then `space.new {folder}`; cancelling creates nothing;
  a remote machine works as before).
- Everything else behaves as in the shipped menu. The tab bar's `+` opens `add-menu`.

Built as `mods/add-menu` (Herdr 0.1.18 `new-menu`; pure logic in `menu.js`, test `node tests/add-menu.test.mjs`); `herdr-app check`ed,
not yet tried in the running app. The tab bar's `+` opens `add-menu` (switched 2026-11-27).
Deviations from the design above:
- **Copied, not `mod.clone`d.** `mod.clone` needs a running window; the shipped `new-menu` has no `mods/new-menu/` asset path and
  opens no overlay of its own, so a plain copy is what the clone would be. `mod.json` records `cloned_from`.
- **`W` with its git toplevel** (`workingRoot`, as the dock does): read when the menu opens, at once without the toplevel and a
  moment later with it, so a click right after opening may use the terminal's own folder. On a remote space `W` is a path on that
  machine and goes to `tab.new` as is. No `W` (home) leaves the start folder to Herdr.
- **An agent starts through `bash -ic 'exec "$0" "$@"'`** on this computer (added 2026-11-29, `menu.js projectEnvArgv`), so
  `~/.bashrc` loads the project's `.env` (README "Project .env"); a remote space gets the agent's argv as is.
- **"New space" keeps the popup open while the picker is up** and closes it once the picker answers: closing a mod copy cancels its
  pending calls, so closing first (as the other rows do) would lose the pick. A second click while picking does nothing. A picker
  that fails creates a space with no folder (`space.new {machine: ""}`), as `space-tree` does; a remote space's machine gets
  `space.new {machine}` with no picker.
- **Own agents cache key** `add-menu.agents` (the shipped one is `new-menu.agents`): one writer per shared key.

## Two tabs side by side (accepted 2026-11-27, built 2026-11-27)

Owner's choice 2026-11-27 ("по рекомендации"). The main area shows the active tab as before plus a **companion**: another tab of
the same space beside it (right) or under it (down), with a boundary that drags. Without a pair the companion is hidden.

- **What the companion shows.** The other tab's terminals as layout terminal blocks (`{terminal: addr}`), arranged as that tab
  splits them (rows and columns, their weights), in one card like a pane of the main area (10 px radius, focus ring in `accent`)
  under a 30 px header (owner, 2026-11-27; the first build had a card per terminal and no header). Mod panes of that tab are left out. The arrangement comes from the machine's Herdr document (`hc connect`, `doc.get
  {name: "herdr-app"}`: each tab's pane tree), read again every 10 s and whenever the tab's terminals change. That document is
  not a documented API: when it cannot be read, does not parse, or does not hold exactly the tab's terminal panes, the companion
  shows the tab's lead terminal (first agent pane, else first pane) alone.
- **Choosing.** (a) Ctrl+click on a tab in the tab bar shows it beside (Cmd+click on macOS); Ctrl+Shift+click shows it below.
  Ctrl+click on the companion again changes only the direction. It is neither a select nor a drag. (b) Without a pair, the pane
  header's split right / split down buttons open a popup listing the space's other tabs (icon and name as in the tab bar; the
  current companion is marked "shown"); a pick shows that tab beside / below; "Separate the tabs" ends the pair. The buttons no
  longer split a new shell (owner: not needed) and show only when the space has another tab; the split keys in `keys.json`
  still split. The main area's pane header keeps its zoom and close buttons.
- **Controls in the pane headers** (owner, 2026-11-27). With a pair, the main area's pane header and the companion's header carry
  the same controls as the chips: the split right / split down buttons are the two orientation buttons (the current one in
  `accent` swaps places, the other turns the pair) and a third button, *Separate the tabs* (`tab-bar/unlink.svg`), ends it. The
  companion's header shows the companion tab's name (its own name, else its lead pane's agent or title), folder and status, and
  has no zoom or close; a click on it focuses the companion.
- **Controls on the chips** (owner, 2026-11-27). The shown tab and the companion each carry two orientation buttons, 14 px:
  *side by side* (`split-right` of `pane-header`) and *stacked* (`split-down`). The current orientation's button is in `accent`,
  the other dim. The current one **swaps places** (the companion becomes the shown tab, the shown tab the companion; the only
  swap there is); the other **turns** the pair (right ↔ down), places kept. The companion's chip has an `accent` border and an
  `accent` tint, and a *Separate the tabs* button (`tab-bar/unlink.svg`: two panes pulled apart) that ends the pair.
- **A fixed pair, no swap on clicks** (owner, 2026-11-27, replacing the first build's swap: the owner wants the pair to stay
  where it was put; swapping on a click was unwanted). A plain click on the companion's chip leaves the shown tab and moves the
  focus to the companion block (`pane.focus {terminal: <its lead terminal>}`, which prefers the visible layout terminal block).
  When the companion becomes the shown tab some other way (sidebar, keys, agents list), the main area shows it alone and the
  companion slot is hidden (a terminal is never shown twice); the pair is kept, its chip shows a dim orientation mark and
  *Separate*, and the companion comes back beside the next tab shown. Showing a third tab keeps the companion as it is.
- **Not when another window shows it** (owner, 2026-11-27). A terminal has one size wherever it is shown, across windows too:
  if window B shows a tab as its shown tab while window A shows it as a companion, B's text reflows to A's companion width.
  So a companion that is the shown tab of another live window is not shown: the companion slot holds a placeholder instead,
  a copy of `tab-bar` with props `{held: {window}}` (a layout mod block, like the picker), saying "Open in window <profile>".
  The companion's chip shows a red `!` mark with the tooltip "Also open in window <profile>: shown there, not here (one
  terminal has one size)". A click on that chip selects the tab here like any tab (the owner asked for it). The pair is kept,
  and the companion comes back by itself once the other window shows another tab (next poll). The reverse case (this window's
  shown tab is another window's companion) is that window's to handle by the same rule.
- **Pruning.** The pair goes when its tab is closed, when it has no terminal pane left (its terminals ended) or when its space
  is closed. A space of another machine that is not listed (offline) keeps its pair.
- **Per space.** On a space switch the companion shows that space's pair or hides. An auto-settle never settles a companion. A
  space another profile's window owns (`space.foreign`) shows no companion here: a terminal has one size wherever it is shown.

State: `shared("tab-bar.split")` = `{spaceId: {tab: <companion tab id>, dir: "right" | "down"}}`, one writer: `tab-bar` (its bar,
and its popup copy, the tab picker); `pane-header` only reads it (which buttons to draw). The other tab of the pair is always the
space's shown tab, so it is not stored.
Herdr has no place for this (principle "Herdr's own state first", [../AGENTS.md](../AGENTS.md)): a tab has no "shown beside"
field and the layout's `{tab: "active"}` block shows only the active tab; the arrangement itself is read from Herdr, never copied.

Other windows: what another window shows is **read from Herdr's own state**, never copied: every app home has Herdr's
`view.json` (`{active: <space id>, spaces: {<space id>: <shown tab id>}, ...}`), so a window's shown tab is
`view.spaces[view.active]` (checked against `herdr-app status` of all three windows on 2026-11-27). The homes are the main one
(`~/.config/herdr-app`) and every folder of `~/.config/herdr-app/ai_env/profiles/` (as `herdr_profile.py` finds them), minus this
window's `appHome()`; a window's name is the main home's `profile.name`, else the profile folder's name
([profiles.md](profiles.md#profiles-on-disk)). **Liveness:** a home counts only while its window runs, i.e. while
`<home>/herdr-app.sock` accepts a connection (Herdr's per-home socket, the one `herdr-app status` talks to; a stale socket file
of a crashed window refuses). `herdr_profile.py` asks `herdr-app status` instead, too slow for a poll; `view.json`'s mtime was
rejected (an idle window does not rewrite it). Cost: nothing while the shown space has no pair; with one, a `python3` probe of
the sockets every 10 s and a `readTextFile` of each live window's `view.json` every 3 s, from the pair poll, never from
`render()`. A failed probe counts as no other window (the companion is shown as before).

Built: pure logic in `mods/tab-bar/pair.js` (pair transitions `openPair` / `closePair` / `swapPair` / `setDir`, the pair
controls `pairAction` (one per command of `PAIR_COMMANDS`), `companionState`
(shown, shown alone, held by another window), `shownTabOf` / `windowName` for the other windows, the document → tree, tree →
layout nodes (`toNode`, the card with its header `companionNode`), the placeholder node; test `node tests/tab-pair.test.mjs`), the picker view in `mods/tab-bar/picker.js`, the poll and the layout writer in `mods/tab-bar/main.js`,
the header in `mods/pane-header` (which buttons: `pair-buttons.js`, test `node tests/pane-header.test.mjs`).
Pair controls (2026-11-27): the chips' buttons and the pane headers' run one handler, `pairDo` in `tab-bar/main.js` →
`pairAction`. The headers reach it through `tab-bar`'s mod commands, which take no arguments and act on the shown space:
`tab-bar.pair-right`, `tab-bar.pair-down` (an orientation button: without a pair shown beside, the tab bar opens the picker at the
pointer; with one, the current orientation swaps, the other turns), `tab-bar.pair-swap`, `tab-bar.pair-turn` (to the other
orientation), `tab-bar.pair-separate`. Herdr delivers `run("<mod>.<command>")` to that mod's `nextCommand()` in its shown copies
(`herdr.d.ts` `run`; Herdr's AGENTS.md: "reaches shown copies only"); only the bar copy listens (the picker and placeholder copies
return before the loop), and the bar is always shown. No new shared key. The companion slot's child `<slot>-view` is now a
column card: a 30 px block `{mod: "pane-header", props: {companion: true}}` (`<slot>-view-head`) above the terminals
(`<slot>-view-body`; inside the card the terminals are bare blocks, a split has a 1 px divider instead of an 8 px gap). The
placeholder child (`{held}`) is unchanged. Layout: `main` keeps its id (its saved weight in `layouts/.state/` stays); the slots
`companion-right` and `companion-down` are stacks whose one child is the companion, written like the dock's stack
(`writeTextFile` with compare-and-swap, never `layout.set`; the slot's own id, size and look stay the layout's).
`herdr_sync.py` keeps both slots' run-time part on deploy and compares them as a hidden empty stack (test in
`tests/herdr_sync_test.py`). `herdr-app check`ed on a scratch home; not yet tried in the running app.
Differs from the design:
- **Two fixed slots instead of one container whose type flips** between row and column: the deploy keeps each slot's run-time
  part whole, and each direction remembers its own boundary.
- **The picker is a popup copy of `tab-bar`** (`openOverlay({mod: "tab-bar", props: {pick: {dir, space}}})`), not a mod of its
  own: mod commands carry no arguments, and a separate mod would need a second key to hand the pick to the tab bar.
  Owner report 2026-11-27: a pick there did not change `tab-bar.split` (Ctrl+click did). First guess: the popup wrote the key and
  closed itself in the same click (closing a copy cancels its pending calls); since then it closes only once `tab-bar.split`
  holds the pick (checked every 50 ms, the write repeated, at most 1 s). The owner then reported the header's split buttons still
  did nothing. **Cause not confirmed** (no live instrumentation was possible from the repo): the picker's own path was run
  under node with stubbed `herdr` / `gpui-kit` modules (a pick writes `tab-bar.split` and closes the popup), and a popup that
  writes a shared key and closes in one click works in the same windows (agent-list's sort menu wrote `agents.sort`), so the
  loss is most likely in the header, not in the write. The header's button let the press through (it stopped only the click),
  so the press reached the pane frame under it (pane focus, the move grip) before the popup opened from the header copy;
  and the popup, unlike Herdr's own popups, did not take the keyboard. Changed so neither can matter: the header's buttons stop
  the press too and only run `tab-bar.pair-right` / `pair-down`; the tab bar's own copy opens the picker; the picker takes the
  keyboard (`focus_handle`, Escape closes) as Herdr's menus do. Live check: `herdr-app do tab-bar.pair-right` must open the
  picker, and a pick must put the pair into `shared.json` → `tab-bar.split` of that window's home; then the same from the header.

Live check, and what the API leaves open:
- The swap button writes the pair and selects the old companion at once; Herdr reads the layout file a moment later, so the
  swapped terminal may be on screen twice for that moment (one PTY size).
- The placeholder slot keeps the slot's saved size (its size is the layout's own), so "small" is only its text.
- A remote space's tab ids in another window's `view.json` are assumed to carry the same `machine/` prefix as `spaces()`;
  untried.
- Clicking a companion block focuses it (Herdr); while it has the keyboard, implicit pane commands (split / close / zoom keys)
  fail. Nothing is done about it beyond the companion's own controls.
- A terminal that ends inside a block is not documented; the poll prunes the pair once the tab loses its last terminal pane.
- `hc` must be on the PATH Herdr's `exec` sees, else the companion shows the lead terminal only. A remote space's document is
  asked for with `on: <machine>`; untried.
- The first deploy of this layout starts with both slots hidden; the next poll (1 s) writes the shown space's pair. Later deploys
  keep what the slots show.
