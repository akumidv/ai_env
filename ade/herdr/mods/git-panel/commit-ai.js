// "Write the message with Qwen / Claude / Codex" in Changes (docs/right-panel.md "Commit message from Qwen in Changes"
// and its "Choice of the harness"): which harnesses the repo's machine has and which one a click runs, when a press is a
// hold, the harness menu's rows, when the button is on, which diff the harness reads, the `bash -ic` line that pipes it
// into the harness on the repo's machine, the answer cleaned for the message field and failures as one-line notes.
// Pure (no herdr / gpui imports), tested by tests/git-commit-ai.test.mjs; main.js only wires it.

export const AI_TIMEOUT = 90000; // ms, one harness run
export const MAX_DIFF = 60000; // bytes of the diff the harness gets; the rest is cut and the prompt says so
export const HOLD_MS = 500; // a press at least this long (mouse down → up) opens the harness menu instead of running

// The harnesses, in the fallback order. `model`: what the menu shows (the panel names a model only for Claude).
export const HARNESSES = [
  { id: "qwen", name: "Qwen Code", short: "Qwen", model: "default" },
  { id: "claude", name: "Claude Code", short: "Claude", model: "sonnet" },
  { id: "codex", name: "Codex", short: "Codex", model: "default" },
];
export const DEFAULT_HARNESS = "qwen";
const byId = (id) => HARNESSES.find((h) => h.id === id) ?? HARNESSES[0];

// Qwen's file and shell tools (Qwen Code's ToolNames), excluded so it answers from the diff only.
export const QWEN_NO_TOOLS = ["read_file", "write_file", "edit", "list_directory", "glob", "grep_search", "run_shell_command",
  "exec", "notebook_edit"];

// `exec("bash", DETECT_ARGV, {on})`: the harnesses on the repo's machine, through an interactive bash like the run
// itself (they may be on PATH only there, e.g. in ~/.local/bin). Prints one id per line.
export const DETECT_ARGV = ["-ic", `for t in ${HARNESSES.map((h) => h.id).join(" ")}; do command -v "$t" >/dev/null 2>&1 && echo "$t"; done; true`];

// The detection's stdout as the installed ids, in the fallback order (anything else .bashrc printed is ignored).
export function installedHarnesses(stdout) {
  const seen = new Set(String(stdout ?? "").split("\n").map((l) => l.trim()));
  return HARNESSES.map((h) => h.id).filter((id) => seen.has(id));
}

// The remembered harness as stored (anything unknown → the default).
export function harnessPref(value) {
  return HARNESSES.some((h) => h.id === value) ? value : DEFAULT_HARNESS;
}

// The harness a click runs: the remembered one if installed, else the first installed (the remembered choice is not
// changed). `installed`: the detected ids, or null while unknown (not detected yet, or the detection failed) → the
// remembered one.
export function chooseHarness(pref, installed) {
  const want = harnessPref(pref);
  if (!installed?.length || installed.includes(want)) return want;
  return installed[0];
}

// Whether a press from `downAt` to `upAt` (Date.now() ms) is a hold.
export function isHold(downAt, upAt) {
  return Number.isFinite(downAt) && Number.isFinite(upAt) && upAt - downAt >= HOLD_MS;
}

// The harness menu (copy-menu's group shape, so copy-menu's menuHeight sizes it): one row per installed harness with
// its model, a check at the one a click runs. null with fewer than two installed (or unknown): no menu.
export function harnessMenu(installed, pref) {
  if (!installed || installed.length < 2) return null;
  const current = chooseHarness(pref, installed);
  return {
    groups: [{
      title: "Write the message with",
      items: HARNESSES.filter((h) => installed.includes(h.id))
        .map((h) => ({ id: h.id, label: `${h.short} · ${h.model}`, checked: h.id === current })),
    }],
  };
}

// The button's tooltip for harness `id`; `others`: a menu is there.
export function aiTip(id = DEFAULT_HARNESS, others = false) {
  const h = byId(id);
  return `Write the message with ${h.short}${others ? " (hold or right-click for others)" : ""}`;
}
// The owner's own prompt replaces the built-in one; home()-relative, read on this computer.
export const PROMPT_FILE = "/.config/herdr-app/ai_env/commit-prompt.txt";
export const DEFAULT_PROMPT = "Write a git commit message for this diff: a title line of at most 72 characters in the "
  + "imperative mood, an empty line, then one paragraph of plain text (at most 5 sentences) on what changed and why; in "
  + "English; no lists, no Markdown, no quotes; output only the message.";
