// Search in the project's files or terminals and find in the open file (docs/right-panel.md "Search"). Pure (no herdr / gpui imports),
// so tests/file-search.test.mjs can load it in node.

export const MAX_MATCHES = 2000;   // matches read from rg; the count says when the list was cut
export const MAX_COLUMNS = 300;    // rg's --max-columns: a longer line keeps its first 300 bytes
export const SEARCH_TIMEOUT = 10000;
export const SEARCH_DELAY = 300;   // after the last keystroke
export const MAX_ROWS = 1000;      // result rows drawn: a huge plain child list overruns the render budget
export const MAX_FIND = 10000;     // matches counted in the open file
export const MAX_PAINT = 500;      // of them painted in a rendered Markdown view, around the current one
const MAX_MARKS = 20;              // marked matches in one result line

// Run as `sh -c SEARCH search <query> <smart|sensitive> <literal|regex> <max> <i|"">` in the search root.
// The first line names the tool (`@rg` or `@grep`, whose lines differ); then one line per match, `path\0line:col:text`
// (grep: `path\0line:text`), at most max + 1 lines (one more says the list was cut). The script exits with the tool's
// own status (1: no match), read past the pipe through fd 5 because POSIX sh has no pipefail. `cut` bounds a line,
// which grep does not do itself (a minified file would fill exec's output). The 5th argument folds case for grep:
// rg does smart case itself.
export const SEARCH = `q=$1 cs=$2 mode=$3 max=$4 fold=$5
if command -v rg >/dev/null 2>&1; then
  echo @rg
  set -- --line-number --column --no-heading --color never --null --max-columns ${MAX_COLUMNS} --max-columns-preview --hidden --glob '!.git'
  if [ "$cs" = sensitive ]; then set -- "$@" --case-sensitive; else set -- "$@" --smart-case; fi
  [ "$mode" = regex ] || set -- "$@" --fixed-strings
  search() { rg "$@" -e "$q" .; }
else
  echo @grep
  set -- -rnI --null --exclude-dir=.git
  if [ "$mode" = regex ]; then set -- "$@" -E; else set -- "$@" -F; fi
  [ -n "$fold" ] && set -- "$@" -i
  search() { grep "$@" -e "$q" .; }
fi
exec 3>&1
st=$({ { search "$@" </dev/null; echo $? >&5; } | cut -c 1-1000 | head -n "$((max + 1))" >&3; } 5>&1)
exit "\${st:-2}"`;

// Case-insensitive unless asked to match case or the query has a capital (smart case, as rg's).
export const ignoresCase = (query, matchCase = false) => !matchCase && query === query.toLowerCase();

// The argv after "sh" for one search.
export function searchArgs(query, { matchCase = false, regex = false } = {}) {
  return ["-c", SEARCH, "search", query, matchCase ? "sensitive" : "smart", regex ? "regex" : "literal",
    String(MAX_MATCHES), ignoresCase(query, matchCase) ? "i" : ""];
}

// The script's stdout as files in the order the tool found them: {tool, files: [{path, matches: [{line, col, text}]}],
// count, cut}. `path` is relative to the search root; `col` is rg's 1-based column (in bytes), null from grep.
export function parseResults(stdout, max = MAX_MATCHES) {
  const lines = stdout.split("\n"), files = [], byPath = new Map();
  let i = 0, tool = null, count = 0, cut = false;
  if (lines[0] === "@rg" || lines[0] === "@grep") { tool = lines[0].slice(1); i = 1; }
  const head = tool === "grep" ? /^(\d+):/ : /^(\d+):(\d+):/;
  for (; i < lines.length; i++) {
    const raw = lines[i], nul = raw.indexOf("\0");
    if (nul < 0) continue;
    const m = head.exec(raw.slice(nul + 1));
    if (!m) continue;
    if (count >= max) { cut = true; break; }
    let path = raw.slice(0, nul);
    if (path.startsWith("./")) path = path.slice(2);
    let file = byPath.get(path);
    if (!file) { file = { path, matches: [] }; byPath.set(path, file); files.push(file); }
    const text = raw.slice(nul + 1 + m[0].length).replace(/\r$/, "");
    file.matches.push({ line: Number(m[1]), col: m[2] ? Number(m[2]) : null, text });
    count++;
  }
  return { tool, files, count, cut };
}

