// Russian translation of a previewed Markdown file through Qwen Code (owner, 2026-11-27). Pure (no herdr / gpui imports),
// so tests/file-translate.test.mjs can load it in node. The translation is not kept with the file: a cache under the system
// temp folder (`$TMPDIR` or /tmp, cleared by the system) keyed by the content and the prompt, so an unchanged file is shown at
// once and a changed one is translated again.

export const PROMPT = "You are a translator. Translate the Markdown text that follows this instruction into Russian. "
  + "Do not use any tools. Keep the Markdown structure, code blocks, inline code and link targets unchanged. "
  + "Reply with the translated Markdown only: no preface, no comments, no fences around it.";

// The translation comes back as one model reply, and a longer file would not fit in one: Russian takes more tokens than
// English, so 120 KB of source is already some 50-60 thousand tokens of reply. It also keeps a remote file's text (passed
// as one argument) under Linux's 128 KiB cap on an argument.
export const MAX_TRANSLATE_BYTES = 120000;

// qwen's exit code when the run made a tool call (--max-tool-calls 0).
export const TOOL_CALL_EXIT = 55;
// `cached` found no translation of this content.
export const NOT_CACHED_EXIT = 4;
// The run was stopped by a newer run for the same file (SIGTERM: 128 + 15).
export const STOPPED_EXIT = 143;

// UTF-8 size of a string, without TextEncoder (not in every runtime the mod runs in).
export function utf8Bytes(text) {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

// sh -c TRANSLATE translate <action> <prompt> <slot> file <path>   (a local file: qwen reads it from the file)
// sh -c TRANSLATE translate <action> <prompt> <slot> text <text>   (a remote file's text, read by the panel: its path is on another host)
// Prints the translation from the cache when the same content and prompt were translated before (the key is the same for
// both forms). Otherwise `cached` exits NOT_CACHED_EXIT, and `run` asks qwen: in the cache folder (no project context), in
// safe mode (no hooks, MCP, skills, QWEN.md), recording no session (so nothing shows in Sessions), with no tool calls.
// `slot` names the file (host and path): a new run stops the slot's earlier run still working, whose text is out of date
// (an agent saving a document several times), so one file has at most one qwen at a time; the stopped run exits
// STOPPED_EXIT. A failure exits non-zero with qwen's stderr.
export const TRANSLATE = String.raw`set -u
action=$1 prompt=$2 slot=$3 mode=$4 src=$5
feed() { if [ "$mode" = file ]; then cat "$src"; else printf '%s' "$src"; fi; }
if [ "$mode" = file ] && [ ! -r "$src" ]; then echo "cannot read $src" >&2; exit 1; fi
dir="${"$"}{TMPDIR:-/tmp}/herdr-translate"
mkdir -p "$dir" && dir=$(cd "$dir" && pwd -P) || exit 1
key=$( { printf '%s\n' "$prompt"; feed; } | sha256sum | cut -c1-40)
out="$dir/$key.md"
if [ -s "$out" ]; then cat "$out"; exit 0; fi
[ "$action" = cached ] && exit 4
pidf="$dir/run-$(printf '%s' "$slot" | sha256sum | cut -c1-16).pid"
# Only a qwen of ours: a recorded pid reused by another process is not in the cache folder.
old=$(cat "$pidf" 2>/dev/null) && [ -n "$old" ] && [ "$(readlink "/proc/$old/cwd" 2>/dev/null)" = "$dir" ] && kill "$old" 2>/dev/null
tmp="$out.$$"
qpid=
trap 'rm -f "$tmp" "$tmp.err"; [ -n "$qpid" ] && [ "$(cat "$pidf" 2>/dev/null)" = "$qpid" ] && rm -f "$pidf"' EXIT
feed | (cd "$dir" && exec qwen --safe-mode --chat-recording false --max-tool-calls 0 -p "$prompt") >"$tmp" 2>"$tmp.err" &
qpid=$!
echo "$qpid" >"$pidf"
wait "$qpid"
code=$?
[ "$code" -eq 143 ] && exit 143
if [ "$code" -ne 0 ]; then
  grep -v 'SAFE MODE' "$tmp.err" >&2
  exit $code
fi
[ -s "$tmp" ] || { echo "qwen returned nothing" >&2; exit 1; }
mv "$tmp" "$out" && cat "$out"
`;
