#!/usr/bin/env bash
# Check and install the third-party tools the AI environment uses, listed in tools.json next to this script
# (design: ade/herdr/docs/remote.md, "Tools: install-tools.sh and the + menu").
#
#   ./install-tools.sh --check              table: id, tier, installed version (or -), pinned version, what for;
#                                           exit 1 if a required or panels tool is missing
#   ./install-tools.sh [--dry-run] [ID...]  install the given ones; no ids = every required (tmux only) and panels
#                                           tool that is missing
#   ./install-tools.sh --upgrade [ID...]    also replace one older than its pin with the pinned version
#
# Tiers: required (hc, git, python3, jq are only checked, a missing one is reported; tmux is installed only when it
# is missing, and replaced by --upgrade only when named: `--upgrade tmux`), panels (lazygit, fresh, revdiff, lazyvim),
# optional (tmuxp, installed only when named, through `uv tool install`).
#
# "Installed" = found on PATH at any version: the login shell's PATH, then this shell's PATH, then ~/.local/bin.
# Older than the pin is a note; --upgrade replaces it. Where ~/.local/bin is not on the login PATH, or a copy earlier
# on PATH shadows the one installed, that is a note too.
# LazyVim counts as installed when `nvim` is found and the Neovim config folder (~/.config/nvim, or
# $XDG_CONFIG_HOME/nvim) exists: with LazyVim in it (lua/config/lazy.lua) or with the owner's own config, which is
# never touched (a note says so). `nvim` without a config folder counts as missing: installing adds the starter.
# Its version is Neovim's.
#
# Without root and without a package manager, into the user's folders only: a binary into ~/.local/bin; a tool
# that is a folder (fresh, Neovim) into ~/.local/opt/<part>-<version>/ with a link in ~/.local/bin. Every download
# is checked against its sha256 (the release's checksum file, else the asset's digest from the GitHub API) before
# it is unpacked; a mismatch stops that tool, the others go on. Downloads go to a fresh temp folder, removed after.
# LazyVim = the Neovim tarball + the tree-sitter CLI + `git clone LazyVim/starter ~/.config/nvim` (its .git
# removed), only where that folder does not exist; then `nvim --headless "+Lazy! sync" +qa` pre-installs the
# plugins (needs the network; a missing C compiler, needed by treesitter, is a note: the editor still works).
#
# --check also says when a newer release than the pin exists (one GitHub / PyPI API call per tool; after the
# first failed call the rest is skipped: offline is silent). Pins change only by editing tools.json.
#
# Exit codes: 0 done / nothing missing, 1 a required or panels tool missing (--check) or a tool failed to install,
# 64 bad usage.
# Overrides (tests): TOOLS_JSON (the list), TOOLS_BIN (~/.local/bin), TOOLS_OPT (~/.local/opt), TOOLS_PATH (the
# PATH to look tools up in, instead of the login shell's), TOOLS_ARCH (uname -m), TOOLS_DOWNLOAD_BASE
# (https://github.com), TOOLS_API_BASE (https://api.github.com), TOOLS_PYPI_BASE (https://pypi.org),
# TOOLS_LAZYVIM_STARTER (the starter's git URL), TOOLS_OFFLINE=1 (no newer-release calls), AI_ENV_PYTHON (python3).
set -u