export const CUT_NOTE = `(The diff below is cut at ${MAX_DIFF} bytes.)`;

// Reads write nothing under .git and print paths as they are; the diff is plain text.
const GIT = "git --no-optional-locks -c core.quotepath=false -c color.ui=false";
const DIFF = "--no-color --no-ext-diff --no-textconv";
const UNTRACKED = `${GIT} ls-files --others --exclude-standard | sed 's/^/new file: /'`;

// The prompt: the owner's file when it has text, else the built-in one. A leading "-" would read as a harness option
// (and `--` hides the positional prompt from Qwen), so such a prompt starts with a space.
export function promptText(fileText) {
  const own = typeof fileText === "string" ? fileText.trim() : "";
  return own ? own.replace(/^-/, " -") : DEFAULT_PROMPT;
}

// Whether the button is on for `changes` ({staged, unstaged, conflicts}: the panel's lists) and the panel's state
// ({message, busy, loading, generating, harness (the one a click runs), others (a menu is there)}) → {enabled, tip}.
// The same "has changes" test as Commit; the field must be empty. `generating`: the id of the harness running, or true.
export function aiState(changes, { message = "", busy = false, loading = false, generating = false, harness = DEFAULT_HARNESS,
  others = false } = {}) {
  const c = changes ?? {};
  const has = (c.staged?.length ?? 0) + (c.unstaged?.length ?? 0) + (c.conflicts?.length ?? 0) > 0;
  const short = aiTip(harness);
  if (generating) return { enabled: false, tip: `${byId(typeof generating === "string" ? generating : harness).short} is writing the message…` };
  if (!has) return { enabled: false, tip: `${short}: no changes` };
  if ((message ?? "").trim()) return { enabled: false, tip: `${short}: the message field is not empty` };
  if (busy || loading) return { enabled: false, tip: `${short}: git is busy` };
  return { enabled: true, tip: aiTip(harness, others) };
}

// The shell commands whose output Qwen reads, in order: the set Commit would commit. `staged`: anything is staged
// (only that is committed); else everything (`add -A`: tracked changes against HEAD plus the names of new files).
// `head`: the repo has a commit; without one nothing tracked can be unstaged, so only the new files are named.
// The new files' names come before the patch so that a cut patch keeps them.
export function diffCommands({ staged, head }) {
  if (staged) return [`${GIT} diff --cached ${DIFF} --stat`, `${GIT} diff --cached ${DIFF}`];
  if (!head) return [UNTRACKED];
  return [`${GIT} diff HEAD ${DIFF} --stat`, UNTRACKED, `${GIT} diff HEAD ${DIFF}`];
}

// The harness's command line, reading the diff on stdin and the prompt from "$p" (never pasted into the script); no
// tools, no session left behind, nothing written. Codex writes its last message to a temp file (its stdout also
// carries the run's chatter), removed on exit.
function harnessLines(id) {
  if (id === "claude") return [`printf %s "$d" | claude -p --model sonnet --tools "" --no-session-persistence "$p"`];
  if (id === "codex") {
    return [
      `t=$(mktemp) || exit 1`,
      `trap 'rm -f "$t"' EXIT`,
      `printf %s "$d" | codex exec --ephemeral --sandbox read-only --skip-git-repo-check --color never -o "$t" "$p" >/dev/null || exit $?`,
      `cat "$t"`,
    ];
  }
  // `--exclude-tools=a,b` in one word: Qwen's array option would otherwise take the prompt as one more tool.
  return [`printf %s "$d" | qwen --exclude-tools=${QWEN_NO_TOOLS.join(",")} --approval-mode plan --chat-recording false "$p"`];
}

