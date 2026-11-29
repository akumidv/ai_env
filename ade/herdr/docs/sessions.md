# Agent sessions: names, the session list, archive and delete

Rules and design procedure: [../AGENTS.md](../AGENTS.md). Status: **accepted** by the owner 2026-11-27 (choices below), being built.
This doc owns the session features. The tab bar's half is described in [central-window.md](central-window.md), the panel half in
[right-panel.md](right-panel.md), and the snapshot and resume after a restart in [left-panel.md](left-panel.md) ("Resume after a restart").

## What the owner gets

1. **One name for a tab and its session.** The quick rename by the tab icon also renames the agent's session, with the whole name,
   marker included. A rename made inside the agent (`/rename`, `/name`) renames its tab.
2. ~~Sessions button in the tab bar~~ — **removed** (owner 2026-11-27): it was built (a popup of one agent's sessions in the tab's
   folder) and then dropped; the right panel's Sessions tab is enough.
3. **Sessions tab** in the right panel, next to Changes and Files: every session of every harness, grouped by project folder,
   filtered by agent, this project or all, archived or not. Each row can be opened, renamed, archived and deleted.

## Owner's choices (2026-11-27)

- Variant A: renaming a tab renames the session too. The name goes over in full, marker included.
- Rename a closed session in its harness's own store, by the harness's own means where one exists. Where none is safe (opencode, MiniMax
  keep it in SQLite), the rename is not offered.
- A rename inside the agent renames its tab (the reverse direction).
- Archive: the harness's own archive wherever it has one (Codex, Claude Code, Qwen Code, opencode; owner 2026-11-27), ours only where
  it has none (pi, MiniMax). Archived sessions stay visible behind a switch.
- Delete: offered for every session, **always** after a confirmation (owner: mandatory) — no "don't ask again", no shortcut
  that skips it; `sessions.py delete` refuses without `--confirmed`, which only the confirmation's OK passes.
- The panel tab is built; the tab bar's Sessions button and its popup were built and then removed (owner 2026-11-27).

## Per-harness facts (checked 2026-11-27 in the installed versions)

