// Run: node ade/herdr/tests/file-search.test.mjs   (mods/file-panel/search.js: the rg / grep script run for real against a
// temp folder, its parsing, the marked line parts, the result rows, find in the open file, and the terminal scopes:
// which terminals they read, matching and grouping their lines, the bounded parallel reads and the timeout)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const source = join(dirname(fileURLToPath(import.meta.url)), "../mods/file-panel/search.js");
const dir = mkdtempSync(join(tmpdir(), "file-search-"));
copyFileSync(source, join(dir, "search.mjs"));
const S = await import(join(dir, "search.mjs"));

try {
  // ---- smart case and the argv ----
  assert.equal(S.ignoresCase("hello"), true);
  assert.equal(S.ignoresCase("Hello"), false);
  assert.equal(S.ignoresCase("hello", true), false);
  assert.equal(S.ignoresCase("привет"), true);
  assert.equal(S.ignoresCase("Привет"), false);
  let args = S.searchArgs("-x", {});
  assert.deepEqual(args.slice(2), ["search", "-x", "smart", "literal", String(S.MAX_MATCHES), "i"]);
  args = S.searchArgs("Foo", { matchCase: true, regex: true });
  assert.deepEqual(args.slice(3), ["Foo", "sensitive", "regex", String(S.MAX_MATCHES), ""]);

  // ---- parsing ----
  let p = S.parseResults("@rg\n./src/a.js\u00001:1:Hello world\n./src/a.js\u00002:6:\tfoo hello\n./we:ird.txt\u00001:5:a:b hello\r\n");
  assert.equal(p.tool, "rg");
  assert.equal(p.count, 3);
  assert.equal(p.cut, false);
  assert.deepEqual(p.files, [
    { path: "src/a.js", matches: [{ line: 1, col: 1, text: "Hello world" }, { line: 2, col: 6, text: "\tfoo hello" }] },
    { path: "we:ird.txt", matches: [{ line: 1, col: 5, text: "a:b hello" }] },
  ]);
  p = S.parseResults("@grep\n./x/y.txt\u00007:12:30 meeting\n");
  assert.deepEqual(p.files, [{ path: "x/y.txt", matches: [{ line: 7, col: null, text: "12:30 meeting" }] }]);
  p = S.parseResults("@rg\na\u00001:1:x\nb\u00002:1:y\nc\u00003:1:z\n", 2);
  assert.equal(p.count, 2);
  assert.equal(p.cut, true);
  assert.deepEqual(p.files.map((f) => f.path), ["a", "b"]);
  assert.deepEqual(S.parseResults("").files, []);

  // ---- outcome: exit 1 is no match; an error without results is shown, with results it is a warning ----
  let o = S.searchOutcome({ code: 1, stdout: "@rg\n", stderr: "" });
  assert.equal(o.count, 0); assert.equal(o.error, null);
  o = S.searchOutcome({ code: 2, stdout: "@rg\n", stderr: "rg: regex parse error:\n    (\n" });
  assert.match(o.error, /regex parse error/);
  o = S.searchOutcome({ code: 2, stdout: "@rg\na\u00001:1:x\n", stderr: "rg: ./locked: Permission denied (os error 13)\n" });
  assert.equal(o.error, null); assert.match(o.warning, /Permission denied/); assert.equal(o.count, 1);
  o = S.searchOutcome({ code: 141, stdout: "@rg\na\u00001:1:x\nb\u00001:1:y\n", stderr: "" }, 1);
  assert.equal(o.cut, true); assert.equal(o.error, null);
  o = S.searchOutcome({ code: 127, stdout: "", stderr: "" });
  assert.equal(o.error, "search exited with 127");

  // ---- marking a match inside a line ----
  assert.deepEqual(S.matchRanges("Foo foo FOO", "foo"), [{ start: 0, end: 3 }, { start: 4, end: 7 }, { start: 8, end: 11 }]);
  assert.deepEqual(S.matchRanges("Foo foo FOO", "Foo"), [{ start: 0, end: 3 }]);
  assert.deepEqual(S.matchRanges("Foo foo FOO", "foo", { matchCase: true }), [{ start: 4, end: 7 }]);
  assert.deepEqual(S.matchRanges("a.b axb", "a.b"), [{ start: 0, end: 3 }]);
  assert.deepEqual(S.matchRanges("a.b axb", "a.b", { regex: true }), [{ start: 0, end: 3 }, { start: 4, end: 7 }]);
  assert.deepEqual(S.matchRanges("abc", "x*", { regex: true }), []); // zero-length matches are not marked
  assert.deepEqual(S.matchRanges("abc", "(?P<n>a)", { regex: true }), []); // rg syntax JS cannot read: nothing marked
  assert.deepEqual(S.matchRanges("abc", ""), []);

  let sn = S.snippet("\t  foo hello", S.matchRanges("\t  foo hello", "hello"));
  assert.deepEqual(sn, { text: "foo hello", ranges: [{ start: 4, end: 9 }] });
  assert.equal(S.snippet("a\tb", []).text, "a b");
  const long = "x".repeat(300) + "needle" + "y".repeat(300);
  sn = S.snippet(long, S.matchRanges(long, "needle"), 100, 20);
  assert.equal(sn.text.length, 102); // … + 100 + …
  assert.ok(sn.text.startsWith("…") && sn.text.endsWith("…"));
  assert.equal(sn.text.slice(sn.ranges[0].start, sn.ranges[0].end), "needle");
  assert.equal(sn.ranges[0].start, 21);
  sn = S.snippet("x".repeat(200) + "end", S.matchRanges("x".repeat(200) + "end", "end"), 100, 20);
  assert.equal(sn.text.slice(sn.ranges[0].start, sn.ranges[0].end), "end"); // a match near the end stays in view
  assert.ok(!sn.text.endsWith("…"));

  assert.deepEqual(S.segments("foo hello", [{ start: 4, end: 9 }]), [{ text: "foo ", hit: false }, { text: "hello", hit: true }]);
  assert.deepEqual(S.segments("abc", []), [{ text: "abc", hit: false }]);
  assert.deepEqual(S.segments("", []), [{ text: "", hit: false }]);
  assert.deepEqual(S.lineSegments("  Hello hello!", "hello"), [
    { text: "Hello", hit: true }, { text: " ", hit: false }, { text: "hello", hit: true }, { text: "!", hit: false },
  ]);

  // ---- result rows: folding and the drawn-rows cap ----
  const files = [
    { path: "a", matches: [{ line: 1 }, { line: 2 }] },
    { path: "b", matches: [{ line: 3 }] },
  ];
  let rr = S.resultRows(files, new Set());
  assert.deepEqual(rr.rows.map((r) => r.kind + ":" + r.path), ["file:a", "match:a", "match:a", "file:b", "match:b"]);
  assert.equal(rr.hidden, 0);
  rr = S.resultRows(files, new Set(["a"]));
  assert.deepEqual(rr.rows.map((r) => r.kind + ":" + r.path), ["file:a", "file:b", "match:b"]);
  assert.equal(rr.rows[0].folded, true);
  assert.equal(rr.rows[0].count, 2);
  rr = S.resultRows(files, new Set(), 3);
  assert.equal(rr.rows.length, 3);
  assert.equal(rr.hidden, 2);

  // ---- find in the open file ----
  const text = "Alpha beta\nalpha BETA\n😀 alpha (x)";
  assert.deepEqual(S.findOffsets(text, "alpha").map((m) => m.start), [0, 11, 25]);
  assert.deepEqual(S.findOffsets(text, "Alpha").map((m) => m.start), [0]);
  assert.deepEqual(S.findOffsets(text, "(x)"), [{ start: 31, end: 34 }]); // plain text, and UTF-16 offsets (😀 is 2)
  assert.equal(text.slice(31, 34), "(x)");
  assert.deepEqual(S.findOffsets(text, ""), []);
  assert.equal(S.findOffsets("aaaa", "a", 3).length, 3);
  const ms = S.findOffsets(text, "alpha");
  assert.equal(S.matchAt(ms, 0), 0);
  assert.equal(S.matchAt(ms, 1), 1);
  assert.equal(S.matchAt(ms, 30), 0); // wraps to the first
  assert.equal(S.matchAt([], 0), -1);
  assert.equal(S.stepMatch(3, 0, 1), 1);
  assert.equal(S.stepMatch(3, 2, 1), 0);
  assert.equal(S.stepMatch(3, 0, -1), 2);
  assert.equal(S.stepMatch(3, -1, 1), 0);
  assert.equal(S.stepMatch(3, -1, -1), 2);
  assert.equal(S.stepMatch(0, 0, 1), -1);
  assert.equal(S.lineOffset(text, 1), 0);
  assert.equal(S.lineOffset(text, 2), 11);
  assert.equal(S.lineOffset(text, 99), 0);
  assert.equal(S.lineOffset(text, undefined), 0);
  const many = Array.from({ length: 10 }, (_, i) => ({ start: i, end: i + 1 }));
  let pw = S.paintWindow(many, 9, 4);
  assert.deepEqual(pw.map((m) => m.start), [6, 7, 8, 9]);
  assert.deepEqual(pw.map((m) => m.current), [false, false, false, true]);
  pw = S.paintWindow(many, 0, 4);
  assert.deepEqual(pw.map((m) => m.start), [0, 1, 2, 3]);
  pw = S.paintWindow(many, 5, 4);
  assert.deepEqual(pw.map((m) => m.start), [3, 4, 5, 6]);
  assert.equal(S.paintWindow(many, 5).length, 10);

  // ---- the script for real: rg (when installed) and the grep fallback ----
  const root = join(dir, "repo");
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, ".hid"));
  mkdirSync(join(root, "node_modules"));
  spawnSync("git", ["init", "-q", root]);
  writeFileSync(join(root, ".gitignore"), "node_modules\nignored.txt\n");
  writeFileSync(join(root, "src/a.js"), "Hello world\n\tfoo hello\nnothing\n");
  writeFileSync(join(root, ".hid/h.txt"), "hello hidden\n");
  writeFileSync(join(root, "ignored.txt"), "hello ignored\n");
  writeFileSync(join(root, "node_modules/x.js"), "hello nm\n");
  writeFileSync(join(root, "bin.dat"), "hello\0binary\n");
  writeFileSync(join(root, ".git/hello"), "hello git\n");
  writeFileSync(join(root, "many.txt"), Array.from({ length: S.MAX_MATCHES + 50 }, (_, i) => `row ${i}`).join("\n") + "\n");

  const which = (name) => spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();
  // A PATH with sh, grep, cut and head only: the script falls back to grep.
  const bin = join(dir, "bin");
  mkdirSync(bin);
  for (const name of ["sh", "grep", "cut", "head"]) symlinkSync(which(name), join(bin, name));
  const go = (query, opts = {}, path = process.env.PATH) => {
    const r = spawnSync(join(bin, "sh"), S.searchArgs(query, opts), { cwd: root, encoding: "utf8", env: { ...process.env, PATH: path } });
    return S.searchOutcome({ code: r.status, stdout: r.stdout, stderr: r.stderr });
  };
  const paths = (o) => o.files.map((f) => f.path).sort();

  if (which("rg")) {
    let r = go("hello");
    assert.equal(r.tool, "rg");
    assert.equal(r.error, null);
    // .gitignore respected, hidden files in, .git and binaries out
    assert.deepEqual(paths(r), [".hid/h.txt", "src/a.js"]);
    assert.deepEqual(r.files.find((f) => f.path === "src/a.js").matches, [{ line: 1, col: 1, text: "Hello world" }, { line: 2, col: 6, text: "\tfoo hello" }]);
    assert.deepEqual(paths(go("Hello")), ["src/a.js"]); // smart case
    assert.deepEqual(paths(go("hello", { matchCase: true })), [".hid/h.txt", "src/a.js"]);
    assert.deepEqual(paths(go("HELLO", { matchCase: false })), []);
    assert.deepEqual(paths(go("h.llo")), []); // literal
    assert.deepEqual(paths(go("h.llo", { regex: true })), [".hid/h.txt", "src/a.js"]);
    r = go("zzz");
    assert.equal(r.count, 0); assert.equal(r.error, null);
    r = go("hel(lo", { regex: true });
    assert.match(r.error, /regex parse error/);
    r = go("row");
    assert.equal(r.count, S.MAX_MATCHES); assert.equal(r.cut, true); assert.equal(r.error, null);
    r = go("-e"); // a query that looks like an option
    assert.equal(r.error, null);
  } else console.log("rg not installed: only the grep fallback is checked");

  let g = go("hello", {}, bin);
  assert.equal(g.tool, "grep");
  assert.equal(g.error, null);
  // grep has no .gitignore: only .git and binaries are left out
  assert.deepEqual(paths(g), [".hid/h.txt", "ignored.txt", "node_modules/x.js", "src/a.js"]);
  assert.deepEqual(g.files.find((f) => f.path === "src/a.js").matches, [{ line: 1, col: null, text: "Hello world" }, { line: 2, col: null, text: "\tfoo hello" }]);
  assert.deepEqual(paths(go("Hello", {}, bin)), ["src/a.js"]);
  assert.deepEqual(paths(go("h.llo", {}, bin)), []);
  assert.equal(go("h.llo", { regex: true }, bin).count, 5);
  g = go("zzz", {}, bin);
  assert.equal(g.count, 0); assert.equal(g.error, null);
  assert.match(go("hel(lo", { regex: true }, bin).error, /Unmatched|parenthes/i);
  g = go("row", {}, bin);
  assert.equal(g.count, S.MAX_MATCHES); assert.equal(g.cut, true); assert.equal(g.error, null);

  // ---- search in terminals: which terminals a scope reads ----
  assert.deepEqual(S.SCOPES.map(([id]) => id), ["files", "terminals", "all-terminals"]);
  assert.deepEqual(S.treeLeaves({ dir: "row", children: [{ addr: "t5" }, { dir: "column", children: [{ addr: "t6" }, { addr: "t7" }] }] }), ["t5", "t6", "t7"]);
  assert.deepEqual(S.treeLeaves(null), []);
  const model = {
    spaces: [
      { id: "s1", name: "ai_env", active: true, tabs: [{ id: "a", name: "1" }, { id: "b", name: "docs" }] },
      { id: "s2", name: "other", active: false, tabs: [{ id: "c", name: "1" }] },
    ],
    panes: [
      { pane: "p1", tab: "a", terminal: "t1", program: { name: "bash" } },
      { pane: "p2", tab: "b", terminal: "t2", program: { name: "Claude Code" } },
      { pane: "p3", tab: "b", terminal: null, mod: "file-panel", program: { name: "file-panel" } },
      { pane: "p4", tab: "c", terminal: "t3", program: { name: "bash" } },
      { pane: "p5", tab: "a", terminal: "t1", program: { name: "bash" } }, // the same terminal twice is read once
    ],
    docks: { s1: { tabs: [{ id: "d1", tree: { dir: "row", children: [{ addr: "t8" }, { addr: "t9" }] } }] }, s2: { tabs: [{ id: "d1", tree: { addr: "t4" } }] } },
    terminals: [
      { address: "t1", where: "ai_env / 1", agent: "bash", program: { name: "bash", agent: false } },
      { address: "t2", where: "ai_env / docs", agent: "claude-code", program: { name: "Claude Code", agent: true } },
      { address: "t3", where: "other / 1", agent: "bash", program: { name: "bash", agent: false } },
      { address: "t4", agent: "bash", program: { name: "bash", agent: false } },
      { address: "t8", agent: "bash", program: { name: "bash", agent: false } },
      { address: "box/t2", where: "remote / 1", agent: "codex" },
      { address: "t20", agent: "claude-code", program: { name: "Claude Code", agent: true } },
    ],
  };
  assert.deepEqual(S.scopeTerminals("terminals", model), [
    { address: "t1", title: "ai_env / 1 · bash", space: "s1", agent: false },
    { address: "t2", title: "ai_env / docs · Claude Code", space: "s1", agent: true },
    { address: "t8", title: "ai_env / dock · bash", space: "s1", agent: false },
    { address: "t9", title: "ai_env / dock", space: "s1", agent: false }, // a dock terminal terminals() does not list yet
  ]);
  assert.deepEqual(S.scopeTerminals("all-terminals", model).map((t) => [t.address, t.title, t.space, t.agent]), [
    ["t1", "ai_env / 1 · bash", "s1", false],
    ["t2", "ai_env / docs · Claude Code", "s1", true],
    ["t3", "other / 1 · bash", "s2", false],
    ["t4", "other / dock · bash", "s2", false], // no `where`: the dock's space
    ["t8", "ai_env / dock · bash", "s1", false],
    ["box/t2", "remote / 1 · codex", null, false], // no program: the agent field
    ["t20", "t20 · Claude Code", null, true], // no place at all (a sub-agent): its address
  ]);
  assert.deepEqual(S.scopeTerminals("terminals", { ...model, spaces: model.spaces.map((s) => ({ ...s, active: false })) }), []);
  assert.deepEqual(S.scopeTerminals("terminals", { ...model, docks: undefined }).map((t) => t.address), ["t1", "t2"]);

  // ---- search in terminals: matching the lines, the same rules as files ----
  const screen = "$ make\nHello world\r\nhello again\n  error: hello.c:3\n\n$ ".split("\n");
  const lines = (q, o, max) => S.matchLines(screen, q, o, max).matches.map((m) => m.line);
  assert.deepEqual(lines("hello"), [2, 3, 4]); // smart case
  assert.deepEqual(S.matchLines(screen, "Hello").matches, [{ line: 2, col: null, text: "Hello world" }]); // \r dropped
  assert.deepEqual(lines("hello", { matchCase: true }), [3, 4]);
  assert.deepEqual(lines("hello.c"), [4]); // literal
  assert.deepEqual(lines("h.llo", { regex: true }), [2, 3, 4]);
  assert.deepEqual(lines("^\\$", { regex: true }), [1, 6]);
  assert.deepEqual(S.matchLines(screen, "zzz"), { matches: [], cut: false });
  assert.deepEqual(S.matchLines([], "x"), { matches: [], cut: false });
  assert.deepEqual(S.matchLines(screen, ""), { matches: [], cut: false });
  assert.deepEqual(S.matchLines(["a", "b", "a"], "a", {}, 10, 101).matches.map((m) => m.line), [101, 103], "numbered from `first`");
  let ml = S.matchLines(["a1", "a2", "a3", "b"], "a", {}, 2);
  assert.deepEqual(ml.matches.map((m) => m.line), [1, 2]); assert.equal(ml.cut, true);
  ml = S.matchLines(["a1", "a2", "b"], "a", {}, 2);
  assert.equal(ml.cut, false, "exactly max matches is not cut");
  assert.equal(S.matchLines(["x".repeat(5000) + "hit"], "x").matches[0].text.length, 1000, "a long line is kept to 1000 characters");
  assert.equal(S.matchLines(["x".repeat(5000) + "hit"], "hit").matches.length, 1, "the whole line is matched");
  assert.equal(S.regexError("hel(lo", { regex: true }) !== null, true);
  assert.equal(S.regexError("hel(lo"), null, "a literal query is never invalid");
  assert.equal(S.regexError("h.llo", { regex: true }), null);
  assert.equal(S.regexError("", { regex: true }), null);
  // matchText: the whole text in chunks, the same answer, a pause between chunks, the cap across chunks.
  const big = Array.from({ length: S.MATCH_CHUNK * 2 + 5 }, (_, i) => (i % 1000 === 7 ? `hit ${i}` : `line ${i}`)).join("\n");
  let pauses = 0;
  const mt = await S.matchText(big, "hit", {}, S.MAX_MATCHES, async () => { pauses++; });
  assert.deepEqual(mt, S.matchLines(big.split("\n"), "hit"));
  assert.equal(mt.matches.length, 20); assert.equal(mt.matches[19].line, 19008); assert.equal(pauses, 2);
  const capped = await S.matchText(big, "hit", {}, 12);
  assert.equal(capped.matches.length, 12); assert.equal(capped.cut, true); assert.equal(capped.matches[11].line, 11008);
  assert.deepEqual(await S.matchText(screen.join("\n"), "hello"), S.matchLines(screen, "hello"));
  assert.deepEqual(await S.matchText("", "x"), { matches: [], cut: false });

  // ---- search in terminals: grouping per terminal, the cap, "no answer" ----
  const m = (line) => ({ line, col: null, text: `l${line}` });
  let tg = S.terminalGroups([
    { address: "t1", title: "A", matches: [m(1), m(2)], cut: false },
    { address: "t2", title: "B", silent: true, why: "no answer in 3 s" },
    { address: "t3", title: "C", matches: [], cut: false },
    { address: "t4", title: "D", matches: [m(5)], cut: false },
  ]);
  assert.deepEqual(tg, {
    files: [{ path: "t1", title: "A", matches: [m(1), m(2)] }, { path: "t4", title: "D", matches: [m(5)] },
      { path: "t2", title: "B", matches: [], silent: true, why: "no answer in 3 s" }],
    count: 3, cut: false, silent: 1,
  });
  tg = S.terminalGroups([{ address: "t1", title: "A", matches: [m(1), m(2)] }, { address: "t2", title: "B", matches: [m(3), m(4)] }], 3);
  assert.deepEqual(tg.files.map((f) => [f.path, f.matches.length]), [["t1", 2], ["t2", 1]]);
  assert.equal(tg.count, 3); assert.equal(tg.cut, true);
  tg = S.terminalGroups([{ address: "t1", title: "A", matches: [m(1), m(2)] }, { address: "t2", title: "B", matches: [m(3)] }], 2);
  assert.deepEqual(tg.files.map((f) => f.path), ["t1"]); assert.equal(tg.cut, true, "a terminal past the cap cuts the list");
  tg = S.terminalGroups([{ address: "t1", title: "A", matches: [m(1)], cut: true }]);
  assert.equal(tg.cut, true, "a terminal cut on its own cuts the list");
  // The groups read as result rows: a silent terminal is a group row with no lines.
  assert.deepEqual(S.resultRows(S.terminalGroups([{ address: "t1", title: "A", matches: [m(1)] }, { address: "t2", title: "B", silent: true }]).files, new Set()).rows,
    [{ kind: "file", path: "t1", count: 1, folded: false }, { kind: "match", path: "t1", match: m(1) }, { kind: "file", path: "t2", count: 0, folded: false }]);

  // ---- reading: at most `limit` at a time, answers in order; a timeout ----
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let running = 0, peak = 0;
  const answers = await S.mapLimit([5, 1, 4, 2, 3, 0, 2, 1, 3, 2], 3, async (ms, i) => {
    running++; peak = Math.max(peak, running);
    await sleep(ms * 3);
    running--;
    return i;
  });
  assert.deepEqual(answers, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(peak, 3);
  assert.deepEqual(await S.mapLimit([], 8, async () => 1), []);
  assert.equal(await S.withTimeout(sleep(5).then(() => "read"), 200, sleep), "read");
  await assert.rejects(S.withTimeout(sleep(200).then(() => "late"), 10, sleep), /no answer in 0.01 s/);

  console.log("file-search: ok");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