// One run's answer ({code, stdout, stderr} from exec) as what the panel shows: the parsed result plus `error` (nothing to
// show: a bad regex, rg missing its folder) or `warning` (results, and some files could not be read). Exit 1 is "no
// match"; a cut list ends with the tool killed by the closed pipe, so its status says nothing then.
export function searchOutcome(r, max = MAX_MATCHES) {
  const res = parseResults(r.stdout ?? "", max), stderr = (r.stderr ?? "").trim();
  res.error = null; res.warning = null;
  if (r.code === 0 || r.code === 1 || res.cut) return res;
  if (!res.count) res.error = stderr || `search exited with ${r.code}`;
  else res.warning = stderr.split("\n")[0] || null;
  return res;
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The query as a global JS regex, or null when it is not one JS can read (rg's regex syntax is not JS's).
export function queryRegex(query, { matchCase = false, regex = false } = {}) {
  if (!query) return null;
  const flags = ignoresCase(query, matchCase) ? "gi" : "g";
  if (!regex) return new RegExp(escapeRegex(query), flags);
  for (const f of [flags + "u", flags]) { try { return new RegExp(query, f); } catch {} }
  return null;
}

// Where the query matches in one result line: [{start, end}] (UTF-16 offsets), non-empty and in order.
export function matchRanges(text, query, opts = {}) {
  const re = queryRegex(query, opts), out = [];
  if (!re) return out;
  for (let m = re.exec(text); m && out.length < MAX_MARKS; m = re.exec(text)) {
    if (m[0].length === 0) { re.lastIndex++; continue; }
    out.push({ start: m.index, end: m.index + m[0].length });
  }
  return out;
}

// A result line cut to `width` characters around its first match (leading indent dropped, tabs as spaces, `…` where
// text was cut), with the ranges moved to match.
export function snippet(text, ranges, width = 160, before = 40) {
  const lead = text.length - text.trimStart().length, body = text.slice(lead).replace(/\t/g, " ");
  let from = 0, to = body.length;
  if (body.length > width) {
    const first = ranges.find((r) => r.end > lead);
    from = first ? Math.max(0, Math.min(first.start - lead - before, body.length - width)) : 0;
    to = from + width;
  }
  const pre = from > 0 ? "…" : "", shift = pre.length - from; // body offsets → snippet offsets
  const moved = ranges.map((r) => ({ start: Math.max(r.start - lead, from) + shift, end: Math.min(r.end - lead, to) + shift }))
    .filter((r) => r.end > r.start);
  return { text: pre + body.slice(from, to) + (to < body.length ? "…" : ""), ranges: moved };
}

// Text split at the ranges: [{text, hit}], the hit parts are the matches (drawn with a coloured span).
export function segments(text, ranges) {
  const out = [];
  let at = 0;
  for (const r of ranges) {
    if (r.start < at) continue;
    if (r.start > at) out.push({ text: text.slice(at, r.start), hit: false });
    out.push({ text: text.slice(r.start, r.end), hit: true });
    at = r.end;
  }
  if (at < text.length || !out.length) out.push({ text: text.slice(at), hit: false });
  return out;
}

// What a result row draws for one matching line.
export function lineSegments(text, query, opts = {}) {
  const s = snippet(text, matchRanges(text, query, opts));
  return segments(s.text, s.ranges);
}

// The rows of a result list: a row per file (`folded` holds the folded paths), under it a row per match; at most `max`
// rows. {rows: [{kind: "file", path, count, folded} | {kind: "match", path, match}], hidden: rows not drawn}.
export function resultRows(files, folded, max = MAX_ROWS) {
  const rows = [];
  let total = 0;
  for (const f of files) {
    const fold = folded.has(f.path);
    total += 1 + (fold ? 0 : f.matches.length);
    if (rows.length < max) rows.push({ kind: "file", path: f.path, count: f.matches.length, folded: fold });
    if (fold) continue;
    for (const match of f.matches) { if (rows.length >= max) break; rows.push({ kind: "match", path: f.path, match }); }
  }
  return { rows, hidden: total - rows.length };
}

// ---- search in terminals (docs/right-panel.md "Search in terminals") -----------------------------------------------
// The scopes "terminals" (the active space's panes and dock) and "all-terminals" (terminals()) read each terminal's text
// with `hc read` and match its lines here, with the same rules as the files search.

export const SCOPES = [["files", "Files"], ["terminals", "Project terminals"], ["all-terminals", "All terminals"]];
export const TERMINAL_LINES = 100000;  // `hc read --lines`: the history Herdr keeps above the screen
export const TERMINAL_TIMEOUT = 3000;  // per terminal; a busy agent with a long history took up to 7 s when measured
export const TERMINAL_PARALLEL = 8;
const MAX_LINE = 1000;                 // characters kept of a matching terminal line (as the files search's `cut`)
export const MATCH_CHUNK = 10000;      // lines matched between two pauses (matchText)

// The leaves of a dock tab's tree (panel-shell's shape: {addr} | {dir, children: [tree, ...]}).
export const treeLeaves = (tree) => !tree ? [] : tree.addr ? [tree.addr] : (tree.children ?? []).flatMap(treeLeaves);

// Where each terminal of the app's model shows: address → {space (its id), place: "space / tab" or "space / dock",
// program (the pane's program name)}. `docks` is shared "panel-shell.dock" ({[spaceId]: {tabs: [{tree}]}}).
export function terminalPlaces(spaces, panes, docks) {
  const out = new Map();
  for (const s of spaces ?? []) {
    const tabs = new Map((s.tabs ?? []).map((t) => [t.id, t]));
    for (const p of panes ?? []) {
      if (p.terminal && tabs.has(p.tab) && !out.has(p.terminal))
        out.set(p.terminal, { space: s.id, place: `${s.name} / ${tabs.get(p.tab).name}`, program: p.program?.name ?? null });
    }
    for (const tab of docks?.[s.id]?.tabs ?? []) for (const a of treeLeaves(tab.tree)) if (!out.has(a)) out.set(a, { space: s.id, place: `${s.name} / dock`, program: null });
  }
  return out;
}

// The terminals a scope reads, in list order: [{address, title, space, agent}]. "terminals": the active space's panes
// (panes() of its tabs), then its dock's; "all-terminals": every terminal Herdr knows (terminals(), `hc ls --json`
// items). The title is the terminal's place (its `where`, else the space and tab names) and its program or agent.
export function scopeTerminals(scope, { spaces = [], panes = [], docks = {}, terminals = [] } = {}) {
  const places = terminalPlaces(spaces, panes, docks), info = new Map(terminals.map((t) => [t.address, t]));
  let addresses;
  if (scope === "terminals") {
    const s = spaces.find((x) => x.active);
    if (!s) return [];
    const tabs = new Set((s.tabs ?? []).map((t) => t.id));
    addresses = [...panes.filter((p) => p.terminal && tabs.has(p.tab)).map((p) => p.terminal),
      ...(docks?.[s.id]?.tabs ?? []).flatMap((t) => treeLeaves(t.tree))];
  } else addresses = terminals.map((t) => t.address).filter(Boolean);
  return [...new Set(addresses)].map((address) => {
    const t = info.get(address), at = places.get(address);
    const place = t?.where || at?.place || address, program = t?.program?.name || at?.program || t?.agent || "";
    return { address, title: program ? `${place} · ${program}` : place, space: at?.space ?? null, agent: Boolean(t?.program?.agent) };
  });
}

// What is wrong with a regex query, or null (a literal query, or a regex JS reads).
export function regexError(query, { regex = false } = {}) {
  if (!regex || !query) return null;
  try { new RegExp(query, "u"); return null; } catch {}
  try { new RegExp(query); return null; } catch (e) { return String(e?.message ?? e); }
}

// The lines that match: {matches: [{line, col: null, text}], cut}; `line` counts from `first` (the line number of
// lines[0], from the oldest kept line), at most `max`, a line kept to its first MAX_LINE characters.
export function matchLines(lines, query, opts = {}, max = MAX_MATCHES, first = 1) {
  const re = queryRegex(query, opts), matches = [];
  if (!re) return { matches, cut: false };
  const one = new RegExp(re.source, re.flags.replace("g", "")); // a global regex's test() moves on from the last match
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, "");
    if (!one.test(line)) continue;
    if (matches.length >= max) return { matches, cut: true };
    matches.push({ line: first + i, col: null, text: line.length > MAX_LINE ? line.slice(0, MAX_LINE) : line });
  }
  return { matches, cut: false };
}