| App key | Live rename (paste + Enter) | Name at start | Name stored (manual only) | Rename a closed one | Archive | Delete | Open by id |
|---|---|---|---|---|---|---|---|
| `claude-code` 2.1.332 | `/rename <name>`; runs even while working; ≤200 code points; a name another live session holds is changed by Claude | `--name` | last `{type:"custom-title"}` in the transcript's tail (an empty one clears it), else `<project dir>/<id>/custom-title.json` | `claude -p --bare --resume <id> "/rename <name>"` — checked: no login, no model turn, no hooks; it appends what an interactive `/rename` appends | **native** `<project dir>/<id>/archived.json` `{archived, at, by:"cli"}` (0600), as Claude's `/resume` writes it; `/resume` hides archived sessions unless shown, and a prompt typed after `at` unarchives | move to our trash | `claude --resume <id>` |
| `qwen` 0.28.7 | `/rename <name>`; ≤80 characters, a longer one is refused (we then rename the tab only); idle only | — | the last `custom_title` record of the chat (source `manual`; an `auto` one is a title, not a name), else `<chats>/<id>.title.json` `{version: 1, displayName, source}` | what Qwen's `renameSession` writes: the record (child of the last conversation record) + the sidecar; refused for daemon-managed chats | **native** as Qwen's `archiveSessions` does it (no CLI: only its daemon and UI): under `<id>.jsonl.archive-generation.lock`, a new `<id>.jsonl.archive-generation`, then the chat and its sidecars move to `<chats>/archive/` (and back); checked: `qwen sessions list` drops it and lists it again | move to our trash | `qwen --resume <id>` |
| `pi` 1.6.0 | `/name <name>`; runs even while working | `--name` | last `{type:"session_info", name}` line of the session file (`docs/session-format.md` of pi) | append a `session_info` line in that format | ours | move to our trash | `pi --session <id>` |
| `mcode` 0.7.9 | `/rename <name>`; idle only | — | SQLite `local_runtime_sessions.title` with `titleSource: manual` in `extra_data_json` — also set for a title given at creation (62 of 63 local sessions), so most sessions count as named; store `${MINIMAX_DATA_DIR:-${MAVIS_DATA_DIR:-~/.minimax}}/v2/sqlite/runtime-state.sqlite` | not offered (SQLite) | ours | not offered (no CLI) | `mcode --session <id>` |
| `codex` 0.171.0 | `/rename <name>` on one line (owner's test 2026-11-27: title and index updated at once); sent idle only (not checked while working) | — | `~/.codex/session_index.jsonl` `thread_name`, SQLite `threads.name` | app-server `thread/name/set` — checked on a scratch `CODEX_HOME`: no login needed, index and `threads.name` updated, the rollout untouched | **native** `codex archive` / `unarchive` (moves the rollout to `archived_sessions/`) | **native** `codex delete --force` (without `--force` it asks on a terminal) | `codex resume <id>` |
| `opencode` 1.19.4 | not possible (the command only opens a dialog) | — | none we can tell apart (auto titles replace only the default title; the default `New session - <time>` is shown, not taken as a title) | not offered (SQLite) | **native** through opencode's own API: `PATCH /session/<id>` `{time: {archived: <ms>}}` (0 = unarchive) on a short-lived `opencode serve --pure` on 127.0.0.1 (basic auth with `OPENCODE_SERVER_USERNAME`/`PASSWORD`, else a random password); checked on a scratch `OPENCODE_DB`; we never write its SQLite | **native** `opencode session delete` | `opencode --session <id>` |

Listed like the harnesses' own pickers list them: Claude leaves out transcripts whose first `entrypoint` is `sdk-cli`/`sdk-ts`/`sdk-py`
(`claude -p`, SDK runs: about 80 % of the transcripts here) and daemon sessions; Codex lists sources `cli` and `vscode` (not `codex exec`,
sub-agents or reviews). Empty sessions (never got a prompt) are listed (owner 2026-11-27) with `empty: true` and the title `(empty)`
unless they have a name: Claude/Qwen/pi — no user message (and no name); Codex — no first message, title or name; opencode — no row in
its `message` table; MiniMax — no title.

Terminal titles are not used for names: Claude puts its auto topic there when there is no name, and Codex and MiniMax build theirs from
config. Names come from the stores above.

## Design

### Backend: `mods/agent-list/sessions.py` (one owner of the per-harness table)

New commands next to `snapshot` / `restore`. Output is JSON on stdout. A failure exits 1 and its message goes to stderr.

- `list --home <appHome> [--app A]… [--cwd DIR] [--config-dir C]`, giving `{"sessions": [Session]}`, newest first. Every session of the given apps (all six by default); `--cwd`
  keeps those whose folder is DIR; `--config-dir` keeps Claude's of that config dir. Each item is a Session:
  `{app, id, title, name, cwd, updated, config_dir, archived, archive: "native"|"ours", open, can: {rename, delete}, resume, empty}`:
  - `title` is what to show: the name, else the harness's auto title, else the first prompt (one line, ≤120 chars), else `id[:8]`;
  - `name` is the manual name or null;
  - `updated` is epoch seconds;
  - `config_dir` is Claude's config dir (`~/.claude`, `~/.claude-personal`, …), else null;
  - `open` is the terminal address running it, from every profile's snapshot in `ai_env/sessions/*.json`, or null;
  - `resume` is the shell line that opens it: `cd <cwd> && [env] bash -ic 'exec "$0" "$@"' <agent> <resume args>`, built the way `resume_command` builds it.
  Claude sessions are listed from every config dir (`~/.claude`, `~/.claude-*` with a `projects/` folder). Reads are read-only;
  stores are opened read-only (SQLite `mode=ro`); a cache keyed by file size + mtime in `ai_env/sessions/index.json` keeps
  repeated lists fast.
- `rename --app A (--terminal T | --id I [--config-dir C]) --name N` gives `{"ok": true, "name": <the name the harness kept>}`.
  - With `--terminal` (an open session), it pastes the live command with `hc send`, never `--force`, so a blocked agent, one with a
    question on screen, is not typed into. Where the table says idle only, it first reads the terminal's status (`hc get`): `idle` or
    `done` (finished, not looked at yet) goes on, anything else is refused with "the agent is busy (<state>)"; `hc send --if idle` is
    not used because it refuses `done`. `hc send` waits while a draft is in the prompt;
    after 15 s it gives up with "a draft is in the prompt".
  - With `--id` (a closed session), it uses the table's closed-session way.
  - Control characters are dropped; the name is trimmed.
- `archive` / `unarchive --app A --id I [--config-dir C]` use the harness's own archive (table), else our store
  `ai_env/sessions/archive.json` = `{<app>: {<id>: <epoch archived>}}` (pi, MiniMax). Entries our store got for the other harnesses before
  their own archive was used still show as archived; the next archive moves such an entry to the harness, an unarchive clears both.
- `delete --app A --id I [--config-dir C]` refuses an open session. It uses the native command where one exists (Codex,
  opencode); otherwise it moves the session's files into `ai_env/sessions/trash/<app>/<id>/` (recoverable by hand) and drops the
  archive entry.
- `prune [--app A]… [--cwd DIR] [--days 90] [--confirmed]` (owner 2026-11-27) deletes the clutter. Candidates are the sessions `list`
  gives (same filters) that are not open and are either empty (reason `empty`) or archived with no activity for `--days` days (reason
  `archived-old`; the time the harness archived it when known — Claude's `at`, Codex's `archived_at`, opencode's `time_archived`, Qwen's
  archive-generation file, our archive.json's epoch — else `updated`).
  - Without `--confirmed` nothing changes: `{"candidates": [{app, id, title, reason, updated, cwd, config_dir, can_delete}],
    "counts": {"empty", "archived-old", "skipped"}}` (a candidate that cannot be deleted, MiniMax, counts as skipped).
  - With `--confirmed` it lists the candidates again and deletes each deletable one through `delete` (the harness's own delete, else our
    trash): `{"deleted": n, "skipped": k, "failed": [{app, id, error}]}`.
- `snapshot` adds `name` (the manual name, or null) to each terminal entry, and prints `names` = `{<address>: name|null}` in its result,
  and `ids` = `{<address>: {"app", "id"}}` for the terminals whose session is known (2026-11-27, for the tab bar's copy button).
- `mcode` joins `AGENTS` (key `mcode`, program `mcode`, `--session <id>`), so restore covers it too.

### Backend as built (2026-11-27)

- `list` reads Qwen chats from `chats/` and `chats/archive/`, Claude's `archived.json` and opencode's `time_archived` (read-only);
  rename and delete find an archived Qwen chat too.
- `delete` refuses without `--confirmed` ("delete needs --confirmed"); `{"ok": true, "trash": <folder>|null}`. The trash folder holds the
  files (Claude: the transcript and its `<id>/` folder; Qwen: `<id>.jsonl` and its `<id>.*.json` sidecars; pi: the session file) and
  `where.json` (where each came from); a second delete of the same id gets `<id>-<epoch>`. MiniMax: refused.
- `rename --id` refuses a session that is open ("rename it there (--terminal …)"); Qwen names over 80 characters are refused live and
  closed. A closed Claude rename runs in the session's folder (home when it is gone) with `CLAUDE_CONFIG_DIR` set and without the
  terminal's `HC_TERMINAL_ID` / `CLAUDE_CODE_*` variables; the name returned is the one Claude wrote back.
- `list` reads Claude's transcripts as Claude does (the first and last 64 KiB), Qwen's last `custom_title` anywhere in the chat, pi's
  whole file, and the SQLite stores read-only; `index.json` = `{version: 2, files: {<path>: {key: [size, mtime…], info}}}` (a cache of another version is read again) (the key
  includes the title sidecar). Measured on this machine: about 1 400 sessions listed, 2.5 s cold, 0.2 s warm. A store that cannot be
  read is skipped with a line on stderr. `--home` is accepted on the new commands but not needed (the state root is the main home's).
- Store locations follow the harnesses' variables (`CODEX_HOME`, `QWEN_HOME`, `PI_CODING_AGENT_DIR` / `_SESSION_DIR`, `OPENCODE_DB` /
  `XDG_DATA_HOME`, `MINIMAX_DATA_DIR` / `MAVIS_DATA_DIR`; Claude: `~/.claude` and `~/.claude-*` with `projects/`); in a snapshot the
  agent's own values are used. `CLAUDE_BIN`, `CODEX_BIN`, `OPENCODE_BIN`, `HC_BIN` override the programs (tests).
- Tests: `python3 -m unittest tests/herdr_sessions_test.py` (fake homes, fake `hc`/`claude`/`codex`/`opencode`).

### Reverse direction (a rename inside the agent renames its tab)

`agent-list` publishes the snapshot's names after each snapshot (15 s): `setShared("session.names", {<address>: name})`, and, as a
separate key so the names keep their shape, the session ids: `setShared("session.ids", {<address>: {app, id}})` (owner 2026-11-27;
one writer, agent-list; read by the tab bar's copy button, [central-window.md](central-window.md#copy-session-id-built-2026-11-27)). The tab
bar remembers the last name it saw per terminal. The first sight is only recorded. When the name changes to one that differs from the
tab's name, it runs `tab.rename`. A rename it sent itself is recorded as seen first, so it does not echo back. If Claude changed the
name it sent (a collision), the tab takes Claude's.

### UI: one mod `session-panel`, the right panel

- **Panel**: stack child `sessions` of `panel-body` (`my-main.json`), third item "Sessions" in `panel-tabs`.
  - Header: agent filter chips (only agents with sessions), "This project" / "All" (the project = Files' location: the
    space's working folder), "Archived" switch.
  - Rows grouped by project folder.
  - A click on an open session focuses its terminal (`agent.focus`).
  - The list refreshes on show, after an action, and every 30 s while shown.
- ~~Popup~~ from the tab bar's Sessions button: removed with the button (owner 2026-11-27).
- **Row**: agent icon (the config-variant tile for Claude variants), title, age. On hover:
  - ✎ renames inline; the open session of a tab renames by `--terminal`, and the tab follows through the reverse direction;
  - 🗄 archives, or ↩ unarchives in the archived view;
  - 🗑 deletes after the shipped `confirm` overlay.

  An action that `can` forbids is dimmed, with a tooltip saying why.
- **Opening a session**: `tab.new {space: <active>, folder: cwd, name: <name if any>, argv: ["sh", "-lc", resume]}`.

### Tab bar

- ~~The Sessions button left of `+`~~: removed (owner 2026-11-27).
- `finishRename` runs `tab.rename` as today. If the lead pane is an agent, it then runs `sessions.py rename --terminal`, and a failure
  shows a short toast; the tab keeps its new name either way.
- The shown tab's copy button copies its lead agent's session id from `session.ids`, the same id a Sessions row copies
  (owner 2026-11-27; [central-window.md](central-window.md#copy-session-id-built-2026-11-27)).

### UI as built (2026-11-27, live check pending)

`mods/session-panel/` (logic `session-list.js`, test `node tests/session-panel.test.mjs`) and the tab bar's half
(`mods/tab-bar/session-names.js`, test `node tests/session-names.test.mjs`; details in [central-window.md](central-window.md)).
Deviations and choices made while building:
- **Delete through the shipped `confirm`.** Its command takes no arguments, so a 🗑 click writes shared `session-panel.delete`
  `{app, id, config_dir, by, at, done}` and opens `confirm` (title, agent, folder; trash vs the harness's own delete) with the command
  `session-panel.delete`. The copy that asked runs `sessions.py delete … --confirmed`; another shown copy runs it only if the asker has not
  taken it within 400 ms (the asker was gone under the dialog); a request older than 2 min or already done is ignored.
- **Panel = the current folder** (owner's change 2026-11-27, replaces "grouped by project folder" and "This project / All" above): the
  sessions of every harness whose folder is the current one or inside it, the Archived switch flips them. They are grouped by harness
  (owner, 2026-11-27): one collapsible section per agent (header: chevron, icon, name, count; Claude split per config dir, named by its
  variant, only when the sessions span several), newest first inside, sections ordered by their newest session; the folded sections are
  kept in localStorage `session-panel.prefs.collapsed`. The agent chips are gone: folding a section does what the filter did.
  Rows sit 14 px in under their section header.
- **Views: This folder | All** (owner, 2026-11-27; `session-panel.prefs.view`). *This folder* is the view above. *All* shows the sessions
  of every folder (the same list, without the folder filter) as a folder tree (`folderTree`): path segments from the root, home as `~`,
  a chain of folders with one child and no sessions of their own joined into one node (`~/workspace/acme/app` → `provider`,
  `beta`); a folder row shows its subtree's count and newest age; siblings ordered by their newest session; a folder's
  sessions (newest first, indented by depth, the agent icon naming the harness) come before its subfolders. Folders fold with their
  chevron (`session-panel.prefs.folders` = `{folder: open}`; by default only the top level is open), and only open folders' contents are
  drawn (`flattenTree`), which keeps a long history cheap instead of a virtual list. The current folder ("This folder") is Files' location:
  the active space's working folder `W` ([left-panel.md](left-panel.md#working-folder-of-a-space-accepted-2026-11-27-built-2026-11-27):
  the folder the space was made with, else its first terminal's git toplevel or folder; `workingRoot` in `working-folder.js`, a copy
  of the right panel's), whatever pane has focus; a remote space has none (sessions are this computer's). A change of space or of
  `W` lists again.
- **Session ids**: every row shows the first 8 characters of the id in the terminal font, dim; a click copies the whole id
  (`cx.write_to_clipboard`) and the id reads "copied" for 1.5 s; its tooltip is the whole id.
- **Folders and config dirs compare as absolute paths** (`normalizeDir`: `~` = home, no trailing slash), so `~/.claude…` and
  `/home/…/.claude…` from the backend both match.
- **Rename**: Enter saves; Escape or a click elsewhere cancels (the tab bar's quick rename saves on blur; a session rename reaches
  another program, so only Enter does). An open session is renamed with `--terminal`.
- The panel lists all sessions once and filters on the client.
  A pane on another machine has no current folder here (sessions are this computer's), and opening a session from a remote space is
  refused with a toast.
- **Agent exits**: a tab named after its session (the name last seen or sent for its terminal) loses the name 8 s after its agent
  exits (`tab.rename {name: ""}`), and an unnamed shell tab shows its folder (`…` + the last 22 characters, `~` for home). A resumed
  session's name reaches its unnamed tab on first sight. Names the person gave plain shell tabs stay. Logic: `trackLinks`, `shortPath`,
  `followNames` in `mods/tab-bar/session-names.js`.
- **Empty sessions** (`empty: true`, title "(empty)") are listed dimmed with an "empty" mark and act like the others.
- **Prune** (panel header, scissors) follows the view: *This folder* prunes the current folder (`--cwd`), *All* every
  folder (no `--cwd`; the dialog says "in all folders" and lists the count per folder, the 10 biggest + "… (N more)", from the candidates'
  `cwd`; no folder list when the backend's candidates carry none). The dry run: `sessions.py prune --home <appHome> [--cwd <current folder>] --days 90`
  fills the shipped `confirm` dialog: "Delete N empty sessions and M archived sessions older than 90 days in <folder>?", the count per
  agent, "K skipped (cannot delete: …)" and which agents delete permanently (codex, opencode) vs our trash. Nothing to delete is a toast
  "Nothing to prune", not a dialog. OK runs the same arguments with `--confirmed` (through shared `session-panel.prune` {cwd, by, at, done},
  as delete does), then a toast "N deleted, K skipped, F failed" (the first failures listed) and a fresh list. The button is disabled
  without a folder or while a prune runs; whether there are candidates is known only on click. Logic: `pruneArgs`, `pruneSummary`,
  `pruneReport` in `session-list.js`.
- **Tab rename → session** only for apps with a live rename (`LIVE_RENAME_APPS`: claude-code, codex, qwen, pi, mcode); an opencode tab
  is renamed alone, without a call or a toast. A double-click on a tab name starts the same inline rename as the icon.
- **Open vs not open** (owner, 2026-11-27): an open session has foreground text and a green "● open" mark whose tooltip names
  "<space> / <tab> — click to go there" (a click focuses it);
  a session not open has its title in soft grey (`t.muted`); an empty one `t.dim`, italic, with its "empty" mark. Agent icons keep their
  colours everywhere. Actions show on hover in place of the age; a running action shows a spinner. A row whose `can` forbids an action shows it dimmed with the reason.
- **Icons**: the program table's entry (`knownAgents()`, then the panes' programs), else Herdr's `icons/<key>.svg`, else the generic bot;
  a Claude session's config dir `~/.claude-<x>` gives the variant tile (a third copy of `variant.js`).

## Task done mark (accepted 2026-11-27, built 2026-11-27)

The owner marks a session whose task is done. They sometimes come back to it. Today they do this by typing `+` before the name by hand.

- **Where:** in the name. The tab name and the session name start with `✓ `, and the linked rename keeps both in step. Herdr and the
  harness store it, it survives a resume, and it shows in the tab, the Sessions panel and the harness's `/resume`. We store nothing
  of our own (see the "Herdr's own state first" rule).
- **Set:**
  - on a tab: a ✓ button on the shown tab (next to its settle button, replaced by the copy session id button 2026-11-27), plus the command `tab-bar.done` for a key. The command toggles the mark; the button only sets it: once the shown tab is marked, an archive button takes its place (below);
  - in the Sessions panel: a row action, which renames a closed session with `--id`.
  
  Setting the mark changes only the name: the tab is neither settled nor deselected, it stays the shown tab (owner, 2026-11-27;
  until then setting it on a tab also settled the tab at once, which put the shown tab away). Settling stays with the key and the
  automatic settle after 3 h ([central-window.md](central-window.md#settled-tabs-accepted-2026-11-27-built-2026-11-27)).
- **Archive a marked tab** (owner's change, 2026-11-27): on the shown tab whose name carries the mark, the ✓ button is replaced by an
  archive button, "Archive: close this finished tab and archive its session", which closes that tab at once (`tab.close {id}`) and,
  2 s later when the agent has exited, archives its session with `archive --app A --id I` (below), the same as the panel's Archive
  (owner, 2026-11-27: it first settled the tab, then only closed it). The id is the tab's `session.ids` entry; without one the tab is
  only closed. A failed archive is a toast; the session then stays in use and can be archived from the panel. Unmarking stays possible from the Sessions panel's "Mark not done" (and `tab-bar.done`), and the mark clears
  by itself on a new message to the agent.
- **Only on a finished agent** (owner, 2026-11-27): the mark is set only while the agent's status is `done`, `idle` or `sleeping`
  (waiting for a new prompt, or quiet after /compact), never while it is `working` or `blocked` (asking a question). Removing it is
  allowed at any time. A tab without an agent, and a session that is not open, are marked as before.
- **Cleared automatically** when the owner writes to that agent again: the tab's agent goes to `working` after the mark was set. The
  tab bar then strips `✓ ` from the tab and the session through the same linked rename. A harness whose live rename runs only when
  idle (qwen, codex, mcode) gets the session rename when the turn ends.
- **Sessions panel:** ✓ rows read as done (a check before the title); "Archived" is unchanged.

As built (2026-11-27, live check pending; pure logic in `mods/tab-bar/session-names.js` and `mods/session-panel/session-list.js`,
tests `node tests/session-names.test.mjs`, `node tests/session-panel.test.mjs`):
- **The mark** is `✓ ` at the start of the name (`DONE_MARK`); adding is idempotent, removing also takes a `✓` without its space
  (`withDoneMark`, `withoutDoneMark`, `toggledDoneMark`). The panel keeps a copy of these helpers (mod folders cannot import each other).
- **The rule** is `canMarkDone(status)` (`MARKABLE_STATUSES`: `done`, `idle`, `sleeping`; no status, i.e. no agent or not known,
  allows it) and `markDoneBlocked(statuses)`, which checks every status known for the agent, Herdr's own (`agents()`) and
  `shared("agent.state")`'s, and returns the reason ("The agent is working / is asking a question: it can be marked done once it has
  finished") or null. Both are in `session-names.js`, with a copy in `session-list.js`.
- **Tab:** the ✓ button sits left of the shown tab's copy session id button (its settle button until 2026-11-27) and shows only while
  the tab is unmarked; a marked shown tab has in its place an archive button (`mods/workspace-chrome/archive.svg`) that closes the
  tab and then archives its session. `tab-bar.done` toggles the shown tab. While the
  tab's lead agent works or asks, an unmarked tab's button is dimmed (opacity 0.45), does nothing, and its tooltip gives the reason;
  `tab-bar.done` then shows that reason as an info toast and changes nothing. The mark
  goes on the name the tab shows (a live-titled tab: that title). The tab is renamed at once; the session rename goes the way
  `finishRename` sends it (`sessions.py rename --terminal`), except that an idle-only harness (codex, qwen, mcode) whose agent is busy
  gets it once the agent is `idle` or `done` again (checked every 5 s); until then the new name counts as seen and sent, so the
  published old name neither renames the tab back nor ends its session link. A plain rename by hand still calls at once (a refusal is a
  toast, as before).
- **Automatic clear** (`doneToClear`, every 5 s, only in this window's spaces: `shared("space.owned")` when profiles are on): since the
  mark is set only on a finished agent, a marked tab whose lead agent is `working` was written to after the mark and is cleared at once.
  It is also cleared when the agent's `agent.state` stamp `since` has moved on from the one recorded with the mark (a whole turn fell
  between two polls; `done` and `idle` share a stamp, so looking at an answer does not count). The tab bar records the stamp when it
  sets the mark; a mark that arrives any other way (the panel, a rename inside the agent, a resumed session) takes the stamp of its
  first poll. The earlier arming rule (a mark watched only after its agent was seen at rest, so marking a working agent cleared only
  after its next turn) is gone with the new rule.
- **With the other name rules:** the ✓ name is an ordinary session-linked name. The reverse direction brings a mark set in the panel to
  an open session's tab; when the agent exits, the tab drops the name like any session name, and resuming the session brings `✓ …` back.
- **Panel:** a row action (circle-check icon) "Mark done" / "Mark not done" renames to the name, else the title shown, with the mark
  flipped (`doneName`): a closed session with `--id`, an open one live with `--terminal`. It is dimmed where a rename is (`can.rename`),
  when no name would be left, and, for "Mark done" on an open session, while its terminal's agent works or asks (`sessionDoneBlocked`,
  the same statuses as the tab, read once per render; the tooltip gives the reason). A marked row shows a green check before its title, the title without the mark.
- Marking in the panel, like the tab's ✓ button, settles nothing and does not change the shown tab (the archive button closes the tab and archives its session); an open session's tab gets the
  mark through the reverse direction.

## Not done / open

- Live rename was tested with a fake `hc` only. Between the status check and the paste an idle-only agent can start a turn.
- Claude's `/resume` hiding archived sessions is read from its code (the picker filters them unless shown), not seen on screen.
- Qwen's unarchive does not rename an archived chat whose title collides with an active one (Qwen's own unarchive does).
- MiniMax's `manual` title source also marks creation titles, so `name` is set for most MiniMax sessions.