src=${BASH_SOURCE[0]}
dir=${src%/*}
[[ $dir == "$src" ]] && dir=.
ROOT=$(cd "$dir" && pwd)
PY=${AI_ENV_PYTHON:-python3}
TOOLS_JSON=${TOOLS_JSON:-$ROOT/tools.json}
BIN=${TOOLS_BIN:-$HOME/.local/bin}
OPT=${TOOLS_OPT:-$HOME/.local/opt}
DOWNLOAD_BASE=${TOOLS_DOWNLOAD_BASE:-https://github.com}
API_BASE=${TOOLS_API_BASE:-https://api.github.com}
PYPI_BASE=${TOOLS_PYPI_BASE:-https://pypi.org}
NVIM_CONFIG=${XDG_CONFIG_HOME:-$HOME/.config}/nvim
ARCH=${TOOLS_ARCH:-$(uname -m)}
case $ARCH in
  amd64) ARCH=x86_64 ;;
  arm64) ARCH=aarch64 ;;
esac

usage() {
  echo "usage: ./install-tools.sh --check [ID...] | [--dry-run] [--upgrade] [ID...]" >&2
  exit 64
}

mode=install dry_run=0 ids=()
while (($#)); do
  case $1 in
    --check) [[ $mode == install ]] || usage; mode=check ;;
    --upgrade) [[ $mode == install ]] || usage; mode=upgrade ;;
    --dry-run) dry_run=1 ;;
    -h|--help) sed -n '2,/^set -u/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
    -*) usage ;;
    *) ids+=("$1") ;;
  esac
  shift
done
[[ $mode == check ]] && ((dry_run)) && { echo "--dry-run and --check exclude each other (--check writes nothing)" >&2; exit 64; }
command -v "$PY" >/dev/null 2>&1 || { echo "python3 not found (install-tools.sh reads tools.json with it)" >&2; exit 64; }
[[ -f $TOOLS_JSON ]] || { echo "tools list not found: $TOOLS_JSON" >&2; exit 64; }

# ---- tools.json, versions and checksums (python3: JSON and regexes)

read -r -d '' HELPER <<'PYEOF'
import hashlib, json, re, shutil, subprocess, sys

def load():
    with open(sys.argv[1]) as f:
        return {t["id"]: t for t in json.load(f)["tools"]}

def key(version):
    return [(0, int(p)) if p.isdigit() else (1, p) for p in re.findall(r"\d+|[a-z]+", version.lower())]

def fill(text, part, asset=""):
    return text.replace("{version}", part["version"]).replace("{asset}", asset)

def main():
    command, args = sys.argv[2], sys.argv[3:]
    if command == "tools":  # id tier pin kind only_when_missing purpose
        for t in load().values():
            kind = "parts" if t.get("parts") else "uv" if t.get("uv") else "check"
            print(t["id"], t["tier"], t.get("version") or "-", kind, int(bool(t.get("only_when_missing"))),
                  t["purpose"], sep="\t")
    elif command == "probe":  # probe ID PART PATH: "<path>\t<version or ?>", exit 1 when not on PATH
        tool = load()[args[0]]
        probe = next((p.get("probe") for p in tool.get("parts", []) if p["name"] == args[1]), None) or tool["probe"]
        found = shutil.which(probe["bin"], path=args[2])
        if not found:
            sys.exit(1)
        try:
            out = subprocess.run([found, *probe["args"]], capture_output=True, text=True, timeout=20,
                                 stdin=subprocess.DEVNULL)
            match = re.search(probe["regex"], out.stdout + out.stderr)
        except (OSError, subprocess.SubprocessError):
            match = None
        print(found, match.group(1) if match else "?", sep="\t")
    elif command == "parts":  # parts ID ARCH: name repo tag version asset checksum-kind checksum-asset layout bins
        for part in load()[args[0]].get("parts", []):
            asset = part["asset"].get(args[1])
            if not asset:
                sys.exit(f"{args[0]}: no {part['name']} asset for the architecture {args[1]!r} in tools.json")
            asset = fill(asset, part)
            checksum = part["checksum"]
            kind, source = ("file", fill(checksum["file"], part, asset)) if "file" in checksum else ("digest", "-")
            bins = ",".join(f"{name}={member}" for name, member in part["bins"].items())
            print(part["name"], part["repo"], fill(part["tag"], part), part["version"], asset, kind, source,
                  part["layout"], bins, sep="\t")
    elif command == "field":  # field ID KEY [SUBKEY]: a string value, empty when absent
        value = load()[args[0]]
        for name in args[1:]:
            value = value.get(name, "") if isinstance(value, dict) else ""
        print(value if isinstance(value, str) else "")
    elif command == "sha-file":  # sha-file FILE ASSET: the sha256 of ASSET in a "<sha>  <name>" list (or a bare sha)
        with open(args[0]) as f:
            lines = [line.split() for line in f if line.strip()]
        for words in lines:
            if len(words) >= 2 and words[1].lstrip("*") == args[1]:
                print(words[0].lower()); return
        if len(lines) == 1 and len(lines[0]) == 1:
            print(lines[0][0].lower()); return
        sys.exit(1)
    elif command == "sha-digest":  # sha-digest RELEASE-JSON ASSET: the asset's "sha256:..." digest
        with open(args[0]) as f:
            release = json.load(f)
        for asset in release.get("assets", []):
            if asset.get("name") == args[1] and str(asset.get("digest") or "").startswith("sha256:"):
                print(asset["digest"][7:].lower()); return
        sys.exit(1)
    elif command == "sha256":  # sha256 FILE
        digest = hashlib.sha256()
        with open(args[0], "rb") as f:
            for block in iter(lambda: f.read(1 << 20), b""):
                digest.update(block)
        print(digest.hexdigest())
    elif command == "older":  # older A B: exit 0 when A is older than B
        sys.exit(0 if key(args[0]) < key(args[1]) else 1)
    elif command == "latest":  # latest github|pypi JSON-FILE: the newest released version
        with open(args[1]) as f:
            data = json.load(f)
        print((data["tag_name"] if args[0] == "github" else data["info"]["version"]).lstrip("v"))

main()
PYEOF

helper() { "$PY" -I -c "$HELPER" "$TOOLS_JSON" "$@"; }

tilde() { [[ $1 == "$HOME"/* ]] && printf '~%s' "${1#"$HOME"}" || printf '%s' "$1"; }

if [[ -n ${TOOLS_PATH+x} ]]; then
  LOGIN_PATH=$TOOLS_PATH
else
  LOGIN_PATH=$(bash -lc 'printf %s "$PATH"' </dev/null 2>/dev/null) || LOGIN_PATH=""
  [[ -n $LOGIN_PATH ]] || LOGIN_PATH=$PATH
  LOGIN_PATH+=:$PATH
fi
LOOKUP=$LOGIN_PATH:$BIN

declare -A TIER PIN KIND ONLY_MISSING PURPOSE
ORDER=()
listing=$(helper tools) || { echo "cannot read $TOOLS_JSON" >&2; exit 64; }
while IFS=$'\t' read -r id tier pin kind only purpose; do
  ORDER+=("$id")
  TIER[$id]=$tier PIN[$id]=$pin KIND[$id]=$kind ONLY_MISSING[$id]=$only PURPOSE[$id]=$purpose
done <<<"$listing"
for id in "${ids[@]}"; do
  [[ -n ${TIER[$id]-} ]] || { echo "unknown tool: $id (tools.json has: ${ORDER[*]})" >&2; exit 64; }
done

# probe ID [PART]: sets FOUND (path) and VERSION; returns 1 when not found
probe() {
  local out
  FOUND="" VERSION=""
  out=$(helper probe "$1" "${2:-}" "$LOOKUP") || return 1
  IFS=$'\t' read -r FOUND VERSION <<<"$out"
}

# lazyvim_config: "lazyvim", "own" (a config that is not LazyVim) or "none"
lazyvim_config() {
  if [[ -f $NVIM_CONFIG/lua/config/lazy.lua ]]; then echo lazyvim
  elif [[ -e $NVIM_CONFIG ]]; then echo own
  else echo none
  fi
}

# installed ID: sets FOUND / VERSION as probe does; lazyvim also needs a config folder
installed() {
  probe "$1" || return 1
  [[ $1 != lazyvim || $(lazyvim_config) != none ]]
}

older() { [[ $1 != "?" && $2 != - ]] && helper older "$1" "$2"; }

fetch() {  # fetch URL FILE
  curl -fsSL --retry 2 --connect-timeout 15 -o "$2" "$1"
}

# ---- --check

OFFLINE=${TOOLS_OFFLINE:-0}
LATEST=""
newer_release() {  # newer_release ID: sets LATEST to the newest release when it is newer than the pin
  local id=$1 repo url file="$TMP/latest-$1.json" latest kind
  LATEST=""
  ((OFFLINE)) && return 0
  [[ ${PIN[$id]} == - ]] && return 0
  if [[ ${KIND[$id]} == uv ]]; then
    url="$PYPI_BASE/pypi/$(helper field "$id" uv package)/json"
    kind=pypi
  else
    repo=$(helper parts "$id" "$ARCH" 2>/dev/null | head -n1 | cut -f2)
    [[ -n $repo ]] || return 0
    url="$API_BASE/repos/$repo/releases/latest"
    kind=github
  fi
  if ! curl -fsSL --connect-timeout 5 --max-time 10 -o "$file" "$url" 2>/dev/null; then
    OFFLINE=1
    return 0
  fi
  latest=$(helper latest "$kind" "$file" 2>/dev/null) || return 0
  helper older "${PIN[$id]}" "$latest" && LATEST=$latest
  return 0
}

check_main() {
  local id shown version notes=() missing=() config
  local -a selected=("${ids[@]}")
  ((${#selected[@]})) || selected=("${ORDER[@]}")
  printf '%-9s %-9s %-10s %-9s %s\n' id tier installed pinned "what for"
  for id in "${selected[@]}"; do
    shown=-
    if probe "$id"; then
      version=$VERSION
      shown=$version
      if [[ $id == lazyvim ]]; then
        config=$(lazyvim_config)
        if [[ $config == none ]]; then
          shown=-
          notes+=("lazyvim: nvim $version found ($(tilde "$FOUND")) but no $(tilde "$NVIM_CONFIG"): ./install-tools.sh lazyvim adds the LazyVim starter")
        elif [[ $config == own ]]; then
          notes+=("lazyvim: $(tilde "$NVIM_CONFIG") is the owner's own config, not LazyVim (left alone)")
        fi
      fi
      if [[ $shown != - ]] && older "$version" "${PIN[$id]}"; then
        notes+=("$id $version ($(tilde "$FOUND")) is older than the pin ${PIN[$id]}: ./install-tools.sh --upgrade $id replaces it")
      fi
    fi
    if [[ $shown == - ]]; then
      [[ ${TIER[$id]} == optional ]] || missing+=("$id")
    fi
    newer_release "$id"
    [[ -n $LATEST ]] && notes+=("$id: a newer release exists: $LATEST (pinned ${PIN[$id]}; pins change in tools.json)")
    printf '%-9s %-9s %-10s %-9s %s\n' "$id" "${TIER[$id]}" "$shown" "${PIN[$id]}" "${PURPOSE[$id]}"
  done
  local note
  for note in "${notes[@]}"; do echo "note: $note"; done
  if ((${#missing[@]})); then
    local installable=() by_hand=()
    for id in "${missing[@]}"; do
      [[ ${KIND[$id]} == check ]] && by_hand+=("$id") || installable+=("$id")
    done
    ((${#installable[@]})) && echo "missing: ${installable[*]} (install: ./install-tools.sh ${installable[*]})"
    ((${#by_hand[@]})) && echo "missing: ${by_hand[*]} (not installed by this script: install them yourself)"
    return 1
  fi
  echo "nothing missing"
}

# ---- install

failed=() shadow_notes=()

fail_tool() {  # fail_tool ID MESSAGE
  printf '  %-13s %s: %s\n' FAILED "$1" "$2"
  failed+=("$1")
}

place_file() {  # place_file SRC DEST: copy an executable into place atomically
  mkdir -p "${2%/*}" && cp "$1" "$2.new.$$" && chmod 755 "$2.new.$$" && mv -f "$2.new.$$" "$2"
}

place_link() {  # place_link TARGET LINK
  mkdir -p "${2%/*}" && ln -sfn "$1" "$2.new.$$" && mv -Tf "$2.new.$$" "$2"
}

note_shadow() {  # note_shadow BIN-NAME: a copy earlier on PATH hides the one just installed
  local first
  first=$(PATH=$LOOKUP command -v "$1" 2>/dev/null)
  [[ -n $first && $first != "$BIN/$1" ]] &&
    shadow_notes+=("$(tilde "$first") comes before $(tilde "$BIN/$1") on PATH: put $(tilde "$BIN") earlier in PATH")
}

# install_part ID PART-LINE: download, verify, unpack, place; returns 1 when it failed (already reported)
install_part() {
  local id=$1 name repo tag version asset kind source layout bins
  IFS=$'\t' read -r name repo tag version asset kind source layout bins <<<"$2"
  local url="$DOWNLOAD_BASE/$repo/releases/download/$tag/$asset" work="$TMP/$name" expected actual pair member target
  local dest="$OPT/$name-$version" top pair
  local -a pairs
  IFS=, read -r -a pairs <<<"$bins"
  if ((dry_run)); then
    printf '  %-13s %s %s: %s, sha256 from %s\n' "would install" "$name" "$version" "$url" \
      "$([[ $kind == file ]] && echo "$source" || echo "the GitHub API digest")"
    for pair in "${pairs[@]}"; do
      if [[ $layout == tar-folder ]]; then
        printf '  %-13s   %s -> %s\n' "" "$(tilde "$BIN/${pair%%=*}")" "$(tilde "$dest/${pair#*=}")"
      else
        printf '  %-13s   %s\n' "" "$(tilde "$BIN/${pair%%=*}")"
      fi
    done
    return 0
  fi
  mkdir -p "$work/x"
  fetch "$url" "$work/$asset" 2>"$work/err" || { fail_tool "$id" "download failed: $url ($(head -c 300 "$work/err"))"; return 1; }
  if [[ $kind == file ]]; then
    fetch "$DOWNLOAD_BASE/$repo/releases/download/$tag/$source" "$work/sums" 2>/dev/null ||
      { fail_tool "$id" "checksum file not downloaded: $source"; return 1; }
    expected=$(helper sha-file "$work/sums" "$asset") || { fail_tool "$id" "$asset is not in $source"; return 1; }
  else
    fetch "$API_BASE/repos/$repo/releases/tags/$tag" "$work/release.json" 2>/dev/null ||
      { fail_tool "$id" "release $repo $tag not read from the GitHub API (for the sha256 digest)"; return 1; }
    expected=$(helper sha-digest "$work/release.json" "$asset") || { fail_tool "$id" "no sha256 digest for $asset in $repo $tag"; return 1; }
  fi
  actual=$(helper sha256 "$work/$asset")
  if [[ $actual != "$expected" ]]; then
    fail_tool "$id" "sha256 mismatch for $asset: expected $expected, got $actual (nothing installed)"
    return 1
  fi
  case $layout in
    tar-bin|tar-folder)
      tar -xzf "$work/$asset" -C "$work/x" 2>"$work/err" || { fail_tool "$id" "unpacking $asset failed: $(head -c 300 "$work/err")"; return 1; } ;;
    gz-bin)
      gzip -dc "$work/$asset" >"$work/x/${pairs[0]#*=}" 2>"$work/err" || { fail_tool "$id" "unpacking $asset failed: $(head -c 300 "$work/err")"; return 1; } ;;
    *) fail_tool "$id" "unknown layout $layout in tools.json"; return 1 ;;
  esac
  if [[ $layout == tar-folder ]]; then
    top=$work/x
    local entries=("$work"/x/*)
    ((${#entries[@]} == 1)) && [[ -d ${entries[0]} ]] && top=${entries[0]}
    for pair in "${pairs[@]}"; do
      [[ -f $top/${pair#*=} ]] || { fail_tool "$id" "$asset has no ${pair#*=}"; return 1; }
    done
    mkdir -p "$OPT" && rm -rf "$dest.new.$$" && mv "$top" "$dest.new.$$" && rm -rf "$dest" && mv "$dest.new.$$" "$dest" ||
      { fail_tool "$id" "cannot place $(tilde "$dest")"; return 1; }
    for pair in "${pairs[@]}"; do
      place_link "$dest/${pair#*=}" "$BIN/${pair%%=*}" || { fail_tool "$id" "cannot link $(tilde "$BIN/${pair%%=*}")"; return 1; }
      note_shadow "${pair%%=*}"
    done
    printf '  %-13s %s %s -> %s\n' installed "$name" "$version" "$(tilde "$dest")"
  else
    for pair in "${pairs[@]}"; do
      member=$work/x/${pair#*=}
      target=$BIN/${pair%%=*}
      [[ -f $member ]] || { fail_tool "$id" "$asset has no ${pair#*=}"; return 1; }
      place_file "$member" "$target" || { fail_tool "$id" "cannot place $(tilde "$target")"; return 1; }
      note_shadow "${pair%%=*}"
    done
    printf '  %-13s %s %s -> %s\n' installed "$name" "$version" "$(tilde "$BIN")"
  fi
}

part_needed() {  # part_needed ID PART PIN: the part is missing, or older than its pin on --upgrade
  probe "$1" "$2" || return 0
  [[ $mode == upgrade ]] && older "$VERSION" "$3"
}

install_parts() {  # install_parts ID [lazyvim]: the parts that are needed
  local id=$1 parts line name version
  parts=$(helper parts "$id" "$ARCH" 2>&1) || { fail_tool "$id" "$parts"; return 1; }
  while IFS= read -r line; do
    IFS=$'\t' read -r name _ _ version _ <<<"$line"
    if [[ $id == lazyvim ]] && ! part_needed "$id" "$name" "$version"; then
      printf '  %-13s %s %s (%s)\n' present "$name" "$VERSION" "$(tilde "$FOUND")"
      continue
    fi
    install_part "$id" "$line" || return 1
  done <<<"$parts"
}

install_lazyvim() {
  local starter config nvim rc
  install_parts lazyvim || return 1
  starter=${TOOLS_LAZYVIM_STARTER:-$(helper field lazyvim starter)}
  config=$(lazyvim_config)
  if [[ $config != none ]]; then
    printf '  %-13s %s exists (%s): left alone\n' kept "$(tilde "$NVIM_CONFIG")" \
      "$([[ $config == lazyvim ]] && echo LazyVim || echo "not LazyVim")"
  elif ((dry_run)); then
    printf '  %-13s git clone %s %s (its .git removed), then nvim --headless "+Lazy! sync" +qa\n' "would run" "$starter" "$(tilde "$NVIM_CONFIG")"
    return 0
  else
    PATH=$LOOKUP command -v git >/dev/null 2>&1 || { fail_tool lazyvim "git not found (needed to fetch the LazyVim starter)"; return 1; }
    mkdir -p "${NVIM_CONFIG%/*}"
    PATH=$LOOKUP git clone -q --depth 1 "$starter" "$NVIM_CONFIG" 2>"$TMP/clone.err" ||
      { fail_tool lazyvim "git clone $starter failed: $(head -c 300 "$TMP/clone.err")"; rm -rf "$NVIM_CONFIG"; return 1; }
    rm -rf "$NVIM_CONFIG/.git"
    printf '  %-13s LazyVim starter -> %s\n' installed "$(tilde "$NVIM_CONFIG")"
    config=$(lazyvim_config)
  fi
  ((dry_run)) && return 0
  [[ $config == lazyvim ]] || return 0
  probe lazyvim nvim || { fail_tool lazyvim "nvim not found after installing it"; return 1; }
  nvim=$FOUND
  local cc found=0
  for cc in cc gcc clang; do PATH=$LOOKUP command -v "$cc" >/dev/null 2>&1 && found=1; done
  ((found)) || printf '  %-13s no C compiler (cc, gcc, clang): treesitter parsers are not built; the editor still works\n' note
  local -a limit=()
  local timeout_bin
  timeout_bin=$(command -v timeout 2>/dev/null) && limit=("$timeout_bin" 900)
  PATH=$LOOKUP "${limit[@]}" "$nvim" --headless "+Lazy! sync" +qa </dev/null >"$TMP/sync.log" 2>&1
  rc=$?
  if ((rc)); then
    printf '  %-13s plugin sync failed (exit %d; they install on the first start of nvim): %s\n' note "$rc" "$(tail -c 300 "$TMP/sync.log" | tr '\n' ' ')"
  else
    printf '  %-13s plugins synced (nvim --headless "+Lazy! sync" +qa)\n' ok
  fi
}

install_uv() {  # install_uv ID UPGRADE(0|1)
  local id=$1 package uv
  package=$(helper field "$id" uv package)==${PIN[$id]}
  local -a force=()
  (($2)) && force=(--force)
  if ((dry_run)); then
    printf '  %-13s uv tool install %s%s\n' "would run" "${force[*]:+${force[*]} }" "$package"
    return 0
  fi
  uv=$(PATH=$LOOKUP command -v uv) || { fail_tool "$id" "uv not found (needed: uv tool install $package)"; return 1; }
  local out
  out=$("$uv" tool install "${force[@]}" "$package" 2>&1) || { fail_tool "$id" "uv tool install $package failed: $(tail -c 300 <<<"$out")"; return 1; }
  printf '  %-13s %s (uv tool install)\n' installed "$package"
}

install_main() {
  local id named=0 upgrade
  local -a selected=("${ids[@]}")
  if ((${#selected[@]})); then
    named=1
  else
    for id in "${ORDER[@]}"; do
      [[ ${TIER[$id]} == panels || ( ${TIER[$id]} == required && ${KIND[$id]} != check ) ]] && selected+=("$id")
    done
  fi
  for id in "${selected[@]}"; do
    if [[ ${KIND[$id]} == check ]]; then
      echo "$id is not installed by this script (check only): install it yourself" >&2
      exit 64
    fi
  done
  ((dry_run)) && echo "dry run (nothing is written):"
  for id in "${selected[@]}"; do
    upgrade=0
    if installed "$id"; then
      if [[ $mode == upgrade ]] && older "$VERSION" "${PIN[$id]}"; then
        if ((ONLY_MISSING[$id] && !named)); then
          printf '  %-13s %s %s (%s): older than the pin %s, kept (replaced only when named: --upgrade %s)\n' \
            present "$id" "$VERSION" "$(tilde "$FOUND")" "${PIN[$id]}" "$id"
          continue
        fi
        upgrade=1
      else
        printf '  %-13s %s %s (%s)\n' present "$id" "$VERSION" "$(tilde "$FOUND")"
        continue
      fi
    fi
    echo "$id:"
    case ${KIND[$id]} in
      uv) install_uv "$id" "$upgrade" ;;
      parts) if [[ $id == lazyvim ]]; then install_lazyvim; else install_parts "$id"; fi ;;
    esac
  done
  local note
  for note in "${shadow_notes[@]}"; do printf '  %-13s %s\n' note "$note"; done
  if ! ((dry_run)) && [[ ":$LOGIN_PATH:" != *":$BIN:"* ]]; then
    printf '  %-13s %s is not on the login PATH: add it to the PATH (e.g. in ~/.profile)\n' note "$(tilde "$BIN")"
  fi
  if ((${#failed[@]})); then
    echo "failed: ${failed[*]}"
    return 1
  fi
}

TMP=$(mktemp -d) || exit 1
trap 'rm -rf "$TMP"' EXIT

if [[ $mode == check ]]; then
  check_main
else
  install_main
fi
