# Remote machines: working from any ssh (phone included)

Rules and design procedure: [../AGENTS.md](../AGENTS.md). Status: **accepted 2026-12-03** (owner: "принимаю, делаем"; chose variant 1,
"Herdr is the master, tmux is only a viewer", and asked for a list of spaces in the script).
Cross-area: a script on the remote machines and a repo-wide `install.sh` (workstation / server); no mod changes.

## What is there now

- A remote space runs on that machine's own herdr-core (`hc machine ls`: `ai`, `hostshield`, version 0.1.22,
  `keeps_running_after_logout: true`). Its terminals are kept by that core: they survive an ssh drop, a Herdr restart
  and a core restart; only a reboot loses them (they come back as shells in their last folder).
- One ssh connection per machine (a ControlMaster socket under `/run/user/<uid>/herdr-core/`) carries the terminals,
  `exec`, `readTextFile` and `watchFolder`. Files, Changes and the dock already go through it; no second channel is needed.
- On the machine, each terminal Herdr started carries labels (seen with `hc get <t> --json`):
  - tab terminals: `herdr.space=<space id>`, `herdr.tab=<tab id>`, `where=<space name> / <tab name>`;
  - the dock's bottom-right shell: `herdr.panel-shell=<machine>/<space id>`.
- `hc attach <t>` puts the current terminal on a core terminal (`Ctrl+\` detaches); several viewers can be attached at once.
- Herdr adopts a terminal with `herdr.space` / `herdr.tab` labels; an id it does not know becomes a new tab
  (`~/.config/herdr-app/AGENTS.md`, "The model").

## Alternatives considered

| Variant | Verdict |
|---|---|
| tmux inside every core terminal | dropped: tmux swallows OSC 7501, so agent states, the cache chip, auto-compact, sound and `hc send --if idle` are lost; persistence is already the core's |
| real tmux sessions built from `~/.tmuxp/*.yaml` | dropped: the same OSC loss; reload only by diffing; `tmuxp freeze` loses command arguments |
| plain ssh + tmux | dropped while every machine runs herdr-core; the fallback for a machine without it |
| tmuxp yaml as the source of a space ("New space from tmuxp", "Reload from tmuxp") | deferred: two sources of truth and a fuzzy diff; can be added later on top of this design without rework |
| **Herdr is the master, tmux is a viewer** | **chosen** |

## Design

A script `herdr-tmux` on each remote machine. It only reads `hc ls --json` / `hc get --json` and builds a tmux session of
`hc attach` panes. Herdr's state stays the only state (convention "Herdr's own state first").

```
herdr-tmux                 list the spaces on this machine and ask which to open (a number; good on a phone)
herdr-tmux ls              the same list, no prompt
herdr-tmux <space> [--bare]
                           open the viewer of a space (by name, id prefix or list number); rebuild it if it exists
herdr-tmux new <space> [--dir D] [--bare] [-- <cmd...>]
                           start a program (none: the machine's shell) as a new tab of that space; it shows up in Herdr too
```

### The list

One line per space, built from the labels of the live terminals: number, space name (from `where`), tab count, agent states
(`hc ls` `status`: working / blocked / done / idle), `*` when a viewer session for it already exists. A space with no live
terminal on this machine does not appear (nothing to attach to).

### The viewer session

- tmux session `herdr-<space name>` (sanitized), one per space.
- **Windows only, no panes** (owner: a phone screen is too small). One window per tab, named by the tab part of `where`, in
  tab order (Herdr's tab names `1, 2, …` when unnamed; otherwise by terminal creation time). A tab with splits gets one
  window per terminal (`<tab>`, `<tab>.2`, …).
- Then `bash`: the dock shell (`herdr.panel-shell`).
- Then, by default, `changes` (`lazygit`) and `files` (`fresh`) in the space's folder (the folder of its first terminal).
  They are the viewer's own programs, not core terminals: a reload restarts them, which loses nothing. `--bare` leaves
  them out; both programs are on `ai` and `hostshield`, and a missing one is skipped.
- A tab or bash window runs `hc attach <t>`. Statuses keep working: OSC 7501 is read by the core, not by the viewer.
- Built with plain `tmux new-session` / `new-window` / `split-window` commands, not tmuxp: nothing to write to disk, and the
  owner's `~/.tmuxp/*.yaml` stay untouched.
- **Reload** = run `herdr-tmux <space>` again: it kills only the viewer session and builds it anew (lossless; the
  terminals live in the core) and reattaches to the window that was active. Every client attached to the old session (a
  phone, the workstation) is switched to the new one in the same tmux call, so none is detached (built 2026-12-03). Run
  from a viewer window (`HC_TERMINAL_ID` is one of the space's terminals; `TMUX` is not set there, the shell is a core
  terminal) or without a terminal on stdout, it only rebuilds and does not attach a second, nested client. No tmux key binding is installed (tmux bindings
  are global and would land in the owner's other sessions); the README shows an optional line for `~/.tmux.conf`.

### A new tab from the phone

`herdr-tmux new` runs `hc run --bg --keep --label herdr.space=<id> --label herdr.tab=<new id> --label where=…` with the
program in the space's folder (`--dir`, else the folder of the space's first terminal). Herdr adopts it as a new tab. Then the
viewer is rebuilt so the tab appears there as well. A new **space** from the phone is out of scope (unverified that Herdr
adopts an unknown space on a remote machine).

**Built 2026-12-03**, `herdr-tmux new <space> [--dir D] [--bare] [-- <program> [args...]]`:
- The command: `hc run --json --bg --keep --no-parent --cwd <folder> --label herdr.space=<space id> --label herdr.tab=<tab id>
  --label where=<space name> / <tab count + 1>`, then `-- /bin/bash -ic '"$@"; exec "$0" -i' /bin/bash <program...>`, the form
  Herdr itself uses for a program in a tab (seen in `hc get`): the shell loads `~/.bashrc` (the project `.env` block) and stays
  when the program ends, so the tab is not closed with it. No program: no argv, `hc run` starts the machine's own shell.
  `--no-parent`: started from a viewer window, the caller is the dock shell, and a child would end with it. `hc` has `--cwd`
  (the script's option stays `--dir`; a given folder must exist, `~` is expanded).
- The tab id has Herdr's own format, `tb` + 32 hex digits (a uuid4 without dashes; the ids in `herdr-app ls`).
- The folder without `--dir`: the live folder (foreground cwd) of the space's first tab terminal, as the viewer uses.
- When the space's viewer session `herdr-<space>` exists (`TMUX` need not be set): it is rebuilt in place, the new tab's
  window is selected and every attached client follows (the reload above). Otherwise the script prints the new terminal and
  `herdr-tmux <space>` to open the viewer.
- **Verified on the workstation's local core** (space `pe`, not the active one): the terminal was adopted at once as a new tab
  of the space (`herdr-app ls`), and after `hc kill` of that terminal the tab was gone. Done twice: with a hand-written
  `hc run` and with `herdr-tmux new pe -- sleep 300`.
- **What differs from the design:**
  - **No `--name`.** Herdr names an adopted tab by its position, as an unnamed tab ("2"), and rewrites `where` to match
    (`pe / 3` became `pe / 2`: it was placed after the active tab); a `where` set later does not rename the tab, and no label
    names a tab (`tab.rename` is an app command, not reachable from the machine). Open: drop the name for good, or rename
    through the app when it is reachable.
  - **"Inside the viewer" is not `TMUX`** *(built 2026-12-03)*. A shell in a viewer window is a core terminal (`hc attach`),
    started by Herdr, so `TMUX` is not set in it. Built instead: a viewer that exists is always rebuilt, the clients attached
    to the old session (`tmux list-clients -t`) are switched to the new one during the swap (`switch-client -c`), and the
    nested case is recognised by `HC_TERMINAL_ID` (see Reload). Checked with a real tmux server on a private socket folder and
    a control-mode client (`tests/herdr_tmux_test.py`, `RealTmuxTest`): the client survives the rebuild.

### Install: one script for the whole repo, two roles

Owner: one `install.sh` installs everything (status lines, Herdr, the remote script); a **workstation** gets the Herdr app
parts, a **server** only what its agents and tmux need. It lives at the repo root because it spans components; each
component keeps its own sync tool, and `install.sh` only calls them in order.

| Part | Tool it calls | Workstation | Server |
|---|---|---|---|
| status lines + analyzer | `harness-status-line/harness_status_line.py deploy` | yes | yes, with `--existing-only`: only the harness homes that exist there (`~/.claude`, `~/.qwen`, `~/.codex` on `ai` and `hostshield`), no profile home is created |
| agent-side Herdr parts: Claude / Qwen hooks, the `~/.bashrc` `.env` block | `herdr_sync.py deploy --agent-only` (new flag) | yes (inside the full deploy) | yes (the hooks are guarded by `HC_TERMINAL_ID`, which core terminals have there too) |
| Herdr app parts: mods, layout, theme, programs, keys | `herdr_sync.py deploy` | yes | no |
| profiles | `herdr_profile.py deploy` | yes | no |
| `herdr-tmux` → `~/.local/bin/` | `ade/herdr/remote/install-tmux.sh` | optional (`ssh` into this machine) | yes |
| the servers themselves | `--servers` (below) | on request | — |

```
./install.sh [workstation|server] [--dry-run] [--check] [--servers all|<machine>...]
```

- **Role**: given, else detected: `herdr-app` on `PATH` → workstation, otherwise server. The detected role is printed first.
- **`--check`** runs every step's `status` and exits 1 when anything is out of date (a status-line fragment *only in live*,
  which the repo does not manage and `deploy` cannot change, is shown as a `note`); **`--dry-run`** passes `--dry-run` down.
- Each step reports in one line; a failed step stops the run with its tool's output (the earlier steps stay done, every tool
  is idempotent, so a rerun continues).
- **Dependencies** are checked before anything is written: `python3 >= 3.11`, `bash >= 4.2`, `jq`, `awk` (status lines);
  `tmux`, `hc` (server); `herdr-app` (workstation). The panel tools are checked by `install-tools.sh` (section Tools). Nothing is installed through a
  package manager and nothing runs as root; a missing tool is reported with what needs it.
- **`--servers`** (workstation only): over the existing connection, packs the parts a server needs (`harness-status-line/`,
  the agent-side files of `ade/herdr/`, `ade/herdr/remote/`, `install.sh`; never `.git`, `.env` or runtime data) and unpacks
  them on each machine into `~/.local/share/ai_env/repo/` (`tar | hc exec -i --on <m> -- tar x`), then runs
  `install.sh server` there through `hc exec --on <m>`. `all` = every non-temporary machine of `hc machine ls`. No git and
  no repo credentials are needed on the server. A server with its own clone can run `./install.sh server` itself.
- `install.sh --check --servers all` gives the status of every machine in one run.

The README "New machine" block shrinks to `git clone ...` + `./install.sh` (the owner of the procedure once built).

### Tools: `install-tools.sh` and the + menu (built 2026-12-03)

Owner 2026-12-03: install the TUI tools that stand in for our panels on a server (and locally too); LazyVim rather than a bare
nvim, and fresh; Herdr should know which are installed and offer them the way it offers the agents.

**One list, `tools.json` at the repo root** (next to `install.sh`), one entry per tool, keyed by the same id as its
`programs.json` entry:

| Id | Tier | What for | Source (pinned version, checked 2026-12-03) | Checksum |
|---|---|---|---|---|
| `hc`, `git`, `python3`, `jq` | required | the viewer, status lines | not installed by the script: checked only, a missing one is reported | — |
| `tmux` | required | the phone viewer | `tmux/tmux-builds` static build v3.8, only when tmux is missing | GitHub asset digest |
| `lazygit` | panels | Changes | `jesseduffield/lazygit` v0.67.0, `lazygit_<v>_linux_x86_64.tar.gz` | `checksums.txt` |
| `fresh` | panels | Files | `sinelaw/fresh` v0.5.10, static musl tarball | `<asset>.sha256` |
| `revdiff` | panels | reviewing a diff | `umputun/revdiff` v1.15.0, `revdiff_<v>_linux_amd64.tar.gz` | `revdiff_<v>_checksums.txt` |
| `lazyvim` | panels | an editor | Neovim v0.12.7 tarball (`nvim-linux-x86_64.tar.gz`) + tree-sitter CLI v0.27.2 + `LazyVim/starter` into `~/.config/nvim`, plugins pre-installed with `nvim --headless "+Lazy! sync" +qa` | GitHub asset digest |
| `tmuxp` | optional | the owner's own yaml sessions (`herdr-tmux` does not need it) | `uv tool install tmuxp==1.84.0` | PyPI (uv) |

Linux x86_64 and arm64 (assets exist for both; the asset name per arch is in `tools.json`). macOS is not covered now.

**`install-tools.sh`** (repo root, bash + python3 for JSON):

```
./install-tools.sh --check              table: id, tier, installed version (or —), pinned version, what for; exit 1 if a required or panels tool is missing
./install-tools.sh [--dry-run] [ID...]  install the given ones; no ids = every required (tmux only) and panels tool that is missing
./install-tools.sh --upgrade [ID...]    also replace an older one with the pinned version
```

- **Without root, into the user's folders only:** binaries into `~/.local/bin`; a tool that is a folder (Neovim, fresh) into
  `~/.local/opt/<id>-<version>/` with a link in `~/.local/bin`. Nothing goes through a package manager.
- **"Installed"** = found on `PATH` (in the login shell) at any version; older than the pin is a note, replaced only with
  `--upgrade`. A copy in `~/.local/bin` comes before `/usr/bin` on both servers' `PATH`, so it shadows a package's copy
  (`fresh` 0.4.0 from a `.deb` on the servers, `lazygit` 0.57 from Ubuntu here).
- **Every download is checked** against its sha256 before it is unpacked (the release's checksum file, else the asset's
  `digest` from the GitHub API); a mismatch stops that tool. Downloads go to a fresh temp folder, removed afterwards.
- **LazyVim** is installed only where `~/.config/nvim` does not exist; otherwise it is reported and left alone. Its headless
  plugin sync needs the network and a C compiler (treesitter); a missing compiler is a note, the editor still works.
- Pinned versions change only by editing `tools.json`; `--check` also says when a newer release exists (one GitHub API call
  per tool, skipped when offline).

**`install.sh`** runs `install-tools.sh --check` as one more step on both roles and shows its table. It installs tools only
with `--tools` (`./install.sh --tools`, `./install.sh --servers all --tools`): downloading third-party programs stays an
explicit step. `--servers` ships `install-tools.sh` and `tools.json` with the rest.

**Herdr: the tools in the + menu, as the agents.** `programs.json` gets entries with `run` for `lazygit`, `fresh`, `revdiff` and
`lazyvim` (name "LazyVim", `run: ["nvim"]`). `knownAgents({on})` then reports for each whether the space's machine has it, the
same check the agents get. `add-menu` shows them in their own group "Tools" under the agents, in the same notation (icon, name,
number key, "not installed" dimmed and only when the check could run); a pick opens a new tab in the space's folder running it.
The ids of the "Tools" group are a constant in `add-menu` (`programs.json` has no field for a group).

**`herdr-tmux`** windows follow the same ids: `changes` (lazygit), `files` (fresh), and a new `review` (revdiff); each only when
installed; `--bare` still leaves them out. LazyVim gets no window of its own (start it in `bash` when needed).

**Built, what the design left open** (2026-12-03):
- `tools.json` per tool: `tier`, `purpose`, `version` (the pin; null = check only), `probe` (binary, args, version regex);
  a downloaded tool has `parts` (repo, tag, asset per arch, checksum source `{"file"}` or `{"digest"}`, `layout`
  `tar-bin` / `tar-folder` / `gz-bin`, `bins`); `lazyvim` adds `starter`, `tmuxp` has `uv.package`, `tmux` `only_when_missing`.
- tmux is replaced only when named (`--upgrade tmux`): a new client against a running older tmux server breaks.
- `lazyvim` counts as installed when `nvim` is on `PATH` and `~/.config/nvim` exists; a config that is not LazyVim is a note.
- Lookup order: the login shell's `PATH`, the current `PATH`, `~/.local/bin`; an older copy shadowing the new one is a note.
- `install.sh --tools` runs before the dependency check (so a tmux it installs passes it); `--check --tools` is a usage
  error; over `--servers` the run gets `hc exec`'s maximum timeout, 600 s. Old `~/.local/opt/<part>-<version>` folders stay.
- programs.json: `lazyvim` has no `match` (an explicit `nvim` key wins over it); our `lazygit` entry replaces the built-in
  look (icon, tile). add-menu: `menuGroups` in `menu.js`, number keys continue from the agents to the tools, at most 9.


### After a login

Separate from the viewer, but part of remote work: in `hs-workspace` the tabs were seen showing a local shell after
`hc machine login`. Not reproduced on 2026-12-03 (all its tabs and the dock are on `hostshield`). To capture next time it
happens, before any reload: `herdr-app ls`, `herdr-app shot`.

## Phases

1. *(built 2026-12-03)* `herdr-tmux` (list, viewer, reload) + `ade/herdr/remote/install-tmux.sh` + tests (grouping on recorded `hc` JSON).
2. *(built 2026-12-03)* Root `install.sh` (roles, `--check`, `--dry-run`, dependencies) + `herdr_sync.py --agent-only` + tests with a fake home.
3. *(built 2026-12-03; installed on `hostshield` and `ai`)* `install.sh --servers` (pack, unpack, run over `hc`); tests with a fake `hc`.
4. *(built 2026-12-03)* `herdr-tmux new` (adoption verified on the workstation's local core; no `--name`, see "A new tab from
   the phone").
4a. *(built 2026-12-03; installed on the workstation, `hostshield` and `ai`, the phone flow checked by the owner on
   `hostshield`)* Tools: `tools.json`, `install-tools.sh`, the `install.sh` step and `--tools`, `programs.json` entries, the "Tools" group in
   `add-menu`, the `review` window in `herdr-tmux`.
5. *(built 2026-12-03)* README "New machine" (`./install.sh`) and "How to use": the phone flow (`ssh <machine>` → `herdr-tmux`).

## Open decisions

1. **Herdr and a phone attached at the same time** — checked and decided 2026-12-03. The core gives the terminal the size of
   its last active viewer (the last to attach or to send a key) and goes back to the other one when that viewer leaves
   (tested with two `hc attach` of 120x40 and 60x20 on a scratch terminal). Owner: that is enough; no "take over" button,
   no mark in the pane header (both viewers are the owner's own), no `--observe` mode.
2. **Limit history on a server** — decided 2026-12-03 (owner: "по рекомендации"). If a server's agents use the same account
   as the workstation, its status line records the same limits a second time (harness-status-line: a second machine, imports
   and `outside_use`). `install.sh server` installs the status line as it is; joining the histories is a separate task.

3. **fresh's shared editor** — decided 2026-12-03 (owner accepted the proposal). A bare `fresh` attaches to one background
   editor that outlives the terminal, and a later `fresh` in another folder switches that same editor. The + menu and the
   `files` window start it as the owner does today (`fresh`); `fresh --simple` (no shared editor) if two spaces fight over it.

## Gotchas

- Labels on the machine use machine-local ids; the app shows them with a `<machine>/` prefix (strip it when writing labels).
- `where` is written by Herdr; a terminal started by hand without it falls back to its address in the list.
