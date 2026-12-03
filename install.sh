#!/usr/bin/env bash
# Install the AI environment of this repo on this machine, in one of two roles
# (design: ade/herdr/docs/remote.md, "Install: one script for the whole repo, two roles").
#
#   ./install.sh [workstation|server] [--dry-run] [--check] [--with-tmux] [--tools] [--servers all|<machine>...]
#
# Role: given, else detected: `herdr-app` on PATH -> workstation, otherwise server. It is printed first.
#   both         harness-status-line/harness_status_line.py deploy      status lines + analyzer
#                (server: --existing-only, only the harness homes that exist there)
#   workstation  ade/herdr/herdr_sync.py deploy                         Herdr app parts + agent-side parts
#                ade/herdr/herdr_profile.py deploy                      every profile home
#   server       ade/herdr/herdr_sync.py deploy --agent-only            Claude / Qwen hooks, ~/.bashrc .env block
#   server, or workstation with --with-tmux
#                ade/herdr/remote/install-tmux.sh                       herdr-tmux -> ~/.local/bin
#   both         install-tools.sh --check                               the third-party tools of tools.json (a table;
#                informational: a missing panels tool is a note, never a failure of install.sh)
# Each component keeps its own sync tool; this script only checks the dependencies and calls the tools in order.
# Nothing is installed through a package manager and nothing runs as root.
#
#   --dry-run    pass --dry-run to every tool (nothing is written) and show what it would change
#   --check      run every step's status instead; exit 1 when anything is out of date (a status-line fragment
#                only in live, which the repo does not manage, is a note)
#   --with-tmux  workstation: also install herdr-tmux (to `ssh` into this machine)
#   --tools      first run install-tools.sh (with --dry-run on --dry-run): download and install the missing
#                required (tmux) and panels tools of tools.json into ~/.local, before the dependency check, so a
#                tmux it installs counts; a tool that failed to install stops the run. Not with --check.
#   --servers all|<machine>...
#                workstation only, instead of the local steps: pack the parts a server needs (git-tracked or
#                untracked-but-not-ignored files of SERVER_PATHS; never .git, .env, tests or runtime data), unpack
#                them on each machine over herdr-core (`hc exec -i --on <m>`) into ~/.local/share/ai_env/repo
#                (a new folder swapped in, so removed files do not linger) and run `install.sh server` there.
#                With --check / --dry-run the pack goes to a temporary folder on the machine, removed afterwards:
#                the installed copy is never changed. `all` = the machines of `hc machine ls` not `temporary`;
#                a machine not connected is reported and skipped. Each machine's output is under `== <machine>`.
#
# Exit codes: 0 done / in sync, 1 out of date (--check), 2 missing dependency, 3 a machine not reached
# (--servers), 64 bad usage; a failed step stops the run with its tool's output and exit code. With --servers,
# --tools is passed on to each machine's `install.sh server`.
# With --servers: the worst (highest) code over the machines.
# AI_ENV_PYTHON overrides the python3 the tools run with (default: python3 from PATH).
set -u

