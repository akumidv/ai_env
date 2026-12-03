// Run: node ade/herdr/tests/git-commit-ai.test.mjs   (pure logic of mods/git-panel/commit-ai.js)
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync, chmodSync, mkdirSync, symlinkSync, readdirSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// The mod file is a plain `.js` module without a package.json next to it: load a `.mjs` copy.
const dir = mkdtempSync(join(tmpdir(), "git-commit-ai-"));
copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "../mods/git-panel/commit-ai.js"), join(dir, "commit-ai.mjs"));
const { AI_TIMEOUT, MAX_DIFF, HOLD_MS, HARNESSES, DEFAULT_HARNESS, QWEN_NO_TOOLS, DETECT_ARGV, PROMPT_FILE, DEFAULT_PROMPT, CUT_NOTE,
  promptText, aiState, aiTip, diffCommands, aiScript, aiArgv, cleanAnswer, aiError, aiResult, installedHarnesses, harnessPref,
  chooseHarness, isHold, harnessMenu } = await import(join(dir, "commit-ai.mjs"));
const AI_TIP = "Write the message with Qwen";

assert.equal(AI_TIMEOUT, 90000);
assert.equal(MAX_DIFF, 60000);
assert.equal(HOLD_MS, 500);
assert.equal(PROMPT_FILE, "/.config/herdr-app/ai_env/commit-prompt.txt");
assert.deepEqual(HARNESSES.map((h) => h.id), ["qwen", "claude", "codex"]);
assert.equal(DEFAULT_HARNESS, "qwen");

// The remembered harness: anything unknown is the default; a click runs it if installed, else the first installed
// (Qwen, Claude, Codex order); unknown installs (null: not detected yet / failed) → the remembered one.
assert.equal(harnessPref(undefined), "qwen");
assert.equal(harnessPref("gpt"), "qwen");
assert.equal(harnessPref("codex"), "codex");
assert.equal(chooseHarness("claude", ["qwen", "claude", "codex"]), "claude");
assert.equal(chooseHarness("claude", ["qwen", "codex"]), "qwen");
assert.equal(chooseHarness("qwen", ["claude", "codex"]), "claude");
assert.equal(chooseHarness("qwen", ["codex"]), "codex");
assert.equal(chooseHarness(undefined, ["codex", "claude"]), "codex", "the first of the list given (already in order)");
assert.equal(chooseHarness("codex", null), "codex");
assert.equal(chooseHarness("codex", []), "codex", "none found: the remembered one runs and says it is not installed");
assert.equal(chooseHarness("bogus", null), "qwen");

// The detection's output: known ids in the fallback order, other lines ignored.
assert.deepEqual(installedHarnesses("codex\nqwen\n"), ["qwen", "codex"]);
assert.deepEqual(installedHarnesses("welcome from .bashrc\nclaude\n  qwen  \n"), ["qwen", "claude"]);
assert.deepEqual(installedHarnesses(""), []);
assert.deepEqual(installedHarnesses(null), []);
assert.equal(DETECT_ARGV[0], "-ic", "through an interactive bash, like the run");

// A hold: at least HOLD_MS from mouse down to up.
assert.equal(isHold(1000, 1499), false);
assert.equal(isHold(1000, 1500), true);
assert.equal(isHold(1000, 4000), true);
assert.equal(isHold(undefined, 1500), false);
assert.equal(isHold(1000, NaN), false);

// The menu: one row per installed harness with its model, a check at the one a click runs; none for fewer than two.
assert.equal(harnessMenu(null, "qwen"), null);
assert.equal(harnessMenu([], "qwen"), null);
assert.equal(harnessMenu(["claude"], "qwen"), null, "one installed: no menu");
assert.deepEqual(harnessMenu(["qwen", "claude", "codex"], "claude"), { groups: [{ title: "Write the message with", items: [
  { id: "qwen", label: "Qwen · default", checked: false },
  { id: "claude", label: "Claude · sonnet", checked: true },
  { id: "codex", label: "Codex · default", checked: false },
] }] });
assert.deepEqual(harnessMenu(["claude", "codex"], "qwen").groups[0].items.map((i) => [i.label, i.checked]),
  [["Claude · sonnet", true], ["Codex · default", false]], "the remembered one missing: the check is at the one a click runs");

// The tooltip names the harness, and the menu when there is one.
assert.equal(aiTip(), AI_TIP);
assert.equal(aiTip("claude"), "Write the message with Claude");
assert.equal(aiTip("codex", true), "Write the message with Codex (hold or right-click for others)");

