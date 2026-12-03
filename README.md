# ai_env

One repository with everything needed to set up my AI working environment: on a new machine
from scratch, or to adapt an existing one. It keeps only what I wrote or tuned (scripts, config
fragments, mods, layouts) plus a small sync tool per component that deploys it into place.
Whole configs, keys, logs and collected data stay on the machine.

## Components

| Folder | What it sets up | Lands in |
|---|---|---|
| [`harness-status-line/`](harness-status-line/README.md) | Status lines for Claude Code, Qwen Code, Codex, MiniMax Code and a shared analyzer of all harness logs (limits, burn rate, load modes) | `~/.claude`, `~/.qwen`, `~/.codex*`, `~/.minimax`, `~/.local/share/harness-status-line` |
| [`ade/`](ade/) | Add-ons for ADEs (agentic development environments): one subfolder per app | the app's config home |
| [`ade/herdr/`](ade/herdr/README.md) | Herdr mods (git panel, files with preview and terminal file links, a dock of bash tabs under the right panel, a tab bar) and the `my-main` layout | `~/.config/herdr-app` |

## How it works

The repository is the source of truth. Work happens here; the machine gets it by deploying:

```
edit in ai_env/<component>/  ->  <sync tool> status  ->  <sync tool> deploy  ->  check it works  ->  commit
```

Every component has the same three commands in its own sync tool:

- `status` — what differs between the repository and the machine;
- `deploy [--dry-run]` — repository → machine, merging fragments into existing configs and backing up whatever it replaces;
- `extract [--dry-run]` — machine → repository, only to bring back a change made in place (tried live first, then kept).

| Component | Sync tool |
|---|---|
| `harness-status-line` | `python3 harness_status_line.py status\|deploy\|extract [--only <harness>]` |
| `ade/herdr` | `python3 herdr_sync.py status\|deploy\|extract` |

## New machine

```bash
git clone <this repo> ~/workspace/ai_env && cd ~/workspace/ai_env
./install.sh --check             # what this machine lacks or has out of date; nothing is written
./install.sh --tools             # install: tmux / lazygit / fresh / revdiff / LazyVim into ~/.local, then every component
```

- **The role** is detected: a machine with `herdr-app` on `PATH` is a *workstation* (status lines, Herdr mods, layout,
  profiles), any other is a *server* (status lines, the agent-side hooks, `herdr-tmux`). Give it explicitly as the first
  argument (`./install.sh server`). On a workstation install Herdr first and start it once, so `~/.config/herdr-app` exists;
  after the first install pick the layout once: `herdr-app do layout.switch '{"name":"my-main"}'`.
- **Without `--tools`** nothing is downloaded: the third-party tools are only checked (`./install-tools.sh --check`).
  Their versions are pinned with checksums in `tools.json`; an older copy is replaced only by `./install-tools.sh --upgrade <id>`.
- **Servers from the workstation**, without a clone or git there: `./install.sh --servers all --tools` (or a machine name
  from `hc machine ls`); `./install.sh --check --servers all` shows every machine in one run.
- Dependencies: `python3` >= 3.11, `bash` >= 4.2, `jq`, `awk`, `git`; on a server `tmux` and `hc`. Nothing runs as root.
- Optional afterwards: the dev layer (`uv sync`, akmon in `.venv`) and Herdr profiles
  (`cd ade/herdr && python3 herdr_profile.py new NAME --color #rrggbb`, see [ade/herdr/README.md](ade/herdr/README.md)).

Every step can be rerun: it changes nothing when the machine is already in sync. The design is in
[ade/herdr/docs/remote.md](ade/herdr/docs/remote.md).

## Layout

```
README.md, AGENTS.md      this overview; rules for agents working in the repo
install.sh                the whole repo onto a machine (workstation or server role; --servers, --check, --tools)
install-tools.sh, tools.json  the TUI tools (tmux, lazygit, fresh, revdiff, LazyVim) pinned, checksummed, into ~/.local
harness-status-line/      component: status lines + analyzer (own README, AGENTS, docs/)
ade/
  herdr/                  component: Herdr mods + layout (own README)
pyproject.toml, uv.lock   dev environment only: the akmon pin, nothing to build
_aitna/                   dev layer: the project's own backlog/agents/memory + .akmon/ (materialized guardrails)
```

## akmon (the dev layer)

akmon is installed as a package from its git repository, pinned to a release in `pyproject.toml`
(`akmon @ git+https://github.com/akumidv/ai_akmon@v0.4.0`), mount mode `package`. Its files are in
`.venv`; `.venv/bin/akmon path` prints where. The generated hook wiring calls `.venv/bin/akmon`, so
`uv sync` has to have run. Check: `.venv/bin/akmon sync --check && .venv/bin/akmon verify --strict`.

To work against a local checkout instead of the pin (the files are then a git working copy), on this machine only:

```bash
uv pip install -e ../akmon     # ~/workspace/akmon laid over the pin; `akmon path` now shows the checkout
uv sync                        # back to the pin (uv run and uv sync always do this)
```

A checkout that is ahead of the pinned release generates different pointer files, so `sync --check` and
`verify` report them as stale until `akmon sync` is run (or the checkout sits on the pinned release).
Bump the pin: change the version in `pyproject.toml`, `uv lock --upgrade-package akmon && uv sync`,
then `.venv/bin/akmon init --mode package`.

Agents (and people continuing the work): read [AGENTS.md](AGENTS.md), then the component's own README / AGENTS.

License: [MIT](LICENSE).