// A terminal's whole text matched MATCH_CHUNK lines at a time, `await pause()` between the chunks: QuickJS interrupts
// long synchronous work, and a read holds up to TERMINAL_LINES lines plus the screen. The same answer as matchLines.
export async function matchText(text, query, opts = {}, max = MAX_MATCHES, pause = null) {
  const lines = text ? text.split("\n") : [], matches = [];
  for (let at = 0; at < lines.length; at += MATCH_CHUNK) {
    const part = matchLines(lines.slice(at, at + MATCH_CHUNK), query, opts, max - matches.length, at + 1);
    matches.push(...part.matches);
    if (part.cut) return { matches, cut: true };
    if (pause && at + MATCH_CHUNK < lines.length) await pause();
  }
  return { matches, cut: false };
}

// The terminal scopes' answer from each terminal's reading, in list order ([{address, title, matches, cut} |
// {address, title, silent: true, why}]): {files: [{path: address, title, matches}] for the terminals with a match, then
// the ones that did not answer (`silent`, `why`, no matches), count, cut, silent}. At most `max` matching lines in all, so the
// result rows (resultRows) and the count read as the files search's.
export function terminalGroups(reads, max = MAX_MATCHES) {
  const files = [], silent = [];
  let count = 0, cut = false;
  for (const r of reads) {
    if (r.silent) { silent.push({ path: r.address, title: r.title, matches: [], silent: true, why: r.why ?? null }); continue; }
    if (!r.matches?.length) continue;
    if (count >= max) { cut = true; continue; }
    const matches = r.matches.slice(0, max - count);
    cut ||= Boolean(r.cut) || matches.length < r.matches.length;
    files.push({ path: r.address, title: r.title, matches });
    count += matches.length;
  }
  return { files: [...files, ...silent], count, cut, silent: silent.length };
}