// The prompt: the owner's file when it has text; a leading "-" must not read as a Qwen option.
assert.equal(promptText(null), DEFAULT_PROMPT);
assert.equal(promptText("  \n"), DEFAULT_PROMPT);
assert.equal(promptText(" Short title only.\n"), "Short title only.");
assert.equal(promptText("-be brief"), " -be brief");

// When the button is on: changes (any list), an empty field, nothing running.
const one = [{ path: "a" }];
assert.deepEqual(aiState({ staged: one, unstaged: [], conflicts: [] }), { enabled: true, tip: AI_TIP });
assert.equal(aiState({ staged: [], unstaged: one, conflicts: [] }).enabled, true);
assert.equal(aiState({ staged: [], unstaged: [], conflicts: one }).enabled, true);
assert.equal(aiState({ staged: [], unstaged: [], conflicts: [] }).enabled, false);
assert.match(aiState({ staged: [], unstaged: [], conflicts: [] }).tip, /no changes/);
assert.equal(aiState(null).enabled, false);
assert.equal(aiState({ unstaged: one }, { message: "  \n" }).enabled, true, "whitespace counts as empty");
assert.match(aiState({ unstaged: one }, { message: "x" }).tip, /not empty/);
assert.equal(aiState({ unstaged: one }, { busy: true }).enabled, false);
assert.equal(aiState({ unstaged: one }, { loading: true }).enabled, false);
assert.equal(aiState({ unstaged: one }, { generating: true }).enabled, false);
assert.match(aiState({ unstaged: one }, { generating: true }).tip, /^Qwen is writing/);
assert.equal(aiState({ unstaged: one }, { generating: "codex" }).tip, "Codex is writing the message…");
assert.equal(aiState({ unstaged: one }, { harness: "claude", others: true }).tip, "Write the message with Claude (hold or right-click for others)");
assert.equal(aiState({ unstaged: one }, { harness: "claude" }).tip, "Write the message with Claude");
assert.equal(aiState({ unstaged: [] }, { harness: "codex", others: true }).tip, "Write the message with Codex: no changes");

// Which diff: staged only when anything is staged, else everything against HEAD plus the new files' names.
const staged = diffCommands({ staged: true, head: true });
assert.equal(staged.length, 2);
assert.match(staged[0], /^git .* diff --cached .*--stat$/);
assert.match(staged[1], /^git .* diff --cached /);
assert.ok(!staged.some((c) => c.includes("ls-files")), "a staged commit does not take new files");
assert.deepEqual(diffCommands({ staged: true, head: false }), staged, "--cached works without HEAD");
const all = diffCommands({ staged: false, head: true });
assert.equal(all.length, 3);
assert.match(all[0], /diff HEAD .*--stat$/);
assert.match(all[1], /ls-files --others --exclude-standard \| sed 's\/\^\/new file: \/'$/);
assert.match(all[2], /diff HEAD /);
assert.ok(all.every((c) => !/--cached/.test(c)));
// No commit yet and nothing staged: nothing tracked to diff, only the new files.
const fresh = diffCommands({ staged: false, head: false });
assert.equal(fresh.length, 1);
assert.match(fresh[0], /ls-files --others/);
assert.ok(!fresh.some((c) => c.includes("HEAD")));

