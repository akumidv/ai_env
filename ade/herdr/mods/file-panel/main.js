// Files + preview: the active space's working folder (working-folder.js: its chosen folder, else its first terminal's
// git toplevel or folder) as a tree with the selected file previewed below it.
// Markdown and HTML render (relative links open here too) or show as source; code shows with line numbers
// (read-only); images show from a copy in the app folder (preview.js previewImage; a remote one is sent over as base64);
// other binaries only offer Open.
// The tree/preview divider is moved only by dragging it (prefs.tree: the tree's share of the height); its ▲ / ▼
// collapse the tree or the preview (prefs.collapsed); only a file the user asked for re-opens a collapsed preview.
// Terminal Ctrl-clicks on file paths land here through link.js
// (shared "file-panel.open": {path, on, line, at}; {dir: true} for a folder; git-panel's "Files" button writes it too).
// The "Changes" button asks git-panel for this file's diff (shared "git-panel.open": {path, on, at}).
// A right-click on a tree row opens the copy menu (copy-menu.js): this mod again, as a popup with props {menu, token}.
// The same menu's Transfer group asks for a copy (xfer.js; ↓ in the preview header, "Upload" above the tree): one
// primitive moves a file between this computer and a machine in either direction; its pick comes back through
// shared "file-panel.row-action" {mode, path, on, token, at}, taken by the copy whose menu it was.
// Search (search.js; docs/right-panel.md "Search"): `find-in-files` (Ctrl+Shift+F, ⌕ in the tree header) shows a field
// above the tree and rg's matches in the tree's place; `find` (Ctrl+F, ⌕ in the preview header) finds in the open file.
// The search also reads terminals (scopes "terminals" / "all-terminals", from a terminal's keys through panel-tabs:
// shared "panel-tabs.find" {scope, at}); a switch above the field changes the scope.
// The central window (center.js; docs/right-panel.md "Editor and image viewer in the central window"): ✎ in the preview
// header opens the file to edit in a `file-view` pane of the active tab, ⤢ an image at full size there; + in the header
// makes a new file under the tree's folder and opens it there to edit. The panel itself never edits.
// Both queries live in this copy's memory only. A press anywhere in the panel focuses it, so its keys section applies.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView, ScrollHandle, InputState, Input } from "gpui-base";
import { spaces, panes, terminals, hc, exec, readTextFile, writeTextFile, watchFolder, theme, settings, window, shared, setShared, run, nextCommand, home, appHome, checking, props, openOverlay, closeOverlay, notify, pickFiles, pickFolder } from "herdr";
import { MD, HTML, previewKind, renders, withoutCode, previewImage, SPLIT_DEFAULT, treeHeight, treeShare, treeHeightFor, collapse, collapsedSide } from "./preview.js";
import { MENU_WIDTH, MENU_PAD, MENU_TITLE_H, MENU_ROW_H, pathMenu, rowActions, relativePath, hasItems, menuHeight } from "./copy-menu.js";
import { runXfer, sizeOf, side, baseName, bytesLabel, MAX_XFER_BYTES } from "./xfer.js";
import { workingFolder, fromTerminal, workingRoot } from "./working-folder.js";
import { PROMPT, TRANSLATE, MAX_TRANSLATE_BYTES, TOOL_CALL_EXIT, STOPPED_EXIT, utf8Bytes } from "./translate.js";
import { MAX_MATCHES, MAX_ROWS, MAX_FIND, SEARCH_TIMEOUT, SEARCH_DELAY, searchArgs, searchOutcome, lineSegments, resultRows, findOffsets, matchAt, stepMatch, lineOffset, paintWindow,
  SCOPES, TERMINAL_LINES, TERMINAL_TIMEOUT, TERMINAL_PARALLEL, scopeTerminals, regexError, matchText, terminalGroups, mapLimit, withTimeout } from "./search.js";
import { editBlock, clampRange } from "./edit.js";
import { VIEW_MOD, viewKey, viewProps, centerTarget, addedView, newFilePath, NEW_FILE, EXISTS_EXIT } from "./center.js";

const PER_FOLDER = 500, TOTAL = 5000, MAX_TEXT = 400000;
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", cjs: "js", toml: "yaml", yml: "yaml", jsonc: "json", json5: "json", svelte: "html", vue: "html", htm: "html", markdown: "md", mdx: "md", bash: "sh", zsh: "sh" };
const HEADER_H = 32, DIVIDER_H = 16, NEW_ROW_H = 52;
// An open file nobody touched (pointer, wheel, keys, an open) for this long is closed like its × does.
const IDLE_HIDE_MS = 5 * 60 * 1000;
// A "panel-tabs.find" request younger than this when the copy starts is still served: the key's press may be what
// showed Files (a copy made then starts after the request); an older one is not replayed.
const FIND_FRESH = 2000;
const SCOPE_TIPS = {
  files: "Search in the files of the tree's folder (Ctrl+Shift+F in Files)",
  terminals: "Search in the active space's terminals and its dock (Ctrl+Shift+F in a terminal)",
  "all-terminals": "Search in every terminal (Ctrl+Alt+Shift+F)",
};

const short = (p) => { const h = home(); return !p ? "" : p === h ? "~" : p.startsWith(h + "/") ? "~" + p.slice(h.length) : p; };
const dirname = (p) => p.replace(/\/[^/]*$/, "") || "/";
function normalize(p) {
  const out = [];
  for (const part of p.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop(); else out.push(part);
  }
  return "/" + out.join("/");
}