// fn on every item, at most `limit` at a time; resolves with the answers in the items' order.
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// The promise's value, or a rejection after `ms` (`sleep(ms)`: the mod's cx.sleep, as it has no setTimeout). The
// promise itself keeps running: `hc` takes no timeout.
export function withTimeout(promise, ms, sleep) {
  return Promise.race([promise, sleep(ms).then(() => { throw new Error(`no answer in ${ms / 1000} s`); })]);
}

// ---- find in the open file -------------------------------------------------------------------------------------

// Every place the query occurs in `text`: [{start, end}], UTF-16 offsets (JS string indices, as the editor's selection
// and highlight_range take them). Plain text, case-insensitive unless the query has a capital; at most `limit`.
export function findOffsets(text, query, limit = MAX_FIND) {
  const out = [];
  if (!query || !text) return out;
  const re = queryRegex(query);
  for (let m = re.exec(text); m && out.length < limit; m = re.exec(text)) out.push({ start: m.index, end: m.index + m[0].length });
  return out;
}

// The current match: the first one starting at or after `at` (wrapping to the first), -1 with none.
export function matchAt(matches, at) {
  if (!matches.length) return -1;
  const i = matches.findIndex((m) => m.start >= at);
  return i < 0 ? 0 : i;
}

// The match `step` (+1 / -1) away from `index`, wrapping around.
export const stepMatch = (count, index, step) => count ? ((index < 0 ? (step > 0 ? -1 : 0) : index) + step + count) % count : -1;

// The offset where line `line` (1-based) starts in `text`; 0 when there is no such line.
export function lineOffset(text, line) {
  let at = 0;
  for (let i = 1; i < (line ?? 1); i++) {
    const nl = text.indexOf("\n", at);
    if (nl < 0) return 0;
    at = nl + 1;
  }
  return at;
}

// The matches a rendered view paints: at most `max`, a window around the current one. [{start, end, current}].
export function paintWindow(matches, index, max = MAX_PAINT) {
  const from = Math.max(0, Math.min(index - Math.floor(max / 2), matches.length - max));
  return matches.slice(from, from + max).map((m, i) => ({ ...m, current: from + i === index }));
}