// The argv: interactive bash, the prompt as $1, never inside the script.
const nasty = `Say "hi" $(touch /tmp/pwned) \`id\` $HOME it's`;
const argv = aiArgv(nasty, { staged: true, head: true });
assert.equal(argv[0], "-ic");
assert.equal(argv[2], "bash");
assert.equal(argv[3], nasty);
assert.equal(argv.length, 4);
assert.ok(!argv[1].includes("pwned") && !argv[1].includes("hi\""), "the prompt is not pasted into the script");
assert.match(argv[1], /head -c 60001/);
assert.match(argv[1], /qwen --exclude-tools=read_file,write_file,edit,list_directory,glob,grep_search,run_shell_command,exec,notebook_edit --approval-mode plan --chat-recording false "\$p"$/);
assert.ok(!argv[1].includes(" -- "), "`--` would hide the prompt from Qwen");
assert.equal(argv[1], aiScript(diffCommands({ staged: true, head: true })));
assert.deepEqual(aiArgv(nasty, { staged: true, head: true }, "qwen"), argv, "Qwen is the default");
assert.deepEqual(aiArgv(nasty, { staged: true, head: true }, "bogus"), argv, "an unknown harness runs Qwen");
assert.ok(QWEN_NO_TOOLS.includes("run_shell_command") && QWEN_NO_TOOLS.includes("read_file"));
// Claude and Codex: the same diff part, their own last lines; the prompt is $1 there too.
for (const id of ["claude", "codex"]) {
  const a = aiArgv(nasty, { staged: false, head: true }, id);
  assert.deepEqual([a[0], a[2], a[3], a.length], ["-ic", "bash", nasty, 4]);
  assert.ok(!a[1].includes("pwned"), `${id}: the prompt is not pasted into the script`);
  assert.ok(a[1].startsWith(aiScript(diffCommands({ staged: false, head: true }), "qwen").split("\nprintf %s \"$d\" | qwen")[0]), `${id}: same diff part`);
  assert.ok(!/\bqwen\b/.test(a[1]), `${id}: no qwen in its script`);
}
assert.match(aiScript(["true"], "claude"), /\nprintf %s "\$d" \| claude -p --model sonnet --tools "" --no-session-persistence "\$p"$/);
const codexScript = aiScript(["true"], "codex");
assert.match(codexScript, /\nt=\$\(mktemp\) \|\| exit 1\ntrap 'rm -f "\$t"' EXIT\n/);
assert.match(codexScript, /\| codex exec --ephemeral --sandbox read-only --skip-git-repo-check --color never -o "\$t" "\$p" >\/dev\/null \|\| exit \$\?\ncat "\$t"$/);

// The script for real, in a scratch repo with fake harnesses that print their arguments, the prompt (their last
// argument) and what they read (plain `bash -c`: the test does not load the user's ~/.bashrc). The PATH holds only
// the fakes and links to the few tools the script uses: real harnesses live in /usr/bin and ~/.local/bin, and a test
// must never reach one.
const repo = join(dir, "repo"), bin = join(dir, "bin"), tools = join(dir, "tools"), scratch = join(dir, "tmp");
mkdirSync(repo); mkdirSync(bin); mkdirSync(tools); mkdirSync(scratch);
const realTool = (tool) => execFileSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim();
for (const tool of ["git", "sed", "head", "wc", "cat", "mktemp", "rm"]) symlinkSync(realTool(tool), join(tools, tool));
const ECHO = 'for a in "$@"; do last=$a; done\nprintf "ARGS:"; printf "%s|" "$@"\nprintf "PROMPT:%s\\n" "$last"\nprintf "STDIN:"\ncat\n';
writeFileSync(join(bin, "qwen"), `#!/bin/sh\n${ECHO}`);
writeFileSync(join(bin, "claude"), `#!/bin/sh\n${ECHO}`);
// Codex: chatter on stdout (dropped), the answer into the -o file; FAIL=1 makes it fail like an auth error.
writeFileSync(join(bin, "codex"), '#!/bin/sh\nout=; prev=; for a in "$@"; do [ "$prev" = "-o" ] && out=$a; prev=$a; done\n'
  + 'echo "codex chatter"\n[ -n "$FAIL" ] && { echo "Error: not logged in" >&2; exit 2; }\n'
  + `{ ${ECHO.replace(/\n/g, "; ").replace(/; $/, "")}; } > "$out"\n`);
