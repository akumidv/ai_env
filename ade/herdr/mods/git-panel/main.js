// Git panel: a VS Code–style Source Control view for the active space's working folder.
// Changes (staged / unstaged / conflicts, wrapped inline or side-by-side diff, commit),
// A "Files" button on the open diff asks the Files panel for the file (shared "file-panel.open"); Files asks
// for a file's diff the other way: shared "git-panel.open" {path (absolute), on, at}, taken by takeRequest().
// History (commits, unpushed marks, commit diff) and Branches (worktrees, local branches).
// A right-click on a file, branch or commit opens the copy menu (copy-menu.js, a copy of file-panel's):
// this mod again, as a popup with props {menu}. The opened commit's hash, subject and message are selectable.
// The sparkle button's harness menu (hold or right-click) is this mod again too, props {aiMenu, token}; its pick
// comes back through shared "git-panel.commit-ai" {harness, token, at}.
import { View, div, list, svg, PathBuilder } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, InputState, Input, Scrollbar, TextView } from "gpui-base";
import { spaces, panes, exec, readTextFile, watchFolder, theme, settings, window, run, nextCommand, shared, setShared, home, checking, props, openOverlay, closeOverlay } from "herdr";
import { MENU_WIDTH, MENU_PAD, MENU_TITLE_H, MENU_ROW_H, pathMenu, branchMenu, commitMenu, joinPath, subjectOf, htmlText, hasItems, menuHeight } from "./copy-menu.js";
import { MIN_PANE, withoutOldKeys, savedShare } from "./split.js";
import { GIT_TIMEOUT, PULL, FETCH, pickRemote, publishArgs, branchNameProblem, actionStates, pullRefusal,
  stashTip, opTip, GONE_TIP, NO_UPSTREAM_TIP, upstreamTip, LINKED_TIP, MAIN_TIP, worktreesTip, DELETE_SHOWN, deletePlan,
  foreignUpstream, foreignTip, retrack, UNDO_COMMIT, undoState, LOCK_MIN_AGE_S, lockPath } from "./actions.js";
import { QUICK, FILTER_FROM, basePref, resolvePick, sameRef, remoteNames, pickerItems, compareLabels } from "./compare.js";
import { fileSections, defaultOpen, toggled, foldAll, sectionItems, sectionOfKey } from "./sections.js";
import { workingFolder } from "./working-folder.js";
import { AI_TIMEOUT, PROMPT_FILE, DETECT_ARGV, promptText, aiState, aiArgv, aiResult, aiError, installedHarnesses, harnessPref,
  chooseHarness, isHold, harnessMenu } from "./commit-ai.js";

// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie).
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false", "-c", "color.ui=false", "-c", "core.quotepath=false"];
const DIFF = ["--no-color", "--no-ext-diff", "--no-textconv", "--no-renames"];
// A section builds at most SECTION_ROWS rows at once (+ SECTION_ROWS per "Show more"): ~600 rows with their buttons in one
// render gave "This view can't be rendered". The rows carry handlers, so a virtual list cannot take them.
const SECTION_ROWS = 150;
// A diff nobody touched (pointer, wheel, keys, a pick) for this long is hidden: the file's diff area closes like its × does.
const IDLE_HIDE_MS = 5 * 60 * 1000;
const MAX_ROWS = 6000, MAX_LINE = 3000, MAX_FILES = 2000, POLL = 5000;

// The active space's working folder (working-folder.js, docs/left-panel.md "Working folder of a space"): the panel always
// shows it, whatever pane or dock terminal has focus. The repo is its git toplevel (refresh's rev-parse).
const location = () => workingFolder(spaces().find((s) => s.active), panes(), home());
const key = () => JSON.stringify(location());

const alpha = (c, a) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? c + a : c;
// Tabs to 4-column stops, in one pass (a regex here goes quadratic on long tab-free lines).
const untab = (text) => {
  if (!text.includes("\t")) return text;
  const parts = text.split("\t");
  let out = parts[0];
  for (let i = 1; i < parts.length; i++) out = out.padEnd(out.length - out.length % 4 + 4) + parts[i];
  return out;
};
const base = (p) => p.replace(/\/+$/, "").split("/").pop();
const dir = (p) => p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
const norm = (p) => (p ?? "").replace(/\/+$/, "");
const clip = (line) => line.length > MAX_LINE ? line.slice(0, MAX_LINE) + " … (line truncated)" : line;

// The copy menu as a popup at the pointer (`event.position`, window-relative like `at`).

// Opened in the click's own call (as the tab bar's menu), at the pointer.
function openCopyMenu(menu, _event, extra = {}) {
  if (!hasItems(menu)) return;
  openOverlay({ mod: "git-panel", kind: "popup", width: MENU_WIDTH, height: menuHeight(menu), at: "pointer", props: { menu, ...extra } });
}

// A right-button handler that opens the menu `make()` builds (nothing when it builds none).
const copyOn = (make) => (e, cx) => { cx.stop_propagation(); const m = make(); if (m) openCopyMenu(m, e); };

// The harness menu of the sparkle button (commit-ai.js harnessMenu) as this mod's popup, at the pointer. `token` ties
// the pick to the panel copy that opened it (shared "git-panel.commit-ai" {harness, token, at}, taken by takeRequest()).
function openHarnessMenu(menu, token) {
  openOverlay({ mod: "git-panel", kind: "popup", width: MENU_WIDTH, height: menuHeight(menu), at: "pointer", props: { aiMenu: menu, token } });
}

// The popup copy for the harness menu: a check at the current harness; a click asks the panel to run the picked one.
function harnessMenuView(menu, token, t, handle) {
  const close = () => closeOverlay(props()?.overlay);
  return v_flex().id("ai-menu").track_focus(handle).w_full().p(MENU_PAD).bg(t.popover).text_size(12.8)
    .on_key_down((e) => { if (e.key === "escape") close(); })
    .children(menu.groups.flatMap((g) => [
      div().h(MENU_TITLE_H).flex_none().px(8).flex().items_center().text_size(11).text_color(t.dim).child(g.title),
      ...g.items.map((it) => h_flex().id(`ai-${it.id}`).h(MENU_ROW_H).flex_none().px(8).gap(6).rounded(7).items_center().cursor_pointer()
        .text_color(t.foreground).hover((s) => s.bg(t.hover))
        .on_click(() => { setShared("git-panel.commit-ai", { harness: it.id, token, at: Date.now() }); close(); })
        .child(div().w(12).flex_none().text_color(t.accent).child(it.checked ? "✓" : ""))
        .child(div().flex_1().min_w(0).truncate().child(it.label))),
    ]));
}

// The popup copy of this mod: group titles, one row per item; a click copies the item's text and closes.
function copyMenuView(menu, t, handle) {
  const close = () => closeOverlay(props()?.overlay);
  return v_flex().id("copy-menu").track_focus(handle).w_full().p(MENU_PAD).bg(t.popover).text_size(12.8)
    .on_key_down((e) => { if (e.key === "escape") close(); })
    .children(menu.groups.filter((g) => g.items.length).flatMap((g, gi) => [
      div().h(MENU_TITLE_H).flex_none().px(8).flex().items_center().text_size(11).text_color(t.dim).child(g.title),
      ...g.items.map((it, i) => h_flex().id(`copy-${gi}-${i}`).h(MENU_ROW_H).flex_none().px(8).rounded(7).items_center().cursor_pointer()
        .text_color(t.foreground).hover((s) => s.bg(t.hover)).tooltip(it.text)
        .on_click((_e, cx) => { cx.write_to_clipboard(it.text); close(); })
        .child(div().flex_1().min_w(0).truncate().child(it.label))),
    ]));
}

const PREFS = "git-panel.prefs";
function loadPrefs() {
  let p = {};
  try { p = JSON.parse(localStorage.getItem(PREFS) || "{}") ?? {}; } catch { p = {}; }
  return { size: 12, wrap: true, mode: "auto", tab: "changes", tree: true, ...withoutOldKeys(p), base: basePref(p.base), commitAi: harnessPref(p.commitAi) };
}
const DIVIDER_H = 16; // the list / diff divider (split.js):
const MESSAGE_H = 120; // the opened commit's message box: about 7 lines, then it scrolls by itself
const hhmm = () => new Date().toTimeString().slice(0, 5);
// What each view's divider names in its tooltips: [the list, what is below it].

// Unified diff → rows. `single`: one file, its header is not shown.
function parseDiff(text, single) {
  const rows = [];
  let o = 0, n = 0, file = null, inHunk = false;
  for (const raw of text.replace(/\n$/, "").split("\n")) {
    if (rows.length >= MAX_ROWS) { rows.push({ t: "meta", text: "… diff truncated" }); break; }
    if (raw.startsWith("diff --git ")) {
      const m = / b\/(.*)$/.exec(raw);
      file = { t: "file", path: m ? m[1] : raw.slice(11), add: 0, del: 0, tags: [] };
      if (!single) rows.push(file);
      inHunk = false;
      continue;
    }
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(raw);
    if (h) { o = +h[1]; n = +h[2]; inHunk = true; rows.push({ t: "hunk", text: raw }); continue; }
    if (!inHunk) {
      if (raw.startsWith("new file mode")) file?.tags.push("new");
      else if (raw.startsWith("deleted file mode")) file?.tags.push("deleted");
      else if (raw.startsWith("old mode") || raw.startsWith("new mode")) file?.tags.push(raw);
      else if (raw.startsWith("Binary files")) rows.push({ t: "meta", text: "Binary file changed" });
      continue;
    }
    const c = raw[0], body = untab(clip(raw.slice(1)));
    if (c === "+") { rows.push({ t: "add", n: n++, text: body }); if (file) file.add++; }
    else if (c === "-") { rows.push({ t: "del", o: o++, text: body }); if (file) file.del++; }
    else if (c === "\\") rows.push({ t: "meta", text: raw.slice(2) });
    else rows.push({ t: "ctx", o: o++, n: n++, text: body });
  }
  return rows;
}

// Inline rows → side-by-side pairs: a run of removals faces the additions after it.
function pairRows(rows) {
  const out = [];
  let dels = [], adds = [];
  const flush = () => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i++) out.push({ t: "pair", l: dels[i] ?? null, r: adds[i] ?? null });
    dels = []; adds = [];
  };
  for (const row of rows) {
    if (row.t === "del") { if (adds.length) flush(); dels.push(row); }
    else if (row.t === "add") adds.push(row);
    else { flush(); out.push(row.t === "ctx" ? { t: "pair", l: row, r: row } : row); }
  }
  flush();
  return out;
}

function textRows(text, kind) {
  const rows = [];
  text.slice(0, 600000).replace(/\n$/, "").split("\n").slice(0, MAX_ROWS).forEach((line, i) => {
    const body = untab(clip(line));
    if (kind === "add") rows.push({ t: "add", n: i + 1, text: body });
    else if (/^(<{7}|={7}|>{7}|\|{7})( |$)/.test(line)) rows.push({ t: "conflict", n: i + 1, text: body });
    else rows.push({ t: "ctx", o: i + 1, n: i + 1, text: body });
  });
  return rows;
}