async function directory(path, on) {
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  const r = await exec("sh", ["-c", script, "files", path], { on });
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

// The copy menu as a popup at the pointer (`event.position`, window-relative like `at`).

// Opened in the click's own call (as the tab bar's menu), at the pointer.
function openCopyMenu(menu, _event, extra = {}) {
  if (!hasItems(menu)) return;
  openOverlay({ mod: "file-panel", kind: "popup", width: MENU_WIDTH, height: menuHeight(menu), at: "pointer", props: { menu, ...extra } });
}

// The popup copy of this mod: group titles, one row per item; a click copies the item's text, or asks the panel for the
// copy its action item names (shared "file-panel.row-action", tied to the panel copy by the menu's token), and closes.
function copyMenuView(menu, t, handle) {
  const close = () => closeOverlay(props()?.overlay);
  return v_flex().id("copy-menu").track_focus(handle).w_full().p(MENU_PAD).bg(t.popover).text_size(12.8)
    .on_key_down((e) => { if (e.key === "escape") close(); })
    .children(menu.groups.filter((g) => g.items.length).flatMap((g, gi) => [
      div().h(MENU_TITLE_H).flex_none().px(8).flex().items_center().text_size(11).text_color(t.dim).child(g.title),
      ...g.items.map((it, i) => h_flex().id(`copy-${gi}-${i}`).h(MENU_ROW_H).flex_none().px(8).rounded(7).items_center().cursor_pointer()
        .text_color(t.foreground).hover((s) => s.bg(t.hover)).tooltip(it.text ?? it.label)
        .on_click((_e, cx) => {
          if (it.act) setShared("file-panel.row-action", { ...it.act, token: props()?.token, at: Date.now() });
          else cx.write_to_clipboard(it.text);
          close();
        })
        .child(div().flex_1().min_w(0).truncate().child(it.label))),
    ]));
}

function prefsLoad() { try { return JSON.parse(localStorage.getItem("file-panel.prefs") ?? "{}"); } catch { return {}; } }

// The open file and its back/forward lists belong to the space: {[spaceId]: {file, history, ahead, at}}.
// Per viewer (localStorage), paths only; the newest KEEP spaces stay (spaces() can be briefly empty
// or lack a disconnected machine's spaces, so nothing is pruned by "does it still exist").
const KEEP = 60;
// `translated`: the Russian translation was shown (RU), so it shows again when the file comes back.
const slim = (f) => f && { path: f.path, on: f.on ?? null, line: f.line, source: f.source, translated: wantsTranslation(f) || undefined };
// A live file says so with showRu, a remembered one with translated.
const wantsTranslation = (f) => Boolean(f?.showRu ?? f?.translated);
function bySpaceLoad() { try { return JSON.parse(localStorage.getItem("file-panel.spaces") ?? "{}"); } catch { return {}; } }

export default class FilePanel extends View {
  init(p, cx) {
    if (props()?.menu) {
      this.menu = props().menu;
      this.menuFocus = cx.focus_handle(); this.menuFocus.focus();
      this.resolveMenuRoot?.(cx);
      return;
    }
    this.slot = p?.slot ?? "top";
    this.prefs = { tree: SPLIT_DEFAULT, wrap: true, rendered: true, ...prefsLoad() };
    this.prefs.collapsed = collapsedSide(this.prefs.collapsed);
    delete this.prefs.split; // the old "Tree 35%/55%/hidden" toggle
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {}; this.ignored = new Set();
    this.file = null; this.history = []; this.ahead = []; this.activeAt = Date.now();
    this.views = new Map(); // pane id → viewKey of the file-view panes this copy opened (center.js; panes() has no props)
    this.translations = new Map(); // text → the running qwen job (a promise of the translation)
    this.bySpace = bySpaceLoad(); this.spaceId = undefined;
    this.handled = shared("file-panel.open")?.at ?? 0;
    const find = shared("panel-tabs.find");
    this.findHandled = find?.at && Date.now() - find.at > FIND_FRESH ? find.at : 0;
    this.h = 600;
    this.treeScroll = ScrollHandle.new();
    this.panelFocus = cx.focus_handle();
    // The search: the query and the toggles are shared by the scopes (search.js SCOPES), each scope keeps its own answer:
    // `key` is what its last run searched (root or space, query, toggles), `run` drops older answers. `root` is the tree
    // folder the files scope last searched; `typed` restarts the 300 ms wait on each keystroke.
    const scoped = () => ({ result: null, busy: false, key: null, run: 0, folded: new Set() });
    this.search = { open: false, scope: "files", matchCase: false, regex: false, root: null, typed: 0, picked: null,
      scopes: Object.fromEntries(SCOPES.map(([id]) => [id, scoped()])) };
    this.searchInput = InputState.new({ placeholder: "Search" });
    this.searchInput.on("change", (_e, cx) => this.searchTyped(cx));
    this.searchInput.on("submit", (_e, cx) => this.runSearch(cx, true));
    // Find in the open file: the current match is the first one at or after `findAt` (so typing keeps the place).
    this.findOpen = false; this.findAt = 0; this.findCache = null;
    this.findInput = InputState.new({ placeholder: "Find in file" });
    this.findInput.on("change", (_e, cx) => { this.selectFind(this.file); cx.notify(); });
    this.findInput.on("submit", (e, cx) => this.findStep(e?.shift ? -1 : 1, cx));
    // + in the header: the new file's name, relative to the tree's folder (null: the row is closed).
    this.newFile = null;
    this.newInput = InputState.new({ placeholder: "New file: name or folder/name" });
    this.newInput.on("change", (_e, cx) => { if (this.newFile) this.newFile.error = null; cx.notify(); });
    this.newInput.on("submit", (_e, cx) => this.createFile(cx));
    // A copy the panel is running (xfer.js): {name, done, total, at, of}; null while nothing moves. The token is the
    // Transfer menu this copy opened; only its request comes back to it (several panels can be open, one per slot).
    this.xfer = null; this.xferToken = null;
    this.xferHandled = shared("file-panel.row-action")?.at ?? 0;
    // The upload's fallback for a computer with no working file picker: a row where the file's path is typed.
    this.pick = null; this.focusPick = false;
    this.pickInput = InputState.new({ placeholder: "A file on this computer: /home/…/name.ext" });
    this.pickInput.on("change", (_e, cx) => { if (this.pick) this.pick.error = null; cx.notify(); });
    this.pickInput.on("submit", (_e, cx) => this.submitPick(cx));
    if (checking()) return;
    this.followSpace(cx);
    this.resolveRoot(cx);
    this.refresh(cx);
    cx.timer.every(1000, cx => this.tick(cx));
    // A Transfer menu closes on its own: the request is taken as soon as it is there, not at the next second.
    cx.timer.every(250, cx => this.takeXfer(cx));
    cx.spawn(async cx => {
      for (;;) {
        const c = await nextCommand();
        if (c === "back") this.back(cx);
        else if (c === "show") { run("layout.show", { id: "panel" }); run("layout.select", { stack: "panel-body", child: "files" }); }
        else if (c === "find-in-files") this.openSearch(cx, "files");
        else if (c === "find") this.openFind(cx);
        cx.notify();
      }
    });
  }

  poke(cx) { if (!this.rendering) cx?.notify(); }

  setPrefs(p, cx) {
    Object.assign(this.prefs, p);
    try { localStorage.setItem("file-panel.prefs", JSON.stringify(this.prefs)); } catch {}
    cx?.notify();
  }

  // ---- tree -------------------------------------------------------------------------------

  // The tree's folder before a manual "up": the active space's working folder W. A terminal's folder is taken at its git
  // toplevel, which needs git (resolveRoot, from the tick): until it answers, the last resolved one stands (else W as is).
  location() {
    const space = spaces().find((s) => s.active), loc = workingFolder(space, panes(), home());
    if (!space || !fromTerminal(space, home())) return loc;
    return this.working?.for === JSON.stringify([loc.cwd, loc.on]) ? this.working.loc : this.working?.loc ?? loc;
  }

  // Asks git for the toplevel of the active space's first terminal when its folder changed; the next tick follows it.
  resolveRoot(cx) {
    const space = spaces().find((s) => s.active), loc = workingFolder(space, panes(), home());
    const want = JSON.stringify([loc.cwd, loc.on]);
    if (!space || !fromTerminal(space, home()) || this.working?.for === want || this.workingBusy === want) return;
    this.workingBusy = want;
    cx.spawn(async (cx) => {
      const root = await workingRoot(space, panes(), home(), exec);
      if (this.workingBusy === want) { this.working = { for: want, loc: root }; this.workingBusy = null; }
      this.poke(cx);
    });
  }

  key() { const l = this.location(); return JSON.stringify([this.up ?? l.cwd, l.on]); }

  // Another space became active: swap in its file and lists (an empty preview if it had none).
  followSpace(cx) {
    const id = spaces().find((s) => s.active)?.id ?? null;
    if (!id || id === this.spaceId) return;
    const saved = this.bySpace[id];
    this.spaceId = id;
    this.up = null; this.release();
    this.file = null;
    this.history = (saved?.history ?? []).map((f) => ({ ...f }));
    this.ahead = (saved?.ahead ?? []).map((f) => ({ ...f }));
    if (saved?.file) this.open(saved.file.path, cx, { on: saved.file.on, line: saved.file.line, source: saved.file.source, translated: saved.file.translated, push: false });
    this.poke(cx);
  }

  remember() {
    if (!this.spaceId) return;
    this.bySpace[this.spaceId] = { file: slim(this.file), history: this.history.map(slim), ahead: this.ahead.map(slim), at: Date.now() };
    const keep = Object.entries(this.bySpace).sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0)).slice(0, KEEP);
    this.bySpace = Object.fromEntries(keep);
    try { localStorage.setItem("file-panel.spaces", JSON.stringify(this.bySpace)); } catch {}
  }

  tick(cx) {
    const now = Date.now(), f = this.file;
    if (f && now - this.activeAt > IDLE_HIDE_MS) this.closeFile(cx);
    if (window()?.active === false || this.loading) return;
    this.followSpace(cx);
    this.resolveRoot(cx);
    if (this.key() !== this.ctx?.key || this.dirty || Date.now() > (this.pollAt ?? 0)) this.refresh(cx);
    // The tree moved to another folder (a space switch, "up"): an open search of files follows it; one of the project's
    // terminals follows the active space (runSearch sees whether it changed).
    const s = this.search;
    if (s.open && s.scope === "files" && s.root !== null && s.root !== JSON.stringify([this.ctx?.root, this.ctx?.on ?? null])) this.runSearch(cx);
    else if (s.open && s.scope === "terminals") this.runSearch(cx);
  }

  refresh(cx) {
    const l = this.location(), next = this.key();
    if (next !== this.ctx?.key) {
      // Another working folder drops a manual "up".
      if (this.up && this.upFor !== l.cwd) { this.up = null; return this.refresh(cx); }
      this.ctx?.watch?.cancel();
      const root = this.up ?? l.cwd;
      this.ctx = { key: next, root, on: l.on };
      this.entries = new Map(); this.folders = new Set(); this.marks = {}; this.ignored = new Set(); this.error = null;
      if (this.file && root && this.file.path.startsWith(root + "/")) this.reveal(this.file.path, cx, false);
    }
    const ctx = this.ctx;
    if (!ctx.root) return;
    this.loading = true; this.dirty = false; this.pollAt = Date.now() + 10000;
    cx.spawn(async cx => {
      try {
        if (!ctx.on && !ctx.watching) this.watch(ctx, cx);
        for (const path of ["", ...this.folders]) {
          if (this.ctx !== ctx) return;
          await this.loadFolder(path, ctx);
        }
        const st = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignored=matching"], { cwd: ctx.root, on: ctx.on }).catch(() => null);
        const top = st?.code === 0 ? await exec("git", ["rev-parse", "--show-toplevel"], { cwd: ctx.root, on: ctx.on }).catch(() => null) : null;
        if (this.ctx !== ctx) return;
        // Ignored paths ("!!", an ignored folder once with its trailing slash) are kept apart: the tree dims them and
        // what is under them, and they do not use up the marks' limit.
        const marks = {}, ignored = new Set(), root = top?.stdout.trim();
        const lines = root ? st.stdout.split("\0").filter(Boolean) : [];
        for (const e of lines) if (e.startsWith("!! ") && ignored.size < TOTAL) ignored.add(`${root}/${e.slice(3)}`.replace(/\/$/, ""));
        for (const e of lines.filter((e) => !e.startsWith("!! ")).slice(0, TOTAL)) {
          const xy = e.slice(0, 2), m = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          const abs = `${root}/${e.slice(3)}`;
          marks[abs] = m;
          // Folders show that something inside changed.
          for (let d = dirname(abs); d.length > ctx.root.length && d.startsWith(ctx.root); d = dirname(d)) marks[d] ??= "•";
        }
        this.marks = marks; this.ignored = ignored; this.error = null;
      } catch (e) { if (this.ctx === ctx) this.error = String(e?.message ?? e); }
      finally { if (this.ctx === ctx) this.loading = false; cx.notify(); }
    });
  }

  watch(ctx, cx) {
    ctx.watching = true;
    cx.spawn(async cx => {
      try {
        while (this.ctx === ctx) {
          ctx.watch = watchFolder(ctx.root);
          const paths = await ctx.watch;
          if (this.ctx !== ctx) return;
          if (paths.some(p => !p.includes("/.git/"))) { this.dirty = true; }
          if (this.file && paths.includes(this.file.path)) this.load(this.file, cx, true);
        }
      } catch { ctx.watching = false; }
    });
  }

  async loadFolder(path, ctx) {
    const entries = await directory(path ? `${ctx.root}/${path}` : ctx.root, ctx.on);
    if (this.ctx !== ctx || (path && !this.folders.has(path))) return;
    entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    this.entries.set(path, entries.slice(0, PER_FOLDER));
    this.limited = entries.length > PER_FOLDER;
  }

  toggle(path, cx, open) {
    const ctx = this.ctx;
    if (this.folders.has(path) && open !== true) {
      for (const f of [...this.folders]) if (f === path || f.startsWith(path + "/")) { this.folders.delete(f); this.entries.delete(f); }
    } else if (!this.folders.has(path)) {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, ctx); }
          catch (e) { if (this.ctx === ctx) this.error = String(e?.message ?? e); }
          finally { this.pending.delete(path); this.poke(cx); }
        });
      }
    }
    this.poke(cx);
  }

  // Expand the tree down to a file under the root (and scroll there on the next render).
  reveal(abs, cx, notify = true) {
    const root = this.ctx?.root;
    if (!root || !abs.startsWith(root + "/")) return false;
    const parts = abs.slice(root.length + 1).split("/");
    for (let i = 1; i < parts.length; i++) this.toggle(parts.slice(0, i).join("/"), cx, true);
    this.scrollTo = abs;
    if (notify) this.poke(cx);
    return true;
  }

  // Show a file in the tree: expand its folders and scroll to it. A file outside the tree's folder
  // moves the tree to the file's repo root (or its folder); "back" returns to the working folder.
  showInTree(abs, cx) {
    if (this.reveal(abs, cx)) return;
    const on = this.file?.on ?? this.ctx?.on ?? null;
    cx.spawn(async (cx) => {
      const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: dirname(abs), on }).catch(() => null);
      this.up = top?.code === 0 ? top.stdout.trim() : dirname(abs);
      this.upFor = this.location().cwd;
      this.refresh(cx); // the new root reveals the open file
      this.scrollTo = abs;
      this.poke(cx);
    });
  }

  // A folder link from a terminal: expand it in the tree when it is under the tree's root, else make it the root.
  showFolder(abs, cx) {
    const root = this.ctx?.root;
    if (root && abs === root) return;
    if (root && abs.startsWith(root + "/")) {
      const parts = abs.slice(root.length + 1).split("/");
      for (let i = 1; i <= parts.length; i++) this.toggle(parts.slice(0, i).join("/"), cx, true);
      this.scrollTo = abs;
      this.poke(cx);
      return;
    }
    this.up = abs; this.upFor = this.location().cwd;
    this.refresh(cx);
  }

  goUp(cx) {
    const root = this.ctx?.root;
    if (!root || root === "/") return;
    this.up = dirname(root); this.upFor = this.location().cwd;
    this.refresh(cx);
  }

  // ---- preview ----------------------------------------------------------------------------

  open(path, cx, { line, on, push = true, source, translated } = {}) {
    this.activeAt = Date.now();
    if (push && this.file && this.file.path !== path) { this.history.push(this.file); this.ahead = []; }
    if (this.history.length > 50) this.history.shift();
    const f = { path, on: on ?? this.ctx?.on ?? null, line, text: null, error: null, showRu: Boolean(translated) };
    this.release();
    this.file = f;
    if (source !== undefined) f.source = source;
    if (line && renders(path)) f.source = true; // a line number means the source view
    this.remember();
    this.load(f, cx);
    this.poke(cx);
  }

  release() { this.code?.release(); this.code = null; }

  // × in the preview header and the idle timeout.
  closeFile(cx) { this.release(); if (this.file) this.history.push(this.file); this.file = null; this.remember(); cx.notify(); }

  load(f, cx, reload = false) {
    const kind = previewKind(f.path);
    if (kind === "image") return this.loadImage(f, cx);
    // Not read at all: a large binary would be read whole only to be refused.
    if (kind === "none") { f.error = f.on ? "No preview" : "No preview · Open shows it with the default app"; return; }
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(f.path, { on: f.on });
        if (this.file !== f) return;
        if (text === null) { f.error = "File not found"; return; }
        if (text.includes("\0")) { f.error = "Binary file · no preview"; return; }
        if (reload && text === f.text) return;
        f.truncated = text.length > MAX_TEXT;
        f.text = f.truncated ? text.slice(0, MAX_TEXT) + "\n… (file truncated)" : text;
        f.error = null;
        if (!reload) this.findAt = lineOffset(f.text, f.line);
        if (f.showRu) this.cachedTranslation(f, cx);
        this.makeEditor(f, reload ? this.code?.selected_range() : null);
      } catch (e) { if (this.file === f) f.error = "Cannot preview this file: " + String(e?.message ?? e); }
      finally { cx.notify(); }
    });
  }

  // `image()` reads only from the app folder: a copy there (a new name per path + mtime; a remote image is sent over as
  // base64 first, preview.js previewImage) is shown.
  loadImage(f, cx) {
    cx.spawn(async cx => {
      try {
        const shown = await previewImage(f.path, f.on, { exec, writeTextFile, appHome });
        if (this.file !== f) return;
        f.image = shown;
        f.error = null;
      } catch (e) {
        if (this.file !== f) return;
        const why = String(e?.message ?? e);
        f.error = /^(File not found|Image too large)/.test(why) ? why : "Cannot preview this image: " + why;
      } finally { cx.notify(); }
    });
  }

  // ---- Russian translation of a Markdown file (translate.js): the RU button --------------------------------------
  // Shows the translation in place of the file (always rendered); Original goes back. While qwen works the button spins
  // and the original stays; clicking it then goes back to the original, and the translation still lands in the cache.
  // Only RU and ↻ start qwen; a load (a file reopened, or changed on disk while its translation shows) takes the cache.
  toggleTranslation(f, cx) {
    f.showRu = !f.showRu;
    if (f.showRu && !f.ru) this.translate(f, cx);
    this.remember();
    cx.notify();
  }

  // The file's translation, never a new qwen run: the cache, or the run still working on this text (the file left and
  // reopened). With neither, a translation of an earlier text stays shown, marked out of date (↻ translates again: an
  // agent writing a document saves it many times, and each save must not cost a run); a file with none shows the original.
  cachedTranslation(f, cx) {
    const text = f.text;
    if (this.translations.has(text)) return this.translate(f, cx);
    cx.spawn(async cx => {
      let r = null;
      try { r = await exec("sh", this.translateArgs(f, "cached", text), { timeout: 10000 }); } catch {}
      if (f.text !== text) return;
      if (r?.code === 0 && r.stdout) f.ru = { busy: false, of: text, text: r.stdout };
      else if (!f.ru) { f.showRu = false; this.remember(); }
      cx.notify();
    });
  }

  translateArgs(f, action, text) {
    // A local file goes to qwen by its path; a remote one's path is on another host, so its text (read by the panel) goes.
    const source = f.on ? ["text", text] : ["file", f.path];
    return ["-c", TRANSLATE, "translate", action, PROMPT, `${f.on ?? ""}:${f.path}`, ...source];
  }

  translate(f, cx) {
    const text = f.text;
    if (utf8Bytes(text) > MAX_TRANSLATE_BYTES) {
      f.showRu = false;
      notify({ title: "Not translated", body: `The file is over ${Math.round(MAX_TRANSLATE_BYTES / 1000)} KB: too long to translate in one reply`, level: "warning", timeout: 6000 });
      return;
    }
    const ru = { busy: true, of: text };
    f.ru = ru;
    // The same text coming back while qwen still works on it (another file or space and back) waits for that run.
    let job = this.translations.get(text);
    if (!job) {
      // A new run stops the file's earlier run still working (translate.js): that one ends with STOPPED_EXIT, silently.
      job = exec("sh", this.translateArgs(f, "run", text), { timeout: 600000 }).then((r) => {
        if (r.code === STOPPED_EXIT) throw Object.assign(new Error("stopped by a newer run"), { stopped: true });
        if (r.code === TOOL_CALL_EXIT) throw new Error("qwen tried to use a tool instead of translating; try again");
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim());
        return r.stdout;
      });
      this.translations.set(text, job);
      job.finally(() => this.translations.delete(text)).catch(() => {});
    }
    cx.spawn(async cx => {
      try {
        ru.text = await job;
      } catch (e) {
        if (f.ru === ru) { f.ru = null; f.showRu = false; }
        if (this.file === f && !e?.stopped) notify({ title: "Not translated", body: String(e?.message ?? e).slice(0, 200), level: "warning", timeout: 8000 });
      } finally { ru.busy = false; cx.notify(); }
    });
  }

  // The translation to show: asked for and ready (maybe of an earlier text: outdatedTranslation).
  shownTranslation(f) { return f.showRu && f.ru && !f.ru.busy && f.ru.text != null ? f.ru.text : null; }
  outdatedTranslation(f) { return this.shownTranslation(f) !== null && f.ru.of !== f.text; }

  // `keep`: the selection to carry over (a reload).
  makeEditor(f, keep = null) {
    this.release();
    if (this.showRendered(f)) return;
    const t = theme(), ext = f.path.includes(".") ? f.path.split(".").pop().toLowerCase() : "txt";
    const s = settings(), value = f.text;
    this.code = EditorState.new({
      language: LANG[ext] ?? ext, readonly: true, value, soft_wrap: this.prefs.wrap,
      font_family: s.font_family,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6, heading: t.ansi4, link: t.ansi6 },
    });
    const kept = clampRange(keep, value.length);
    if (kept) this.code.set_selected_range(kept);
    else if (f.line) {
      let at = 0;
      for (let i = 1; i < f.line && at >= 0; i++) at = f.text.indexOf("\n", at) + 1 || -1;
      if (at >= 0) {
        const end = f.text.indexOf("\n", at);
        this.code.set_selected_range({ start: at, end: end < 0 ? f.text.length : end });
      }
    }
    if (this.findOpen) this.selectFind(f); // the match at or after the asked line
  }

  showRendered(f) { return renders(f.path) && this.prefs.rendered && !f.source; }

  // ---- the central window (center.js) -----------------------------------------------------------

  // Why ✎ is off for the open file (the not-editable cases of edit.js), or null.
  editBlock(f) {
    return editBlock({ on: f.on, kind: previewKind(f.path), error: f.error || f.image, loaded: f.text !== null,
      truncated: f.truncated, translated: false });
  }

  // Opens `path` in a file-view pane of the active space's active tab: focuses the pane already showing it, else splits
  // below the tab's file-view pane, else beside its terminal (center.js centerTarget).
  openInCenter(path, on, opts, cx) {
    const tab = spaces().find((s) => s.active)?.tabs.find((x) => x.active)?.id;
    const all = panes(), live = new Set(all.map((p) => p.pane));
    for (const id of [...this.views.keys()]) if (!live.has(id)) this.views.delete(id);
    const key = viewKey(path, on), target = tab && centerTarget(all, tab, key, this.views);
    if (!target) { notify({ title: "No tab to open the file in", body: path, level: "warning", timeout: 6000 }); return; }
    try {
      if (target.focus) { run("pane.focus", { pane: target.focus }); return; }
      run("pane.split", { direction: target.direction, pane: target.split, mod: VIEW_MOD, props: viewProps(path, on, opts) });
    } catch (e) {
      notify({ title: "Cannot open the file", body: String(e?.message ?? e).slice(0, 200), level: "warning", timeout: 8000 });
      return;
    }
    // panes() has no props: remember which file the new pane shows, once it is listed.
    cx.spawn(async (cx) => {
      for (let i = 0; i < 40; i++) {
        const added = addedView(live, panes(), tab);
        if (added) { this.views.set(added, key); return; }
        await cx.sleep(50);
      }
    });
  }

  // + in the header, or "New file here" on a folder row: shows the name row (a plain + keeps the typed name, a folder's
  // menu starts the name inside it).
  askNewFile(cx, inDir = null) {
    this.newFile = { error: null, busy: false };
    if (inDir !== null) this.newInput.set_value(`${inDir}/`);
    this.newInput.focus(); this.focusNew = true;
    cx.notify();
  }

  closeNewFile(cx) { this.newFile = null; this.panelFocus.focus(); cx.notify(); }

  // Enter in the name row: makes the file (and its folders) under the tree's folder, refused when the name exists, then
  // opens it — in the centre to edit here, in the preview on another machine, where nothing edits a file yet.
  createFile(cx) {
    const nf = this.newFile, ctx = this.ctx;
    if (!nf || nf.busy) return;
    let path;
    try { path = newFilePath(ctx?.root, this.newInput.value()); } catch (e) { nf.error = e.message; cx.notify(); return; }
    nf.busy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", ["-c", NEW_FILE, "new", path], { on: ctx.on, timeout: 10000 });
        if (r.code === EXISTS_EXIT) { nf.error = `${short(path)} exists already`; return; }
        if (r.code !== 0) { nf.error = (r.stderr || "").trim() || `Cannot create the file (exit ${r.code})`; return; }
        this.newInput.set_value("");
        this.newFile = null;
        this.dirty = true;
        this.showInTree(path, cx);
        if (ctx.on) this.openAsked(path, cx, { on: ctx.on });
        else this.openInCenter(path, ctx.on, { edit: true }, cx);
      } catch (e) { nf.error = String(e?.message ?? e); }
      finally { nf.busy = false; cx.notify(); }
    });
  }

  newFileRow(t) {
    const nf = this.newFile;
    return this.own(v_flex().id("fp-new-row").h(NEW_ROW_H).flex_none().px(8).py(4).gap(2).border_b(1).border_color(t.border).text_size(12)
      .child(h_flex().gap(4).items_center()
        .child(div().id("fp-new-field").flex_1().min_w(0).h(22).px(6).flex().items_center().rounded(4).border_1().border_color(nf.error ? t.ansi1 : t.accent).cursor_text()
          .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); this.closeNewFile(cx); } })
          .child(Input.new(this.newInput).h_full().text_size(12).text_color(t.foreground)))
        .child(this.button("fp-new-ok", nf.busy ? "…" : "Create", t, cx => this.createFile(cx), { disabled: nf.busy, tip: "Create the file and open it to edit (Enter)" }))
        .child(this.button("fp-new-close", "×", t, cx => this.closeNewFile(cx), { tip: "Cancel (Escape)" })))
      .child(div().text_size(11).text_color(nf.error ? t.ansi1 : t.dim).truncate().child(nf.error || `In ${short(this.ctx?.root) || "-"}`)));
  }

  back(cx) {
    const prev = this.history.pop();
    if (!prev) return;
    if (this.file) this.ahead.push(this.file);
    this.open(prev.path, cx, { on: prev.on, translated: wantsTranslation(prev), push: false });
  }

  forward(cx) {
    const next = this.ahead.pop();
    if (!next) return;
    if (this.file) this.history.push(this.file);
    this.open(next.path, cx, { on: next.on, translated: wantsTranslation(next), push: false });
  }

  // A link inside a rendered Markdown file: relative paths open here, the rest go to the system.
  followLink(url, cx) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !url.startsWith("file:")) { exec("xdg-open", [url]).catch(() => {}); return; }
    let p = url.replace(/^file:\/\/(localhost)?/, "");
    const hash = /#L?(\d+)/.exec(p);
    p = decodeURIComponent(p.replace(/[#?].*$/, ""));
    if (!p) return; // an in-page anchor
    const abs = p.startsWith("/") ? normalize(p) : normalize(`${dirname(this.file.path)}/${p}`);
    if (p.endsWith("/")) { // a folder: show it in the tree
      if (!this.reveal(abs + "/.", cx)) { this.up = abs; this.upFor = this.location().cwd; this.refresh(cx); }
      return;
    }
    this.open(abs, cx, { line: hash ? Number(hash[1]) : undefined, on: this.file.on });
    this.showInTree(abs, cx);
  }

  openExternal(f) {
    const at = f.line ? `${f.path}:${f.line}` : f.path;
    exec("sh", ["-lc", 'command -v code >/dev/null && exec code -g "$1" || exec xdg-open "$2"', "open", at, f.path], { on: f.on }).catch(() => {});
  }

  // The system's default app for the file (an .html opens in the browser): `open` on macOS, the host's
  // explorer from a Linux guest on Windows (xdg-open would find no handler there), xdg-open elsewhere.
  // Asks the Changes panel (git-panel takeRequest) to show this file's diff, then shows that panel.
  openInChanges(f) {
    setShared("git-panel.open", { path: f.path, on: f.on ?? null, at: Date.now() });
    run("layout.select", { stack: "panel-body", child: "changes" });
  }

  openDefault(f) {
    const script = 'f=$1; if [ "$(uname)" = Darwin ]; then exec open "$f"; '
      + 'elif command -v wslpath >/dev/null 2>&1 && command -v explorer.exe >/dev/null 2>&1; then explorer.exe "$(wslpath -w "$f")"; exit 0; '
      + 'else exec xdg-open "$f"; fi';
    exec("sh", ["-c", script, "open", f.path], { timeout: 10000 }).catch(() => {});
  }

  // ---- download and upload (xfer.js; docs/right-panel.md "Download and upload in Files") -------------------------
  // One primitive for both directions and for this computer (`on` = the machine the file lives on, null here), so a local
  // folder is offered the same two actions a remote one is. The bytes move inside a local `sh -c` that calls hc itself:
  // a mod's exec hands text back and hc cuts a command at 8 MiB, so JS only drives the steps (xfer.js).

  // Where a file lies, as a toast words it: the machine's name, then the path with the home folder as ~.
  shown(at) { return `${at.on ? `${at.on} · ` : ""}${short(at.path)}`; }

  // The request a Transfer menu left — only the one this copy's menu wrote, taken as soon as it appears.
  takeXfer(cx) {
    const req = shared("file-panel.row-action");
    if (!req || req.at <= this.xferHandled) return;
    this.xferHandled = req.at;
    if (!this.xferToken || req.token !== this.xferToken) return;
    this.xferToken = null;
    if (req.mode === "download") this.download(req.path, req.on ?? null, cx);
    else if (req.mode === "upload") this.upload(req.path, req.on ?? null, cx);
    else if (req.mode === "new") {
      const rel = relativePath(req.path, this.ctx?.root);
      this.askNewFile(cx, rel && rel !== "." ? rel : "");
    }
  }

  // Takes `path` onto this computer. The system's picker asks for the folder; a box with no picker gets the remembered
  // one (~/Downloads the first time), so a download never dead-ends.
  download(path, on, cx) {
    if (this.xfer) return;
    const name = baseName(path);
    cx.spawn(async (cx) => {
      let dir, note = "";
      try {
        dir = await pickFolder({ prompt: "Save here" });
        if (!dir) return; // cancelled
      } catch {
        dir = this.prefs.downloadDir || `${home()}/Downloads`;
        note = " (no folder picker here, using the remembered folder)";
      }
      this.setPrefs({ downloadDir: dir });
      await this.copyAll([{ name, src: side(path, on), dst: side(`${dir}/${name}`, null) }], "save", cx, note);
    });
  }

  // Puts files from this computer into `dir`, a folder on `on`. No working picker: the row that asks for one path.
  upload(dir, on, cx) {
    if (this.xfer || this.pick) return;
    cx.spawn(async (cx) => {
      let files;
      try { files = await pickFiles({ multiple: true, prompt: "Upload" }); } catch { this.askLocalPath(dir, on, cx); return; }
      if (!files?.length) return;
      this.setPrefs({ uploadDir: dirname(files[0]) });
      await this.copyAll(files.map((p) => ({ name: baseName(p), src: side(p, null), dst: side(`${dir}/${baseName(p)}`, on) })), "upload", cx);
    });
  }

  // One file after another (hc carries a single file at a time anyway). The first failure ends the batch with its reason;
  // what was copied before it stays where it landed.
  async copyAll(jobs, kind, cx, note = "") {
    const done = [];
    for (let i = 0; i < jobs.length; i++) {
      const job = jobs[i];
      this.xfer = { name: job.name, done: 0, total: 0, at: i + 1, of: jobs.length };
      cx.notify();
      try {
        done.push(await runXfer(job.src, job.dst, { exec }, { onStep: (bytes, total) => { this.xfer.done = bytes; this.xfer.total = total; cx.notify(); } }));
      } catch (e) {
        this.xfer = null;
        notify({ title: `Cannot ${kind} ${job.name}`, body: String(e?.message ?? e).slice(0, 300), level: "warning", timeout: 9000 });
        cx.notify();
        return;
      }
    }
    this.xfer = null;
    this.dirty = true; // a file that arrived shows in the tree
    const one = done.length === 1, at = side(done[0].path, jobs[0].dst.on);
    notify({
      title: `${kind === "save" ? "Saved" : "Uploaded"} ${one ? baseName(at.path) : `${done.length} files`}${note}`,
      body: one ? `${bytesLabel(done[0].bytes)} → ${this.shown(at)}` : done.map((r) => baseName(r.path)).join(", "),
      level: "info", timeout: 7000,
    });
    cx.notify();
  }

  // The header's line while a copy runs: what is moving and how far it got.
  xferLine(t) {
    const x = this.xfer, of = x.of > 1 ? `${x.at}/${x.of} · ` : "";
    return div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).tooltip(`${of}${x.name}`)
      .child(`${of}${x.name} · ${x.total ? `${bytesLabel(x.done)} / ${bytesLabel(x.total)}` : "…"}`);
  }

  // A computer whose file picker does not open: the `+` row's pattern, the path typed instead.
  askLocalPath(dir, on, cx) {
    this.pick = { dir, on, error: null, busy: false };
    this.pickInput.set_value("");
    this.focusPick = true;
    cx.notify();
  }

  closePick(cx) { this.pick = null; this.panelFocus.focus(); cx.notify(); }

  submitPick(cx) {
    const p = this.pick;
    if (!p || p.busy) return;
    const path = this.pickInput.value().trim().replace(/^~/, home());
    if (!path.startsWith("/")) { p.error = "Type the file's whole path on this computer"; cx.notify(); return; }
    p.busy = true;
    cx.spawn(async (cx) => {
      try {
        if ((await sizeOf(side(path), { exec })) === null) { p.error = `There is no such file here: ${short(path)}`; return; }
        this.setPrefs({ uploadDir: dirname(path) });
        this.pick = null;
        await this.copyAll([{ name: baseName(path), src: side(path, null), dst: side(`${p.dir}/${baseName(path)}`, p.on) }], "upload", cx);
      } catch (e) { p.error = String(e?.message ?? e).slice(0, 200); }
      finally { p.busy = false; cx.notify(); }
    });
  }

  pickRow(t) {
    const p = this.pick;
    return this.own(v_flex().id("fp-pick-row").h(NEW_ROW_H).flex_none().px(8).py(4).gap(2).border_b(1).border_color(t.border).text_size(12)
      .child(h_flex().gap(4).items_center()
        .child(div().id("fp-pick-field").flex_1().min_w(0).h(22).px(6).flex().items_center().rounded(4).border_1().border_color(p.error ? t.ansi1 : t.accent).cursor_text()
          .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); this.closePick(cx); } })
          .child(Input.new(this.pickInput).h_full().text_size(12).text_color(t.foreground)))
        .child(this.button("fp-pick-ok", p.busy ? "…" : "Upload", t, cx => this.submitPick(cx), { disabled: p.busy, tip: "Copy that file into the folder (Enter)" }))
        .child(this.button("fp-pick-close", "×", t, cx => this.closePick(cx), { tip: "Cancel (Escape)" })))
      .child(div().text_size(11).text_color(p.error ? t.ansi1 : t.dim).truncate().child(p.error || `Into ${this.shown(side(p.dir, p.on))}`)));
  }

  // Right-click on a tree row: the copy menu, with the path from the git repository root that holds it (asked in the
  // item's folder, on its machine), else from the Files root; plus Transfer, which copies the file or fills the folder.
  copyMenu(abs, event, _cx, dir = false) {
    const ctx = this.ctx;
    if (!ctx?.root) return;
    // The token ties the menu's request to this copy; a file is saved, a folder is what files are uploaded into.
    this.xferToken = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const actions = rowActions(dir ? { dir: abs, on: ctx.on ?? null } : { file: abs, on: ctx.on ?? null });
    openCopyMenu({ groups: [...pathMenu(abs, ctx.root).groups, ...actions] }, event, { resolve: { abs, on: ctx.on ?? null }, token: this.xferToken });
  }

  // In the popup copy: the path from the git repository that holds the item (asked in its folder), else the Files root.
  resolveMenuRoot(cx) {
    const r = props()?.resolve;
    if (!r) return;
    cx.spawn(async (cx) => {
      const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: dirname(r.abs), on: r.on }).catch(() => null);
      if (top?.code === 0 && top.stdout.trim()) { this.menu = pathMenu(r.abs, top.stdout.trim()); cx.notify(); }
    });
  }

  // ---- search in the project's files or terminals (search.js) -------------------------------
  // Files: rg in the tree's root on its machine. Terminals: `hc read` of each, matched here. The results take the tree's
  // place while the field has a query.

  // Shows the field (the code view's one-line selection as the query) with its text selected, and expands a hidden tree.
  // `scope` (a key or the panel-tabs request) chooses where it searches; ⌕ keeps the last one. A terminal's key keeps
  // the last query: the code view's selection is not what the person was looking at then.
  openSearch(cx, scope = this.search.scope) {
    this.search.scope = scope;
    const f = scope === "files" ? this.file : null, range = f?.text != null && this.code && this.shownTranslation(f) === null ? this.code.selected_range() : null;
    const picked = range && range.end > range.start ? f.text.slice(range.start, range.end) : "";
    if (picked && !picked.includes("\n")) this.searchInput.set_value(picked);
    this.search.open = true;
    if (this.prefs.collapsed === "tree") this.setPrefs({ collapsed: null });
    this.searchInput.set_selected_range({ start: 0, end: this.searchInput.value().length });
    this.searchInput.focus(); this.focusSearch = true; // again once the field is drawn
    this.runSearch(cx, scope !== "files"); // a terminal's text changes all the time: a key reads it again
    this.poke(cx); // also from draw (a panel-tabs request)
  }

  // A click on the scope switch: that scope searches the shared query again (its earlier answer shows meanwhile).
  setScope(scope, cx) {
    this.search.scope = scope;
    this.searchInput.focus();
    this.runSearch(cx, true);
    cx.notify();
  }

  scoped() { return this.search.scopes[this.search.scope]; }

  // Escape or ×: the tree comes back; the query and its results stay for the next open.
  closeSearch(cx) {
    this.search.open = false;
    this.panelFocus.focus();
    cx.notify();
  }

  // Each keystroke restarts the wait; only the last one's timer runs the search.
  searchTyped(cx) {
    const typed = ++this.search.typed;
    cx.timer.after(SEARCH_DELAY, (cx) => { if (typed === this.search.typed) this.runSearch(cx); });
    cx.notify();
  }

  toggleSearch(name, cx) {
    this.search[name] = !this.search[name];
    this.runSearch(cx);
    cx.notify();
  }

  // Runs the search in the current scope unless its last run searched the same (Enter forces a fresh run). An older
  // run's answer is dropped.
  runSearch(cx, force = false) {
    if (this.search.scope !== "files") return this.runTerminalSearch(cx, force);
    const s = this.search, r = s.scopes.files, ctx = this.ctx, query = this.searchInput.value();
    if (!s.open || !ctx?.root) return;
    const root = JSON.stringify([ctx.root, ctx.on ?? null]), key = JSON.stringify([root, query, s.matchCase, s.regex]);
    if (!force && key === r.key) return;
    r.key = key; s.root = root;
    const run = ++r.run;
    if (!query) { r.result = null; r.busy = false; this.poke(cx); return; }
    r.busy = true;
    const opts = { matchCase: s.matchCase, regex: s.regex };
    cx.spawn(async (cx) => {
      let res;
      try {
        res = searchOutcome(await exec("sh", searchArgs(query, opts), { cwd: ctx.root, on: ctx.on, timeout: SEARCH_TIMEOUT }));
      } catch (e) {
        res = { files: [], count: 0, cut: false, warning: null, error: `Search failed: ${String(e?.message ?? e)}` };
      }
      if (run !== r.run) return;
      res.files.sort((a, b) => a.path.localeCompare(b.path)); // rg answers in its threads' order
      // The marked line parts, once per answer: a render only draws them.
      for (const file of res.files) for (const m of file.matches) m.segments = lineSegments(m.text, query, opts);
      Object.assign(res, { root: ctx.root, on: ctx.on ?? null });
      r.result = res; r.busy = false; r.folded = new Set();
      cx.notify();
    });
    this.poke(cx);
  }

  // The terminal scopes: each terminal's screen and kept history (`hc read`), TERMINAL_PARALLEL at a time and
  // TERMINAL_TIMEOUT each; one that fails or does not answer is listed as "no answer". Its lines are matched here as
  // they arrive (the text is not kept), at most MAX_MATCHES in all. A newer run makes the older one stop reading.
  runTerminalSearch(cx, force = false) {
    const s = this.search, scope = s.scope, r = s.scopes[scope], query = this.searchInput.value();
    if (!s.open) return;
    const space = scope === "terminals" ? spaces().find((x) => x.active)?.id ?? null : null;
    const key = JSON.stringify([scope, space, query, s.matchCase, s.regex]);
    if (!force && key === r.key) return;
    r.key = key;
    const run = ++r.run, opts = { matchCase: s.matchCase, regex: s.regex };
    if (!query) { r.result = null; r.busy = false; this.poke(cx); return; }
    const invalid = regexError(query, opts);
    if (invalid) { r.result = { files: [], count: 0, cut: false, silent: 0, warning: null, error: invalid }; r.busy = false; this.poke(cx); return; }
    const list = scopeTerminals(scope, { spaces: spaces(), panes: panes(), docks: shared("panel-shell.dock") ?? {}, terminals: terminals() });
    r.busy = true;
    cx.spawn(async (cx) => {
      const reads = await mapLimit(list, TERMINAL_PARALLEL, async (term) => {
        if (run !== r.run) return null;
        try {
          const out = await withTimeout(hc(["read", term.address, "--lines", String(TERMINAL_LINES)]), TERMINAL_TIMEOUT, (ms) => cx.sleep(ms));
          if (out.code !== 0) throw new Error(out.stderr.trim() || `hc read exited with ${out.code}`);
          return { ...term, ...await matchText(out.stdout, query, opts, MAX_MATCHES, () => cx.sleep(0)) };
        } catch (e) { return { ...term, silent: true, why: String(e?.message ?? e) }; }
      });
      if (run !== r.run) return;
      const res = terminalGroups(reads, MAX_MATCHES);
      for (const group of res.files) for (const m of group.matches) m.segments = lineSegments(m.text, query, opts);
      Object.assign(res, { terms: new Map(list.map((t) => [t.address, t])), listed: list.length, error: null, warning: null });
      r.result = res; r.busy = false; r.folded = new Set();
      cx.notify();
    });
    this.poke(cx);
  }

  // A click on a terminal's matching line: show that terminal and open its find bar (terminal.search takes no query, so
  // it is typed there again; the clipboard is not touched). In the active space `pane.focus {terminal}` (it prefers a
  // shown layout block, so a dock terminal works too); in another space an agent goes through `agent.focus` (it shows the
  // agent's space), another terminal through `space.select` first; a terminal with no place (a parked one, a
  // sub-agent) only through `agent.focus`. A failed focus falls back to `agent.focus`.
  focusTerminal(term, cx) {
    const here = term.space !== null && term.space === spaces().find((x) => x.active)?.id;
    cx.spawn(async (cx) => {
      try {
        if (here) run("pane.focus", { terminal: term.address });
        else if (term.agent || term.space === null) run("agent.focus", { terminal: term.address });
        else {
          run("space.select", { id: term.space });
          await cx.sleep(150); // the space's panes and dock are drawn first
          run("pane.focus", { terminal: term.address });
        }
      } catch {
        try { run("agent.focus", { terminal: term.address }); }
        catch (e) { notify({ title: "Cannot show this terminal", body: String(e?.message ?? e).slice(0, 200), level: "warning", timeout: 6000 }); return; }
      }
      await cx.sleep(50);
      try { run("terminal.search"); } catch {}
    });
  }

  // ---- find in the open file (search.js findOffsets) ----------------------------------------

  // What the shown view finds in: the code view and Markdown source (the editor's text), rendered Markdown, the RU
  // translation; null for rendered HTML, an image or no text.
  findTarget(f, rendered) {
    if (!f || f.error || f.image || f.text == null) return null;
    const ru = this.shownTranslation(f);
    if (ru !== null) return { view: "ru", text: ru };
    if (rendered) return HTML.test(f.path) ? null : { view: "md", text: f.text };
    return this.code ? { view: "code", text: f.text } : null;
  }

  // {view, matches, index} of the shown view, computed again only when the file, its text, the view or the query change.
  findState(f, rendered = this.showRendered(f)) {
    const target = this.findTarget(f, rendered);
    if (!target) return null;
    const query = this.findInput.value(), c = this.findCache;
    if (!c || c.path !== f.path || c.view !== target.view || c.query !== query || c.text !== target.text)
      this.findCache = { path: f.path, view: target.view, text: target.text, query, matches: findOffsets(target.text, query) };
    const matches = this.findCache.matches;
    return { view: target.view, matches, index: matchAt(matches, this.findAt) };
  }

  // The code view selects the current match (a rendered view paints it instead, in previewBody).
  selectFind(f) {
    if (!f || !this.findOpen || !this.code) return;
    const st = this.findState(f);
    if (st?.view === "code" && st.index >= 0) this.code.set_selected_range({ start: st.matches[st.index].start, end: st.matches[st.index].end });
  }

  // The command does nothing without an open text file; the header's ⌕ opens the row anyway (it says when this view
  // has no find).
  openFind(cx, always = false) {
    const f = this.file;
    if (!f || (!always && (previewKind(f.path) !== "text" || f.error))) return;
    this.findOpen = true;
    if (this.prefs.collapsed === "preview") this.setPrefs({ collapsed: null });
    this.findInput.set_selected_range({ start: 0, end: this.findInput.value().length });
    this.findInput.focus(); this.focusFind = true;
    this.selectFind(f);
    cx.notify();
  }

  closeFind(cx) {
    this.findOpen = false;
    this.panelFocus.focus();
    cx.notify();
  }

  // Enter / ↓ (step 1), Shift+Enter / ↑ (step -1), wrapping around.
  findStep(step, cx) {
    const f = this.file, st = f && this.findState(f);
    if (!st?.matches.length) return;
    this.findAt = st.matches[stepMatch(st.matches.length, st.index, step)].start;
    this.selectFind(f);
    cx.notify();
  }

  // A press anywhere in the panel gives it the keyboard, except one in a field, the code view or a rendered text
  // (they take the keyboard themselves and mark the press with ownPress first: inner handlers run before the root's).
  pressed(e) {
    const own = this.ownPress;
    this.ownPress = null;
    if (!own || own.x !== e.position.x || own.y !== e.position.y) this.panelFocus.focus();
  }

  // Marks a press as taken by an element that focuses itself (see pressed()).
  own(el) { return el.on_mouse_down("left", (e) => { this.ownPress = e.position; }); }

  // ---- render -----------------------------------------------------------------------------

  button(id, label, t, fn, { tip, active, disabled } = {}) {
    return div().id(id).h(22).px(7).flex().flex_none().items_center().rounded(5).text_size(11)
      .text_color(disabled ? t.dim : active ? t.foreground : t.muted).when(Boolean(active), e => e.bg(t.raised))
      .when(!disabled, e => e.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => fn(cx)))
      .when(Boolean(tip), e => e.tooltip(tip)).child(label);
  }

  // `dim`: the folder these rows are in is ignored by git, so they are too.
  rows(prefix, depth, out, t, dim = false) {
    if (out.length >= TOTAL || depth > 40) return out;
    const root = this.ctx.root;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, abs = `${root}/${path}`;
      const open = this.folders.has(path), mark = this.marks[abs], sel = this.file?.path === abs, ignored = dim || this.ignored.has(abs);
      if (abs === this.scrollTo) this.scrollIdx = out.length;
      out.push(h_flex().id(`fp-${path}`).h(24).flex_none().pl(6 + depth * 14).pr(8).gap(6).items_center().rounded(5).cursor_pointer()
        .when(sel, e => e.bg(t.raised).text_color(t.foreground)).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => entry.dir ? this.toggle(path, cx) : this.openAsked(abs, cx, { on: this.ctx.on }))
        .on_mouse_down("right", (e, cx) => { cx.stop_propagation(); this.copyMenu(abs, e, cx, entry.dir); })
        .child(entry.dir ? svg(`mods/file-panel/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/file-panel/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(entry.dir && !ignored ? t.muted : t.dim))
        .child(div().flex_1().min_w(0).truncate().text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : mark && mark !== "•" ? t.ansi3 : ignored ? t.dim : t.foreground)
          .when(ignored, e => e.tooltip("Ignored by git")).child(entry.name))
        .when(Boolean(mark), e => e.child(div().flex_none().text_size(10).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : mark === "•" ? t.dim : t.ansi3).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t, ignored);
    }
    return out;
  }

  // Above the field: the scope switch, Files | Project terminals | All terminals. A press here keeps the keyboard in
  // the field.
  scopeSwitch(t) {
    const s = this.search;
    return this.own(h_flex().id("fp-search-scope").h(30).flex_none().px(8).items_center().border_b(1).border_color(t.border)
      .child(h_flex().p(2).gap(2).rounded(6).border_1().border_color(t.border).items_center()
        .children(SCOPES.map(([id, label]) => this.button(`fp-scope-${id}`, label, t, cx => this.setScope(id, cx), { active: s.scope === id, tip: SCOPE_TIPS[id] })))));
  }

  // The search field row: the query, Aa (match case; off: smart case), .* (regex; off: literal), ×. A press here keeps
  // the keyboard in the field.
  searchField(t) {
    const s = this.search;
    return this.own(h_flex().id("fp-search-row").h(30).flex_none().px(8).gap(4).items_center().border_b(1).border_color(t.border).text_size(12)
      .child(div().id("fp-search-field").flex_1().min_w(0).h(22).px(6).flex().items_center().rounded(4).border_1().border_color(t.accent).cursor_text()
        .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); this.closeSearch(cx); } })
        .child(Input.new(this.searchInput).h_full().text_size(12).text_color(t.foreground)))
      .child(this.button("fp-search-case", "Aa", t, cx => this.toggleSearch("matchCase", cx), { active: s.matchCase, tip: s.matchCase ? "Match case (on)" : "Match case (off: case-insensitive unless the query has a capital)" }))
      .child(this.button("fp-search-regex", ".*", t, cx => this.toggleSearch("regex", cx), { active: s.regex, tip: s.regex ? "Regular expression (on)" : "Regular expression (off: plain text)" }))
      .child(this.button("fp-search-close", "×", t, cx => this.closeSearch(cx), { tip: "Close the search (Escape)" })));
  }

  // The results in the tree's place: a row per file (its path from the root, the match count; a click folds it) and a
  // row per matching line (its number, the line with the match marked; a click opens the file at that line).
  // At most MAX_ROWS rows are drawn: a long plain child list overruns the render budget.
  searchResults(t) {
    const s = this.search, sc = this.scoped(), res = sc.result, hint = (text, color = t.dim) => div().px(8).py(4).text_size(11).text_color(color).child(text);
    const out = [], files = s.scope === "files";
    if (!res) return [hint(!files ? "Reading terminals…" : this.ctx?.root ? "Searching…" : "No folder")]; // the first run is waiting or working
    if (res.error) {
      out.push(...res.error.split("\n").slice(0, 12).map((l, i) => div().id(`fs-err-${i}`).px(8).text_size(11).text_color(t.ansi1).child(l || " ")));
      return out;
    }
    const groups = res.files.length - (res.silent ?? 0), unit = files ? ["file", "files"] : ["terminal", "terminals"];
    out.push(hint(`${res.count} ${res.count === 1 ? "match" : "matches"} in ${groups} ${unit[groups === 1 ? 0 : 1]}${res.cut ? ` (first ${MAX_MATCHES})` : ""}`
      + `${!files ? ` · ${res.listed} read${res.silent ? `, ${res.silent} no answer` : ""}` : ""}${sc.busy ? " · searching…" : ""}`, t.muted));
    if (res.warning) out.push(hint(res.warning, t.ansi3));
    const { rows, hidden } = resultRows(res.files, sc.folded, MAX_ROWS);
    if (!files) return [...out, ...this.terminalRows(rows, res, t), ...(hidden > 0 ? [this.hiddenHint(hidden, hint)] : [])];
    rows.forEach((r, i) => {
      const abs = `${res.root}/${r.path}`;
      if (r.kind === "file") {
        out.push(h_flex().id(`fs-${i}`).h(24).flex_none().px(6).gap(6).items_center().rounded(5).cursor_pointer().hover(st => st.bg(t.hover))
          .on_click((_e, cx) => this.fold(r.path, cx))
          .child(svg(`mods/file-panel/chevron-${r.folded ? "right" : "down"}.svg`).size(12).flex_none().text_color(t.dim))
          .child(svg("mods/file-panel/file.svg").size(14).flex_none().text_color(t.dim))
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).tooltip(abs).child(r.path))
          .child(div().flex_none().text_size(10).text_color(t.dim).child(String(r.count))));
        return;
      }
      const m = r.match, sel = this.file?.path === abs && this.file?.line === m.line;
      out.push(this.matchRow(`fs-${i}`, m, sel, t, cx => this.openAsked(abs, cx, { line: m.line, on: res.on })));
    });
    if (hidden > 0) out.push(this.hiddenHint(hidden, hint));
    return out;
  }

  fold(path, cx) {
    const folded = this.scoped().folded;
    if (folded.has(path)) folded.delete(path); else folded.add(path);
    cx.notify();
  }

  hiddenHint(hidden, hint) { return hint(`${hidden} more ${hidden === 1 ? "row" : "rows"} not shown (the list draws ${MAX_ROWS}): fold groups or narrow the query`); }

  // One matching line: its number, the line with the matches marked.
  matchRow(id, m, sel, t, click) {
    return h_flex().id(id).h(22).flex_none().pl(24).pr(8).gap(8).items_center().rounded(5).cursor_pointer().overflow_hidden()
      .when(sel, e => e.bg(t.raised)).hover(st => st.bg(t.hover))
      .on_click((_e, cx) => click(cx))
      .child(div().flex_none().min_w(28).text_size(11).text_color(t.dim).child(String(m.line)))
      .child(h_flex().flex_1().min_w(0).overflow_hidden().text_color(t.muted).children((m.segments ?? []).map(seg =>
        div().flex_none().whitespace_nowrap().when(seg.hit, e => e.bg(t.selection).rounded(2).text_color(t.foreground)).child(seg.text))));
  }

  // The terminal scopes' rows: per terminal its place and program (a click folds it) or "no answer", then its matching
  // lines (the line number counts from the oldest kept line; a click shows the terminal and opens its find bar).
  terminalRows(rows, res, t) {
    const s = this.search, groups = new Map(res.files.map((g) => [g.path, g]));
    return rows.map((r, i) => {
      const g = groups.get(r.path), term = res.terms.get(r.path);
      if (r.kind === "file") return h_flex().id(`fs-${i}`).h(24).flex_none().px(6).gap(6).items_center().rounded(5)
        .when(!g.silent, e => e.cursor_pointer().hover(st => st.bg(t.hover)).on_click((_e, cx) => this.fold(r.path, cx)))
        .child(g.silent ? div().w(12).flex_none() : svg(`mods/file-panel/chevron-${r.folded ? "right" : "down"}.svg`).size(12).flex_none().text_color(t.dim))
        .child(div().flex_1().min_w(0).truncate().text_color(g.silent ? t.dim : t.foreground).tooltip(r.path).child(g.title))
        .child(g.silent ? div().flex_none().text_size(10).text_color(t.ansi3).tooltip(g.why || "no answer").child("no answer")
          : div().flex_none().text_size(10).text_color(t.dim).child(String(r.count)));
      const m = r.match, pick = `${r.path}:${m.line}`;
      return this.matchRow(`fs-${i}`, m, s.picked === pick, t, cx => { s.picked = pick; this.focusTerminal(term, cx); cx.notify(); });
    });
  }

  treeView(t, h) {
    const root = this.ctx?.root;
    this.scrollIdx = null;
    const searching = this.search.open && this.searchInput.value() !== "";
    const rows = searching ? this.searchResults(t) : root ? this.rows("", 0, [], t) : [];
    // Scroll once the row exists (its folders may still be loading).
    if (this.scrollTo && this.scrollIdx != null) { this.treeScroll.scroll_to_item(this.scrollIdx); this.scrollTo = null; }
    return v_flex().flex_none().when(h != null, e => e.h(h)).when(h == null, e => e.flex_1()).min_h(0)
      .child(h_flex().h(30).flex_none().px(8).gap(4).items_center().border_b(1).border_color(t.border).text_size(12)
        .child(this.button("fp-up", "↑", t, cx => this.goUp(cx), { tip: "Parent folder", disabled: !root || root === "/" }))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).tooltip(root || "-").child(short(root) || "No folder"))
        .when(Boolean(this.up), e => e.child(this.button("fp-follow", "back", t, cx => { this.up = null; this.refresh(cx); }, { tip: "Back to the space's working folder" })))
        .child(this.button("fp-search", "⌕", t, cx => this.openSearch(cx), { active: this.search.open, tip: "Search in files or terminals (Ctrl+Shift+F)" }))
        .child(this.button("fp-collapse", "⊟", t, cx => { this.folders.clear(); for (const k of [...this.entries.keys()]) if (k) this.entries.delete(k); cx.notify(); }, { tip: "Collapse all" }))
        .child(this.button("fp-refresh", "⟳", t, cx => this.refresh(cx), { tip: "Refresh" })))
      .when(this.search.open, e => e.child(this.scopeSwitch(t)).child(this.searchField(t)))
      .child(searching ? v_flex().id("fp-search-results").flex_1().min_h(0).overflow_y_scrollbar().p(4).text_size(12).children(rows)
        : v_flex().id("fp-tree").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.treeScroll).p(4).text_size(12).children(rows)
        .when(Boolean(this.error) || !this.entries.get("")?.length, e => e.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : root ? "No files" : "No folder"))))
        .when(Boolean(this.limited), e => e.child(div().p(8).text_size(11).text_color(t.dim).child("Folders show up to 500 entries"))));
  }

  previewBody(f, t, rendered, found) {
    const s = settings(), hint = (text) => div().p(12).text_size(12).text_color(t.dim).child(text);
    // Find in a rendered Markdown view: every match painted (a window of them in a huge list), the current one in accent.
    const paint = (view) => {
      if (found?.view === "md" || found?.view === "ru") for (const m of paintWindow(found.matches, found.index)) view = view.highlight_range(m.start, m.end, m.current ? t.accent : t.selection);
      return view;
    };
    if (f.error) return hint(f.error);
    // An image fits the panel's width at its own aspect ratio; a tall one scrolls.
    if (f.image) return v_flex().id("fp-image").flex_1().min_h(0).overflow_y_scrollbar().p(10).child(image(f.image).w_full());
    if (f.text === null) return hint("Loading…");
    const link = (url, cx) => this.followLink(url, cx);
    const ru = this.shownTranslation(f);
    if (ru !== null) return this.own(v_flex().id("fp-ru").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10).text_size(13)
      .child(paint(TextView.markdown(`fp-ru-${f.path}`, ru).selectable(true).on_link_click(link))));
    if (rendered) return this.own(v_flex().id("fp-md").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10).text_size(13)
      .child(HTML.test(f.path) ? TextView.html(`fp-html-${f.path}`, withoutCode(f.text)).selectable(true).on_link_click(link)
        : paint(TextView.markdown(`fp-md-${f.path}`, f.text).selectable(true).on_link_click(link))));
    if (this.code) return this.own(v_flex().id("fp-code").flex_1().min_h(0)
      .child(Editor.new(this.code).font_family(s.font_family).text_size(Math.max(11, (s.font_size ?? 14) - 2)).flex_1().min_h(0)));
    return hint("…");
  }

  previewView(t) {
    const f = this.file, rendered = this.showRendered(f), what = MD.test(f.path) ? "Markdown" : "HTML";
    const ruShown = this.shownTranslation(f) !== null, ruBusy = Boolean(f.showRu && f.ru?.busy), ruOld = this.outdatedTranslation(f);
    const name = f.path.split("/").pop(), dir = short(dirname(f.path));
    const found = this.findOpen ? this.findState(f, rendered) : null;
    const kind = previewKind(f.path), blocked = kind === "text" ? this.editBlock(f) : null;
    return v_flex().flex_1().min_h(0)
      .child(h_flex().h(30).flex_none().px(8).gap(4).items_center().border_b(1).border_color(t.border).text_size(12)
        .child(this.button("fp-back", "←", t, cx => this.back(cx), { tip: "Back", disabled: !this.history.length }))
        .child(this.button("fp-fwd", "→", t, cx => this.forward(cx), { tip: "Forward", disabled: !this.ahead.length }))
        .child(div().flex_none().font_semibold().max_w(240).truncate().child(name))
        .when(Boolean(f.line), e => e.child(div().flex_none().text_color(t.ansi4).child(`:${f.line}`)))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).tooltip(f.path || "-").child(dir))
        .when(renders(f.path) && !ruShown, e => e.child(this.button("fp-mode", rendered ? "Source" : "Rendered", t, cx => {
          f.source = rendered;
          if (!rendered) this.setPrefs({ rendered: true });
          this.makeEditor(f); this.remember(); cx.notify();
        }, { tip: rendered ? `Show the ${what} source` : `Render the ${what}` })))
        .when(MD.test(f.path) && f.text !== null && !f.error, e => e.child(this.button("fp-ru",
          ruBusy ? h_flex().gap(4).items_center().child(svg("mods/workspace-chrome/spinner.svg").size(11).spin(900)).child("RU")
            : ruShown ? "Original" : "RU", t, cx => this.toggleTranslation(f, cx),
          { active: ruShown, tip: ruBusy ? "Translating with Qwen… click to show the original" : ruShown ? "Show the original" : "Translate into Russian (Qwen Code; kept only in a temp cache)" })))
        .when(ruOld, e => e.child(this.button("fp-ru-again", "↻", t, cx => { this.translate(f, cx); cx.notify(); },
          { tip: "The file changed after this translation: translate it again" })))
        .when(!rendered && !ruShown && previewKind(f.path) === "text", e => e.child(this.button("fp-wrap", "Wrap", t, cx => { this.setPrefs({ wrap: !this.prefs.wrap }); this.code?.set_soft_wrap(this.prefs.wrap); cx.notify(); }, { active: this.prefs.wrap, tip: "Wrap long lines" })))
        .when(kind === "text", e => e.child(this.button("fp-edit", "✎", t, cx => this.openInCenter(f.path, f.on, { line: f.line, edit: true }, cx),
          { disabled: Boolean(blocked), tip: blocked || "Edit in the central window, beside the terminal" })))
        .when(kind === "image" && Boolean(f.image), e => e.child(this.button("fp-expand", "⤢", t, cx => this.openInCenter(f.path, f.on, {}, cx),
          { tip: "Open at full size in the central window" })))
        .child(this.button("fp-find", "⌕", t, cx => this.openFind(cx, true), { active: this.findOpen, tip: "Find in this file (Ctrl+F)" }))
        .child(this.button("fp-changes", "Changes", t, () => this.openInChanges(f), { tip: "Show this file's changes in Changes" }))
        .child(this.button("fp-reveal", "⌖", t, cx => this.showInTree(f.path, cx), { tip: "Show in the tree" }))
        .child(this.button("fp-save", "↓", t, cx => this.download(f.path, f.on ?? null, cx), { disabled: Boolean(this.xfer),
          tip: this.xfer ? "A copy is running" : f.on ? `Save ${baseName(f.path)} on this computer (it is on ${f.on})` : `Copy ${baseName(f.path)} into another folder here` }))
        .when(!f.on, e => e.child(this.button("fp-open", "Open", t, () => this.openDefault(f), { tip: "Open with the default app (an .html in the browser, an image in the viewer)" })))
        .child(this.button("fp-ext", "↗", t, () => this.openExternal(f), { tip: "Open in VS Code (code -g)" }))
        .child(this.button("fp-close", "×", t, cx => this.closeFile(cx), { tip: "Close the preview" })))
      .when(this.findOpen, e => e.child(this.findRow(t, found)))
      .child(this.previewBody(f, t, rendered, found));
  }

  // Under the preview header: the query, n/m, ↑ ↓ and ×; Enter / Shift+Enter next / previous, Escape closes. A view
  // without find (rendered HTML, an image) says so. A press here keeps the keyboard in the field.
  findRow(t, found) {
    const query = this.findInput.value(), count = found?.matches.length ?? 0;
    const position = !query ? "" : count ? `${found.index + 1}/${count}${count >= MAX_FIND ? "+" : ""}` : "0/0";
    return this.own(h_flex().id("fp-find-row").h(30).flex_none().px(8).gap(4).items_center().border_b(1).border_color(t.border).text_size(12)
      .child(div().id("fp-find-field").flex_1().min_w(0).h(22).px(6).flex().items_center().rounded(4).border_1().border_color(t.accent).cursor_text()
        .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); this.closeFind(cx); } })
        .child(Input.new(this.findInput).h_full().text_size(12).text_color(t.foreground)))
      .when(Boolean(found), e => e
        .child(div().flex_none().min_w(40).text_size(11).text_color(query && !count ? t.ansi1 : t.muted).child(position))
        .child(this.button("fp-find-prev", "↑", t, cx => this.findStep(-1, cx), { tip: "Previous match (Shift+Enter)", disabled: !count }))
        .child(this.button("fp-find-next", "↓", t, cx => this.findStep(1, cx), { tip: "Next match (Enter)", disabled: !count })))
      .when(!found, e => e.child(div().flex_none().text_size(11).text_color(t.dim).child("No find in this view")))
      .child(this.button("fp-find-close", "×", t, cx => this.closeFind(cx), { tip: "Close (Escape)" })));
  }

  // ---- divider: the only thing that moves the split or collapses a side ----------------------

  // The height the tree and the preview share: the panel minus its border, header (and the new file's or the picked
  // file's row) and the divider.
  room() { return this.h - 2 - HEADER_H - (this.newFile ? NEW_ROW_H : 0) - (this.pick ? NEW_ROW_H : 0) - DIVIDER_H; }

  // A press starts a drag (followed by the panel's window-wide move / release handlers); a double-click
  // resets to the default split with both sides shown.
  startDrag(e, cx) {
    cx.stop_propagation();
    if (e.click_count >= 2) { this.drag = null; this.setPrefs({ tree: SPLIT_DEFAULT, collapsed: null }, cx); return; }
    this.drag = { y: e.position.y, px: treeHeightFor(this.prefs.collapsed, this.prefs.tree, this.room()), now: null };
  }

  dragTo(e, cx) {
    if (!this.drag) return;
    if (e.pressed_button !== "left") return this.endDrag(cx); // the release happened where nothing reported it
    this.drag.now = this.drag.px + e.position.y - this.drag.y;
    cx.notify();
  }

  // A drag that moved saves the new share and shows both sides (dragging a collapsed side's divider expands it).
  endDrag(cx) {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    if (d.now !== null) this.setPrefs({ tree: treeShare(d.now, this.room()), collapsed: null }, cx);
    else cx.notify();
  }

  // ▲ (side "tree") and ▼ (side "preview"): collapse that side, or restore when the other one is collapsed.
  chevron(side, t) {
    const now = this.prefs.collapsed, next = collapse(now, side), noop = next === now;
    const tip = next === null ? `Show the ${side === "tree" ? "preview" : "tree"}` : `Hide the ${side}`;
    return div().id(`fp-collapse-${side}`).size(14).flex_none().flex().items_center().justify_center().rounded(3)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()) // not a drag, not a double-click reset
      .when(!noop, e => e.cursor_pointer().hover(s => s.bg(t.hover)).tooltip(tip).on_click((_e, cx) => this.setPrefs({ collapsed: next }, cx)))
      .child(svg(`mods/file-panel/chevron-${side === "tree" ? "up" : "down"}.svg`).size(11).text_color(noop ? t.border : t.dim));
  }

  dividerView(t) {
    const active = Boolean(this.drag);
    return h_flex().id("fp-divider").h(DIVIDER_H).flex_none().px(6).gap(2).items_center().cursor_row_resize()
      .on_mouse_down("left", (e, cx) => this.startDrag(e, cx))
      .child(div().flex_1().h(active ? 2 : 1).bg(active ? t.accent : t.border)
        .tooltip("Drag to resize · double-click resets"))
      .child(this.chevron("tree", t))
      .child(this.chevron("preview", t));
  }

  // A file the user asked to see (a tree click, a terminal Ctrl-click, Changes' Files button) shows the
  // preview even when it is collapsed; nothing else expands a side.
  openAsked(path, cx, opts) {
    if (this.prefs.collapsed === "preview") this.setPrefs({ collapsed: null });
    this.open(path, cx, opts);
  }

  render(cx) {
    if (props()?.menu) return copyMenuView(this.menu ?? props().menu, theme(), this.menuFocus);
    this.rendering = true;
    try { return this.draw(cx); } finally { this.rendering = false; }
  }

  draw(cx) {
    if (!checking()) this.followSpace(cx);
    // A terminal Ctrl-click (link.js) asks for a file.
    const req = shared("file-panel.open");
    if (req?.at > this.handled && (req.target ?? "top") === this.slot && !checking()) {
      this.handled = req.at;
      if (req.dir) this.showFolder(req.path, cx);
      else {
        this.openAsked(req.path, cx, { line: req.line, on: req.on });
        this.showInTree(req.path, cx); // a collapsed tree stays collapsed: the reveal waits for it
      }
    }
    // A terminal's search key (panel-tabs) asks for the search in a terminal scope.
    const find = shared("panel-tabs.find");
    if (find?.at > this.findHandled && this.slot === "top" && !checking()) {
      this.findHandled = find.at;
      this.openSearch(cx, find.scope === "all-terminals" ? "all-terminals" : "terminals");
    }
    if (this.key() !== this.ctx?.key && !checking()) this.refresh(cx);
    // A field asked to focus before it was drawn takes the keyboard now.
    if (this.focusSearch) { this.focusSearch = false; if (this.search.open) this.searchInput.focus(); }
    if (this.focusFind) { this.focusFind = false; if (this.findOpen) this.findInput.focus(); }
    if (this.focusNew) { this.focusNew = false; if (this.newFile) this.newInput.focus(); }
    if (this.focusPick) { this.focusPick = false; if (this.pick) this.pickInput.focus(); }
    const t = theme(), f = this.file, room = this.room();
    // No open file: the preview collapses and the tree takes the full height, without the divider (owner, 2026-12-05);
    // the saved split comes back with the next file. During a drag the pointer decides (both sides shown).
    const empty = !f && !this.drag;
    const treeH = empty ? room + DIVIDER_H : this.drag?.now != null ? treeHeight(this.drag.now / room, room) : treeHeightFor(this.prefs.collapsed, this.prefs.tree, room);
    const showPreview = !empty && (this.drag?.now != null || this.prefs.collapsed !== "preview");
    return v_flex().id("file-panel").track_focus(this.panelFocus).size_full().min_h(0).rounded(10).overflow_hidden().bg(t.surface).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .on_mouse_move(() => { this.activeAt = Date.now(); })
      .on_scroll_wheel(() => { this.activeAt = Date.now(); })
      .on_key_down(() => { this.activeAt = Date.now(); })
      .on_mouse_down("left", (e) => this.pressed(e)) // not stopped: the tree, the divider and the menu keep their presses
      .on_size_change((size, cx) => { if (Math.abs(size.height - this.h) > 4) { this.h = size.height; cx.notify(); } })
      .on_window_mouse_move((e, cx) => this.dragTo(e, cx))
      .on_window_mouse_up("left", (_e, cx) => this.endDrag(cx))
      .child(h_flex().h(HEADER_H).flex_none().px(12).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("Files"))
        .when(Boolean(this.xfer), e => e.child(this.xferLine(t))).when(!this.xfer, e => e.child(div().flex_1()))
        .child(this.button("fp-upload", "Upload", t, cx => this.upload(this.ctx?.root, this.ctx?.on ?? null, cx),
          { active: Boolean(this.pick), disabled: !this.ctx?.root || Boolean(this.xfer),
            tip: !this.ctx?.root ? "No folder" : this.xfer ? "A copy is running" : `Copy files from this computer into ${short(this.ctx.root)}` }))
        .child(this.button("fp-new", "+", t, cx => this.askNewFile(cx), { active: Boolean(this.newFile), disabled: !this.ctx?.root || Boolean(this.xfer),
          tip: !this.ctx?.root ? "No folder" : this.xfer ? "A copy is running" : "New empty file in the tree's folder (folder/name makes the folders)" })))
      .when(Boolean(this.newFile), e => e.child(this.newFileRow(t)))
      .when(Boolean(this.pick), e => e.child(this.pickRow(t)))
      .when(treeH > 0, e => e.child(this.treeView(t, showPreview ? treeH : null)))
      .when(!empty, e => e.child(this.dividerView(t)))
      .when(showPreview, e => e.child(f ? this.previewView(t) : v_flex().flex_1().min_h(0)));
  }
}