for (const f of ["qwen", "claude", "codex"]) chmodSync(join(bin, f), 0o755);
execFileSync("git", ["init", "-q"], { cwd: repo });
const PATH = `${bin}:${tools}`;
const env = { HOME: dir, TMPDIR: scratch, PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", LANG: "C" };
const bash = (args, path = PATH, extra = {}) => spawnSync("/bin/bash", args, { cwd: repo, env: { ...env, PATH: path, ...extra }, encoding: "utf8" });
const runScript = (prompt, flags, path = PATH, id = "qwen", extra = {}) => bash(["-c", aiScript(diffCommands(flags), id), "bash", prompt], path, extra);

// Only the fakes are reachable.
{
  const found = bash(["-c", "command -v qwen claude codex"]).stdout.trim().split("\n");
  assert.deepEqual(found, ["qwen", "claude", "codex"].map((f) => join(bin, f)), "no real harness on the test PATH");
}

// Detection (the script of DETECT_ARGV, without -i): the installed ones, in order.
assert.deepEqual(installedHarnesses(bash(["-c", DETECT_ARGV[1]]).stdout), ["qwen", "claude", "codex"]);
const some = join(dir, "some");
mkdirSync(some);
for (const f of ["codex", "claude"]) symlinkSync(join(bin, f), join(some, f));
assert.deepEqual(installedHarnesses(bash(["-c", DETECT_ARGV[1]], some).stdout), ["claude", "codex"]);
const none = bash(["-c", DETECT_ARGV[1]], tools);
assert.equal(none.status, 0, "nothing found is not a failure");
assert.deepEqual(installedHarnesses(none.stdout), []);

// Nothing at all: exit 3, the panel says so.
let r = runScript("p", { staged: false, head: false });
assert.equal(r.status, 3);
assert.equal(aiError({ code: r.status, stderr: r.stderr, stdout: r.stdout }), "Nothing to describe: the diff is empty");

// New files only (no commit yet): their names; the prompt arrives as is, nothing in it runs.
writeFileSync(join(repo, "a b.txt"), "x\n");
r = runScript(nasty, { staged: false, head: false });
assert.equal(r.status, 0, r.stderr);
assert.ok(r.stdout.includes(`PROMPT:${nasty}\n`), r.stdout);
assert.ok(r.stdout.includes(`ARGS:--exclude-tools=${QWEN_NO_TOOLS.join(",")}|--approval-mode|plan|--chat-recording|false|`), r.stdout);
assert.ok(r.stdout.includes("STDIN:new file: a b.txt"), r.stdout);

// Staged without HEAD: the patch of the staged file.
execFileSync("git", ["add", "a b.txt"], { cwd: repo });
r = runScript("p", { staged: true, head: false });
assert.equal(r.status, 0, r.stderr);
assert.match(r.stdout, /STDIN: a b\.txt \| 1 \+/);
assert.match(r.stdout, /\+\+\+ b\/a b\.txt\t?\n@@ -0,0 \+1 @@\n\+x/);
assert.ok(!r.stdout.includes(CUT_NOTE));

// A diff over the limit: cut at MAX_DIFF bytes, the prompt says so.
writeFileSync(join(repo, "big.txt"), "y".repeat(100) + "\n".repeat(1) + ("z".repeat(99) + "\n").repeat(1000));
execFileSync("git", ["add", "big.txt"], { cwd: repo });
r = runScript("p", { staged: true, head: false });
assert.equal(r.status, 0, r.stderr);
assert.ok(r.stdout.includes(`PROMPT:p ${CUT_NOTE}\n`));
assert.equal(Buffer.byteLength(r.stdout.slice(r.stdout.indexOf("STDIN:") + 6)), MAX_DIFF);

// Claude: the same diff on stdin, the prompt last, its flags as checked against `claude --help`.
r = runScript(nasty, { staged: true, head: false }, PATH, "claude");
assert.equal(r.status, 0, r.stderr);
assert.ok(r.stdout.startsWith(`ARGS:-p|--model|sonnet|--tools||--no-session-persistence|${nasty} ${CUT_NOTE}|`), r.stdout.slice(0, 300));
assert.match(r.stdout.slice(0, 2000), /\nSTDIN: a b\.txt \|\s+1 \+/);

// Codex: the answer is the -o file's text (its stdout chatter dropped); the temp file is gone afterwards.
r = runScript("-x", { staged: true, head: false }, PATH, "codex");
assert.equal(r.status, 0, r.stderr);
assert.ok(!r.stdout.includes("codex chatter"), r.stdout.slice(0, 300));
assert.match(r.stdout, /^ARGS:exec\|--ephemeral\|--sandbox\|read-only\|--skip-git-repo-check\|--color\|never\|-o\|[^|]+\|-x \(The diff/);
assert.match(r.stdout.slice(0, 2000), /\nSTDIN: a b\.txt \|\s+1 \+/);
assert.deepEqual(readdirSync(scratch), [], "the temp file is removed");
// A failing Codex: its exit code and stderr come through, the temp file is removed too.
r = runScript("p", { staged: true, head: false }, PATH, "codex", { FAIL: "1" });
assert.equal(r.status, 2);
assert.equal(aiError({ code: r.status, stderr: r.stderr, stdout: r.stdout }, null, "codex"), "Codex failed (exit 2): Error: not logged in");
assert.deepEqual(readdirSync(scratch), []);

// No harness on PATH: exit 127 → "not installed", named per harness.
for (const [id, name] of [["qwen", "Qwen Code"], ["claude", "Claude Code"], ["codex", "Codex"]]) {
  r = runScript("p", { staged: true, head: false }, tools, id);
  assert.equal(r.status, 127, `${id}: ${r.stderr}`);
  assert.equal(aiError({ code: r.status, stderr: r.stderr, stdout: r.stdout }, null, id), `${name} is not installed on this computer`);
}
assert.deepEqual(readdirSync(scratch), [], "Codex not found: the temp file is removed");
assert.equal(aiError({ code: 1, stderr: "bash: line 9: claude: command not found\n" }, "hostshield", "claude"), "Claude Code is not installed on hostshield");
assert.equal(aiError({ code: 1, stderr: "bash: line 9: claude: command not found\n" }, null, "codex"), "Codex failed (exit 1): bash: line 9: claude: command not found",
  "another harness missing is not this one");
assert.equal(aiError({ code: 127, stderr: "", stdout: "" }, "devbox"), "Qwen Code is not installed on devbox");
assert.equal(aiError({ code: 1, stderr: "bash: line 7: qwen: command not found\n" }, "devbox"), "Qwen Code is not installed on devbox");

// Other failures: the first meaningful line of stderr (bash -i's job-control chatter skipped), timeout, start failure.
assert.equal(aiError({ code: 1, stderr: "bash: cannot set terminal process group (1): x\nbash: no job control in this shell\nError: auth required\nmore" }),
  "Qwen failed (exit 1): Error: auth required");
assert.equal(aiError({ code: 2, stderr: "", stdout: "" }), "Qwen failed (exit 2): no output");
assert.equal(aiError(new Error("command timed out after 90000 ms")), "Qwen did not answer in 90 s");
assert.equal(aiError(new Error("Timeout")), "Qwen did not answer in 90 s");
assert.equal(aiError(new Error("machine devbox is unreachable")), "Qwen failed: machine devbox is unreachable");
assert.equal(aiError(new Error("Timeout"), null, "claude"), "Claude did not answer in 90 s");
assert.equal(aiError({ code: 1, stderr: "Invalid API key" }, null, "claude"), "Claude failed (exit 1): Invalid API key");

// The result: a message, or a note for a failure or an empty answer.
assert.deepEqual(aiResult({ code: 0, stdout: "\n\nAdd x\n\nBecause y.\n", stderr: "" }), { message: "Add x\n\nBecause y." });
assert.deepEqual(aiResult({ code: 0, stdout: "  \n", stderr: "" }), { note: "Qwen gave an empty answer" });
assert.deepEqual(aiResult({ code: 0, stdout: "", stderr: "bash: no job control in this shell\nquota exceeded" }), { note: "Qwen gave an empty answer: quota exceeded" });
assert.deepEqual(aiResult({ code: 127, stdout: "", stderr: "" }, "devbox"), { note: "Qwen Code is not installed on devbox" });
assert.deepEqual(aiResult({ code: 127, stdout: "", stderr: "" }, "devbox", "codex"), { note: "Codex is not installed on devbox" });
assert.deepEqual(aiResult({ code: 0, stdout: "", stderr: "" }, null, "claude"), { note: "Claude gave an empty answer" });
assert.deepEqual(aiResult({ code: 0, stdout: "Add x\n", stderr: "" }, null, "codex"), { message: "Add x" });

// Cleaning the answer.
assert.equal(cleanAnswer("  Add x\n\nBody.  \n"), "Add x\n\nBody.");
assert.equal(cleanAnswer("```\nAdd x\n\nBody.\n```"), "Add x\n\nBody.");
assert.equal(cleanAnswer("```text\nAdd x\n\nBody.\n```\n"), "Add x\n\nBody.");
assert.equal(cleanAnswer("Here is the commit message:\n\n```\nAdd x\n\nBody.\n```"), "Add x\n\nBody.");
assert.equal(cleanAnswer("Here's the commit message:\n\nAdd x\n\nBody."), "Add x\n\nBody.");
assert.equal(cleanAnswer("Sure! Here is it:\nAdd x"), "Add x");
assert.equal(cleanAnswer('"Add x\n\nBody."'), "Add x\n\nBody.");
assert.equal(cleanAnswer("'Add x'"), "Add x");
assert.equal(cleanAnswer('Add "quoted" thing\n\nBody says "hi".'), 'Add "quoted" thing\n\nBody says "hi".', "inner quotes stay");
assert.equal(cleanAnswer('"Add x" and "y"'), '"Add x" and "y"', "not one wrapping pair");
assert.equal(cleanAnswer("Here is a plan for the cache"), "Here is a plan for the cache", "a lone line is never dropped");
assert.equal(cleanAnswer("a\r\nb"), "a\nb");
assert.equal(cleanAnswer("Okay button keeps focus\n\nBody."), "Okay button keeps focus\n\nBody.", "a title is not a lead-in");
assert.equal(cleanAnswer(null), "");

rmSync(dir, { recursive: true, force: true });
console.log("git-commit-ai: ok");
