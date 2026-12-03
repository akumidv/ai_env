#!/usr/bin/env bash
# Install herdr-tmux on this machine (design: ade/herdr/docs/remote.md, "Install").
#
#   install-tmux.sh [--dry-run|--check]
#
# Copies herdr-tmux from this folder to ${HERDR_TMUX_BIN:-$HOME/.local/bin}/herdr-tmux; a differing
# existing copy is kept as herdr-tmux.bak-<timestamp> next to it. Idempotent.
#   --dry-run  print what would be done, change nothing
#   --check    exit 0 when the installed copy is identical, 1 otherwise (one line)
# Exit codes: 0 ok, 1 out of date (--check), 2 missing dependency or bad usage.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source_file="$here/herdr-tmux"
bin_dir="${HERDR_TMUX_BIN:-$HOME/.local/bin}"
target="$bin_dir/herdr-tmux"

mode=install
case "${1:-}" in
  "") ;;
  --dry-run) mode=dry-run ;;
  --check) mode=check ;;
  *) echo "usage: install-tmux.sh [--dry-run|--check]" >&2; exit 2 ;;
esac
[ $# -le 1 ] || { echo "usage: install-tmux.sh [--dry-run|--check]" >&2; exit 2; }

if [ "$mode" = check ]; then
  if [ -f "$target" ] && cmp -s "$source_file" "$target"; then
    echo "herdr-tmux: up to date ($target)"
    exit 0
  fi
  echo "herdr-tmux: out of date ($target)"
  exit 1
fi

missing=()
for tool in python3 tmux hc; do
  command -v "$tool" >/dev/null 2>&1 || missing+=("$tool")
done
if command -v python3 >/dev/null 2>&1 \
   && ! python3 -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2>/dev/null; then
  missing+=("python3>=3.11")
fi
if [ ${#missing[@]} -gt 0 ]; then
  echo "herdr-tmux: missing required: ${missing[*]}" >&2
  exit 2
fi
for tool in lazygit fresh revdiff; do
  command -v "$tool" >/dev/null 2>&1 || echo "note: $tool not found; its viewer window is skipped"
done

do_run() {
  if [ "$mode" = dry-run ]; then echo "would: $*"; else "$@"; fi
}

if [ -f "$target" ] && cmp -s "$source_file" "$target"; then
  echo "herdr-tmux: up to date ($target)"
else
  [ -d "$bin_dir" ] || do_run mkdir -p "$bin_dir"
  if [ -e "$target" ]; then
    backup="$target.bak-$(date +%Y%m%d-%H%M%S)"
    do_run cp -p "$target" "$backup"
    [ "$mode" = dry-run ] || echo "backup: $backup"
  fi
  do_run cp "$source_file" "$target"
  do_run chmod +x "$target"
  [ "$mode" = dry-run ] || echo "installed: $target"
fi

case ":$PATH:" in
  *":$bin_dir:"*) ;;
  *) echo "warning: $bin_dir is not on PATH" ;;
esac
