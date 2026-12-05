# Herdr customizations

Mods and a layout for Herdr (the GUI app, home `~/.config/herdr-app`).
Developed here and deployed with `herdr_sync.py`.

| Path | What it is |
|---|---|
| `mods/git-panel/` | VS Code–style source control for the right panel: Changes (a row of icon buttons New branch · Fetch · Pull · Push with tooltips naming the git command and `↓N` / `↑N` badges: New branch asks a name inline, runs `git switch -c` and publishes it at once; Pull is fast-forward only; Push publishes a branch without upstream; under the message box, after a commit made here, a "Committed <hash> <subject> · ↶ Undo commit" line (`git reset --soft HEAD~1`: the changes come back staged, the message returns to the field; off once pushed or for a first commit); an "Allow private terms" checkbox that runs the next commit / push with `ALLOW_PRIVATE_TERMS=1`, staged / unstaged / conflicts, folder tree or list, inline or side-by-side wrapped diff, own font size; each list / diff divider keeps a share of the height and can collapse either side with its ▲ / ▼), History (commit graph with lanes; the opened commit as one scroll: header, message, then each file as a collapsible diff, with a fold-all icon in the toolbar), Branches & worktrees (the Worktrees section appears only when the repo has worktrees besides the main checkout; otherwise the current branch heads Local branches; status of each branch against a base picked from a dropdown — the default branch, the current one, the remote default or any local / remote branch: merged / rebased / squashed / content-merged / not merged, ahead/behind, Compare `<branch> → <base>` with three explained modes and a ⇄ swap, expandable commit files, switch, remove worktree with a two-click confirm; delete branch and clean up worktree + branch open a block that shows what would be lost — state against the base, the commits not in it, whether the remote has a copy — with Delete / Cancel). Commands: `git-panel.changes`, `.history`, `.branches`, `.tree`, `.list`, `.graph-all`, `.graph-head`. The open diff's header has a **Files** button (the file as it is now, in the Files panel; hidden for deleted files); Files' header has a **Changes** button that opens the file's diff here (shared `git-panel.open`; a note says when the file has no changes or lies outside the repository). A right-click opens a copy menu: on a file row (Changes, Staged, Merge changes, a commit's or a comparison's files) *Copy full path* / *path from project root* / *name*; on the header's branch name or a branch row *Copy branch name*; on the header's last commit, a History row or the opened commit *Copy hash* / *short hash* / *subject*. The opened commit's hash and message are selectable text. |
| `mods/file-panel/` | Files panel with the preview under the tree: Markdown rendered (relative links open in the panel, back/forward; the open file and its back/forward are remembered per space) or as source, code with line numbers and wrap, git-ignored files and folders dimmed in the tree; the preview is read-only: ✎ opens the file to edit in a `file-view` pane beside the terminal, ⤢ an image at full size there, and **+** in the header makes a new file under the tree's folder (`a/b.txt` makes the folders) and opens it there (`center.js`; design [docs/right-panel.md](docs/right-panel.md#editor-and-image-viewer-in-the-central-window-accepted-2026-12-05-built-2026-12-05)); an image on another machine is sent over as base64 (up to 10 MB), `Open` opens the file with the system default app (an .html in the browser; `open` on macOS, the host explorer from a Linux guest on Windows, `xdg-open` elsewhere; hidden for remote files), `↗` opens VS Code (`code -g file:line`), **RU** shows a Markdown file translated into Russian by Qwen Code (`translate.js`; cached only in `/tmp/herdr-translate/` while the text is unchanged). `link.js` takes Ctrl-clicks on file paths in terminals (rule by extension in `mod.json`) and opens them here; paths relative to another folder (an agent printing `guardrails/x.md` from the parent folder) are found in the terminal's cwd, the repo root, the space folder and their direct subfolders. A Ctrl-click on a folder path (no extension) expands that folder in the tree, or makes it the tree root when it is outside the current root; a path that is neither a folder nor a known file is left to Herdr. A right-click on a tree row (file or folder) opens a copy menu: *Copy full path*, *Copy path from project root* (from the git repository that holds it, else from the Files root). The same menu's action group does more than copy: **Transfer → Save to this computer** on a file, **Folder → New file here** (the `+` row, opened with that folder's path typed) and **Folder → Upload files here**; **↓** in the preview header saves the open file, **Upload** in the panel header fills the tree's folder. Both are one primitive (`xfer.js`) over `hc` — 6 MB chunks, the destination written as `<name>.herdr-part` and renamed once its byte count matches, ` (2)` rather than a replacement, 500 MB at most, `pickFiles` / `pickFolder` asking what and where (a computer whose picker does not open types the path instead) — so a tree here and a tree on another machine offer the same two actions, and **+** makes a file on a remote folder too (design [docs/right-panel.md](docs/right-panel.md#download-and-upload-in-files-built-2026-12-05)). **Search** (`search.js`): Ctrl+Shift+F or `⌕` in the tree header searches the project's files (`rg` in the tree's root, `.gitignore` respected, `grep` without rg; results in the tree's place, a click opens the line); Ctrl+F or `⌕` in the preview header finds in the open file. A switch above the search field, **Files | Project terminals | All terminals**, changes the scope (a click searches the same query again; each scope keeps its own results): the terminal scopes read the active space's terminals and its dock, or every terminal, with `hc read` (8 at a time, 3 s each, "no answer" otherwise), match their lines in JS (up to 2000), group them per terminal (place and program), and a click on a line focuses that terminal and opens its find bar (`terminal.search`). From a terminal, Ctrl+Shift+F searches the project's terminals and Ctrl+Alt+Shift+F (anywhere) all terminals, through `panel-tabs`. The keys come from `keys.json`. Design: [docs/right-panel.md](docs/right-panel.md#search-in-the-projects-files-in-a-file-in-a-terminal-accepted-2026-11-28-files-and-file-built-2026-11-28-terminals-built-2026-11-28-not-verified-live). |
| `mods/file-view/` | One file in a pane of the central window, opened by Files (`pane.split` beside the active tab's terminal, below an earlier file-view pane; the same file already shown there is focused): code and text in the editor, editable at once for a local file (Save / Ctrl+S, ● for unsaved changes, a "Changed on disk" bar with Reload / Overwrite / × when the file changes under the draft; each pane keeps its own draft in memory), Markdown / HTML rendered with ✎ for the source, images with Fit / 100 % / − / + (`zoom.js`). `edit.js` and `preview.js` are byte-identical copies of file-panel's (mods cannot import each other; `tests/file-view.test.mjs` checks them). Design: [docs/right-panel.md](docs/right-panel.md#editor-and-image-viewer-in-the-central-window-accepted-2026-12-05-built-2026-12-05). |
| `mods/panel-shell/` | The **dock** under the right panel (bar block `panel-shell-bar` + stack `panel-shell-term`): its own tabs of bash terminals, each tab split right/down like the central area; `+` new tab, `◫` / `⬓` split, `cd` (back to the space's working folder), `✕` close terminal, `⌄` hide. One dock per space, kept in shared `panel-shell.dock`; terminals are core terminals (`hc run --keep`, named `ps-<space>-<n>`, started in the space's working folder: the folder the space was made with, else its first terminal's repo root or folder; [design](docs/left-panel.md#working-folder-of-a-space-accepted-2026-11-27-built-2026-11-27)), so they outlive Herdr. Commands: `panel-shell.new-tab`, `.split-right`, `.split-down`, `.close-pane`, `.next-tab`; palette "Toggle panel terminal". Publishes its terminals as shared `panel-shell.addrs` (no reader since the right panel shows the working folder). |
| `mods/panel-tabs/` | The fixed Changes / Files / Sessions switch above the right panel (selects the stack `panel-body`; Changes is first and the default). It hosts the terminal search keys: the commands `panel-tabs.find-in-terminals` and `panel-tabs.find-in-all-terminals` show the panel, select Files and ask it (shared `panel-tabs.find`) for the search in the project's terminals / in all terminals. |
| `mods/session-panel/` | Agent **sessions** of every harness (Claude Code and its config variants, Codex, Qwen, Pi, opencode, MiniMax), listed by `agent-list/sessions.py list`. In the right panel (stack child `sessions`): the sessions of the current folder (as Files shows it: the space's working folder; subfolders count), in one collapsible section per harness, newest first, with an Archived switch and **Prune** (empty sessions and archived ones older than 90 days, after a confirmation); open sessions are marked "● open", the others' titles soft grey; each row shows the short id (a click copies the whole id); a click opens a closed session in a new tab of the active space (`tab.new` with its resume line) or focuses an open one. Each row on hover: rename inline (an open session live in its terminal), mark done / not done (`✓ ` before the name; a marked row shows a check), archive / unarchive, delete after the shipped confirm dialog (always asked). Refreshes on show, after an action, every 30 s while shown. Logic in `session-list.js`, test: `node tests/session-panel.test.mjs`. Design: [docs/sessions.md](docs/sessions.md). |
| `mods/tab-bar/` | Clone of Herdr's `tabs`: no Files / Changes toggles (the right panel is fixed), `+` right after the last tab; per tab the agents' state (glyph + red cache chip, read from `agent.state`), a click on the program icon or a double-click on the name renames the tab in place, and the agent's session with it (`sessions.py rename --terminal`; not for opencode, which has no live rename); a rename inside the agent (`/rename`, `/name`) renames its tab (shared `session.names`); when the agent exits, a tab named after its session drops the name and, like any unnamed shell tab, shows its folder (`…rkspace/ai_env`); a **task done mark**: the shown tab's ✓ button or the command `tab-bar.done` puts `✓ ` before the tab's and its session's name (the command also takes it off; the tab stays shown and is not settled), and the mark goes by itself when the agent works again (or by the Sessions panel's "Mark not done"); on a marked shown tab the ✓ button gives way to an **archive** button that closes the tab (`tab.close`) and then archives its session in the harness's own archive (`sessions.py archive`, as Sessions' Archive); the shown tab's **copy button** copies its agent's session id (shared `session.ids`, the id the Sessions panel copies); **drag** a tab to move it (dimmed tab, a ghost under the pointer, an accent insertion marker; `tab.move {by}`; to move by key bind Herdr's `tab.move {by: ±1}`, see the design doc); **settled tabs** (Herdr's `tab.settle`): the command `tab-bar.settle` (bind a key, e.g. `"alt-shift-s": "tab-bar.settle"`), and by itself every minute for a tab whose agents rest (none working, asking or with an unseen answer) and nothing changed in for 3 h; settled tabs are dimmed icon chips at the end of the bar, a click shows the tab. **two tabs side by side**: Ctrl+click on a tab shows it beside the shown one (Ctrl+Shift+click: below; the pane header's split buttons pick one from a popup); the pair is fixed: both chips, the main area's pane header and the companion's own header carry two orientation buttons (side by side / stacked; the current one swaps the two tabs' places, the other turns the pair), the companion's chip is tinted and its *Separate* button ends the pair, a plain click on it focuses the companion; a companion that another window shows as its shown tab is not shown here (one terminal has one size: the slot says "Open in window <profile>", the chip a red `!`); one pair per space in shared `tab-bar.split`, written into the layout's slots `companion-right` / `companion-down` (a card: the companion's header above its terminals); the pair commands `tab-bar.pair-right` / `pair-down` / `pair-swap` / `pair-turn` / `pair-separate` act on the shown space. Logic in `session-names.js`, `settle.js`, `drag.js` and `pair.js`, tests: `node tests/session-names.test.mjs`, `node tests/settle.test.mjs`, `node tests/tab-drag.test.mjs`, `node tests/tab-pair.test.mjs`. Design: [docs/central-window.md](docs/central-window.md#settled-tabs-accepted-2026-11-27-built-2026-11-27), [two tabs side by side](docs/central-window.md#two-tabs-side-by-side-accepted-2026-11-27-built-2026-11-27). |
| `mods/pane-header/` | Clone of Herdr's `pane` (the header of each pane in the main area): the same, zoom and close included, except that its split right / split down buttons are the controls of two tabs side by side: without a pair they open a popup of the space's other tabs and show the chosen one beside / below the shown tab (shown only when the space has another tab); with a pair the current orientation's button (accent) swaps the two tabs' places, the other turns the pair, and a third button separates the tabs. They run the tab bar's commands `tab-bar.pair-right` / `pair-down` / `pair-separate` (also `pair-swap`, `pair-turn`; logic in `pair-buttons.js`, test `node tests/pane-header.test.mjs`). A copy with props `{companion: true}` is the companion's header (its name, folder, status and the same three buttons). The split keys still split a new shell. Design: [docs/central-window.md](docs/central-window.md#two-tabs-side-by-side-accepted-2026-11-27-built-2026-11-27). |
| `mods/space-menu/` | Clone of Herdr's `menu`, the right-click menu of a space in the sidebar, with **Move to <profile>** rows that hand the space to another profile (see [docs/profiles.md](docs/profiles.md)). Logic in `move.js`, test: `node tests/space-menu.test.mjs`. |
| `mods/add-menu/` | Clone of Herdr's `new-menu` (the tab bar's `+` popup: Terminal, the agents, New space, worktrees). New tabs (Terminal, an agent, its `1`–`9` key) start in the active space's working folder (the folder it was made with, else its first terminal's repo root or folder; on a remote space a path there), not in the focused pane's folder; **New space** on this computer asks for the folder first (the system folder picker; cancel creates nothing), on another machine it is created as before. Logic in `menu.js`, test: `node tests/add-menu.test.mjs`. Design: [docs/central-window.md](docs/central-window.md#our-own--menu-accepted-2026-11-27-built-2026-11-27). |
| `mods/status-bar/` | Clone of Herdr's `workspace-status` (the bottom bar): the machine; the active space's git (`branch ↑a ↓b ● n` from its own `git status`, every 10 s; a click on the branch opens Branches & worktrees, on `● n` the Changes list, in the right panel); this profile's agents by status (`working`, `needs you`, `done`, `◷` = cache warn/expired from `agent.state`; a click focuses the next such agent, cycling) (no limits: they are in the Claude status line, see harness-status-line); the palette hint. Logic in `status.js`, test: `node tests/status-bar.test.mjs`. Design: [docs/central-window.md](docs/central-window.md#status-bar-accepted-2026-11-26). |
| `mods/space-tree/` | Clone of Herdr's `spaces` for the left panel: **machine → group → space** tree. "This computer" is always a machine header (connected dot, fold, new space, reconnect, login guidance); groups are manual, kept in shared `space.groups` and never move spaces in Herdr (new group from the machine header, click folds, double-click renames inline, `✕` deletes, drag a space onto a group or Ungrouped header; dragging between rows still reorders). Groups reorder by dragging a header onto another (before it) or onto the machine header (to the end). Worktree spaces nest under their main checkout inside a group, display only. **Agent marks**: one per agent pane in the space row (working spinner, pulsing blue `?` when it asks, yellow hourglass when it waits (done or idle), light blue ring when it sleeps (fresh context), a red clock alone from 40 min without a reply and a red dot from 60 min), the worst one on machine and group headers; the mod keeps shared `agent.since` and `agent.state` (logic in `agent-state.js`, test: `node tests/agent-state.test.mjs`). Rail: machine, group and space marks tinted by their worst state. **New space** (machine row `+`, "New space here", the header's `+`) on this computer asks for the space's folder first (the system folder picker; cancel creates nothing), so the space starts with Herdr's `folder` set; on another machine it is created as before. Command `space-tree.import-groups` (used by `herdr_transfer.py import`) applies groups and colours from `~/.config/herdr-app/ai_env/import-groups.json` and deletes the file. Design and status: [docs/left-panel.md](docs/left-panel.md). |
| `mods/sidebar-chrome/` | Clone of the shipped `workspace-chrome` (the left panel's brand row and footer); the only change is the background: `shared("profile.tint")`, the chrome colour with the window's profile colour mixed in (written by `space-tree` from `<home>/profile.color`; `tab-bar`, `space-tree` and `agent-list` use it too, so the title row and the whole left panel carry the profile colour). Without `profile.color` it looks like the shipped one. Test of the mixing: `node tests/tint.test.mjs`. |
| `mods/agent-list/` | Clone of Herdr's `agents` (the left panel's agents list): the same views (priority / by space), but agents that belong to spaces of **another profile** sort last (priority view: a final "Other profiles" section; rows dimmed; `alt-up/down` follow the order). Reads `shared("space.owned")` from `space-tree`; with profiles off it behaves like the shipped mod. The header's archive button is **Prepare to stop**: after a confirmation it sends the profile's checkpoint prompt to every working Claude Code agent of this window (nothing is interrupted: a working agent queues it), then `/compact` once each rests, and lists who is ready (logic in `stop.js`, test: `node tests/stop.test.mjs`; needs the PostCompact hook below for a sure "ready"). It also **resumes the agents after a herdr-core restart** (`sessions.py`, see "Resume after a restart" below; test: `python3 -m unittest tests/herdr_sessions_test.py`). |
| `layouts/my-main.json` | A clone of Herdr's `main`: main area weight 3 / panel weight 2 (the panel can grow to 2400 px and the terminal shrinks); the main area `main-split` = `main` (the active tab, pane header `pane-header`) + the companion slots `companion-right` / `companion-down` (hidden unless a tab is shown beside); `spaces` → `space-tree`, `tabs` → `tab-bar`, `status` → `status-bar`, the right panel always shown: `panel-tabs` + stack `panel-body` (`changes` → `git-panel`, `files` → `file-panel`, `sessions` → `session-panel`) + the dock column `panel-shell`; `link_handlers: ["file-panel"]`. |
| `programs.json`, `program-icons/` | Herdr's program table additions (→ the app home of every profile): **Qwen Code** (`qwen`, own icon, matches its `qwen-code` report), shown in the **+** menu's "Start an agent" next to Herdr's own Claude, Codex, Pi, OpenCode. Personal entries (an account or a command of the owner's own: its name, its run command, its home — all of that stays on the machine and out of this repository) come from `ai_env/programs.local.json`, merged in on deploy and never pulled back by `extract`, the local file winning per program (see "Claude config variants"). |
| `claude-hooks.json`, `qwen-hooks.json`, `codex-hooks.json` | The compact-marker hooks this component needs (Claude's file also carries the session record for resume and the config-variant label); `herdr_sync.py deploy` merges them into every Claude config dir's `settings.json`, into `~/.qwen/settings.json`, and into each Codex home's own `hooks.json` (`~/.codex`, `~/.codex-<name>`, written when a home has none; Codex runs them only after the owner trusted them in its `/hooks`). |
| `keys.json` | Key bindings this component needs: `ctrl-f` search in a terminal and `ctrl-shift-f` / `ctrl-alt-shift-f` the Files search in the project's terminals / in all terminals (`terminal`), `ctrl-alt-shift-f` in all terminals (`global`), `ctrl-shift-f` / `ctrl-f` / `ctrl-alt-shift-f` search in the project's files / in the open file / in all terminals (`mod:file-panel`), `ctrl-s` save the edited file (`mod:file-view`). `herdr_sync.py deploy` merges them into the app home's `keys.json`: a missing key is added, a key the owner bound to another action is kept and reported (except `terminal` `ctrl-shift-f` while it is still Herdr's default `terminal.search`: it is replaced) (`status` lists it as "kept (owner's binding)" and counts it as in sync), backup first; a missing `keys.json` is left alone (Herdr writes its defaults on first start); `extract` never touches it. |
| `themes/ai-env.json` | The layout's theme (root `theme`): Herdr's `graphite` with `surface` = `#21252b`, which `git-panel` / `file-panel` paint their card with, so the right panel is grey and the terminals dark in every profile. |
| `bashrc.sh` | The `~/.bashrc` block that loads a project's `.env` (see "Project .env"); `herdr_sync.py deploy` keeps it between its marker lines, the rest of `~/.bashrc` untouched. |
| `herdr_sync.py` | `status` / `deploy` / `extract` between this folder and the app home (mods, layout, theme, programs, Claude hooks, the `.env` block in `~/.bashrc`; `keys.json` is merged key by key and never extracted; `--repo DIR`: take `mods/` and `layouts/` from another folder, e.g. an unpacked bundle). |
| `herdr_transfer.py` | `export` / `import` of the whole setup to another machine: our mods and layout, allowlisted `settings.json`, `keys.json`, the layout's clicks, `programs.local.json` (the personal program entries; on import the bundle's key wins, the machine's own entries stay, the old file is backed up), and the workspace (groups, space colours, spaces, tabs, panes as shells). Private bundle, never in the repo. Design and deviations: [docs/transfer.md](docs/transfer.md); tests: `python3 tests/herdr_transfer_test.py`. `space-tree` has the command `space-tree.import-groups` for it. |
| `herdr_profile.py` | Creates (`new`) and opens (`launch`) a Herdr window for a profile. The profiles are folders on disk: the main one is `~/.config/herdr-app`, the others `~/.config/herdr-app/ai_env/profiles/<name>` (own home, theme, keys, groups; same mods and layout). Portable (Linux, macOS, WSL), stdlib only. Design: [docs/profiles.md](docs/profiles.md); tests: `python3 tests/herdr_profile_test.py`. |

## Use

```bash
cd ai_env/ade/herdr
python3 herdr_sync.py status             # what differs from ~/.config/herdr-app
python3 herdr_sync.py deploy [--dry-run] # repo -> app home; backups in ~/.config/herdr-app/ai_env/backups/<time>/, then `herdr-app check` per changed mod
python3 herdr_sync.py extract            # only to bring back an edit made in the app home
```

```bash
python3 herdr_transfer.py export [FILE] [--no-workspace] [--allow-drift]   # default FILE: ~/.config/herdr-app/ai_env/exports/herdr-<date>.tar.gz (0600)
python3 herdr_transfer.py import FILE                                      # dry run: prints every action
python3 herdr_transfer.py import FILE --apply [--only env|workspace] [--agents report|launch]
```

`HERDR_APP_HOME=/path` points them at another app home. After the first deploy pick the layout
in Herdr (Settings → layout, or `herdr-app do layout.switch '{"name":"my-main"}'`).
Herdr reloads changed mods by itself.

## How to use (day to day)

**Profiles: several windows, each with its own spaces, groups and theme.** Design and as-built notes: [docs/profiles.md](docs/profiles.md).

- **Create a profile.** Names, colours and icon labels are not in the repo; a profile is a folder on disk with marks in it (see "Profiles on disk" below). Mark the existing main home once:
  `python3 herdr_profile.py new NAME --main --color #3b6fd4`; every other profile: `python3 herdr_profile.py new NAME --color #2f9e6b [--label WA] [--theme moss]` (add `--dry-run` to see what it would do). Without a main profile every command stops with an error that says so.
- **Open a profile.** One window per profile; they run side by side. The main profile is the main window, the home `~/.config/herdr-app`; the others get `~/.config/herdr-app/ai_env/profiles/<name>`.
  Linux / macOS: `python3 herdr_profile.py launch <profile>`. On WSL the owner's local scripts wrap it: `~/workspace/herdr-launch-<profile>.sh` (options for the app go after `--`).
  Launching a profile whose window is already open only refreshes its files and does not open a second window.
- **What is the same everywhere:** the mods and the layout (installed from this repo on every launch; after editing a mod run `python3 herdr_profile.py deploy`: plain `herdr_sync.py deploy` reaches one home only — the one `$HERDR_APP_HOME` names, which for a terminal is the window that terminal sits in, so the other windows keep their old mods), the keys and settings copied from the main home on a profile's first start, and **all terminals and agents** (they live in herdr-core, closing a window stops nothing).
- **What differs per profile:** the **spaces shown** and the **groups** (each window has its own groups), the theme (`settings.json` of that home; change it there, or with `--theme` of `new`), the active space.
- **Spaces belong to a profile.** Every space that existed before profiles belongs to the main profile. A new window starts with an empty list: press `+` in the sidebar and the new space is that window's from then on (it is claimed in `~/.config/herdr-app/ai_env/profiles.json`).
  To move work to another profile, create the space and its group there. Until the first space is created a profile window may show another profile's active space in the main area and an "other profile" row above the list.
- **Keys.** In the `my-main` layout `alt-1..9` and `ctrl-shift-pagedown/up` count only the spaces of the window you press them in (`launch` rebinds them once, with a backup of `keys.json`).
- **Add a profile.** `herdr_profile.py new NAME --color #rrggbb` and, on WSL, one more wrapper script; no mod changes (profile names are free text in `profiles.json`).
  **Rename** one by renaming its folder under `ai_env/profiles/` (the space owners in `profiles.json` follow by hand).
- **Switch profiles off** for one window: delete `<home>/profile.name` (and `profile.color`) and reload the `space-tree` mod (save a file in it) or restart the window; the window then shows every space again.
- **Known limits.** The agents list shows other profiles' agents last (section "Other profiles", dimmed); the "N agents" counter still counts every profile's agents. Each profile window has its own application id (`HERDR_APP_ID`, set by `herdr_profile.py`; the main profile keeps `herdr-app`), so the taskbar does not group them (restart a window started before this change), and its title is `Herdr · <profile>`.
  Icons: `desktop` stages a coloured tile icon (drawn on demand by `icons/make_icons.py` from the profiles' marks into `~/.config/herdr-app/ai_env/icons/`, not into the repo; needs Pillow) and a `.desktop` per application id in `~/.config/herdr-app/ai_env/desktop/share`; install it with `cp -r <dir>/share/. ~/.local/share/` (Linux) or, where the desktop reads icons only from `/usr/share` (WSLg), copy it there with root rights, then restart the windows. WSLg sometimes hides the pointer after focus moves between windows (move the mouse). Verified on WSL only.

**Files panel.** The open file and its back / forward history are remembered **per space**: switching spaces shows that space's last file (or an empty preview if it had none; `×` closes the preview for that space).
The tree shows the space's **working folder**: the folder chosen when the space was created (the sidebar's `+` asks for it first; cancel creates nothing), else the repository root of the space's first terminal ([design](docs/left-panel.md#working-folder-of-a-space-accepted-2026-11-27-built-2026-11-27)). Focusing another pane or a dock terminal does not move it; `↑` / a folder link moves it by hand, "back" returns. Changes, the Sessions panel's "This folder" and the status bar's git block show the same folder.

**Dock (bash tabs under the right panel).** One dock per space. A new tab or a new dock starts in the space's working folder, the same folder Files and Changes show.
A tab that already exists keeps its folder; the `cd` button moves it back to the working folder.

**From a phone or any ssh (`herdr-tmux`).** Herdr stays the master; tmux on the machine only shows the space's terminals.
Design and as-built notes: [docs/remote.md](docs/remote.md). Installed on every server by `./install.sh --servers all`.

- `ssh <machine>`, then `herdr-tmux`: a numbered list of the spaces that have terminals there; type the number.
  `herdr-tmux <space>` (name, id prefix or number) opens it directly; `herdr-tmux ls` only lists.
- The viewer has one window per tab (a split tab: one per terminal), then `bash` (the dock), `changes` (lazygit),
  `files` (fresh) and `review` (revdiff), each when installed; `--bare` leaves the last three out.
  `Ctrl-b <number>` / `n` / `p` switch windows, `Ctrl-b d` leaves; the terminals keep running.
- Run `herdr-tmux <space>` again to rebuild the viewer after tabs changed in Herdr; attached clients stay on it.
- **A new tab** from the phone: `herdr-tmux new <space> [--dir <folder>] [-- <program> args...]` (no program = a shell),
  e.g. `herdr-tmux new 1 -- qwen`. Herdr shows it as a new tab of the space (named by its position); an open viewer is
  rebuilt on it.
- **Size:** a terminal takes the size of whoever typed in it last. Back at Herdr, press a key and it is full size again.
- LazyVim (`nvim`) is installed too; start it in `bash` when needed. A new **space** cannot be made from the phone.

**Voice input** is only designed ([docs/voice.md](docs/voice.md)); nothing of it is installed.

## herdr_profile.py

```bash
python3 herdr_profile.py list                                  # profiles, homes, whether a window answers
python3 herdr_profile.py status [PROFILE]
python3 herdr_profile.py new NAME --color #rrggbb [--label XX] [--theme T] [--main] [--dry-run]   # create a profile: marks and, non-main, its seeded home
python3 herdr_profile.py launch PROFILE [--dry-run] [-- APP ARGS]   # seed the home, then start the window
python3 herdr_profile.py deploy [--dry-run]                      # herdr_sync.py deploy into every profile home that exists (each home has its own copy of the mods)
python3 herdr_profile.py desktop [--out DIR] [--exec 'PATH/herdr-launch-{profile}.sh']   # stage a .desktop and icons per profile (taskbar icon, name, Start-menu entry); prints the install commands
```

`new` writes the marks (`profile.name`, `profile.color`, `profile.label`) and, for a non-main profile, seeds its home once: deploys the mods and layout, writes
`shared.json` `{"layout": "my-main"}`, copies `keys.json` and `settings.json` from the main home (+ `--theme`) and sets `<home>/.seeded`.
`launch` is idempotent and does, in order: (1) for a non-main profile runs `herdr_sync.py deploy` into its home (and the seed, when the home was never seeded);
(2) writes `<home>/profile.name` (the mods read it); (3) creates
`~/.config/herdr-app/ai_env/profiles.json` (`{"default": "<main profile>", "spaces": {}}`, 0600 in a 0700 folder) when missing and never changes it afterwards;
(4) merges the profile's keys into `<home>/keys.json` (section `layout:my-main`: `alt-1..9` -> `space-tree.select-N`, `ctrl-shift-pagedown/up` -> `space-tree.next/prev`,
only for bindings still at Herdr's default; backup in `~/.config/herdr-app/ai_env/backups/<time>/`; a missing `keys.json` is left alone); (5) starts the window
detached (log `~/.config/herdr-app/ai_env/launch-<profile>.log`) unless `herdr-app status` already answers for that home. `--dry-run` prints every step and the command and writes nothing.

### Profiles on disk

The profiles are the folders, nothing else; there is no table to keep in step. One root, `~/.config/herdr-app/ai_env/` (ROOT), holds all state of this component, so a machine moves by archiving that one folder:

```
~/.config/herdr-app/                main home = the main profile (HERDR_APP_HOME of its window)
  profile.name  profile.color  profile.label   marks of the main profile
  ai_env/                           ROOT
    profiles/<name>/                home of a non-main profile (HERDR_APP_HOME), same marks inside
    profiles.json                   which profile owns which space
    programs.local.json  compacted/  sessions/  import-groups.json  exports/  backups/<time>/  icons/  desktop/  launch-<profile>.log
```

A folder is a profile when it holds `profile.color` (`#rrggbb`: icon tile and window tint); `profile.label` is the icon text (default: first two letters of the name, upper-case). The name of a non-main profile
is its folder name, the main one's is in `profile.name`. The application id (`HERDR_APP_ID`) is `herdr-app` for the main profile and `herdr-app-<name>` for the others. Invalid marks stop the tool with a message that names the file.
`profile.stop_prompt` is optional and written by hand: what the agents list's **Prepare to stop** button sends to the working agents before `/compact` (see [docs/left-panel.md](docs/left-panel.md); without it the mod's default prompt is used).

| Env | Meaning |
|---|---|
| `HERDR_LAUNCHER` | Start command (shell-split, app args appended) used instead of `herdr-app`. A platform wrapper, e.g. WSLg scaling, is injected through `HERDR_LAUNCHER` by the caller. |
| `HERDR_APP_BIN` | Path of `herdr-app` when it is not on `PATH` (also used for the `status` check). |
| `HERDR_PROFILE_STATE_DIR` | Replaces ROOT `~/.config/herdr-app/ai_env` (tests); also read by `herdr_sync.py` and `herdr_transfer.py` for their backups and exports. |

The child gets `HERDR_APP_HOME=<home>` and `HERDR_PROFILE=<profile>`. Tests use a temp `HOME` and a fake `herdr-app`.

## Auto-compact before the cache expires

An agent (Claude Code, Codex, Qwen Code) that has been resting for 55 minutes, 5 before the assumed one-hour prompt cache runs out, gets `/compact`
(`/compress` for Qwen) from `space-tree` (`hc send`), once until you prompt the agent again, so the next turn rereads a short summary instead of the whole session; the marker
then shows it asleep. Only idle or done agents of the spaces the window owns, here or on a machine it is connected to (`hc send machine/t7`; a send that does not arrive is tried again
after a minute, not on every tick); a working or blocked agent is never touched.

## Compact marker (quiet agents after a manual `/compact`, `/clear` or a new session)

After a manual `/compact`, `/clear` or a new session an agent shows no red cache chip until it works again, and once seen it sleeps (an empty light blue ring);
a reply the owner has not seen still shows the hourglass (a compacted or fresh context is small, so a cold cache costs next to nothing; design:
[docs/left-panel.md](docs/left-panel.md), "Agent state model"). It needs two hooks in Claude Code's `settings.json`: `SessionStart` with matcher
`startup|clear`, and `PostCompact`, which writes the marker only when its stdin JSON has `"trigger": "manual"` (an auto-compaction is part of a running task,
so its reply is news). All hooks of this component live in
[`claude-hooks.json`](claude-hooks.json); `herdr_sync.py deploy` merges them into the `settings.json` of every Claude config dir (`~/.claude` and each
`~/.claude-<name>` that has one), replacing only this component's hooks (backup first); `status` says whether they are in place. Qwen Code gets the same two hooks from [`qwen-hooks.json`](qwen-hooks.json) in `~/.qwen/settings.json` (its `PostCompact` with matcher `manual` fires for `/compress`). Codex keeps its hooks in a file of their own, so [`codex-hooks.json`](codex-hooks.json) merges the same two into every Codex home's `hooks.json` (`~/.codex` and each `~/.codex-<name>`; a home without the file gets it written, another tool's hooks in it keep their place and their order). There **the trigger is not filtered** — a manual `/compact` and Codex's own compaction both leave the marker (owner, 2026-12-06): Codex compacts at the start of a turn, while the agent is `working`, where no marker can hide a reply, and after it the context really is small. Codex runs a hook only once the owner has trusted it in its `/hooks` (a hook is trusted by the hash of its text, so a redeploy that changed the command asks again). The compact marker hooks:

```json
{"hooks": {
  "PostCompact": [{"hooks": [{"type": "command", "timeout": 10, "command":
    "[ -z \"${HC_TERMINAL_ID-}\" ] || ! grep '\"trigger\"[[:space:]]*:[[:space:]]*\"manual\"' >/dev/null || { d=\"$HOME/.config/herdr-app/ai_env/compacted\"; mkdir -p \"$d\" && date +%s > \"$d/$HC_TERMINAL_ID\"; }"}]}],
  "SessionStart": [{"matcher": "startup|clear", "hooks": [{"type": "command", "timeout": 10, "command":
    "[ -z \"${HC_TERMINAL_ID-}\" ] || { d=\"$HOME/.config/herdr-app/ai_env/compacted\"; mkdir -p \"$d\" && date +%s > \"$d/$HC_TERMINAL_ID\"; }"}]}]}}
```

It writes the time to `~/.config/herdr-app/ai_env/compacted/<terminal id>` (runtime data, never in the repo) **on the machine the agent runs on**; `space-tree` reads that folder
on this computer and on every machine whose layout is ready (`exec` with `on`, every 30 s) and keys the markers by the agent's address (`t7` here, `hostshield/t7` there), so an agent
on another machine goes quiet after its own `/compact` too. Running sessions pick the hook up after a restart.

## Resume after a restart

When herdr-core restarts (a crash, a reboot, the window closed with the core) its kept terminals come back with a fresh shell. Each profile
window then resumes the agents that ran in its spaces: Claude Code (`claude --resume <id>`, its flags and `CLAUDE_CONFIG_DIR` kept),
Codex (`codex resume <id>`), Qwen Code (`qwen --resume <id>`), pi (`pi --session <id>`) and opencode (`opencode --session <id>`); other
agents are started again with their command. An agent you quit yourself stays quit. The agents list does it
(`mods/agent-list/sessions.py`; design: [docs/left-panel.md](docs/left-panel.md) "Resume after a restart"); the state is
`~/.config/herdr-app/ai_env/sessions/<profile>.json`. By hand: `python3 <home>/mods/agent-list/sessions.py restore --home <home> --dry-run`.

Claude's session id is exact after `/clear` or a resume thanks to one more `SessionStart` hook (no matcher; in `claude-hooks.json`, deployed with the others):

```json
{"hooks": {"SessionStart": [{"hooks": [{"type": "command", "timeout": 10, "command":
  "[ -z \"${HC_TERMINAL_ID-}\" ] || { d=\"$HOME/.config/herdr-app/ai_env/sessions/claude\"; mkdir -p \"$d\" && cat > \"$d/$HC_TERMINAL_ID.json.tmp\" && mv -f \"$d/$HC_TERMINAL_ID.json.tmp\" \"$d/$HC_TERMINAL_ID.json\"; }"}]}]}}
```

Without it the id comes from Claude's own `<config dir>/sessions/<pid>.json`.

## Project .env

A project's `.env` (at the git root of the folder, else the folder itself) gets into the shell's environment, as in VS Code. Shells
read it through a marked block in `~/.bashrc`, kept here as [`bashrc.sh`](bashrc.sh): `herdr_sync.py deploy` replaces the block between
its `# >>> project .env` / `# <<< project .env <<<` lines (or appends it; backup first), the rest of `~/.bashrc` stays; `extract` brings an
in-place edit of the block back; `$HERDR_BASHRC` points at another file (tests).

Agents started by Herdr itself would skip it (their argv runs without a shell), so the `+` menu (on this computer), the resume after a
restart and the Sessions panel start them as `bash -ic 'exec "$0" "$@"' <agent> …`: `~/.bashrc` runs in the agent's folder, then the agent takes
bash's place. Loaded once, when the shell or agent starts (a later `cd` keeps the first project's variables). `.env` is sourced as bash:
`KEY=value`, quoted values and comments work; a value with spaces needs quotes. A `.env` variable wins over one the resume line sets
(e.g. `CLAUDE_CONFIG_DIR`).

## Claude config variants (claude-personal)

Claude reports itself the same whatever its config dir, so a `SessionStart` hook labels the terminal with the dir's name
(`ai_env.claude=claude-personal` for `~/.claude-personal`; the default `~/.claude` removes the label). `tab-bar` and `agent-list`
then draw that terminal's Claude icon on the variant's tile (the `tile` of the `programs.json` entry with the same key, else teal),
with the variant's name as the tooltip; resume after a restart keeps `CLAUDE_CONFIG_DIR`. The hook (no matcher; in `claude-hooks.json`, deployed
into every config dir):

```json
{"hooks": {"SessionStart": [{"hooks": [{"type": "command", "timeout": 10, "command":
  "[ -z \"${HC_TERMINAL_ID-}\" ] || ! command -v hc >/dev/null 2>&1 || { v=; [ -z \"${CLAUDE_CONFIG_DIR-}\" ] || v=$(basename \"$CLAUDE_CONFIG_DIR\" | sed \"s/^\\.//\"); hc label \"$HC_TERMINAL_ID\" \"ai_env.claude=$v\" >/dev/null 2>&1; true; }"}]}]}}
```

Another config dir (say `~/.claude-work`) works the same: deploy gives it the hooks, they label `claude-work`; add a `claude-work` entry
for its name, tile and a **+** menu item. Such entries are personal: they go to `~/.config/herdr-app/ai_env/programs.local.json`
(same shape as `programs.json`, never in the repo, travels with the herdr-app folder); deploy writes `programs.json` = the repo's + the local
entries into every profile home. This machine's: `claude-personal` (`"run": ["claude-personal"]`, the shell function in `~/.bashrc`, `"tile": "#0f766e"`).

## Notes for development

Designing or changing a mod: start with [AGENTS.md](AGENTS.md) (procedure, conventions, gotchas) and the area docs —
[left panel](docs/left-panel.md), [central window](docs/central-window.md), [right panel](docs/right-panel.md). The API is described in
Herdr's own guide, `~/.config/herdr-app/AGENTS.md`. The short list below stays as the quick reminder.

- Herdr's shipped mods and layouts are replaced on every start: never edit them, clone them (`mod.clone`, `layout.clone`) and keep the clone here.
- Never rewrite the layout with `layout.set`: it deletes `layouts/.state/<name>.json` (which panel is shown, sizes, the stack's child). panel-shell edits the layout file instead, so the dock stack `panel-shell-term` changes at run time; `herdr_sync.py` compares it as a placeholder and keeps the live value on deploy.
- Check a mod after every change: `herdr-app check mods/<name>` (run in the app home). `console.log` doesn't reach the log; show debug text in the UI. `.line_height(n)` with a bare number is a multiplier. QuickJS interrupts long synchronous work, so keep per-line loops linear.
- Screens for checking: `herdr-app shot <png>`; mod commands: `herdr-app do <mod>.<command>` (the mod must be shown).
- The API reference is in the app home: `AGENTS.md`, `herdr.d.ts`, `gpui-kit.d.ts` (Herdr regenerates the latter in each mod folder; it is not kept here).
- The icons in `file-panel/` and parts of the code started as copies of Herdr's shipped `files` / `changes` mods (Apache-2.0).