function parseWorktrees(text) {
  const out = [];
  for (const block of text.split("\n\n")) {
    const w = {};
    for (const line of block.split("\n")) {
      const [k, ...rest] = line.split(" "), v = rest.join(" ");
      if (k === "worktree") w.path = v;
      else if (k === "HEAD") w.head = v;
      else if (k === "branch") w.branch = v.replace(/^refs\/heads\//, "");
      else if (k === "detached") w.detached = true;
      else if (k === "bare") w.bare = true;
      else if (k === "locked") w.locked = v || true;
      else if (k === "prunable") w.prunable = v || true;
    }
    if (w.path) out.push(w);
  }
  return out;
}

const LETTER = { M: "M", T: "M", A: "A", D: "D", R: "R", C: "A" };

// Commit graph: each commit gets a lane; lanes hold the hash they wait for next.
const LANE_W = 12, ROW_H = 24, MAX_LANES = 14;
function layoutGraph(log) {
  const lanes = [];
  let width = 1;
  for (const cm of log) {
    const before = lanes.slice();
    let idx = lanes.indexOf(cm.hash);
    if (idx < 0) { idx = lanes.indexOf(null); if (idx < 0) { idx = lanes.length; lanes.push(null); } }
    const conv = [];
    lanes.forEach((h, j) => { if (j !== idx && h === cm.hash) { conv.push(j); lanes[j] = null; } });
    const [first, ...rest] = cm.parents;
    lanes[idx] = first ?? null;
    const merges = [];
    for (const p of rest) {
      let k = lanes.indexOf(p);
      if (k < 0) { k = lanes.indexOf(null); if (k < 0) { k = lanes.length; lanes.push(null); } lanes[k] = p; }
      merges.push(k);
    }
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    cm.g = { idx, before, after: lanes.slice(), conv, merges, top: before[idx] === cm.hash };
    width = Math.max(width, before.length, lanes.length, idx + 1);
  }
  return width;
}

export default class GitPanel extends View {
  init(_props, cx) {
    if (props()?.aiMenu) { this.menuFocus = cx.focus_handle(); this.menuFocus.focus(); return; }
    if (props()?.menu) {
      this.menu = props().menu;
      this.menuFocus = cx.focus_handle(); this.menuFocus.focus();
      this.resolveMenuRoot?.(cx);
      return;
    }
    this.prefs = loadPrefs();
    this.w = 400; this.h = 800; this.collapsed = {}; this.shown = {}; this.activeAt = Date.now(); this.diffGen = 0;
    this.sizes = {}; this.maxDiff = false; // laid-out heights by element id; the Changes diff shown over the whole panel
    // A multi-line message, as in VS Code: Enter adds a line (the field grows to 3 rows, then scrolls),
    // Ctrl+Enter (Cmd+Enter on macOS) commits.
    this.input = TextareaState.new({ placeholder: "Message (Ctrl+Enter to commit)" });
    this.input.set_auto_grow(1, 3);
    // New branch (the header's first action): an inline name field, as the tab bar's rename. Enter creates and
    // publishes it; Escape or a blur cancels (`naming` is cleared first, so the blur that follows is a no-op).
    this.branchInput = InputState.new({ placeholder: "new-branch" });
    this.branchInput.on("submit", (_e, cx) => this.submitBranch(cx));
    this.branchInput.on("blur", (_e, cx) => { if (this.naming) { this.naming = false; cx.notify(); } });
    this.running = null; // the header action in progress: "branch" | "fetch" | "pull" | "push"
    this.deleteFocus = cx.focus_handle(); // the branch-delete confirmation block (Escape cancels)
    // The base picker in Branches: a dropdown drawn inside the panel, a filter field when there are many refs.
    this.pickerFocus = cx.focus_handle();
    this.baseFilter = InputState.new({ placeholder: "Filter branches" });
    this.baseFilter.on("change", (_e, cx) => cx.notify());
    this.reset();
    this.input.on("change", (_e, cx) => {
      const had = Boolean(this.message.trim());
      this.message = this.input.value();
      if (had !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("submit", (e, cx) => { if (e?.secondary) this.commit(cx); });
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.handledOpen = shared("git-panel.open")?.at ?? 0; // requests older than this start are not replayed
    // The sparkle button: the harnesses found per machine ("" = here; an array, or null while detecting), a press of
    // the button {at} (a hold opens the harness menu), the open menu's token (its pick comes back through shared state).
    this.harnesses = new Map(); this.aiPress = null; this.aiMenuToken = null;
    this.want = null; // {path, on} of a file Files asked for, applied when the lists are loaded
    this.refresh(cx, true);
    cx.timer.every(1000, (cx) => this.tick(cx));
    cx.timer.every(200, (cx) => this.takeRequest(cx)); // only a shared read, so the panel reacts at once
    // Commands: git-panel.changes / .history / .branches / .graph-all / .graph-head (keys.json, palette, `herdr-app do`).
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (["changes", "history", "branches"].includes(c)) this.setTab(c, cx);
        else if (c === "tree" || c === "list") this.setPrefs({ tree: c === "tree" }, cx);
        else if (c === "graph-all" || c === "graph-head") { if (Boolean(this.prefs.allRefs) !== (c === "graph-all")) this.toggleAllRefs(cx); }
        cx.notify();
      }
    });
  }

  // shared "git-panel.open" (written by file-panel): show this file's diff in Changes. The newest `at` wins;
  // refresh() applies `want` once the lists are loaded (the file may sit in another repo or have no changes).
  takeRequest(cx) {
    this.takeHarnessPick(cx);
    const req = shared("git-panel.open");
    if (checking() || !(req?.at > this.handledOpen) || typeof req.path !== "string") return;
    this.handledOpen = req.at;
    this.want = { path: req.path, on: req.on ?? null };
    this.note = null;
    if (this.prefs.tab !== "changes") this.setTab("changes", cx);
    this.refresh(cx, true);
  }

  // Selects the wanted file among the changes, or says why it cannot.
  applyWant(all, repo) {
    const { path, on } = this.want;
    this.want = null;
    const root = `${repo.root}/`;
    if ((on ?? null) !== (repo.on ?? null) || !path.startsWith(root)) { this.note = `${base(path)} is outside this repository`; return; }
    const rel = path.slice(root.length);
    const hit = ["unstaged", "staged", "conflict"].map((g) => all.find(([group, f]) => group === g && f.path === rel)).find(Boolean);
    if (!hit) { this.note = `${base(rel)} has no changes`; return; }
    this.sel = { group: hit[0], path: rel }; this.closed = false;
    this.diff = []; this.diffNote = null; this.diffGen++;
  }

  // The open diff's file, final version, in the Files panel.
  openInFiles(path) {
    if (!this.repo) return;
    setShared("file-panel.open", { path: `${this.repo.root}/${path}`, on: this.repo.on ?? null, at: Date.now() });
    run("layout.select", { stack: "panel-body", child: "files" });
  }

  reset() {
    this.ctxKey = key(); this.shown = {}; this.repo = null; this.error = null; this.note = null; this.confirm = null;
    this.conflicts = []; this.staged = []; this.unstaged = []; this.limited = false;
    this.sel = null; this.closed = false; this.maxDiff = false; this.diff = []; this.diffGen++; this.diffNote = null;
    this.log = null; this.logOid = null; this.commitSel = null; this.commitInfo = null; this.commitDiff = []; this.commitNote = null;
    this.branches = null; this.worktreeDirty = {}; this.cmp = null; this.brSel = null; this.base = null; this.vsCache = new Map();
    this.pendingDelete = null; // {name, worktree, base, commits, total} while a delete's confirmation block is open
    this.basePicker = false; this.remoteRefs = []; // the base picker is open; remote branch names for it
    this.message = ""; this.input.set_value("");
    this.lastCommit = null; // the panel's last commit {root, oid, short, subject, message, rootCommit} for its undo line (not saved)
    this.naming = false; this.commitFold = null; // the opened commit's file sections {sections, open} (not saved)
    this.loading = false; this.again = false; this.dirtyAt = 0; this.nextPoll = 0;
    this.generating = null; // the harness run writing the message ({harness}: its token), dropped with the repo it was for
    this.watching?.pending?.cancel?.(); this.watching = null;
  }

  setPrefs(patch, cx) {
    this.storePrefs(patch);
    this.diffGen++;
    cx.notify();
  }

  // Without re-keying the diff rows: a split height does not change how a row lays out.
  storePrefs(patch) {
    this.prefs = { ...this.prefs, ...patch };
    try { localStorage.setItem(PREFS, JSON.stringify(this.prefs)); } catch {}
  }

  stale(k) { return this.ctxKey !== k || key() !== k; }

  tick(cx) {
    if (key() !== this.ctxKey) return this.refresh(cx, true);
    const now = Date.now();
    if (this.sel && now - this.activeAt > IDLE_HIDE_MS) this.closeDiff(cx); // the window's time in the background counts
    if (window()?.active === false || this.loading || this.busy) return;
    if ((this.dirtyAt && now >= this.dirtyAt) || now >= this.nextPoll) this.refresh(cx);
  }

  watch(root, on, k, cx) {
    if (on || this.watching?.root === root) return;
    this.watching?.pending?.cancel?.();
    const w = { root };
    this.watching = w;
    cx.spawn(async () => {
      try {
        while (this.watching === w && !this.stale(k)) {
          w.pending = watchFolder(root);
          const paths = await w.pending;
          if (paths.length && this.watching === w) this.dirtyAt = Date.now() + 300;
        }
      } catch { /* too many folders to watch: polling covers it */ }
    });
  }

  refresh(cx, force = false) {
    if (key() !== this.ctxKey) this.reset();
    const { cwd, on } = location(), k = this.ctxKey;
    this.dirtyAt = 0; this.nextPoll = Date.now() + POLL;
    if (!cwd) { this.error = "No folder"; cx.notify(); return; }
    if (this.loading) { this.again = true; return; }
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
        if (this.stale(k)) return;
        if (top.code !== 0) { this.repo = null; this.error = "Not a git repository"; return; }
        const root = top.stdout.trim(), git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
        this.watch(root, on, k, cx);
        const [st, cachedStat, workStat, head, dirs, wt, stash, rem] = await Promise.all([
          git(["status", "--porcelain=v2", "--branch", "-z", "--no-renames", "--untracked-files=all"]),
          git(["diff", "--cached", "--numstat", "-z", "--no-renames"]),
          git(["diff", "--numstat", "-z", "--no-renames"]),
          git(["log", "-1", "--format=%h%x1f%s%x1f%ar%x1f%an"]),
          git(["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"]),
          git(["worktree", "list", "--porcelain"]),
          git(["stash", "list", "--format=%gd: %gs"]),
          git(["remote"]),
        ]);
        if (this.stale(k)) return;
        if (st.code !== 0) throw new Error(st.stderr.trim());
        const repo = { root, on, name: base(root), branch: null, oid: null, upstream: null, gone: false, ahead: 0, behind: 0,
          remotes: rem.code === 0 ? rem.stdout.split("\n").filter(Boolean) : [] };
        let counted = false; // no branch.ab line with an upstream: the upstream branch is gone
        const conflicts = [], staged = [], unstaged = [];
        let total = 0;
        for (const e of st.stdout.split("\0")) {
          if (!e) continue;
          if (e.startsWith("# ")) {
            const [name, ...v] = e.slice(2).split(" ");
            if (name === "branch.oid") repo.oid = v[0] === "(initial)" ? null : v[0];
            else if (name === "branch.head") repo.branch = v[0] === "(detached)" ? null : v[0];
            else if (name === "branch.upstream") repo.upstream = v[0];
            else if (name === "branch.ab") { repo.ahead = Math.abs(+v[0]); repo.behind = Math.abs(+v[1]); counted = true; }
            continue;
          }
          if (++total > MAX_FILES) continue;
          const f = e.split(" ");
          if (e[0] === "?") unstaged.push({ path: e.slice(2), s: "U", untracked: true });
          else if (e[0] === "1" || e[0] === "2") {
            const path = f.slice(8).join(" "), xy = f[1];
            if (xy[0] !== ".") staged.push({ path, s: LETTER[xy[0]] ?? xy[0] });
            if (xy[1] !== ".") unstaged.push({ path, s: LETTER[xy[1]] ?? xy[1] });
          } else if (e[0] === "u") conflicts.push({ path: f.slice(10).join(" "), s: "!" });
        }
        repo.gone = Boolean(repo.upstream) && !counted;
        const stats = (r) => {
          const m = {};
          if (r.code !== 0) return m;
          for (const entry of r.stdout.split("\0")) {
            const [a, d, ...parts] = entry.split("\t");
            if (parts.length) m[parts.join("\t")] = { add: Number(a) || 0, del: Number(d) || 0, binary: a === "-" };
          }
          return m;
        };
        const cs = stats(cachedStat), ws = stats(workStat);
        for (const f of staged) Object.assign(f, cs[f.path] ?? {});
        for (const f of unstaged) Object.assign(f, ws[f.path] ?? {});
        if (head.code === 0 && head.stdout.trim()) {
          const [h, subject, when, author] = head.stdout.trim().split("\x1f");
          repo.head = { h, subject, when, author };
        }
        if (dirs.code === 0) {
          const [gitDir, common] = dirs.stdout.trim().split("\n");
          repo.gitDir = gitDir; repo.linked = norm(gitDir) !== norm(common);
          repo.mainPath = /\/\.git\/?$/.test(common) ? common.replace(/\/\.git\/?$/, "") : common;
          const ops = await exec("sh", ["-c", 'for f in rebase-merge rebase-apply MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG; do [ -e "$1/$f" ] && echo "$f"; done; true', "sh", gitDir], { cwd: root, on });
          const found = ops.stdout.split("\n").filter(Boolean);
          repo.op = found.some(x => x.startsWith("rebase")) ? "REBASING" : found.includes("MERGE_HEAD") ? "MERGING"
            : found.includes("CHERRY_PICK_HEAD") ? "CHERRY-PICKING" : found.includes("REVERT_HEAD") ? "REVERTING" : found.includes("BISECT_LOG") ? "BISECTING" : null;
        }
        repo.worktrees = wt.code === 0 ? parseWorktrees(wt.stdout) : [];
        repo.stashes = stash.code === 0 ? stash.stdout.split("\n").filter(Boolean) : []; // "stash@{0}: On main: wip"
        repo.stash = repo.stashes.length;
        if (this.stale(k)) return;
        this.repo = repo; this.error = null; this.limited = total > MAX_FILES;
        this.conflicts = conflicts; this.staged = staged; this.unstaged = unstaged;
        const all = [...conflicts.map(f => ["conflict", f]), ...staged.map(f => ["staged", f]), ...unstaged.map(f => ["unstaged", f])];
        if (this.want) this.applyWant(all, repo);
        if (this.sel && !all.some(([g, f]) => g === this.sel.group && f.path === this.sel.path)) this.sel = null;
        if (!this.sel && !this.closed && all.length) this.sel = { group: all[0][0], path: all[0][1].path };
        if (!this.sel) { this.diff = []; this.diffNote = null; }
        await this.loadSelected(k);
        if (this.prefs.tab === "history") await this.loadLog(k);
        if (this.prefs.tab === "branches") await this.loadBranches(k);
      } catch (e) { if (!this.stale(k)) this.error = String(e?.message ?? e); }
      finally {
        if (this.ctxKey === k) this.loading = false;
        if (this.again) { this.again = false; this.dirtyAt = Date.now(); }
        cx.notify();
      }
    });
  }

  file(group, path) {
    const files = group === "conflict" ? this.conflicts : group === "staged" ? this.staged : this.unstaged;
    return files.find(f => f.path === path);
  }

  async loadSelected(k) {
    const sel = this.sel, repo = this.repo;
    if (!sel || !repo) return;
    const f = this.file(sel.group, sel.path);
    if (!f) return;
    let rows, note = null;
    try {
      if (sel.group === "conflict" || f.untracked) {
        const text = await readTextFile(`${repo.root}/${sel.path}`, { on: repo.on }).catch(() => null);
        if (text === null) note = "Cannot preview this file (binary, too large, or unreadable)";
        else if (text.includes("\0")) note = "Binary file · no text preview";
        else { rows = textRows(text, f.untracked ? "add" : "conflict"); if (f.untracked) f.add = rows.length; }
      } else {
        const r = await exec("git", [...READ, "diff", ...DIFF, ...(sel.group === "staged" ? ["--cached"] : []), "--", sel.path], { cwd: repo.root, on: repo.on });
        if (r.code !== 0) throw new Error(r.stderr.trim());
        rows = parseDiff(r.stdout, true);
        if (!rows.length) note = f.binary ? "Binary file changed" : f.s === "D" ? "File deleted" : "No text changes (mode or whitespace only)";
      }
    } catch (e) { note = `Cannot preview this diff: ${e?.message ?? e}`; }
    if (this.stale(k) || this.sel !== sel) return;
    this.diff = rows ?? []; this.diffNote = note; this.diffGen++;
  }

  async loadLog(k, force = false) {
    const repo = this.repo;
    if (!repo) return;
    const git = (args) => exec("git", [...READ, ...args], { cwd: repo.root, on: repo.on });
    const all = Boolean(this.prefs.allRefs);
    // Any ref moving (a commit in another worktree, a fetch) redraws the graph.
    const refs = await git(["for-each-ref", "--format=%(objectname)", "refs/heads", "refs/remotes", "refs/tags"]);
    const sig = `${all}:${repo.oid}:${refs.stdout}`;
    if (!force && this.log && this.logSig === sig) return;
    const [log, ahead] = await Promise.all([
      git(["log", "-n", "300", "--topo-order", ...(all ? ["--all"] : []), "--format=%H%x1f%h%x1f%P%x1f%s%x1f%an%x1f%ar%x1f%D%x1e"]),
      repo.upstream && !foreignUpstream(repo) ? git(["rev-list", "@{u}..HEAD"]) : Promise.resolve({ code: 1, stdout: "" }),
    ]);
    if (this.stale(k)) return;
    const unpushed = new Set(ahead.code === 0 ? ahead.stdout.split("\n").filter(Boolean) : []);
    this.log = log.code !== 0 ? [] : log.stdout.split("\x1e").map(s => s.replace(/^\n/, "")).filter(Boolean).map(s => {
      const [hash, h, parents, subject, author, when, refs] = s.split("\x1f");
      return { hash, h, parents: parents ? parents.split(" ") : [], subject, author, when, head: (refs ?? "").includes("HEAD -> ") || (refs ?? "") === "HEAD",
        refs: refs ? refs.split(", ").filter(r => r && r !== "HEAD") : [], unpushed: unpushed.has(hash) };
    });
    this.lanes = layoutGraph(this.log);
    this.logSig = sig;
  }

  toggleAllRefs(cx) {
    this.setPrefs({ allRefs: !this.prefs.allRefs }, cx);
    const k = this.ctxKey;
    cx.spawn(async (cx) => { await this.loadLog(k, true); cx.notify(); });
  }

  // One row of the graph: lanes passing through, lines into and out of the commit, its dot.
  graphCell(cm, t) {
    const g = cm.g, colors = [t.ansi4, t.ansi2, t.ansi5, t.ansi3, t.ansi6, t.ansi1, t.accent];
    const color = (i) => colors[i % colors.length];
    if (!cm.paths) {
      const x = (i) => 7 + i * LANE_W, mid = ROW_H / 2, H = ROW_H, show = (i) => i < MAX_LANES, segs = [];
      const line = () => PathBuilder.stroke(1.6);
      g.before.forEach((h, i) => {
        if (h && i !== g.idx && !g.conv.includes(i) && show(i)) segs.push([i, line().move_to(x(i), 0).line_to(x(i), H).build()]);
      });
      if (show(g.idx)) {
        if (g.top) segs.push([g.idx, line().move_to(x(g.idx), 0).line_to(x(g.idx), mid).build()]);
        if (g.after[g.idx]) segs.push([g.idx, line().move_to(x(g.idx), mid).line_to(x(g.idx), H).build()]);
      }
      for (const j of g.conv) if (show(j)) segs.push([j, line().move_to(x(j), 0).cubic_bezier_to(x(g.idx), mid, x(j), mid * 0.8, x(g.idx), mid * 0.3).build()]);
      for (const k of g.merges) if (show(k)) segs.push([k, line().move_to(x(g.idx), mid).cubic_bezier_to(x(k), H, x(g.idx), mid + (H - mid) * 0.7, x(k), mid + (H - mid) * 0.2).build()]);
      const circle = (b, r) => b.add_polygon(Array.from({ length: 16 }, (_, n) => [x(g.idx) + r * Math.cos(n * Math.PI / 8), mid + r * Math.sin(n * Math.PI / 8)]), true).build();
      if (show(g.idx)) {
        const merge = cm.parents.length > 1, r = cm.head ? 4.5 : 3.6;
        segs.push(["bg", circle(PathBuilder.fill(), r + 1.5)]);
        segs.push([g.idx, circle(merge || cm.head ? PathBuilder.stroke(1.8) : PathBuilder.fill(), r)]);
      }
      cm.paths = segs;
    }
    return div().relative().flex_none().w(10 + Math.min(this.lanes ?? 1, MAX_LANES) * LANE_W).h(ROW_H)
      .children(cm.paths.map(([lane, path]) => globalThis.window.paint_path(path, lane === "bg" ? t.surface : color(lane)).absolute().top(0).left(0).size_full()));
  }

  async loadCommit(hash, k) {
    const repo = this.repo;
    if (!repo) return;
    const git = (args) => exec("git", [...READ, ...args], { cwd: repo.root, on: repo.on });
    const [info, patch] = await Promise.all([
      git(["show", "-s", "--format=%H%x1f%an%x1f%ae%x1f%ad%x1f%B", "--date=format:%Y-%m-%d %H:%M", hash]),
      git(["show", "--format=", ...DIFF, "--diff-merges=first-parent", "-p", hash]),
    ]);
    if (this.stale(k) || this.commitSel !== hash) return;
    if (info.code === 0) {
      const [full, author, email, date, body] = info.stdout.split("\x1f");
      this.commitInfo = { full, author, email, date, body: (body ?? "").trim() };
    }
    this.commitDiff = patch.code === 0 ? parseDiff(patch.stdout, false) : [];
    this.commitNote = patch.code !== 0 ? patch.stderr.trim() : this.commitDiff.length ? null : "No changes in this commit";
    const sections = fileSections(this.commitDiff);
    this.commitFold = { sections, open: defaultOpen(sections) };
    this.diffGen++;
  }

  // The base every branch is measured against: prefs.base, a quick pick (the default branch, local or on the
  // remote, or HEAD) or any ref; a picked ref that is gone falls back to the default (`missing`).
  async resolveBase(git) {
    const sym = await git(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
    let remote = sym.code === 0 ? sym.stdout.trim() : null;
    const exists = async (ref) => (await git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).code === 0;
    if (!remote) for (const c of ["origin/main", "origin/master"]) if (await exists(c)) { remote = c; break; }
    let local = remote ? remote.replace(/^[^/]+\//, "") : null;
    if (!local || !(await exists(`refs/heads/${local}`))) {
      local = null;
      for (const c of ["main", "master", "trunk", "develop"]) if (await exists(`refs/heads/${c}`)) { local = c; break; }
    }
    const pick = basePref(this.prefs.base), found = Object.values(QUICK).includes(pick) || await exists(pick);
    const { ref, label, missing } = resolvePick(pick, { local, remote, current: this.repo?.branch ?? null, exists: () => found });
    return { ref, label, local, remote, missing };
  }

  // Where a branch stands against the base: commits ahead/behind, and whether its work is already in.
  // merged: its tip is in the base. rebased: every commit has a same-patch twin in the base (git cherry).
  // squashed: the branch's whole change matches one base commit (patch-id of a throwaway squash commit).
  // content: a trial merge (git merge-tree, nothing touched) leaves the base tree unchanged.
  async branchStatus(git, base, baseTree, name) {
    const st = { ahead: 0, behind: 0, unique: 0, state: "unmerged", conflicts: false };
    const counts = await git(["rev-list", "--left-right", "--count", `${base}...${name}`]);
    if (counts.code !== 0) { st.state = "unknown"; return st; }
    const [behind, ahead] = counts.stdout.trim().split(/\s+/).map(Number);
    Object.assign(st, { ahead, behind });
    if (!ahead) { st.state = "merged"; return st; }
    const cherry = await git(["cherry", base, name]);
    const lines = cherry.code === 0 ? cherry.stdout.split("\n").filter(Boolean) : [];
    st.unique = lines.filter(l => l.startsWith("+")).length;
    if (cherry.code === 0 && st.unique === 0) { st.state = "rebased"; return st; }
    const mb = await git(["merge-base", base, name]);
    if (mb.code === 0) {
      const squash = await git(["commit-tree", `${name}^{tree}`, "-p", mb.stdout.trim(), "-m", "git-panel squash probe"]);
      if (squash.code === 0) {
        const probe = await git(["cherry", base, squash.stdout.trim()]);
        if (probe.code === 0 && probe.stdout.startsWith("-")) { st.state = "squashed"; return st; }
      }
    }
    const mt = await git(["merge-tree", "--write-tree", "--no-messages", "--name-only", base, name]);
    if (mt.code === 0 && mt.stdout.split("\n")[0].trim() === baseTree) { st.state = "content"; return st; }
    st.conflicts = mt.code === 1;
    return st;
  }

  async loadBranches(k) {
    const repo = this.repo;
    if (!repo) return;
    const git = (args) => exec("git", [...READ, ...args], { cwd: repo.root, on: repo.on });
    const fmt = ["%(HEAD)", "%(refname:short)", "%(upstream:short)", "%(upstream:track,nobracket)", "%(committerdate:relative)", "%(contents:subject)", "%(worktreepath)", "%(objectname)"].join("%1f");
    const [r, base, remotes] = await Promise.all([
      git(["for-each-ref", "refs/heads", "--sort=-committerdate", "--count=150", `--format=${fmt}`]),
      this.resolveBase(git),
      git(["for-each-ref", "--format=%(refname)", "--count=300", "refs/remotes"]),
    ]);
    const dirty = {};
    await Promise.all(repo.worktrees.filter(w => !w.bare && !w.prunable).slice(0, 30).map(async w => {
      const s = await exec("git", [...READ, "status", "--porcelain", "--untracked-files=normal"], { cwd: w.path, on: repo.on }).catch(() => null);
      dirty[w.path] = s?.code === 0 ? s.stdout.split("\n").filter(Boolean).length : null;
    }));
    if (this.stale(k)) return;
    const branches = r.code !== 0 ? [] : r.stdout.split("\n").filter(Boolean).map(line => {
      const [head, name, upstream, track, when, subject, wtPath, tip] = line.split("\x1f");
      const ahead = /ahead (\d+)/.exec(track ?? "")?.[1], behind = /behind (\d+)/.exec(track ?? "")?.[1];
      return { current: head === "*", name, upstream, gone: track === "gone", upAhead: +(ahead ?? 0), upBehind: +(behind ?? 0), when, subject, wtPath, tip };
    });
    // Show the list at once; statuses fill in as they are computed.
    const keep = this.branches && this.base?.ref === base.ref ? new Map(this.branches.map(b => [b.name, b.vs])) : new Map();
    for (const b of branches) b.vs = keep.get(b.name) ?? null;
    this.worktreeDirty = dirty; this.base = base; this.branches = branches;
    this.remoteRefs = remotes.code === 0 ? remoteNames(remotes.stdout.split("\n")) : [];
    const baseTree = (await git(["rev-parse", `${base.ref}^{tree}`])).stdout.trim();
    const baseOid = (await git(["rev-parse", base.ref])).stdout.trim();
    const todo = branches.filter(b => !sameRef(b.name, base.ref, repo.branch)).slice(0, 80);
    let next = 0;
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (next < todo.length && !this.stale(k)) {
        const b = todo[next++];
        const ck = `${baseOid}:${b.tip}`;
        b.vs = this.vsCache.get(ck) ?? await this.branchStatus(git, baseOid || base.ref, baseTree, b.name).catch(() => ({ state: "unknown" }));
        if (b.vs.state !== "unknown") this.vsCache.set(ck, b.vs);
      }
    }));
  }

  async loadCompare(k) {
    const repo = this.repo, c = this.cmp, base = c?.base ?? "HEAD";
    if (!repo || !c) return;
    const git = (args) => exec("git", [...READ, ...args], { cwd: repo.root, on: repo.on });
    const range = `${base}...${c.name}`;
    const [log, mt, behind, ahead] = await Promise.all([
      git(["log", "-n", "500", "--cherry-mark", "--right-only", "--no-merges", "--format=%m%x1f%H%x1f%h%x1f%s%x1f%an%x1f%ar", range]),
      git(["merge-tree", "--write-tree", "--no-messages", "--name-only", base, c.name]),
      git(["rev-list", "--count", `${c.name}..${base}`]),
      git(["rev-list", "--count", `${base}..${c.name}`]),
    ]);
    const [tree, ...conflicted] = mt.stdout.split("\n").map(s => s.trim()).filter(Boolean);
    const merge = mt.code === 0 || mt.code === 1 ? { tree, conflicts: mt.code === 1 ? conflicted : [] } : null;
    let mode = c.mode;
    let note = null;
    if (mode === "merge" && (!merge || merge.conflicts.length)) { note = merge ? `A merge would conflict in ${merge.conflicts.length} file(s); showing the branch's own changes instead` : "Trial merge unavailable; showing the branch's own changes"; mode = "fork"; }
    const args = mode === "merge" ? ["diff", ...DIFF, base, merge.tree] : mode === "full" ? ["diff", ...DIFF, base, c.name] : ["diff", ...DIFF, range];
    const d = await git(args);
    if (this.stale(k) || this.cmp !== c) return;
    c.commits = log.code !== 0 ? [] : log.stdout.split("\n").filter(Boolean).map(line => {
      const [m, hash, h, subject, author, when] = line.split("\x1f");
      return { same: m === "=", hash, h, subject, author, when };
    });
    c.behind = Number(behind.stdout.trim()) || 0; c.ahead = Number(ahead.stdout.trim()) || 0;
    c.merge = merge; c.note = note;
    c.diff = d.code === 0 ? parseDiff(d.stdout, false) : [];
    const sections = fileSections(c.diff);
    c.fold = { sections, open: defaultOpen(sections) }; // file sections of the comparison (not saved)
    c.empty = d.code === 0 && !c.diff.length;
    if (d.code !== 0) c.note = d.stderr.trim();
    this.diffGen++;
  }

  // A commit in the comparison: its files open below it; a file's own diff replaces the comparison's.
  toggleCommitFiles(x, cx) {
    const c = this.cmp;
    if (!c) return;
    c.open ??= new Set(); c.files ??= {};
    if (c.open.has(x.hash)) { c.open.delete(x.hash); cx.notify(); return; }
    c.open.add(x.hash);
    if (!c.files[x.hash]) {
      const repo = this.repo, k = this.ctxKey;
      const git = (args) => exec("git", [...READ, ...args], { cwd: repo.root, on: repo.on });
      cx.spawn(async (cx) => {
        const [num, names] = await Promise.all([
          git(["diff-tree", "-r", "--root", "--no-commit-id", "--no-renames", "-z", "--numstat", x.hash]),
          git(["diff-tree", "-r", "--root", "--no-commit-id", "--no-renames", "-z", "--name-status", x.hash]),
        ]);
        if (this.stale(k) || this.cmp !== c) return;
        const stat = {};
        for (const entry of num.stdout.split("\0")) {
          const [a, d, ...rest] = entry.split("\t");
          if (rest.length) stat[rest.join("\t")] = { add: Number(a) || 0, del: Number(d) || 0 };
        }
        const parts = names.stdout.split("\0"), files = [];
        for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i]) files.push({ s: LETTER[parts[i][0]] ?? parts[i][0], path: parts[i + 1], ...(stat[parts[i + 1]] ?? {}) });
        c.files[x.hash] = files;
        cx.notify();
      });
    }
    cx.notify();
  }

  pickCommitFile(x, path, cx) {
    const c = this.cmp;
    if (!c) return;
    const same = c.fileSel?.hash === x.hash && c.fileSel?.path === path;
    if (same) { c.fileSel = null; this.diffGen++; cx.notify(); return; }
    c.fileSel = { hash: x.hash, h: x.h, path }; c.fileDiff = []; c.fileNote = "Loading…"; this.diffGen++;
    const repo = this.repo, k = this.ctxKey, sel = c.fileSel;
    cx.spawn(async (cx) => {
      const r = await exec("git", [...READ, "show", "--format=", ...DIFF, x.hash, "--", path], { cwd: repo.root, on: repo.on });
      if (this.stale(k) || this.cmp !== c || c.fileSel !== sel) return;
      c.fileDiff = r.code === 0 ? parseDiff(r.stdout, true) : [];
      c.fileNote = r.code !== 0 ? r.stderr.trim() : c.fileDiff.length ? null : "No text changes (binary or mode only)";
      this.diffGen++;
      cx.notify();
    });
    cx.notify();
  }

  // A comparison keeps its own two sides ({name, label} against {base, baseLabel}), so ⇄ can swap them.
  compare(name, cx) {
    const base = this.base?.ref ?? "HEAD", baseLabel = this.base?.label ?? base;
    this.cmp = { name, label: name, base, baseLabel, swapped: false, mode: this.cmp?.mode ?? "merge", commits: null, diff: [] };
    this.diffGen++;
    const k = this.ctxKey;
    cx.spawn(async (cx) => { await this.loadCompare(k); cx.notify(); });
    cx.notify();
  }

  // ⇄: the base becomes the compared side and the other way round, for this comparison only.
  swapCompare(cx) {
    const c = this.cmp;
    if (!c || sameRef(c.name, c.base, this.repo?.branch)) return;
    this.cmp = { name: c.base, label: c.baseLabel, base: c.name, baseLabel: c.label, swapped: !c.swapped, mode: c.mode, commits: null, diff: [] };
    this.diffGen++;
    const k = this.ctxKey;
    cx.spawn(async (cx) => { await this.loadCompare(k); cx.notify(); });
    cx.notify();
  }

  setCompareMode(mode, cx) {
    if (!this.cmp) return;
    this.cmp = { ...this.cmp, mode, diff: [] };
    const k = this.ctxKey;
    cx.spawn(async (cx) => { await this.loadCompare(k); cx.notify(); });
    cx.notify();
  }

  setBase(base, cx) {
    this.basePicker = false;
    this.setPrefs({ base }, cx);
    this.branches = null; this.cmp = null;
    const k = this.ctxKey;
    cx.spawn(async (cx) => { await this.loadBranches(k); cx.notify(); });
  }

  // Two clicks for anything that drops work: the first arms the button.
  armed(id, cx) {
    if (this.confirm === id) return true;
    this.confirm = id; cx.notify();
    return false;
  }

  branchOps(b, cx, op) {
    const id = `${op}:${b.name}`, wt = b.wtPath ? this.repo?.worktrees.find(w => norm(w.path) === norm(b.wtPath)) : null;
    const merged = ["merged", "rebased", "squashed", "content"].includes(b.vs?.state);
    switch (op) {
      case "switch": return this.switchBranch(b.name, cx);
      case "delete": return this.openDelete(b, null, cx);
      case "remove-wt": if (wt && this.armed(id, cx)) this.act([["worktree", "remove", wt.path]], cx); return;
      case "cleanup": if (wt && merged) this.openDelete(b, wt, cx); return;
    }
  }

  // `git switch <name>`, then the owner's rule (2026-11-27): a branch tracks its own remote counterpart. A missing
  // or foreign upstream (`git switch -c x origin/develop` makes x track develop) is re-pointed to
  // `<remote>/<name>` when the remote has that branch (actions.js `retrack`); otherwise the config is left alone and
  // Push offers Publish. The info line says what happened.
  switchBranch(name, cx) {
    const repo = this.repo, k = this.ctxKey;
    if (!repo || this.busy) return;
    this.busy = true; this.note = null; this.info = null; this.confirm = null;
    const read = (args) => exec("git", [...READ, ...args], { cwd: repo.root, on: repo.on });
    cx.spawn(async (cx) => {
      let switched = false;
      try {
        await this.runGit(repo, ["switch", name]);
        switched = true;
        const remotes = repo.remotes ?? [];
        const up = await read(["for-each-ref", "--format=%(upstream:short)", `refs/heads/${name}`]);
        const upstream = up.code === 0 ? up.stdout.trim() || null : null;
        const has = await Promise.all(remotes.map(async (remote) =>
          (await read(["show-ref", "--verify", "--quiet", `refs/remotes/${remote}/${name}`])).code === 0 ? remote : null));
        const plan = retrack(name, { upstream, remotes, published: has.filter(Boolean) });
        if (plan.args) await this.runGit(repo, plan.args);
        if (!this.stale(k)) this.info = plan.text;
      } catch (e) {
        const msg = String(e?.message ?? e);
        if (!this.stale(k)) this.note = switched ? `Switched to ${name}, but setting its upstream failed: ${msg}` : msg;
      } finally { this.busy = false; this.log = null; this.branches = null; this.refresh(cx, true); cx.notify(); }
    });
    cx.notify();
  }

  // A branch delete (or a worktree + branch clean-up) opens a confirmation block under the row that shows what
  // would be lost: the state against the base, the commits not in it, whether the remote has a copy. Nothing
  // is deleted until its Delete button is pressed; Cancel or Escape closes it.
  openDelete(b, wt, cx) {
    const repo = this.repo, k = this.ctxKey, base = this.base?.ref ?? "HEAD";
    if (!repo) return;
    const pending = { name: b.name, worktree: wt?.path ?? null, base: this.base?.label ?? base, commits: null, total: 0 };
    this.pendingDelete = pending; this.confirm = null;
    this.deleteFocus?.focus();
    const git = (args) => exec("git", [...READ, ...args], { cwd: repo.root, on: repo.on });
    cx.spawn(async (cx) => {
      const range = `${base}..${b.name}`;
      const [log, count] = await Promise.all([git(["log", `-n${DELETE_SHOWN}`, "--format=%h %s", range]), git(["rev-list", "--count", range])]);
      if (this.stale(k) || this.pendingDelete !== pending) return;
      pending.commits = log.code === 0 ? log.stdout.split("\n").filter(Boolean) : [];
      pending.total = count.code === 0 ? Number(count.stdout.trim()) || 0 : pending.commits.length;
      cx.notify();
    });
    cx.notify();
  }

  // The block's Delete: `git branch -d` when merged, `-D` otherwise (after `git worktree remove` for a clean-up).
  confirmDelete(plan, cx) {
    this.pendingDelete = null;
    this.act(plan.args, cx, () => { this.brSel = null; this.branches = null; });
  }

  cancelDelete(cx) { this.pendingDelete = null; cx.notify(); }

  // ---- actions ---------------------------------------------------------------

  // One git command in the repository; a non-zero exit throws git's message (the error keeps `code` and `stderr`).
  // opts.bypass: run as `env ALLOW_PRIVATE_TERMS=1 git …` (the owner's private-terms hooks let it through; exec has no env option).
  async runGit(repo, args, { bypass = false, timeout } = {}) {
    const r = bypass
      ? await exec("env", ["ALLOW_PRIVATE_TERMS=1", "git", ...args], { cwd: repo.root, on: repo.on, timeout })
      : await exec("git", args, { cwd: repo.root, on: repo.on, timeout });
    if (r.code !== 0) throw Object.assign(new Error((r.stderr || r.stdout).trim()), { code: r.code, stderr: r.stderr });
    return r;
  }

  // after(repo): runs (awaited) once every command succeeded and the space is still the same.
  // opts.action: the header action this is ("fetch", "pull", "push"): its icon spins meanwhile.
  // opts.explain(error): a failure as {text, commands, raw} (pullRefusal): the note, plus commands to copy and git's output.
  act(argsList, cx, after, { bypass = false, timeout, action = null, explain = null } = {}) {
    const repo = this.repo, k = this.ctxKey;
    if (!repo || this.busy) return;
    this.busy = true; this.running = action; this.note = null; this.info = null; this.confirm = null;
    cx.spawn(async (cx) => {
      try {
        for (const args of argsList) await this.runGit(repo, args, { bypass, timeout });
        if (!this.stale(k)) await after?.(repo);
      } catch (e) {
        if (this.stale(k)) return;
        const help = explain?.(e);
        this.note = help?.text ?? String(e?.message ?? e);
        this.noteHelp = help ? { for: help.text, commands: help.commands, raw: help.raw } : null; this.noteRaw = false;
      } finally { this.busy = false; this.running = null; this.refresh(cx, true); cx.notify(); }
    });
    cx.notify();
  }

  stage(f, cx) { this.act([["add", "--", f.path]], cx); }
  unstage(f, cx) { this.act([this.repo?.oid ? ["restore", "--staged", "--", f.path] : ["rm", "--cached", "-q", "--", f.path]], cx); }
  discard(f, cx) {
    const id = `discard:${f.path}`;
    if (this.confirm !== id) { this.confirm = id; cx.notify(); return; }
    this.act([f.untracked ? ["clean", "-f", "-q", "--", f.path] : ["restore", "--worktree", "--", f.path]], cx);
  }
  stageAll(cx) { this.act([["add", "-A"]], cx); }
  unstageAll(cx) { this.act([this.repo?.oid ? ["reset", "-q"] : ["rm", "-r", "--cached", "-q", "."]], cx); }
  fetch(cx) {
    this.act([FETCH], cx, () => { this.log = null; this.info = `Fetched at ${hhmm()}`; }, { timeout: GIT_TIMEOUT, action: "fetch" });
  }

  // Fast-forward only. A refusal becomes a plain note with the commands to run by hand (pullRefusal: diverged,
  // local changes; else git's message); the panel never merges or rebases itself.
  pull(cx) {
    const r = this.repo;
    if (!r?.upstream || foreignUpstream(r)) return; // never pull from another branch
    const counts = { upstream: r.upstream, ahead: r.ahead, behind: r.behind };
    this.act([PULL], cx, () => { this.log = null; this.info = `Pulled at ${hhmm()}`; },
      { timeout: GIT_TIMEOUT, action: "pull", explain: (e) => pullRefusal(e?.code, e?.stderr || e?.message, counts) });
  }

  commit(cx) {
    const message = this.message.trim();
    if (!message || !this.repo || this.busy || this.loading) return;
    if (!this.staged.length && !this.unstaged.length && !this.conflicts.length) return;
    const steps = this.staged.length ? [] : [["add", "-A"]];
    this.act([...steps, ["commit", "-m", message]], cx, async (repo) => {
      this.message = ""; this.input.set_value(""); this.log = null; this.allowTerms = false; this.lastCommit = null;
      // Remember the new commit for the undo line; without it (the read failed) the line just does not show.
      const head = await exec("git", [...READ, "log", "-1", "--format=%H%x1f%h%x1f%P%x1f%s", "HEAD"], { cwd: repo.root, on: repo.on });
      const [oid, short, parents, subject] = head.code === 0 ? head.stdout.trim().split("\x1f") : [];
      if (oid) this.lastCommit = { root: repo.root, oid, short, subject, message, rootCommit: !parents };
    }, { bypass: this.allowTerms });
  }

  // The harnesses installed on the repo's machine (commit-ai.js installedHarnesses), detected once per machine while
  // the panel lives; null while detecting or when the detection failed (a click then runs the remembered one).
  installed() {
    const on = this.repo?.on ?? null, found = this.harnesses.get(on ?? "");
    return Array.isArray(found) ? found : null;
  }

  detectHarnesses(cx) {
    const on = this.repo?.on ?? null, at = on ?? "";
    if (!this.repo || this.harnesses.has(at) || checking()) return;
    this.harnesses.set(at, null);
    cx.spawn(async (cx) => {
      try {
        const r = await exec("bash", DETECT_ARGV, { on, timeout: 15000 });
        this.harnesses.set(at, installedHarnesses(r.stdout));
      } catch { this.harnesses.delete(at); return; } // unreachable machine: the next render tries again
      cx.notify();
    });
  }

  // The harness a click runs: the remembered one (prefs.commitAi), else the first installed.
  harness() { return chooseHarness(this.prefs.commitAi, this.installed()); }

  // The sparkle button's release: a hold (≥ HOLD_MS since the press) opens the harness menu when there is one,
  // anything else runs the current harness. A right-click opens the menu (nothing without one).
  releaseAi(cx) {
    const press = this.aiPress; this.aiPress = null;
    if (!press) return;
    if (isHold(press.at, Date.now()) && this.openAiMenu()) return;
    this.writeMessage(cx);
  }

  openAiMenu() {
    const menu = harnessMenu(this.installed(), this.prefs.commitAi);
    if (!menu || !aiState(this, this.aiFlags()).enabled) return false;
    this.aiMenuToken = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    openHarnessMenu(menu, this.aiMenuToken);
    return true;
  }

  // The harness menu's pick (shared "git-panel.commit-ai", only the one this copy's menu wrote): remember it, run it.
  takeHarnessPick(cx) {
    const pick = shared("git-panel.commit-ai");
    if (!this.aiMenuToken || pick?.token !== this.aiMenuToken) return;
    this.aiMenuToken = null;
    this.setPrefs({ commitAi: harnessPref(pick.harness) }, cx);
    this.writeMessage(cx);
  }

  // The sparkle button: the current harness (Qwen, Claude or Codex) writes the message of what Commit would commit
  // (commit-ai.js), on the repo's machine. The answer goes into the field only if it is still empty and the repo is
  // the same; nothing is staged or committed.
  writeMessage(cx) {
    const repo = this.repo, k = this.ctxKey;
    if (!repo || !aiState(this, this.aiFlags()).enabled) return;
    const run = { harness: this.harness() }, staged = this.staged.length > 0, head = Boolean(repo.oid), id = run.harness;
    this.generating = run; this.note = null; this.info = null;
    cx.spawn(async (cx) => {
      let out;
      try {
        const own = await readTextFile(home() + PROMPT_FILE).catch(() => null);
        const r = await exec("bash", aiArgv(promptText(own), { staged, head }, id), { cwd: repo.root, on: repo.on, timeout: AI_TIMEOUT });
        out = aiResult(r, repo.on ?? null, id);
      } catch (e) { out = { note: aiError(e, repo.on ?? null, id) }; }
      if (this.generating !== run) return; // the repo changed meanwhile: reset() dropped this run
      this.generating = null;
      if (!this.stale(k)) {
        if (out.note) this.note = out.note;
        else if (!this.message.trim()) { this.message = out.message; this.input.set_value(out.message); }
      }
      cx.notify();
    });
    cx.notify();
  }

  aiFlags() {
    const installed = this.installed();
    return { message: this.message, busy: this.busy, loading: this.loading, generating: this.generating?.harness ?? false,
      harness: this.harness(), others: (installed?.length ?? 0) > 1 };
  }

  // The undo line's click: `git reset --soft HEAD~1` after checking that HEAD is still the panel's last commit
  // (anything else moved it meanwhile → nothing is undone). The commit's changes come back staged; its message
  // returns to the field unless something new was typed there.
  undoCommit(cx) {
    const last = this.lastCommit;
    if (!undoState(this.repo, last, { busy: this.busy }).enabled) return;
    this.act([], cx, async (repo) => {
      const head = await exec("git", [...READ, "rev-parse", "HEAD"], { cwd: repo.root, on: repo.on });
      if (head.code !== 0 || head.stdout.trim() !== last.oid) { this.lastCommit = null; throw new Error(`HEAD is no longer ${last.short}: nothing undone`); }
      await this.runGit(repo, UNDO_COMMIT);
      this.lastCommit = null; this.log = null;
      if (!this.message.trim()) { this.message = last.message; this.input.set_value(last.message); }
      this.info = `Undid commit ${last.short}: its changes are staged again`;
    });
  }

  // Push the current branch; without an upstream of its own (none, or another branch's: foreignUpstream) publish it
  // (`push -u <remote> HEAD`, pickRemote), which also re-points the upstream. With the bypass on, two clicks.
  push(cx) {
    const r = this.repo;
    if (!r?.branch || this.busy) return;
    if (this.allowTerms && !this.armed("push", cx)) return;
    const bypass = this.allowTerms;
    const after = () => { this.log = null; this.allowTerms = false; this.info = `Pushed at ${hhmm()}`; };
    if (r.upstream && !foreignUpstream(r)) return this.act([["push"]], cx, after, { bypass, timeout: GIT_TIMEOUT, action: "push" });
    const { remote, problem } = pickRemote(r.remotes);
    if (!remote) { this.note = problem; cx.notify(); return; }
    this.act([publishArgs(remote)], cx, after, { bypass, timeout: GIT_TIMEOUT, action: "push" });
  }

  // ---- new branch ----------------------------------------------------------------

  // The header's New branch: opens the inline name field (focused on the next render, as the tab bar's rename).
  startBranch(cx) {
    if (this.busy || !this.repo) return;
    this.naming = true; this.note = null; this.info = null; this.confirm = null;
    this.branchInput.set_value("");
    this.focusBranch = true;
    cx.notify();
  }

  // Escape, Enter: `naming` is cleared first, so the blur this causes cancels nothing more.
  closeBranch() {
    this.naming = false;
    this.branchInput.blur();
  }

  // Enter in the name field: a bad name keeps the field open with the reason as the note; a good one closes
  // it and creates the branch.
  submitBranch(cx) {
    if (!this.naming) return;
    const name = this.branchInput.value().trim();
    const problem = branchNameProblem(name, (this.branches ?? []).map(b => b.name));
    if (problem) { this.note = problem; cx.notify(); return; }
    this.closeBranch();
    this.createBranch(name, cx);
  }

  // `git switch --no-track -c <name>` from HEAD (uncommitted changes come along; no start point ever becomes the
  // upstream), then Publish's push
  // (`git push -u <remote> HEAD`, the same remote rule; the private-terms hooks run, the one-shot bypass is
  // not used). No remote: created only, with a note. A failed push leaves the branch created and says so.
  createBranch(name, cx) {
    const repo = this.repo, k = this.ctxKey;
    if (!repo || this.busy) return;
    this.busy = true; this.running = "branch"; this.note = null; this.info = null; this.confirm = null;
    cx.spawn(async (cx) => {
      let created = false;
      try {
        const valid = await exec("git", ["check-ref-format", "--branch", name], { cwd: repo.root, on: repo.on });
        if (valid.code !== 0) throw new Error(`Not a valid branch name: ${name}`);
        const exists = await exec("git", [...READ, "show-ref", "--verify", "--quiet", `refs/heads/${name}`], { cwd: repo.root, on: repo.on });
        if (exists.code === 0) throw new Error(`A branch named ${name} already exists`);
        await this.runGit(repo, ["switch", "--no-track", "-c", name]);
        created = true; this.log = null; this.branches = null;
        const { remote, problem } = pickRemote(repo.remotes);
        if (!remote) { if (!this.stale(k)) this.note = `Created branch ${name}; not published: ${problem}`; return; }
        await this.runGit(repo, publishArgs(remote), { timeout: GIT_TIMEOUT });
        if (!this.stale(k)) this.info = `Created branch ${name} and published it to ${remote} at ${hhmm()}`;
      } catch (e) {
        const msg = String(e?.message ?? e);
        if (!this.stale(k)) this.note = created ? `Created branch ${name}, but publishing it failed: ${msg}` : msg;
      } finally { this.busy = false; this.running = null; this.refresh(cx, true); cx.notify(); }
    });
    cx.notify();
  }

  // × in the diff's title and the idle timeout: the diff area goes away, and the first file is not picked again on refresh.
  closeDiff(cx) {
    this.sel = null; this.closed = true; this.confirm = null; this.note = null; this.maxDiff = false;
    this.diff = []; this.diffNote = null; this.diffGen++;
    cx.notify();
  }

  pick(group, path, cx) {
    this.activeAt = Date.now();
    const same = this.sel?.group === group && this.sel?.path === path;
    this.sel = same ? null : { group, path }; this.closed = same; if (same) this.maxDiff = false; this.confirm = null; this.note = null;
    this.diff = []; this.diffNote = null; this.diffGen++;
    const k = this.ctxKey;
    if (this.sel) cx.spawn(async (cx) => { await this.loadSelected(k); cx.notify(); });
    cx.notify();
  }

  pickCommit(hash, cx) {
    this.commitSel = this.commitSel === hash ? null : hash;
    this.commitInfo = null; this.commitDiff = []; this.commitNote = null; this.commitFold = null; this.diffGen++;
    const k = this.ctxKey;
    if (this.commitSel) cx.spawn(async (cx) => { await this.loadCommit(hash, k); cx.notify(); });
    cx.notify();
  }

  setTab(tab, cx) {
    this.setPrefs({ tab }, cx);
    const k = this.ctxKey;
    cx.spawn(async (cx) => {
      if (tab === "history") await this.loadLog(k);
      if (tab === "branches") await this.loadBranches(k);
      cx.notify();
    });
  }

  // ---- rendering ---------------------------------------------------------------

  // The copy menu of a repo-relative file path (null without a repository).
  fileMenu(rel) {
    const root = this.repo?.root;
    return root ? pathMenu(joinPath(root, rel), root, { name: true }) : null;
  }

  split() { return this.prefs.mode === "split" || (this.prefs.mode === "auto" && this.w >= 1000); }

  // The click stops here: a button sits in a clickable row (a section head folds its group, a file row selects
  // the file), and "Stage all" must not also fold Changes, nor a row's "+" select the file.
  button(id, label, t, onClick, { active = false, tip, color } = {}) {
    return div().id(id).h(22).min_w(22).px(6).flex().items_center().justify_center().rounded(5).cursor_pointer().text_size(12)
      .text_color(color ?? (active ? t.foreground : t.muted)).when(active, e => e.bg(t.raised)).hover(s => s.bg(t.hover))
      .when(Boolean(tip), e => e.tooltip(tip)).on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }).child(label);
  }

  tabButton(id, label, count, t) {
    const on = this.prefs.tab === id;
    return h_flex().id(`tab-${id}`).h_full().px(8).gap(5).items_center().cursor_pointer().border_b(2).border_color(on ? t.accent : "#00000000")
      .text_color(on ? t.foreground : t.muted).hover(s => s.text_color(t.foreground)).on_click((_e, cx) => this.setTab(id, cx))
      .child(div().text_size(12).font_semibold().child(label))
      .when(count > 0, e => e.child(div().px(5).rounded(8).bg(t.raised).text_size(10).text_color(t.muted).child(String(count))));
  }

  badge(text, color, t) {
    return div().flex_none().px(5).rounded(4).border_1().border_color(alpha(color, "66")).text_color(color).text_size(10).child(text);
  }

  // A header icon button: a tinted SVG and an optional count; off = dimmed, no click, the tooltip says why;
  // busy = the spinner in its place.
  // `press`: {down, up, right} handlers instead of a click (the sparkle button tells a hold from a click).
  iconButton(id, icon, t, onClick, { tip, enabled = true, busy = false, badge = null, color, press = null } = {}) {
    const tint = enabled ? (color ?? t.muted) : t.dim;
    return h_flex().id(id).h(22).min_w(22).px(4).gap(2).flex_none().items_center().justify_center().rounded(5).text_size(10).tooltip(tip)
      .when(enabled, e => e.cursor_pointer().hover(s => s.bg(t.hover)))
      .when(enabled && !press, e => e.on_click((_e, cx) => onClick(cx)))
      .when(enabled && Boolean(press), e => e.on_mouse_down("left", press.down).on_mouse_up("left", press.up).on_mouse_down("right", press.right))
      .when(!enabled && !busy, e => e.opacity(0.55))
      .child(busy ? svg("mods/workspace-chrome/spinner.svg").size(14).text_color(t.muted).spin(900) : svg(icon).size(14).text_color(tint))
      .when(Boolean(badge), e => e.child(div().text_color(tint).child(badge)));
  }

  // The git actions row: New branch · Fetch · Pull · Push (actions.js says which are on, why not, the counts).
  // Push keeps Publish (no upstream) and the second click while "Allow private terms" is on.
  gitActions(r, t) {
    const s = actionStates(r, { running: this.running, bypass: Boolean(this.allowTerms) });
    const armed = this.confirm === "push";
    return h_flex().flex_none().gap(1).items_center()
      .child(this.iconButton("git-new-branch", "mods/git-panel/branch-new.svg", t, cx => this.startBranch(cx),
        { ...s.branch, busy: this.running === "branch", color: this.naming ? t.accent : undefined }))
      .child(this.iconButton("git-fetch", "mods/git-panel/fetch.svg", t, cx => this.fetch(cx), { ...s.fetch, busy: this.running === "fetch" }))
      .child(this.iconButton("git-pull", "mods/git-panel/pull.svg", t, cx => this.pull(cx), { ...s.pull, busy: this.running === "pull", color: t.ansi3 }))
      .child(this.iconButton("git-push", "mods/git-panel/push.svg", t, cx => this.push(cx), { ...s.push, busy: this.running === "push",
        badge: armed ? "again?" : (!r.upstream || foreignUpstream(r)) && s.push.enabled ? "publish" : s.push.badge,
        tip: armed ? "Push without the private-terms guard? Click again" : s.push.tip,
        color: armed ? t.ansi1 : this.allowTerms ? t.ansi3 : t.accent }));
  }

  // The new branch's name, inline under the branch line (as the tab bar's rename): Enter creates and
  // publishes, Escape or a click elsewhere cancels.
  branchField(r, t) {
    const remote = pickRemote(r.remotes).remote;
    return h_flex().gap(6).items_center().min_w(0)
      .child(svg("mods/git-panel/branch-new.svg").size(13).flex_none().text_color(t.accent))
      .child(div().id("new-branch-name").flex_1().min_w(80).h(22).px(6).flex().items_center().rounded(4).border_1().border_color(t.accent).cursor_text()
        .on_key_down((e, cx) => { if (e.key === "escape") { this.closeBranch(); cx.notify(); } })
        .child(Input.new(this.branchInput).h_full().text_size(12).text_color(t.foreground)))
      .child(div().min_w(0).truncate().text_size(11).text_color(t.dim)
        .child(`from ${r.branch ?? "HEAD"} · Enter: create${remote ? ` + publish to ${remote}` : " (no remote)"} · Esc`));
  }

  infoBlock(t) {
    const r = this.repo;
    if (!r) return div();
    const branch = r.branch ?? `detached @ ${r.oid?.slice(0, 7) ?? "?"}`;
    const wt = r.worktrees ?? [], foreign = foreignUpstream(r);
    return v_flex().flex_none().px(12).py(8).gap(4).border_b(1).border_color(t.border).text_size(12)
      .child(h_flex().gap(6).items_center().min_w(0)
        .child(div().text_color(t.accent).child("⎇"))
        .child(div().id("head-branch").font_semibold().truncate().child(branch)
          .when(Boolean(r.branch), e => e.on_mouse_down("right", copyOn(() => branchMenu(r.branch)))))
        .when(Boolean(r.op), e => e.child(this.badge(r.op, t.ansi1, t).id("head-op").tooltip(opTip(r.op))))
        .when(Boolean(r.upstream) && !foreign, e => e.child(div().id("head-upstream").truncate().text_color(t.dim).tooltip(upstreamTip(r.upstream)).child(`→ ${r.upstream}`)))
        .when(Boolean(foreign), e => e.child(this.badge(`⚠ tracks ${foreign}`, t.ansi3, t).id("head-foreign").tooltip(foreignTip(foreign, r.branch, pickRemote(r.remotes).remote))))
        .when(r.gone, e => e.child(this.badge("gone", t.ansi1, t).id("head-gone").tooltip(GONE_TIP)))
        .when(!r.upstream && Boolean(r.branch), e => e.child(div().id("head-no-upstream").text_color(t.dim).tooltip(NO_UPSTREAM_TIP).child("no upstream")))
        .child(div().flex_1())
        .child(this.gitActions(r, t)))
      .when(this.naming, e => e.child(this.branchField(r, t)))
      .child(h_flex().gap(6).items_center().min_w(0).text_color(t.muted)
        .child(div().id("head-kind").flex_none().tooltip(r.linked ? LINKED_TIP : MAIN_TIP).child(r.linked ? "⑂ worktree" : "▣ repo"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(r.linked ? `${r.root}  ·  main: ${r.mainPath}` : r.root))
        .when(wt.length > 1, e => e.child(div().id("wt-count").cursor_pointer().text_color(t.accent).on_click((_e, cx) => this.setTab("branches", cx)).tooltip(worktreesTip(wt.length)).child(`${wt.length} worktrees`)))
        .when(r.stash > 0, e => e.child(div().id("head-stash").text_color(t.ansi3).tooltip(stashTip(r.stashes)).child(`stash ${r.stash}`))))
      .when(Boolean(r.head), e => e.child(h_flex().id("head-commit").gap(6).min_w(0).text_color(t.dim)
        .on_mouse_down("right", copyOn(() => commitMenu({ hash: r.oid ?? "", short: r.head.h, subject: r.head.subject })))
        .child(div().flex_none().text_color(t.ansi4).child(r.head.h))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(r.head.subject))
        .child(div().flex_none().child(r.head.when))));
  }

  // One changed-file row, VS Code style: name, folder, counts, actions, status letter.
  fileRow(group, f, t, depth = null) {
    const tree = depth !== null, sel = this.sel?.group === group && this.sel?.path === f.path;
    const color = f.s === "A" || f.s === "U" ? t.ansi2 : f.s === "D" || f.s === "!" ? t.ansi1 : t.ansi3;
    const id = `${group}:${f.path}`, confirming = this.confirm === `discard:${f.path}`;
    return h_flex().id(`f-${id}`).h(24).flex_none().pl(tree ? 20 + depth * 14 : 18).pr(8).gap(6).items_center().rounded(5).cursor_pointer()
      .when(sel, e => e.bg(alpha(t.accent, "33"))).hover(s => s.bg(sel ? alpha(t.accent, "44") : t.hover))
      .on_click((_e, cx) => this.pick(group, f.path, cx))
      .on_mouse_down("right", copyOn(() => this.fileMenu(f.path)))
      .when(tree, e => e.child(svg("mods/files/file.svg").size(13).flex_none().text_color(t.dim)))
      .child(div().flex_none().when(!tree, e => e.max_w(260)).when(tree, e => e.flex_1().min_w(0)).truncate().text_color(f.s === "D" ? t.muted : t.foreground).child(base(f.path)))
      .when(!tree, e => e.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(dir(f.path))))
      .when((f.add ?? 0) > 0, e => e.child(div().flex_none().text_size(10).text_color(t.ansi2).child(`+${f.add}`)))
      .when((f.del ?? 0) > 0, e => e.child(div().flex_none().text_size(10).text_color(t.ansi1).child(`−${f.del}`)))
      .when(group === "unstaged", e => e
        .child(this.button(`d-${id}`, confirming ? "discard?" : "↶", t, cx => this.discard(f, cx), { tip: f.untracked ? "Delete untracked file" : "Discard changes", color: confirming ? t.ansi1 : undefined }))
        .child(this.button(`s-${id}`, "+", t, cx => this.stage(f, cx), { tip: "Stage" })))
      .when(group === "conflict", e => e.child(this.button(`s-${id}`, "+", t, cx => this.stage(f, cx), { tip: "Mark resolved (stage)" })))
      .when(group === "staged", e => e.child(this.button(`u-${id}`, "−", t, cx => this.unstage(f, cx), { tip: "Unstage" })))
      .child(div().w(12).flex_none().text_center().text_size(11).font_semibold().text_color(color).child(f.s));
  }

  section(id, title, files, t, actions) {
    if (!files.length) return [];
    const closed = this.collapsed[id];
    // Only the chevron and the name fold (owner, 2026-12-05): the rest of the row is the actions' place and a click
    // beside them — the row is 24 px, a button 22 px — must not hide the list. No propagation to stop any more.
    const head = h_flex().id(`sec-${id}`).h(24).flex_none().px(4).gap(4).items_center().text_size(11).font_semibold().text_color(t.muted)
      .child(h_flex().id(`fold-${id}`).h_full().gap(4).items_center().cursor_pointer().hover(s => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.collapsed[id] = !closed; cx.notify(); })
        .child(div().w(12).child(closed ? "›" : "⌄")).child(div().child(title.toUpperCase())))
      .child(div().px(5).rounded(8).bg(t.raised).text_size(10).child(String(files.length))).child(div().flex_1()).children(actions ?? []);
    if (closed) return [head];
    const rows = this.prefs.tree ? this.treeRows(id, files, t) : files.map(f => this.fileRow(id, f, t));
    const limit = this.shown[id] ?? SECTION_ROWS;
    if (rows.length <= limit) return [head, ...rows];
    const more = h_flex().id(`more-${id}`).h(24).flex_none().px(18).items_center().rounded(5).cursor_pointer().text_size(11).text_color(t.accent)
      .hover(s => s.bg(t.hover))
      .on_click((_e, cx) => { this.shown[id] = limit + SECTION_ROWS; cx.notify(); })
      .child(`Show ${Math.min(SECTION_ROWS, rows.length - limit)} more (${rows.length - limit} hidden)`);
    return [head, ...rows.slice(0, limit), more];
  }

  // Files as folders, VS Code style: single-child folder chains are compacted (src/app/ui).
  treeRows(group, files, t) {
    const root = { dirs: new Map(), files: [] };
    for (const f of files) {
      let node = root;
      for (const d of f.path.split("/").slice(0, -1)) {
        if (!node.dirs.has(d)) node.dirs.set(d, { dirs: new Map(), files: [] });
        node = node.dirs.get(d);
      }
      node.files.push(f);
    }
    const count = (n) => n.files.length + [...n.dirs.values()].reduce((m, c) => m + count(c), 0);
    const out = [];
    const walk = (node, prefix, depth) => {
      for (const [name, child] of [...node.dirs].sort((a, b) => a[0].localeCompare(b[0]))) {
        let label = name, path = prefix ? `${prefix}/${name}` : name, c = child;
        while (!c.files.length && c.dirs.size === 1) { const [n2, c2] = [...c.dirs][0]; label += `/${n2}`; path += `/${n2}`; c = c2; }
        const id = `${group}:dir:${path}`, closed = Boolean(this.collapsed[id]);
        out.push(this.dirRow(group, id, label, path, count(c), depth, closed, t));
        if (!closed) walk(c, path, depth + 1);
      }
      for (const f of [...node.files].sort((a, b) => base(a.path).localeCompare(base(b.path)))) out.push(this.fileRow(group, f, t, depth));
    };
    walk(root, "", 0);
    return out;
  }

  dirRow(group, id, label, path, n, depth, closed, t) {
    // Folded by its icons and name only, as a section head (owner, 2026-12-05): the row's other half is the count and
    // the stage buttons, and a click that misses them by a pixel must not hide the folder. The holder keeps the row's
    // room, the group inside it takes only what its own text needs.
    return h_flex().id(`dir-${id}`).h(24).flex_none().pl(6 + depth * 14).pr(8).gap(5).items_center()
      .child(h_flex().flex_1().min_w(0).child(h_flex().id(`dfold-${id}`).max_w_full().gap(5).items_center().cursor_pointer()
        .hover(s => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.collapsed[id] = !closed; cx.notify(); })
        .child(svg(`mods/files/chevron-${closed ? "right" : "down"}.svg`).size(12).flex_none().text_color(t.dim))
        .child(svg("mods/files/folder.svg").size(14).flex_none().text_color(t.muted))
        .child(div().min_w(0).truncate().text_color(t.muted).child(label))))
      .child(div().flex_none().text_size(10).text_color(t.dim).child(String(n)))
      .when(group === "unstaged" || group === "conflict", e => e.child(this.button(`ds-${id}`, "+", t, cx => this.act([["add", "--", path]], cx), { tip: "Stage folder" })))
      .when(group === "staged", e => e.child(this.button(`du-${id}`, "−", t, cx => this.act([this.repo?.oid ? ["restore", "--staged", "--", path] : ["rm", "-r", "--cached", "-q", "--", path]], cx), { tip: "Unstage folder" })))
      .child(div().w(12).flex_none());
  }

  // One-shot ALLOW_PRIVATE_TERMS=1 for the next commit / push; highlighted after the hooks blocked one.
  termsToggle(t) {
    const on = Boolean(this.allowTerms), blocked = /guard/.test(this.note ?? "");
    return h_flex().id("allow-terms").flex_none().mx(10).mb(4).gap(6).items_center().text_size(11).cursor_pointer()
      .text_color(on || blocked ? t.ansi3 : t.dim)
      .tooltip("Run the next commit / push with ALLOW_PRIVATE_TERMS=1 (the private-terms hooks let it through); clears after use")
      .on_click((_e, cx) => { this.allowTerms = !on; this.confirm = null; cx.notify(); })
      .child(div().flex_none().size(12).rounded(3).border_1().border_color(on || blocked ? t.ansi3 : t.border)
        .flex().items_center().justify_center().text_size(10).child(on ? "✓" : ""))
      .child(div().child("Allow private terms"));
  }

  // ---- list / diff split ----------------------------------------------------------

  // The collapsed side of a view and its list's share; a drag that has moved decides both while it lasts.
  // Only Changes can show its diff over the whole panel (⤢ in the diff title, this.maxDiff); no view is dragged or folded.
  foldOf(view) { return view === "files" && this.maxDiff && this.sel ? "list" : null; }
  shareOf(view) { return savedShare(this.prefs, view); }

  // A list, its divider and what is below it (the diff with its title, or the opened commit), in one column
  // measured for the drag. The two sides split the column's room by the saved share (flex grow over a zero
  // basis), each keeps MIN_PANE, and a collapsed side is not drawn: the other one takes the room.
  splitView(view, listId, listEl, below, t) {
    const fold = this.foldOf(view), share = this.shareOf(view), splitId = `${view}-split`;
    return v_flex().id(splitId).flex_1().min_h(0)
      .on_size_change((size) => { this.sizes[splitId] = size.height; })
      .when(fold !== "list", e => e.child(listEl.id(listId).flex_shrink(1).min_h(MIN_PANE)
        .when(fold === "diff", x => x.flex_1()).when(fold !== "diff", x => x.flex_basis(0).flex_grow(share))
        .on_size_change((size) => { this.sizes[listId] = size.height; })))
      .when(fold === null, e => e.child(this.divider(view, listId, fold, t)))
      .when(fold !== "diff", e => e.child(below.flex_shrink(1).min_h(MIN_PANE)
        .when(fold === "list", x => x.flex_1()).when(fold !== "list", x => x.flex_basis(0).flex_grow(1 - share))));
  }

  // The line between a list and what is below it: fixed, not dragged.
  divider(view, listId, fold, t) {
    return h_flex().id(`split-${view}`).h(DIVIDER_H).flex_none().px(6).items_center().child(div().flex_1().h(1).bg(t.border));
  }

  changesView(t) {
    const enabled = Boolean(this.message.trim()) && !this.busy && (this.staged.length + this.unstaged.length) > 0;
    const sel = this.sel, f = sel ? this.file(sel.group, sel.path) : null;
    const rows = [
      ...this.section("conflict", "Merge changes", this.conflicts, t),
      ...this.section("staged", "Staged changes", this.staged, t, [this.button("unstage-all", "−", t, cx => this.unstageAll(cx), { tip: "Unstage all" })]),
      ...this.section("unstaged", "Changes", this.unstaged, t, [this.button("stage-all", "+", t, cx => this.stageAll(cx), { tip: "Stage all" })]),
    ];
    const files = v_flex().overflow_y_scrollbar().px(6).pb(4).children(rows)
      .when(!rows.length, e => e.child(div().px(8).py(6).text_size(12).text_color(t.dim).child(this.loading && !this.repo ? "Loading…" : "No changes")))
      .when(this.limited, e => e.child(div().px(8).py(4).text_size(11).text_color(t.dim).child(`Showing the first ${MAX_FILES} changed files`)));
    const below = v_flex()
      .when(Boolean(f), e => e.child(this.diffTitle(f.path, sel.group === "staged" ? "Index" : sel.group === "conflict" ? "Conflict" : f.untracked ? "Untracked" : "Working tree", f, t)))
      .child(this.diffArea("git-diff", this.diff, !f ? "Select a file to view its changes" : this.diffNote, t));
    return v_flex().flex_1().min_h(0)
      .child(h_flex().flex_none().items_start().px(10).pt(8).pb(6).gap(6)
        .child(div().id("commit-message").flex_1().min_w(0).min_h(30).px(10).py(5).flex().items_center().rounded(6).border_1().border_color(this.typing ? t.accent : t.border).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Textarea.new(this.input).w_full().text_size(12).text_color(t.foreground)))
        .child(div().h(30).flex().items_center().child(this.iconButton("commit-ai", "mods/git-panel/sparkles.svg", t, cx => this.writeMessage(cx),
          { ...aiState(this, this.aiFlags()), busy: Boolean(this.generating), color: t.accent, press: {
            down: (_e, cx) => { cx.stop_propagation(); this.aiPress = { at: Date.now() }; },
            up: (_e, cx) => { cx.stop_propagation(); this.releaseAi(cx); },
            right: (_e, cx) => { cx.stop_propagation(); this.aiPress = null; this.openAiMenu(); },
          } })))
        .child(div().id("commit").h(30).px(12).flex().items_center().rounded(6).text_size(12).font_semibold()
          .bg(enabled ? t.solid : t.raised).text_color(enabled ? t.solid_foreground : t.dim).when(enabled, e => e.cursor_pointer())
          .tooltip(this.staged.length ? "Commit staged changes" : "Stage all and commit")
          .on_click((_e, cx) => this.commit(cx)).child(this.busy ? "…" : "✓ Commit")))
      .child(this.undoLine(t))
      .child(this.termsToggle(t))
      // No file picked (none changed, or the picked one was committed): the list takes the room, no empty diff below it.
      .child(f ? this.splitView("files", "git-files", files, below, t) : files.id("git-files").flex_1().min_h(0));
  }

  // Under the commit box while HEAD is still the commit just made here: its hash and subject, and Undo
  // (`git reset --soft HEAD~1`; off with the reason in its tooltip: pushed, first commit, operation, busy).
  undoLine(t) {
    const last = this.lastCommit, st = undoState(this.repo, last, { busy: this.busy });
    if (!st.shown) return div();
    return h_flex().id("undo-commit").flex_none().mx(10).mb(4).gap(6).items_center().min_w(0).text_size(11).text_color(t.dim)
      .child(div().flex_none().child("Committed"))
      .child(div().flex_none().text_color(t.ansi4).child(last.short))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(last.subject))
      .child(div().id("undo-commit-btn").flex_none().h(20).px(6).flex().items_center().rounded(5).text_size(11)
        .text_color(st.enabled ? t.muted : t.dim).when(st.enabled, e => e.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)))
        .tooltip(st.tip).on_click((_e, cx) => this.undoCommit(cx)).child("↶ Undo commit"));
  }

  diffTitle(path, where, f, t) {
    return h_flex().flex_none().h(30).px(12).gap(8).items_center().border_b(1).border_color(t.border).bg(t.raised).text_size(12)
      .child(div().flex_none().font_semibold().child(base(path)))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(dir(path)))
      .child(this.badge(where, t.muted, t))
      .when(f?.s !== "D" && Boolean(this.repo), e => e.child(this.button("to-files", "Files", t, () => this.openInFiles(path), { tip: "Show this file as it is now in Files" })))
      .when((f?.add ?? 0) > 0, e => e.child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`)))
      .when((f?.del ?? 0) > 0, e => e.child(div().text_size(11).text_color(t.ansi1).child(`−${f.del}`)))
      .child(this.button("diff-max", this.maxDiff ? "⤡" : "⤢", t, cx => { this.maxDiff = !this.maxDiff; cx.notify(); }, { tip: this.maxDiff ? "Back to the list and the diff" : "Show the diff over the whole panel" }))
      .child(this.button("diff-close", "×", t, cx => this.closeDiff(cx), { tip: "Close the diff" }));
  }

  historyView(t) {
    const log = this.log ?? [];
    const c = this.commitInfo;
    return v_flex().flex_1().min_h(0)
      .child(h_flex().flex_none().h(30).px(10).gap(4).items_center().border_b(1).border_color(t.border).text_size(11).text_color(t.muted)
        .child(div().font_semibold().child("GRAPH"))
        .child(div().flex_1())
        .child(this.button("log-head", "Current branch", t, cx => { if (this.prefs.allRefs) this.toggleAllRefs(cx); }, { active: !this.prefs.allRefs }))
        .child(this.button("log-all", "All branches", t, cx => { if (!this.prefs.allRefs) this.toggleAllRefs(cx); }, { active: Boolean(this.prefs.allRefs) })))
      // A virtual list: up to 300 rows each draw graph paths, and building them all in one render overran the
      // script's time budget ("This view could not be re-rendered: interrupted"); only the rows on screen are built.
      .child(this.splitView("history", "git-log-box", div().relative().py(6).px(4)
        .when(log.length > 0, e => e
          .child(list("git-log", log.length, (i) => log[i].hash, (i) => {
        const cm = log[i], sel = this.commitSel === cm.hash;
        return h_flex().id(`c-${cm.hash}`).h(ROW_H).flex_none().pr(6).gap(6).items_center().rounded(5).cursor_pointer().text_size(12)
          .when(sel, e => e.bg(alpha(t.accent, "33"))).hover(s => s.bg(sel ? alpha(t.accent, "44") : t.hover))
          .child(this.graphCell(cm, t))
          .when(cm.unpushed, e => e.child(div().flex_none().text_color(t.ansi2).child("↑")))
          .child(div().flex_1().min_w(0).truncate().when(cm.head, e => e.font_semibold()).child(cm.subject))
          .children(cm.refs.slice(0, 3).map(r => this.badge(r.replace(/^HEAD -> /, ""), r.startsWith("tag: ") ? t.ansi3 : r.includes("/") ? t.ansi5 : t.ansi4, t)))
          .child(div().flex_none().max_w(110).truncate().text_size(11).text_color(t.dim).child(cm.author))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(cm.when));
      }).size_full()
            // A virtual list's rows are rebuilt every frame and may not register handlers: the list takes the clicks.
            .on_item_click((hash, cx) => this.pickCommit(hash, cx))
            .on_item_secondary_click((hash, ev, cx) => {
              const cm = log.find((c) => c.hash === hash);
              if (cm) copyOn(() => commitMenu({ hash: cm.hash, short: cm.h, subject: cm.subject }))(ev, cx);
            }))
          .child(Scrollbar.vertical("git-log").absolute().inset_0()))
        .when(!log.length, e => e.child(div().p(8).text_size(12).text_color(t.dim).child(this.log ? "No commits yet" : "Loading history…"))),
        // The opened commit in one scroll area: its header and message, then its files as sections.
        v_flex().child(!this.commitSel ? this.placeholder("git-commit-diff", "Select a commit to view its changes", t)
          : !c ? this.placeholder("git-commit-diff", this.commitNote ?? "Loading…", t)
          : this.sectionArea("git-commit-diff", this.commitFold, this.commitNote, t, () => this.commitHead(c, log, t),
            () => commitMenu({ hash: c.full, short: log.find(cm => cm.hash === c.full)?.h, subject: subjectOf(c.body) }))), t));
  }

  // The opened commit's first item: hash, author, date, then the message (subject first) in a box of at
  // most MESSAGE_H that scrolls by itself. The hash and the message are selectable text (TextView). Drawn
  // inside a virtual list: no handlers here (the list's own take the right-click).
  commitHead(c, log, t) {
    const text = (id, value) => TextView.html(`gp-${id}-${c.full}`, `<span>${htmlText(value)}</span>`).selectable(true);
    return v_flex().w_full().px(12).py(8).gap(4).border_b(1).border_color(t.border).bg(t.raised).text_size(12)
      .child(h_flex().gap(8).child(div().w(84).flex_none().text_color(t.ansi4).child(text("hash", c.full.slice(0, 10)))).child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(`${c.author} <${c.email}>`)).child(div().flex_none().text_color(t.dim).child(c.date)))
      .child(div().max_h(MESSAGE_H).overflow_hidden().child(text("message", c.body).scrollable(true).max_h(MESSAGE_H)));
  }

  // The red note under the header. A failure explained by act's `explain` (a refused Pull) adds the commands
  // to run by hand, each with a Copy button, and git's own output behind a toggle.
  noteView(t) {
    const help = this.noteHelp?.for === this.note ? this.noteHelp : null, mono = settings().font_family ?? "JetBrains Mono";
    const lock = lockPath(help?.raw ?? this.note);
    return v_flex().px(12).py(6).gap(4).text_size(11)
      .child(div().text_color(t.ansi1).whitespace_normal().child(this.note))
      .when(Boolean(lock), e => e.child(h_flex().child(this.button("note-lock", "Remove index.lock", t, cx => this.removeLock(lock, cx),
        { tip: `Delete ${lock}: left by a git that was killed or crashed. Removed only when older than ${LOCK_MIN_AGE_S} s (a running git keeps it fresh)` }))))
      .when(Boolean(help), e => e
        .children(help.commands.map((c, i) => h_flex().gap(6).items_center().min_w(0)
          .child(div().flex_none().w(110).truncate().text_color(t.dim).child(c.label))
          .child(div().flex_1().min_w(0).truncate().font_family(mono).text_color(t.foreground).child(c.command))
          .child(this.button(`note-copy-${i}`, "Copy", t, cx => cx.write_to_clipboard(c.command), { tip: `Copy to the clipboard: ${c.command}` }))))
        .when(help.raw !== this.note, e => e
          .child(h_flex().child(this.button("note-raw", this.noteRaw ? "Hide git output" : "Show git output", t, cx => { this.noteRaw = !this.noteRaw; cx.notify(); })))
          .when(Boolean(this.noteRaw), e => e.child(div().font_family(mono).text_color(t.dim).whitespace_normal().child(help.raw)))));
  }

  // Removes the index.lock a failed command named (lockPath), when it is at least LOCK_MIN_AGE_S old: a younger one may
  // belong to a git that is still running. On the repo's machine; GNU stat (Linux).
  removeLock(path, cx) {
    const repo = this.repo, k = this.ctxKey;
    if (!repo || this.busy) return;
    const script = 'p=$1; [ -e "$p" ] || { echo gone; exit 0; }; age=$(( $(date +%s) - $(stat -c %Y -- "$p") )) || exit 2; '
      + '[ "$age" -ge "$2" ] || { echo "young $age"; exit 3; }; rm -f -- "$p" && echo removed';
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", ["-c", script, "sh", path, String(LOCK_MIN_AGE_S)], { on: repo.on, timeout: 5000 });
        if (this.stale(k)) return;
        const out = (r.stdout || "").trim();
        if (r.code === 3) this.note = `${path} is ${out.split(" ")[1] ?? "?"} s old: git may still be running. Try again in a few seconds.`;
        else if (r.code !== 0) this.note = `Could not remove ${path}: ${(r.stderr || out).trim()}`;
        else { this.note = null; this.info = out === "gone" ? "index.lock is already gone" : `Removed ${path}`; }
      } catch (e) { if (!this.stale(k)) this.note = `Could not remove ${path}: ${String(e?.message ?? e)}`; }
      finally { this.busy = false; this.refresh(cx, true); cx.notify(); }
    });
    cx.notify();
  }

  // A dim one-line message where a diff would be.
  placeholder(id, note, t) {
    return div().id(`${id}-area`).flex_1().min_h(0).px(12).py(8).text_size(12).text_color(t.dim).child(note);
  }

  statusChip(b, t) {
    const vs = b.vs;
    if (sameRef(b.name, this.base?.ref, this.repo?.branch)) return this.badge("base", t.accent, t).tooltip("Branches are compared with this one");
    if (!vs) return div().flex_none().text_size(11).text_color(t.dim).child("…");
    const ok = { merged: ["✓ merged", "Its tip is already in the base history"], rebased: ["✓ rebased in", "Every commit has a same-patch twin in the base (rebase / cherry-pick)"],
      squashed: ["✓ squashed in", "The branch's whole change matches one base commit (squash merge)"], content: ["✓ content in base", "A trial merge changes nothing in the base"] }[vs.state];
    if (ok) return this.badge(ok[0], t.ansi2, t).tooltip(ok[1]);
    if (vs.state === "unknown") return div().flex_none().text_size(11).text_color(t.dim).child("?");
    return h_flex().flex_none().gap(4)
      .child(this.badge(`${vs.unique || vs.ahead} not in base`, t.ansi3, t).tooltip(`${vs.ahead} commits ahead, ${vs.unique} with changes the base doesn't have`))
      .when(vs.conflicts, e => e.child(this.badge("conflicts", t.ansi1, t).tooltip("Merging into the base would conflict")));
  }

  aheadBehind(b, t) {
    const vs = b.vs;
    return h_flex().flex_none().gap(4).text_size(11)
      .when((vs?.ahead ?? 0) > 0, e => e.child(div().text_color(t.ansi2).tooltip("commits the base doesn't have").child(`↑${vs.ahead}`)))
      .when((vs?.behind ?? 0) > 0, e => e.child(div().text_color(t.dim).tooltip("base commits the branch doesn't have").child(`↓${vs.behind}`)));
  }

  actionsRow(b, t, depth) {
    const r = this.repo, wt = b.wtPath ? r.worktrees.find(w => norm(w.path) === norm(b.wtPath)) : null;
    const here = wt && norm(wt.path) === norm(r.root), space = wt ? spaces().find(s => norm(s.folder) === norm(wt.path)) : null;
    const merged = ["merged", "rebased", "squashed", "content"].includes(b.vs?.state);
    const armed = (op) => this.confirm === `${op}:${b.name}`;
    const op = (id, label, tip, opts = {}) => this.button(`op-${id}-${b.name}`, armed(id) ? `${label}? click again` : label, t, cx => this.branchOps(b, cx, id), { tip, color: armed(id) || opts.danger ? t.ansi1 : opts.color });
    return h_flex().flex_none().pl(28 + depth).pr(8).pb(4).gap(4).flex_wrap()
      .when(!b.current && !b.wtPath, e => e.child(op("switch", "Switch to", `git switch ${b.name}, then it tracks <remote>/${b.name} if the remote has it (never another branch)`)))
      .when(Boolean(space) && !here, e => e.child(this.button(`op-space-${b.name}`, "Open space", t, () => run("space.select", { id: space.id }))))
      .when(Boolean(wt) && !here && merged, e => e.child(op("cleanup", "Clean up worktree + branch", `Shows what would be lost, then: git worktree remove ${wt.path} && git branch -${b.vs?.state === "merged" ? "d" : "D"} ${b.name}`, { color: t.ansi2 })))
      .when(Boolean(wt) && !here, e => e.child(op("remove-wt", "Remove worktree", `git worktree remove ${wt.path} (refuses if it has changes)`, { danger: !merged })))
      .when(!b.current && !b.wtPath, e => e.child(op("delete", merged ? "Delete branch" : "Force delete branch", `Shows what would be lost, then: git branch -${b.vs?.state === "merged" ? "d" : "D"} ${b.name}`, { danger: !merged })));
  }

  // The confirmation block under a branch row (openDelete): what deleting would lose, then [Delete] [Cancel].
  deleteBlock(b, t) {
    const p = this.pendingDelete, dirty = p.worktree ? this.worktreeDirty[p.worktree] ?? 0 : 0;
    const plan = deletePlan(b, { base: p.base, commits: p.commits ?? [], total: p.total, worktree: p.worktree, dirty, remotes: this.repo?.remotes ?? [] });
    return v_flex().id(`del-${b.name}`).track_focus(this.deleteFocus).flex_none().mx(8).mb(6).px(10).py(8).gap(3).rounded(6)
      .border_1().border_color(plan.danger ? t.ansi1 : t.border).bg(t.surface).text_size(12)
      .on_key_down((e, cx) => { if (e.key === "escape") this.cancelDelete(cx); })
      .child(div().font_semibold().child(plan.title))
      .children(plan.lines.map(line => div().text_color(t.muted).whitespace_normal().child(line)))
      .when(p.commits === null, e => e.child(div().text_color(t.dim).child("Reading the commits…")))
      .children(plan.commits.map(line => div().pl(10).truncate().text_size(11).text_color(t.foreground).child(line)))
      .children(plan.tail.map(line => div().text_color(t.muted).whitespace_normal().child(line)))
      .child(h_flex().pt(4).gap(6)
        .child(this.button(`del-go-${b.name}`, "Delete", t, cx => this.confirmDelete(plan, cx),
          { tip: plan.args.map(a => `git ${a.join(" ")}`).join(" && "), color: plan.danger ? t.ansi1 : t.foreground }))
        .child(this.button(`del-cancel-${b.name}`, "Cancel", t, cx => this.cancelDelete(cx), { tip: "Keep the branch (Esc)" })));
  }

  branchRow(b, t, { label, path, dirty, current, prefix } = {}) {
    const open = this.brSel === b.name;
    return v_flex().flex_none().rounded(5).when(open, e => e.bg(t.raised))
      .child(h_flex().id(`${prefix}-${b.name}-${path ?? ""}`).min_h(26).px(8).py(3).gap(6).items_center().rounded(5).text_size(12).cursor_pointer()
        .when(Boolean(current), e => e.bg(alpha(t.accent, "22"))).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { this.brSel = open ? null : b.name; this.confirm = null; this.pendingDelete = null; cx.notify(); })
        .on_mouse_down("right", copyOn(() => branchMenu(b.name)))
        .child(div().flex_none().text_color(current ? t.accent : t.dim).child(current ? "●" : path ? "○" : "⎇"))
        .child(div().flex_none().max_w(260).truncate().font_semibold().child(label ?? b.name))
        .child(this.statusChip(b, t))
        .child(this.aheadBehind(b, t))
        .when(Boolean(b.wtPath) && !path && norm(b.wtPath) !== norm(this.repo?.root ?? ""), e => e.child(this.badge("worktree", t.ansi5, t)))
        .when(b.gone, e => e.child(this.badge("upstream gone", t.ansi1, t).id(`gone-${prefix}-${b.name}-${path ?? ""}`).tooltip(GONE_TIP)))
        .when(dirty > 0, e => e.child(this.badge(`${dirty} uncommitted`, t.ansi3, t)))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(path ?? b.subject ?? ""))
        .when(!path, e => e.child(div().flex_none().text_size(11).text_color(t.dim).child(b.when ?? "")))
        .when(Boolean(this.base) && !sameRef(b.name, this.base.ref, this.repo?.branch), e => e.child(this.button(`cmp-${prefix}-${b.name}-${path ?? ""}`, "Compare", t, cx => this.compare(b.name, cx), { tip: `Compare ${b.name} with ${this.base.label}`, color: t.accent }))))
      .when(open, e => e.child(this.actionsRow(b, t, 0)))
      .when(open && this.pendingDelete?.name === b.name, e => e.child(this.deleteBlock(b, t)));
  }

  branchesView(t) {
    if (this.cmp) return this.compareView(t);
    const r = this.repo, wts = r?.worktrees ?? [], brs = this.branches ?? [], base = this.base;
    const byName = new Map(brs.map(b => [b.name, b]));
    const head = (title, n, extra) => h_flex().h(26).flex_none().px(4).gap(6).items_center().text_size(11).font_semibold().text_color(t.muted)
      .child(div().child(title.toUpperCase())).child(div().px(5).rounded(8).bg(t.raised).text_size(10).child(String(n))).child(div().flex_1()).children(extra ?? []);
    const wtRows = wts.map(w => {
      const current = norm(w.path) === norm(r.root), dirty = this.worktreeDirty[w.path];
      const b = w.branch && byName.get(w.branch);
      if (b) return this.branchRow(b, t, { label: w.branch, path: w.path, dirty, current, prefix: "wt" });
      return h_flex().min_h(26).flex_none().px(8).py(3).gap(6).items_center().text_size(12)
        .child(div().flex_none().text_color(t.dim).child("○"))
        .child(div().flex_none().font_semibold().child(w.bare ? "(bare)" : `detached @ ${w.head?.slice(0, 7)}`))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(w.path))
        .when(Boolean(w.prunable), e => e.child(this.badge("prunable", t.ansi1, t)));
    });
    // The main checkout is a worktree too: list the section only when there are others, otherwise
    // the current branch goes first in Local branches (with its uncommitted count).
    const showWts = wts.length > 1;
    const localBrs = showWts ? brs.filter(b => !b.wtPath || !wts.some(w => w.branch === b.name))
      : [...brs.filter(b => b.current), ...brs.filter(b => !b.current)];
    const prunable = wts.some(w => w.prunable);
    const unmergedWts = wts.filter(w => w.branch && byName.get(w.branch)?.vs && !["merged", "rebased", "squashed", "content"].includes(byName.get(w.branch).vs.state)).length;
    return v_flex().flex_1().min_h(0).relative()
      .child(h_flex().flex_none().h(32).px(10).gap(4).items_center().border_b(1).border_color(t.border).text_size(11).text_color(t.muted)
        .child(div().child("Compare with"))
        .child(this.button("base-pick", `${base?.label ?? "…"} ▾`, t, cx => this.openBasePicker(cx),
          { active: this.basePicker, tip: base?.missing ? `${base.missing} is gone: using ${base.label} until it is back · click to pick another base` : "Pick the branch every branch is compared with" }))
        .child(div().flex_1())
        .child(div().text_color(t.dim).tooltip("merged: tip in base · rebased: same patches · squashed: whole diff matches a base commit · content: trial merge changes nothing").child("how status is found ⓘ")))
      .child(v_flex().id("git-branches").flex_1().min_h(0).overflow_y_scrollbar().p(6)
        .when(showWts, e => e.child(head("Worktrees", wts.length, [
          ...(unmergedWts ? [div().text_size(10).text_color(t.ansi3).child(`${unmergedWts} not merged`)] : []),
          ...(prunable ? [this.button("prune", "Prune stale", t, cx => this.act([["worktree", "prune"]], cx), { tip: "git worktree prune" })] : []),
        ])).children(wtRows)
        .child(div().h(8).flex_none()))
        .child(head("Local branches", brs.length)).children(localBrs.map(b => this.branchRow(b, t, { current: b.current, prefix: "br", dirty: b.current && !showWts ? this.worktreeDirty[wts[0]?.path] : undefined })))
        .when(!this.branches, e => e.child(div().p(8).text_size(12).text_color(t.dim).child("Loading branches…"))))
      .when(this.basePicker, e => e.children(this.basePickerView(t)));
  }

  openBasePicker(cx) {
    this.basePicker = !this.basePicker;
    if (this.basePicker) {
      this.baseFilter.set_value("");
      if (this.pickerRefs().length > FILTER_FROM) this.baseFilter.focus(); else this.pickerFocus.focus();
    }
    cx.notify();
  }

  pickerRefs() { return [...(this.branches ?? []).map(b => b.name), ...this.remoteRefs]; }

  // The base dropdown, drawn inside the Branches view: a backdrop that closes it on a press elsewhere, then the
  // list (quick picks, local and remote branches, a filter field when there are many). Escape closes it.
  basePickerView(t) {
    const base = this.base ?? {}, many = this.pickerRefs().length > FILTER_FROM;
    const items = pickerItems({ pick: basePref(this.prefs.base), local: base.local, remote: base.remote, current: this.repo?.branch ?? null,
      locals: (this.branches ?? []).map(b => b.name), remotes: this.remoteRefs, filter: many ? this.baseFilter.value() : "" });
    const close = (cx) => { this.basePicker = false; cx.notify(); };
    return [
      div().id("base-backdrop").absolute().inset_0().on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); close(cx); }),
      v_flex().id("base-menu").track_focus(this.pickerFocus).absolute().top(30).left(10).w(320).max_h(380).p(4).gap(1)
        .rounded(8).border_1().border_color(t.border).bg(t.popover).shadow_lg().text_size(12)
        .on_key_down((e, cx) => { if (e.key === "escape") close(cx); })
        .when(many, e => e.child(div().id("base-filter").flex_none().h(24).mx(4).mb(4).px(6).flex().items_center().rounded(4).border_1().border_color(t.border).cursor_text()
          .child(Input.new(this.baseFilter).h_full().text_size(12).text_color(t.foreground))))
        .child(v_flex().id("base-items").min_h(0).overflow_y_scrollbar().children(items.map((it, i) => it.kind === "title"
          ? div().h(22).flex_none().px(8).flex().items_center().text_size(11).text_color(t.dim).child(it.label)
          : h_flex().id(`base-item-${i}`).h(24).flex_none().px(8).gap(6).items_center().rounded(6)
            .text_color(it.disabled ? t.dim : t.foreground).when(it.active, e => e.bg(t.raised))
            .when(Boolean(it.tip), e => e.tooltip(it.tip))
            .when(!it.disabled, e => e.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => this.setBase(it.value, cx)))
            .child(div().w(12).flex_none().text_color(t.accent).child(it.active ? "✓" : ""))
            .child(div().flex_1().min_w(0).truncate().child(it.label))))
          .when(!items.some(it => it.kind === "ref"), e => e.child(div().px(8).py(4).text_size(11).text_color(t.dim).child("No branch matches")))),
    ];
  }

  compareView(t) {
    const c = this.cmp, base = c.baseLabel ?? "base", b = c.swapped ? null : this.branches?.find(x => x.name === c.name);
    const commits = c.commits ?? [], same = commits.filter(x => x.same).length;
    const words = compareLabels(c.label ?? c.name, base), modes = words.modes, canSwap = !sameRef(c.name, c.base, this.repo?.branch);
    const fs = c.fileSel, base_ = (p) => p.replace(/\/+$/, "").split("/").pop();
    const rows = [];
    for (const x of commits) {
      const open = c.open?.has(x.hash);
      rows.push(h_flex().id(`cmp-c-${x.hash}`).h(22).flex_none().gap(6).items_center().rounded(4).text_size(12).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => this.toggleCommitFiles(x, cx))
        .child(svg(`mods/files/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none().text_color(t.dim))
        .child(div().w(14).flex_none().text_center().text_color(x.same ? t.ansi2 : t.ansi3).tooltip(x.same ? `same change already in ${base}` : `not in ${base}`).child(x.same ? "✓" : "+"))
        .child(div().flex_none().text_color(t.ansi4).child(x.h))
        .child(div().flex_1().min_w(0).truncate().text_color(x.same ? t.dim : t.foreground).child(x.subject))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(x.when)));
      if (!open) continue;
      const files = c.files?.[x.hash];
      if (!files) { rows.push(div().h(22).flex_none().pl(44).text_size(11).text_color(t.dim).child("Loading files…")); continue; }
      for (const f of files) {
        const sel = fs?.hash === x.hash && fs?.path === f.path;
        const color = f.s === "A" ? t.ansi2 : f.s === "D" ? t.ansi1 : t.ansi3;
        rows.push(h_flex().id(`cmp-f-${x.hash}-${f.path}`).h(22).flex_none().pl(40).pr(4).gap(6).items_center().rounded(4).text_size(12).cursor_pointer()
          .when(sel, e => e.bg(alpha(t.accent, "33"))).hover(s => s.bg(sel ? alpha(t.accent, "44") : t.hover))
          .on_click((_e, cx) => this.pickCommitFile(x, f.path, cx))
          .on_mouse_down("right", copyOn(() => this.fileMenu(f.path)))
          .child(svg("mods/files/file.svg").size(12).flex_none().text_color(t.dim))
          .child(div().flex_none().max_w(260).truncate().child(base_(f.path)))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(dir(f.path)))
          .when((f.add ?? 0) > 0, e => e.child(div().flex_none().text_size(10).text_color(t.ansi2).child(`+${f.add}`)))
          .when((f.del ?? 0) > 0, e => e.child(div().flex_none().text_size(10).text_color(t.ansi1).child(`−${f.del}`)))
          .child(div().w(12).flex_none().text_center().text_size(11).font_semibold().text_color(color).child(f.s)));
      }
      if (!files.length) rows.push(div().h(22).flex_none().pl(44).text_size(11).text_color(t.dim).child("No file changes"));
    }
    const note = c.note ?? (c.commits === null ? "Loading…" : c.empty ? (c.mode === "merge" ? `Merging changes nothing: the branch's work is already in ${base}.` : "No differences") : null);
    // Below the commits: one file's diff (picked in a commit), else the whole comparison as file sections.
    const below = v_flex()
      .when(Boolean(fs), e => e.child(h_flex().flex_none().h(30).px(12).gap(8).items_center().border_b(1).border_color(t.border).bg(t.raised).text_size(12)
        .child(div().flex_none().text_color(t.ansi4).child(fs.h))
        .child(div().flex_none().font_semibold().child(base_(fs.path)))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(dir(fs.path)))
        .child(this.button("cmp-file-close", "× back to comparison", t, cx => { c.fileSel = null; this.diffGen++; cx.notify(); }))))
      .child(fs ? this.diffArea("cmp-file-diff", c.fileDiff ?? [], c.fileNote, t)
        : c.diff?.length && c.fold ? this.sectionArea("cmp-diff", c.fold, note, t)
        : this.placeholder("cmp-diff", note ?? "No differences", t));
    return v_flex().flex_1().min_h(0)
      .child(h_flex().flex_none().h(34).px(8).gap(6).items_center().border_b(1).border_color(t.border).text_size(12)
        .child(this.button("cmp-back", "← Branches", t, cx => { this.cmp = null; cx.notify(); }))
        .child(div().id("cmp-title").flex_none().font_semibold().max_w(360).truncate()
          .tooltip(`The changes of ${c.label ?? c.name} compared with ${base}`).child(words.title))
        .child(this.button("cmp-swap", "⇄", t, cx => this.swapCompare(cx), { color: canSwap ? undefined : t.dim,
          tip: canSwap ? `Swap: compare ${base} with ${c.label ?? c.name}` : "Both sides are the same branch: nothing to swap" }))
        .when(Boolean(b), e => e.child(this.statusChip(b, t)))
        .child(div().flex_1())
        .children(modes.map(([id, label, tip]) => this.button(`cmp-mode-${id}`, label, t, cx => this.setCompareMode(id, cx), { active: c.mode === id, tip }))))
      .child(h_flex().flex_none().px(12).py(6).gap(10).text_size(12).text_color(t.muted)
        .child(div().child(c.commits === null ? "Counting…" : words.counts(c.ahead ?? commits.length, c.behind ?? 0)))
        .when(same > 0, e => e.child(div().text_color(t.ansi2).child(`${same} already in ${base} (same patch)`)))
        .when(commits.length - same > 0, e => e.child(div().text_color(t.ansi3).child(`${commits.length - same} not in ${base}`)))
        .when(Boolean(c.merge?.conflicts?.length), e => e.child(div().text_color(t.ansi1).truncate().tooltip(c.merge.conflicts.join("\n")).child(`conflicts: ${c.merge.conflicts.slice(0, 3).join(", ")}${c.merge.conflicts.length > 3 ? "…" : ""}`))))
      .child(commits.length > 0 ? this.splitView("compare", "cmp-commits", v_flex().overflow_y_scrollbar().px(8).pb(6).children(rows), below, t) : below.flex_1().min_h(0));
  }

  // ---- diff ---------------------------------------------------------------------

  // The line-number gutter's width for these rows at the diff font size.
  gutter(rows) {
    const digits = Math.max(3, String(rows.reduce((m, r) => Math.max(m, r.o ?? 0, r.n ?? 0), 0)).length);
    return Math.ceil(digits * this.prefs.size * 0.62) + 10;
  }

  // One file's diff (Changes, a file picked in a comparison). The side that keeps MIN_PANE is the column
  // around it (splitView).
  diffArea(id, rows, note, t) {
    const size = this.prefs.size, font = settings().font_family ?? "JetBrains Mono";
    const items = this.split() ? pairRows(rows) : rows;
    const g = this.gutter(rows), gen = this.diffGen;
    return div().id(`${id}-area`).flex_1().min_h(0).relative().font_family(font).text_size(size).line_height(1.45)
      .when(items.length > 0, e => e
        .child(list(id, items.length, (i) => `${gen}:${i}`, (i) => this.diffItem(items[i], g, t)).size_full())
        .child(Scrollbar.vertical(id).absolute().inset_0()))
      .when(Boolean(note), e => e.child(div().absolute().top(8).px(12).text_size(12).text_color(t.dim).child(note)));
  }

  // A multi-file diff (an opened commit, a comparison) as file sections in one virtual list: an optional
  // first item (`head()`: the commit's header and message; `headMenu()`: its copy menu), the note, then per
  // file a header (a click folds or unfolds it) and, while it is open, its rows as diffArea draws them.
  sectionArea(id, fold, note, t, head = null, headMenu = null) {
    const size = this.prefs.size, font = settings().font_family ?? "JetBrains Mono", gen = this.diffGen;
    const items = [
      ...(head ? [{ key: "head", row: { t: "head" } }] : []),
      ...(note ? [{ key: "note", row: { t: "meta", text: note } }] : []),
      ...sectionItems(fold.sections, fold.open, this.split() ? pairRows : undefined),
    ];
    const g = this.gutter(fold.sections.flatMap(s => s.rows));
    const itemKey = (k) => k.slice(k.indexOf(":") + 1); // the list key without the diffGen prefix
    return div().id(`${id}-area`).flex_1().min_h(0).relative()
      .child(list(id, items.length, (i) => `${gen}:${items[i].key}`, (i) => {
        const row = items[i].row;
        if (row.t === "head") return head();
        return (row.t === "section" ? this.fileHeader(row.file, t, row.open) : this.diffItem(row, g, t)).font_family(font).text_size(size).line_height(1.45);
      }).size_full()
        // A virtual list's rows may not register handlers: the list takes the clicks.
        .on_item_click((k, cx) => {
          const i = sectionOfKey(itemKey(k));
          if (i !== null) { fold.open = toggled(fold.open, i); cx.notify(); }
        })
        .on_item_secondary_click((k, ev, cx) => {
          const key = itemKey(k), i = sectionOfKey(key);
          if (key === "head" && headMenu) copyOn(headMenu)(ev, cx);
          else if (i !== null) copyOn(() => this.fileMenu(fold.sections[i].file.path))(ev, cx);
        }))
      .child(Scrollbar.vertical(id).absolute().inset_0());
  }

  // The file sections the toolbar's fold-all acts on: the opened commit's or the whole comparison's, two files or more.
  activeFold() {
    const tab = this.prefs.tab, c = this.cmp;
    const fold = tab === "history" && this.commitInfo ? this.commitFold : tab === "branches" && c && !c.fileSel ? c.fold : null;
    return fold?.sections.length > 1 ? fold : null;
  }

  // A file's header in a multi-file diff; with `open` (true / false) it is a section header with a chevron.
  fileHeader(f, t, open = null) {
    return h_flex().w_full().mt(6).px(10).py(5).gap(8).items_center().bg(t.raised).border_t(1).border_b(1).border_color(t.border)
      .when(open !== null, e => e.cursor_pointer().hover(s => s.bg(t.hover)).child(svg(`mods/files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim)))
      .child(div().flex_none().font_semibold().child(base(f.path)))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(dir(f.path)))
      .children(f.tags.map(tag => this.badge(tag, tag === "deleted" ? t.ansi1 : tag === "new" ? t.ansi2 : t.muted, t)))
      .when(f.add > 0, e => e.child(div().text_color(t.ansi2).child(`+${f.add}`)))
      .when(f.del > 0, e => e.child(div().text_color(t.ansi1).child(`−${f.del}`)));
  }

  code(text) {
    const el = div().flex_1().min_w(0).pl(4).pr(10);
    return (this.prefs.wrap ? el.whitespace_normal() : el.truncate()).child(text);
  }

  num(value, g, t, bg) {
    return div().w(g).flex_none().pr(6).text_right().text_color(t.dim).when(Boolean(bg), e => e.bg(bg)).child(value === undefined ? "" : String(value));
  }

  diffItem(row, g, t) {
    const addBg = alpha(t.ansi2, "1f"), delBg = alpha(t.ansi1, "1f"), addG = alpha(t.ansi2, "38"), delG = alpha(t.ansi1, "38");
    switch (row.t) {
      case "file":
        return this.fileHeader(row, t);
      case "hunk":
        return div().w_full().px(10).py(1).bg(alpha(t.accent, "14")).text_color(t.dim).whitespace_normal().child(row.text);
      case "meta":
        return div().w_full().px(10).py(1).text_color(t.dim).italic().child(row.text);
      case "pair": {
        const half = (r, side) => {
          if (!r) return div().flex_1().min_w(0).bg(alpha(t.raised, "aa"));
          const kind = r.t === "ctx" ? null : r.t, bg = kind === "add" ? addBg : kind === "del" ? delBg : null;
          return h_flex().flex_1().min_w(0).items_start().when(Boolean(bg), e => e.bg(bg))
            .child(this.num(side === "l" ? r.o : r.n, g, t, kind === "add" ? addG : kind === "del" ? delG : null))
            .child(this.code(r.text));
        };
        return h_flex().w_full().items_stretch()
          .child(half(row.l, "l").border_r(1).border_color(t.border))
          .child(half(row.r, "r"));
      }
      default: {
        const kind = row.t, bg = kind === "add" ? addBg : kind === "del" ? delBg : kind === "conflict" ? alpha(t.ansi5, "30") : null;
        const gb = kind === "add" ? addG : kind === "del" ? delG : null;
        return h_flex().w_full().items_start().when(Boolean(bg), e => e.bg(bg))
          .child(this.num(row.o, g, t, gb))
          .child(this.num(row.n, g, t, gb))
          .child(div().w(14).flex_none().text_center().text_color(kind === "add" ? t.ansi2 : kind === "del" ? t.ansi1 : t.dim).child(kind === "add" ? "+" : kind === "del" ? "−" : " "))
          .child(this.code(row.text));
      }
    }
  }

  render(cx) {
    if (props()?.aiMenu) return harnessMenuView(props().aiMenu, props().token, theme(), this.menuFocus);
    if (props()?.menu) return copyMenuView(this.menu ?? props().menu, theme(), this.menuFocus);
    if (key() !== this.ctxKey) this.refresh(cx, true);
    if (this.prefs.tab === "changes") this.detectHarnesses(cx);
    if (this.focusBranch && this.naming) { this.focusBranch = false; this.branchInput.focus(); } // drawn now: take the keyboard
    const t = theme(), p = this.prefs, changes = this.conflicts.length + this.staged.length + this.unstaged.length;
    const fold = this.activeFold();
    const unpushed = this.repo?.ahead ?? 0;
    return v_flex().id("git-panel").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.surface).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .on_mouse_move(() => { this.activeAt = Date.now(); })
      .on_scroll_wheel(() => { this.activeAt = Date.now(); })
      .on_size_change((size, cx) => { if (size.width !== this.w || size.height !== this.h) { this.w = size.width; this.h = size.height; this.diffGen++; cx.notify(); } })
      .child(h_flex().h(38).flex_none().pl(6).pr(8).gap(2).items_center().border_b(1).border_color(t.border)
        .child(this.tabButton("changes", "Changes", changes, t))
        .child(this.tabButton("history", "History", unpushed, t))
        .child(this.tabButton("branches", "Branches", 0, t))
        .child(div().flex_1())
        .child(this.button("font-down", "A−", t, cx => this.setPrefs({ size: Math.max(9, p.size - 1) }, cx), { tip: `Diff font ${p.size}px` }))
        .child(this.button("font-up", "A+", t, cx => this.setPrefs({ size: Math.min(20, p.size + 1) }, cx), { tip: `Diff font ${p.size}px` }))
        .when(p.tab === "changes", e => e.child(this.button("view-tree", p.tree ? "Tree" : "List", t, cx => this.setPrefs({ tree: !p.tree }, cx), { active: p.tree, tip: p.tree ? "Files as tree (click for list)" : "Files as list (click for tree)" })))
        .when(Boolean(fold), e => e.child(this.iconButton("fold-all", fold.open.size ? "mods/git-panel/fold-all.svg" : "mods/git-panel/unfold-all.svg", t,
          cx => { fold.open = foldAll(fold.sections, fold.open); cx.notify(); },
          { tip: fold.open.size ? "Collapse every file's diff" : "Expand every file's diff" })))
        .child(this.button("wrap", "↵", t, cx => this.setPrefs({ wrap: !p.wrap }, cx), { active: p.wrap, tip: p.wrap ? "Word wrap: on" : "Word wrap: off" }))
        .child(this.button("mode", p.mode === "auto" ? "◫ auto" : p.mode === "split" ? "◫" : "☰", t,
          cx => this.setPrefs({ mode: p.mode === "auto" ? "inline" : p.mode === "inline" ? "split" : "auto" }, cx),
          { active: p.mode !== "auto", tip: `Diff view: ${p.mode} (auto = side-by-side when wide)` }))
        .child(this.button("refresh", "⟳", t, cx => { this.log = null; this.branches = null; this.refresh(cx, true); }, { tip: "Refresh" })))
      .when(Boolean(this.error), e => e.child(div().p(12).text_size(12).text_color(t.dim).child(this.error)))
      .when(!this.error, e => e.child(this.infoBlock(t)))
      .when(Boolean(this.note), e => e.child(this.noteView(t)))
      .when(Boolean(this.info) && !this.note, e => e.child(div().px(12).py(6).text_size(11).text_color(t.dim).whitespace_normal().child(this.info)))
      .when(!this.error && Boolean(this.repo), e => e.child(
        p.tab === "history" ? this.historyView(t) : p.tab === "branches" ? this.branchesView(t) : this.changesView(t)));
  }
}