src=${BASH_SOURCE[0]}
dir=${src%/*}
[[ $dir == "$src" ]] && dir=.
ROOT=$(cd "$dir" && pwd)
PY=${AI_ENV_PYTHON:-python3}

usage() {
  echo "usage: ./install.sh [workstation|server] [--dry-run] [--check] [--with-tmux] [--tools] [--servers all|<machine>...]" >&2
  exit 64
}

role="" dry_run=0 check=0 with_tmux=0 tools=0 servers=0 machines=()
while (($#)); do
  case $1 in
    workstation|server) [[ -z $role ]] || usage; role=$1 ;;
    --dry-run) dry_run=1 ;;
    --check) check=1 ;;
    --with-tmux) with_tmux=1 ;;
    --tools) tools=1 ;;
    --servers)
      servers=1
      shift
      (($#)) && [[ $1 != -* ]] || usage
      while (($#)) && [[ $1 != -* ]]; do machines+=("$1"); shift; done
      continue ;;
    -h|--help) sed -n '2,/^set -u/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
    *) usage ;;
  esac
  shift
done
((dry_run && check)) && { echo "--dry-run and --check exclude each other (--check writes nothing)" >&2; exit 64; }
((check && tools)) && { echo "--tools installs, --check writes nothing: run them one after the other" >&2; exit 64; }
((servers && with_tmux)) && { echo "--with-tmux does not apply to --servers (a server always gets herdr-tmux)" >&2; exit 64; }

if [[ -n $role ]]; then
  echo "role: $role (given)"
elif command -v herdr-app >/dev/null 2>&1; then
  role=workstation
  echo "role: workstation (detected: herdr-app on PATH)"
else
  role=server
  echo "role: server (detected: no herdr-app on PATH)"
fi

# ---- --servers: ship the server parts to other machines and run `install.sh server` there

# What a server's `install.sh server` reads: the status lines (their sync tool and every harness folder it deploys
# from), herdr_sync.py with its --agent-only inputs (AGENT_KINDS), the remote scripts, this script, and the tools
# installer with its list.
SERVER_PATHS=(install.sh install-tools.sh tools.json harness-status-line ':!harness-status-line/tests' ':!harness-status-line/docs'
              ade/herdr/herdr_sync.py ade/herdr/claude-hooks.json ade/herdr/qwen-hooks.json ade/herdr/bashrc.sh
              ade/herdr/remote)
# Never shipped, whatever the paths above match (belt and braces over .gitignore).
NEVER_SHIPPED='(^|/)(\.git|\.venv|_aitna|__pycache__|tests)(/|$)|(^|/)[^/]*\.env$'
REMOTE_DIR='.local/share/ai_env/repo'  # under the machine's home
# Unpack stdin into a new folder, then swap it in for the installed copy.
REMOTE_UNPACK='set -e
dest="$HOME/'$REMOTE_DIR'"
mkdir -p "${dest%/*}"
rm -rf "$dest".new.*
new=$(mktemp -d "$dest.new.XXXXXX")
tar -xzf - -C "$new"
chmod 755 "$new"
if [ -d "$dest" ]; then rm -rf "$dest.old"; mv "$dest" "$dest.old"; fi
mv "$new" "$dest"
rm -rf "$dest.old"'
# Unpack stdin into a temporary folder, run install.sh server "$@" from it, remove it.
REMOTE_TRIAL='set -e
tmp=$(mktemp -d)
trap '\''rm -rf "$tmp"'\'' EXIT
tar -xzf - -C "$tmp"
set +e
bash "$tmp/install.sh" server "$@"'

servers_main() {
  local missing=() tool listing name state temporary rc worst=0 pack out mode_args=() selected=() known=() timeout=300
  local -A states=()
  for tool in hc git tar gzip "$PY"; do
    command -v "$tool" >/dev/null 2>&1 || missing+=("$tool (needed by --servers)")
  done
  if ((${#missing[@]})); then
    echo "missing dependencies (install them, then run again; nothing was changed):"
    printf '  %s\n' "${missing[@]}"
    exit 2
  fi
  ((dry_run)) && mode_args=(--dry-run)
  ((check)) && mode_args=(--check)
  # Downloading the tools and the LazyVim plugin sync take longer than the sync tools; 600 s is the cap of `hc exec`.
  ((tools)) && mode_args+=(--tools) && timeout=600

  listing=$(hc machine ls --json 2>&1) &&
    listing=$("$PY" -c '
import json, sys
for m in json.loads(sys.argv[1])["machines"]:
    print(m["name"], m.get("state") or "unknown", int(bool(m.get("temporary"))), sep="\t")' "$listing" 2>&1)
  rc=$?
  ((rc)) && { echo "hc machine ls --json failed:"; sed 's/^/  /' <<<"$listing"; exit 3; }
  while IFS=$'\t' read -r name state temporary; do
    [[ -n $name ]] || continue
    states[$name]=$state
    known+=("$name")
    if [[ ${machines[0]} == all ]] && ((!temporary)); then
      selected+=("$name")
    fi
  done <<<"$listing"
  [[ ${machines[0]} == all ]] || selected=("${machines[@]}")
  ((${#selected[@]})) || { echo "no machines to install (hc machine ls has no non-temporary machine)"; exit 0; }

  pack=$(mktemp) || exit 3
  trap 'rm -f "$pack"' EXIT
  out=$(server_pack "$pack" 2>&1) || { echo "packing failed:"; sed 's/^/  /' <<<"$out"; exit 3; }
  echo "pack: $out"

  for name in "${selected[@]}"; do
    echo "== $name"
    state=${states[$name]-}
    if [[ -z $state ]]; then
      echo "  unknown machine (hc machine ls: ${known[*]:-none}): skipped"
      rc=64
    elif [[ $state != connected ]]; then
      echo "  not connected (state: $state): skipped"
      rc=3
    elif ((check || dry_run)); then
      out=$(hc exec -i --timeout "$timeout" --on "$name" -- sh -c "$REMOTE_TRIAL" sh "${mode_args[@]}" <"$pack" 2>&1)
      rc=$?
      sed 's/^/  /' <<<"$out"
    else
      out=$(hc exec -i --timeout 120 --on "$name" -- sh -c "$REMOTE_UNPACK" <"$pack" 2>&1)
      rc=$?
      if ((rc)); then
        echo "  unpacking into ~/$REMOTE_DIR failed (exit $rc):"
        sed 's/^/    /' <<<"$out"
        rc=3
      else
        echo "  unpacked into ~/$REMOTE_DIR"
        out=$(hc exec --timeout "$timeout" --on "$name" -- sh -c 'exec bash "$HOME/'"$REMOTE_DIR"'/install.sh" server "$@"' sh "${mode_args[@]}" 2>&1)
        rc=$?
        sed 's/^/  /' <<<"$out"
      fi
    fi
    ((rc > worst)) && worst=$rc
  done
  exit "$worst"
}

server_pack() {  # server_pack FILE: the server parts as a .tar.gz into FILE; prints the file count
  local file list=()
  while IFS= read -r -d '' file; do
    [[ -f $ROOT/$file && ! $file =~ $NEVER_SHIPPED ]] && list+=("$file")
  done < <(git -C "$ROOT" ls-files -z --cached --others --exclude-standard -- "${SERVER_PATHS[@]}")
  ((${#list[@]})) || { echo "no files to pack (is $ROOT a git clone?)"; return 1; }
  printf '%s\0' "${list[@]}" | tar -czf "$1" -C "$ROOT" --null --no-recursion -T - || return 1
  echo "${#list[@]} files from $ROOT"
}

if ((servers)); then
  [[ $role == workstation ]] || { echo "--servers runs on a workstation (this run's role: $role)" >&2; exit 64; }
  if [[ ${machines[0]} == all ]] && ((${#machines[@]} > 1)); then
    echo "--servers: 'all' or machine names, not both" >&2
    exit 64
  fi
  servers_main
fi

tmux_viewer=0
[[ $role == server ]] || ((with_tmux)) && tmux_viewer=1

# ---- --tools: install the missing third-party tools first, so that a tmux it installs passes the dependency check

TOOLS_SCRIPT=$ROOT/install-tools.sh
if ((tools)); then
  [[ -f $TOOLS_SCRIPT ]] || { echo "--tools: $TOOLS_SCRIPT not found" >&2; exit 64; }
  echo "tools ($( ((dry_run)) && echo 'dry run, ' )install-tools.sh):"
  tools_args=()
  ((dry_run)) && tools_args=(--dry-run)
  tools_out=$(bash "$TOOLS_SCRIPT" "${tools_args[@]}" 2>&1)
  rc=$?
  while IFS= read -r line; do
    [[ -z $line || $line == "dry run (nothing is written):" ]] || printf '  %s\n' "$line"
  done <<<"$tools_out"
  ((rc)) && { echo "  FAILED       tools (install-tools.sh, exit $rc)"; exit "$rc"; }
  # A tool just installed into ~/.local/bin counts for the dependency check even if this shell's PATH lacks it.
  [[ ":$PATH:" == *":$HOME/.local/bin:"* ]] || PATH=$PATH:$HOME/.local/bin
fi

# ---- dependencies, before anything is written

missing=()
need() {  # need TOOL WHAT-NEEDS-IT
  command -v "$1" >/dev/null 2>&1 || missing+=("$1 (needed by $2)")
}
if ! command -v "$PY" >/dev/null 2>&1; then
  missing+=("python3 >= 3.11 (needed by every sync tool and the status-line analyzer): not found")
elif ! "$PY" -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2>/dev/null; then
  missing+=("python3 >= 3.11 (needed by every sync tool and the status-line analyzer): found $("$PY" --version 2>&1)")
fi
if ! command -v bash >/dev/null 2>&1; then
  missing+=("bash >= 4.2 (needed by the status lines): not found")
elif ! bash -c '((BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 2)))'; then
  missing+=("bash >= 4.2 (needed by the status lines): found $(bash -c 'echo "$BASH_VERSION"')")
fi
need jq "the status lines"
need awk "the status lines"
[[ $role == workstation ]] && need herdr-app "the Herdr app parts (workstation)"
if ((tmux_viewer)); then
  need tmux "herdr-tmux, the tmux viewer"
  need hc "herdr-tmux (herdr-core CLI)"
fi
if ((${#missing[@]})); then
  echo "missing dependencies (install them, then run again; nothing was changed):"
  printf '  %s\n' "${missing[@]}"
  exit 2
fi
echo "dependencies: ok"
if ((tmux_viewer)); then
  for tool in lazygit fresh; do
    command -v "$tool" >/dev/null 2>&1 || echo "  note: $tool not found (optional: herdr-tmux skips its window)"
  done
fi

# ---- steps

SYNC=$ROOT/ade/herdr/herdr_sync.py
DRY=()
((dry_run)) && DRY=(--dry-run)
stale=0

indent() {  # indent TEXT [SKIP-PATTERN]: the lines of TEXT, indented, without those matching SKIP-PATTERN;
  local line header=""  # a `[target]` header line is shown only when a shown line follows it
  while IFS= read -r line; do
    if [[ -z $line || ( -n ${2:-} && $line =~ $2 ) ]]; then
      continue
    elif [[ -n ${2:-} && $line == \[* ]]; then
      header=$line
      continue
    fi
    [[ -n $header ]] && printf '      %s\n' "$header"
    header=""
    printf '      %s\n' "$line"
  done <<<"$1"
}

fail() {  # fail LABEL RC OUTPUT: stop the run with the tool's output
  printf '  %-12s %s (exit %d)\n' FAILED "$1" "$2"
  indent "$3"
  exit "$2"
}

# Apply mode: run TOOL...; one line, plus what it would change on --dry-run.
run_step() {  # run_step LABEL CMD...
  local label=$1 out rc
  shift
  out=$("$@" 2>&1)
  rc=$?
  ((rc)) && fail "$label" "$rc" "$out"
  if ((dry_run)); then
    printf '  %-12s %s\n' "dry run" "$label"
    indent "$out" 'unchanged|in sync'
  else
    printf '  %-12s %s\n' ok "$label"
  fi
}

# Check mode: VERDICT (ok / stale) of one tool's status output, or a stop when the tool failed.
report() {  # report LABEL VERDICT OUTPUT
  if [[ $2 == ok ]]; then
    printf '  %-12s %s\n' "in sync" "$1"
  else
    stale=1
    printf '  %-12s %s\n' "out of date" "$1"
    indent "$3" 'in sync|unchanged|up to date'
  fi
}

sync_verdict() {  # sync_verdict LABEL RC OUTPUT: herdr_sync.py status (0 + "everything in sync", 1 + "differ")
  if (($2 == 0)) && [[ $3 == *"everything in sync"* ]]; then
    verdict=ok
  elif (($2 == 1)) && [[ $3 == *"file(s) differ"* ]]; then
    verdict=stale
  else
    fail "$1" "$(($2 ? $2 : 1))" "$3"
  fi
}

step_status_lines() {
  local label="status lines (harness-status-line/harness_status_line.py)" out rc line header="" managed="" unmanaged=() scope=()
  # A server gets the status lines only for the harnesses it has: no ~/.codex-personal and the like is created there.
  [[ $role == server ]] && scope=(--existing-only)
  if ((check)); then
    out=$("$PY" "$ROOT/harness-status-line/harness_status_line.py" status "${scope[@]}" 2>&1)
    rc=$?
    ((rc)) && fail "$label" "$rc" "$out"
    # "only in live": the repo has no fragment for it, so deploy cannot change it - a note, not out of date.
    while IFS= read -r line; do
      if [[ $line == \[* ]]; then
        header=${line%%]*}]
      elif [[ $line == *"only in live"* ]]; then
        read -r line _ <<<"$line"
        unmanaged+=("$header $line")
        continue
      fi
      managed+=$line$'\n'
    done <<<"$out"
    [[ $managed =~ DIFFERS|"only in repo" ]] && verdict=stale || verdict=ok
    report "$label" "$verdict" "$managed"
    if ((${#unmanaged[@]})); then
      line=$(printf ', %s' "${unmanaged[@]}")
      printf '  %-12s %s\n' note "status lines: only in live, not managed by the repo: ${line:2}"
    fi
  else
    run_step "$label" "$PY" "$ROOT/harness-status-line/harness_status_line.py" deploy "${scope[@]}" "${DRY[@]}"
  fi
}

step_herdr_sync() {  # step_herdr_sync [--agent-only]
  local label="Herdr ${1:+agent-side parts }(ade/herdr/herdr_sync.py${1:+ $1})" out rc
  if ((check)); then
    out=$("$PY" "$SYNC" status "$@" 2>&1)
    rc=$?
    sync_verdict "$label" "$rc" "$out"
    report "$label" "$verdict" "$out"
  else
    run_step "$label" "$PY" "$SYNC" deploy "$@" "${DRY[@]}"
  fi
}

step_profiles() {
  local label="Herdr profiles (ade/herdr/herdr_profile.py)" out rc line home all="" any_stale=0
  if ((check)); then
    # `deploy` runs herdr_sync.py deploy in every profile home, so its status is herdr_sync.py status in each of them.
    out=$("$PY" "$ROOT/ade/herdr/herdr_profile.py" status 2>&1)
    rc=$?
    ((rc)) && fail "$label" "$rc" "$out"
    while IFS= read -r line; do
      [[ $line =~ ^\ +home:\ (.+)$ ]] || continue
      home=${BASH_REMATCH[1]}
      out=$(HERDR_APP_HOME=$home "$PY" "$SYNC" status 2>&1)
      rc=$?
      sync_verdict "$label: $home" "$rc" "$out"
      [[ $verdict == stale ]] && any_stale=1 && all+=$out$'\n'
    done <<<"$out"
    report "$label" "$( ((any_stale)) && echo stale || echo ok)" "$all"
  else
    run_step "$label" "$PY" "$ROOT/ade/herdr/herdr_profile.py" deploy "${DRY[@]}"
  fi
}

step_tmux() {
  local label="herdr-tmux (ade/herdr/remote/install-tmux.sh)" script=$ROOT/ade/herdr/remote/install-tmux.sh out rc
  [[ -f $script ]] || fail "$label" 1 "$script not found"
  if ((check)); then
    out=$(bash "$script" --check 2>&1)
    rc=$?
    case $rc in
      0) report "$label" ok "$out" ;;
      1) report "$label" stale "$out" ;;
      *) fail "$label" "$rc" "$out" ;;
    esac
  else
    run_step "$label" bash "$script" "${DRY[@]}"
  fi
}

if ((check)); then
  echo "checking (nothing is written):"
elif ((dry_run)); then
  echo "dry run (nothing is written):"
else
  echo "installing:"
fi
step_status_lines
if [[ $role == workstation ]]; then
  step_herdr_sync
  step_profiles
else
  step_herdr_sync --agent-only
fi
((tmux_viewer)) && step_tmux

# Informational: the table of install-tools.sh --check; a missing tool is a note, never out of date or a failure.
step_tools_check() {
  local label="tools (install-tools.sh --check)" out rc
  if [[ ! -f $TOOLS_SCRIPT ]]; then
    printf '  %-12s %s\n' note "tools: $TOOLS_SCRIPT not found, not checked"
    return 0
  fi
  out=$(bash "$TOOLS_SCRIPT" --check 2>&1)
  rc=$?
  case $rc in
    0) printf '  %-12s %s\n' ok "$label" ;;
    1) printf '  %-12s %s\n' note "$label: some are missing (install: ./install.sh --tools)" ;;
    *) printf '  %-12s %s\n' note "$label: failed (exit $rc)" ;;
  esac
  indent "$out"
}
step_tools_check

if ((check)); then
  ((stale)) && { echo "out of date: run ./install.sh $role$( ((with_tmux)) && echo ' --with-tmux') to update"; exit 1; }
  echo "everything in sync"
fi
exit 0