// The `bash -ic` script: the diff cut at MAX_DIFF bytes (one byte more is read to tell a cut), the prompt taken from
// "$1" (never pasted into the script), the cut said in the prompt, and the diff piped into the harness `id`.
// Exit 3: nothing to send.
export function aiScript(commands, id = DEFAULT_HARNESS) {
  return [
    `d=$({ ${commands.join("; ")}; } | head -c ${MAX_DIFF + 1}; echo .); d=\${d%.}`,
    `p=$1`,
    `if [ "$(printf %s "$d" | wc -c)" -gt ${MAX_DIFF} ]; then`,
    `  d=$(printf %s "$d" | head -c ${MAX_DIFF}; echo .); d=\${d%.}; p="$p ${CUT_NOTE}"`,
    `fi`,
    `[ -n "$d" ] || { echo "Nothing to describe: the diff is empty" >&2; exit 3; }`,
    ...harnessLines(harnessPref(id)),
  ].join("\n");
}

// `exec("bash", aiArgv(prompt, {staged, head}, id), {cwd: root, on, timeout: AI_TIMEOUT})`: interactive bash, so the
// harness gets the project's .env as agents from the + menu do; the prompt is the script's $1.
export function aiArgv(prompt, { staged, head }, id = DEFAULT_HARNESS) {
  return ["-ic", aiScript(diffCommands({ staged, head }), id), "bash", prompt];
}

// The harness's stdout as the message: trimmed, a wrapping ``` fence or quotes removed, leading chatter
// ("Here is the commit message:") dropped. "" when nothing is left.
export function cleanAnswer(text) {
  let s = String(text ?? "").replace(/\r\n?/g, "\n").trim();
  const fence = s.match(/^```[^\n]*\n([\s\S]*?)\n?```$/);
  if (fence) s = fence[1].trim();
  else {
    // A fence after a lead-in line: keep only the fenced part.
    const inner = s.match(/^[^\n]*:\s*\n+```[^\n]*\n([\s\S]*?)\n?```$/);
    if (inner) s = inner[1].trim();
  }
  const lines = s.split("\n");
  while (lines.length > 1 && /^(here('s| is)|sure\b|okay\b|ok\b|certainly\b)[^\n]*:\s*$/i.test(lines[0].trim())) {
    lines.shift();
    while (lines.length > 1 && !lines[0].trim()) lines.shift();
  }
  s = lines.join("\n").trim();
  for (const [a, b] of [['"', '"'], ["'", "'"], ["“", "”"], ["`", "`"]]) {
    if (s.length >= 2 && s.startsWith(a) && s.endsWith(b) && !s.slice(1, -1).includes(b)) { s = s.slice(1, -1).trim(); break; }
  }
  return s;
}

const firstLine = (text) => String(text ?? "").split("\n").map((l) => l.trim())
  .find((l) => l && !/^bash: (cannot set terminal process group|no job control in this shell)/.test(l)) ?? "";

// A failed run of harness `id` as the panel's one-line note. `failure`: the exec result {code, stdout, stderr} of a
// non-zero exit, or the Error exec rejected with (timeout, cannot start, machine unreachable). `machine`: the repo's
// machine, null here.
export function aiError(failure, machine = null, id = DEFAULT_HARNESS) {
  const h = byId(id), where = machine ? machine : "this computer";
  const f = failure ?? {};
  const text = f instanceof Error ? String(f.message ?? f) : `${f.stderr ?? ""}\n${f.stdout ?? ""}`;
  if (f.code === 127 || new RegExp(`\\b${h.id}: (command )?not found`).test(text)) return `${h.name} is not installed on ${where}`;
  if (f instanceof Error) return /time(d)? ?out/i.test(text) ? `${h.short} did not answer in ${AI_TIMEOUT / 1000} s` : `${h.short} failed: ${firstLine(text) || "could not start"}`;
  if (f.code === 3) return "Nothing to describe: the diff is empty";
  return `${h.short} failed (exit ${f.code}): ${firstLine(f.stderr) || firstLine(f.stdout) || "no output"}`;
}

// A run's result as {message} or {note}: a non-zero exit or an empty answer is a note.
export function aiResult(result, machine = null, id = DEFAULT_HARNESS) {
  if (!result || result.code !== 0) return { note: aiError(result, machine, id) };
  const message = cleanAnswer(result.stdout);
  return message ? { message } : { note: `${byId(id).short} gave an empty answer${firstLine(result.stderr) ? `: ${firstLine(result.stderr)}` : ""}` };
}
