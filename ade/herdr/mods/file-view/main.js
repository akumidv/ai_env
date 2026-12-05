// File view: one file in a pane of the central window (docs/right-panel.md "Editor and image viewer in the central window").
// Files opens it with pane.split {direction, pane, mod: "file-view", props: {path, on, line?, edit?}} (file-panel center.js).
// Code and plain text show in the editor, editable at once for a local file (edit.js editBlock says when not); Markdown
// and HTML render, ✎ switches to their source; images show from a copy in the app folder (preview.js previewImage, a
// remote one sent over as base64) with fit / 100 % / − / + (zoom.js).
// Save or Ctrl+S (`save`, keys.json "mod:file-view") writes with writeTextFile's stale check; the unsaved text is this
// pane's draft (memory only, gone with the pane). A change on disk under a draft shows the conflict bar instead of
// reloading. A local file is watched (watchFolder on its folder) and read again every 10 s while the window is active; a
// remote one only by the 10 s read.
import { View, div, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView } from "gpui-base";
import { exec, readTextFile, writeTextFile, watchFolder, theme, settings, window, setShared, nextCommand, home, appHome, checking, props, notify } from "herdr";
import { MD, HTML, previewKind, renders, withoutCode, previewImage } from "./preview.js";
import { editBlock, nextDraft, diskChange, clampRange } from "./edit.js";
import { fitScale, zoomed, percent } from "./zoom.js";

const MAX_TEXT = 400000, POLL_MS = 10000, IMAGE_PAD = 12;
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", cjs: "js", toml: "yaml", yml: "yaml", jsonc: "json", json5: "json", svelte: "html", vue: "html", htm: "html", markdown: "md", mdx: "md", bash: "sh", zsh: "sh" };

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

function prefsLoad() { try { return JSON.parse(localStorage.getItem("file-view.prefs") ?? "{}"); } catch { return {}; } }

export default class FileView extends View {
  init(p, cx) {
    const given = p ?? props() ?? {};
    // `text`: the disk's text as last read (null until read); `truncated`: only its start is shown.
    this.file = { path: given.path ?? "", on: given.on ?? null, line: given.line, text: null, error: null, truncated: false, image: null };
    this.source = Boolean(given.edit) || !renders(this.file.path); // Markdown / HTML: rendered until ✎
    this.wantFocus = Boolean(given.edit);
    this.prefs = { wrap: true, ...prefsLoad() };
    this.draft = null;      // {base, text} (edit.js)
    this.conflict = null;   // {disk}: the disk changed under the draft (disk null: deleted)
    this.dismissed = undefined; // the disk text whose conflict bar × closed (raised again by Save or another change)
    this.saving = false;
    this.zoom = "fit"; this.natural = null; this.box = null;
    this.rootFocus = cx.focus_handle();
    if (!this.file.path) { this.file.error = "No file"; return; }
    this.load(cx);
    if (checking()) return;
    if (!this.file.on) this.watch(cx);
    cx.timer.every(POLL_MS, (cx) => { if (window()?.active !== false && previewKind(this.file.path) === "text") this.load(cx, true); });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        // Every shown copy gets the command: only the one with the keyboard saves.
        if (c === "save" && this.hasKeyboard()) this.save(cx);
        else if (c === "focus") (this.code ?? this.rootFocus).focus();
        cx.notify();
      }
    });
  }

  async close() {
    this.closed = true;
    this.watching?.cancel();
    this.code?.release();
  }

  hasKeyboard() { return this.editorFocused || this.rootFocus.is_focused(); }

  // A press anywhere in the pane gives it the keyboard (so its keys section applies), except one in the editor or the
  // rendered text: they take the keyboard themselves and mark the press with own() first (inner handlers run first).
  pressed(e) {
    const own = this.ownPress;
    this.ownPress = null;
    if (!own || own.x !== e.position.x || own.y !== e.position.y) this.rootFocus.focus();
  }

  own(el) { return el.on_mouse_down("left", (e) => { this.ownPress = e.position; }); }

  setPrefs(p, cx) {
    Object.assign(this.prefs, p);
    try { localStorage.setItem("file-view.prefs", JSON.stringify(this.prefs)); } catch {}
    cx?.notify();
  }

  // ---- reading the file ----------------------------------------------------------------------

  // A change under the file's folder (a returned folder means "anything may have changed") reads it again.
  watch(cx) {
    const dir = dirname(this.file.path);
    cx.spawn(async (cx) => {
      try {
        while (!this.closed) {
          this.watching = watchFolder(dir);
          const paths = await this.watching;
          if (this.closed) return;
          if (!paths.length) { await cx.sleep(1000); continue; }
          if (paths.includes(this.file.path) || paths.includes(dir)) this.load(cx, true);
        }
      } catch { this.watching = null; } // too many watches: the 10 s read stays
    });
  }

  load(cx, reload = false) {
    const f = this.file, kind = previewKind(f.path);
    if (kind === "image") return this.loadImage(cx);
    if (kind === "none") { f.error = "No preview for this kind of file"; return; }
    if (this.reading) return;
    this.reading = true;
    cx.spawn(async (cx) => {
      try {
        let text = await readTextFile(f.path, { on: f.on });
        // Under a draft the disk never replaces the editor's text: a change by someone else raises the conflict bar.
        const d = this.draft;
        if (d) {
          const change = diskChange(d, text);
          if (change === "saved") { this.draft = null; this.conflict = null; f.text = text; return; }
          if (change === "conflict") {
            if (text !== this.dismissed) this.conflict = { disk: text };
            if (reload) return;
            if (text === null) text = d.base;
          } else if (reload) return;
        }
        if (text === null) {
          if (f.text !== null || !reload) { f.error = reload ? "Deleted on disk" : "File not found"; f.text = null; this.release(); }
          return;
        }
        if (text.includes("\0")) { f.error = "Binary file · no preview"; return; }
        if (reload && text === f.text && !f.error) return;
        f.truncated = text.length > MAX_TEXT;
        const keep = reload ? this.code?.selected_range() ?? null : null;
        f.text = f.truncated ? text.slice(0, MAX_TEXT) + "\n… (file truncated)" : text;
        f.error = null;
        this.makeEditor(keep);
      } catch (e) { f.error = "Cannot show this file: " + String(e?.message ?? e); }
      finally { this.reading = false; cx.notify(); }
    });
  }

  loadImage(cx) {
    const f = this.file;
    cx.spawn(async (cx) => {
      try {
        const shown = await previewImage(f.path, f.on, { exec, writeTextFile, appHome });
        if (shown !== f.image) { f.image = shown; this.natural = null; }
        f.error = null;
      } catch (e) {
        const why = String(e?.message ?? e);
        f.error = /^(File not found|Image too large)/.test(why) ? why : "Cannot show this image: " + why;
      } finally { cx.notify(); }
    });
  }

  // ---- the editor ------------------------------------------------------------------------------

  release() { this.code?.release(); this.code = null; this.editorFocused = false; }

  rendered() { return renders(this.file.path) && !this.source; }

  // Why this file cannot be edited here, or null.
  block() {
    const f = this.file;
    return editBlock({ on: f.on, kind: previewKind(f.path), error: f.error, loaded: f.text !== null, truncated: f.truncated, translated: false });
  }

  // `keep`: the selection to carry over (a reload, ✎); else the asked line is selected.
  makeEditor(keep = null) {
    this.release();
    const f = this.file;
    if (this.rendered() || f.text === null) return;
    const t = theme(), s = settings(), ext = f.path.includes(".") ? f.path.split(".").pop().toLowerCase() : "txt";
    const value = this.draft?.text ?? f.text, readonly = Boolean(this.block());
    this.code = EditorState.new({
      language: LANG[ext] ?? ext, readonly, value, soft_wrap: this.prefs.wrap, font_family: s.font_family,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6, heading: t.ansi4, link: t.ansi6 },
    });
    if (!readonly) this.code.on("change", (_e, cx) => this.edited(cx));
    this.code.on("focus", () => { this.editorFocused = true; });
    this.code.on("blur", () => { this.editorFocused = false; });
    const kept = clampRange(keep, value.length);
    if (kept) this.code.set_selected_range(kept);
    else if (f.line) {
      let at = 0;
      for (let i = 1; i < f.line && at >= 0; i++) at = value.indexOf("\n", at) + 1 || -1;
      if (at >= 0) {
        const end = value.indexOf("\n", at);
        this.code.set_selected_range({ start: at, end: end < 0 ? value.length : end });
      }
    }
  }

  edited(cx) {
    if (!this.code) return;
    this.draft = nextDraft(this.draft?.base ?? this.file.text, this.code.value());
    cx.notify();
  }

  // ✎ on a rendered Markdown / HTML: its source (editable when the file is); Rendered goes back. The draft stays.
  toggleSource(cx) {
    this.source = !this.source;
    this.makeEditor(this.code?.selected_range() ?? null);
    if (this.source && this.code && !this.block()) this.code.focus(); else this.rootFocus.focus();
    cx.notify();
  }

  // ---- saving (the rules of "Editing the open file in Files") ------------------------------------

  save(cx) {
    const d = this.draft;
    if (!d || this.saving) return;
    this.dismissed = undefined;
    this.write(d.text, d.base, cx);
  }

  // writeTextFile writes only while the disk still holds `expected` (null: the file must not exist). A refusal because
  // the disk changed raises the conflict bar; any other failure is a toast and the draft stays.
  write(text, expected, cx) {
    const f = this.file;
    this.saving = true;
    cx.spawn(async (cx) => {
      try {
        await writeTextFile(f.path, text, expected);
        const d = this.draft;
        if (d?.text === text) this.draft = null; else if (d) d.base = text; // typed on while it saved
        f.text = text; f.error = null; this.conflict = null; this.dismissed = undefined;
      } catch (e) {
        let disk;
        try { disk = await readTextFile(f.path); } catch { disk = undefined; }
        if (disk !== undefined && disk !== expected) this.conflict = { disk };
        else notify({ title: "Not saved", body: String(e?.message ?? e).slice(0, 200), level: "warning", timeout: 8000 });
      } finally { this.saving = false; cx.notify(); }
    });
  }

  // Conflict bar: Reload drops the draft for the disk's text, Overwrite writes the draft over what is there now.
  reloadFromDisk(cx) {
    const f = this.file, disk = this.conflict?.disk, keep = this.code?.selected_range() ?? null;
    this.draft = null; this.conflict = null; this.dismissed = undefined;
    if (disk === null || disk === undefined) { f.text = null; f.error = "Deleted on disk"; this.release(); cx.notify(); return; }
    f.text = disk;
    this.makeEditor(keep);
    cx.notify();
  }

  overwrite(cx) {
    const d = this.draft;
    if (d && !this.saving) this.write(d.text, this.conflict?.disk ?? null, cx);
  }

  // ---- links and Files -----------------------------------------------------------------------------

  // Asks Files to show a file (shared "file-panel.open", the request channel link.js and git-panel use too).
  showInFiles(path, line) {
    setShared("file-panel.open", { path, on: this.file.on, line, at: Date.now() });
  }

  // A link in the rendered view: a relative path is shown in Files, the rest goes to the system.
  followLink(url) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !url.startsWith("file:")) { exec("xdg-open", [url]).catch(() => {}); return; }
    let p = url.replace(/^file:\/\/(localhost)?/, "");
    const hash = /#L?(\d+)/.exec(p);
    p = decodeURIComponent(p.replace(/[#?].*$/, ""));
    if (!p || p.endsWith("/")) return; // an in-page anchor, a folder
    this.showInFiles(p.startsWith("/") ? normalize(p) : normalize(`${dirname(this.file.path)}/${p}`), hash ? Number(hash[1]) : undefined);
  }

  // ---- render --------------------------------------------------------------------------------------

  button(id, label, t, fn, { tip, active, disabled } = {}) {
    return div().id(id).h(22).px(7).flex().flex_none().items_center().rounded(5).text_size(11)
      .text_color(disabled ? t.dim : active ? t.foreground : t.muted).when(Boolean(active), (e) => e.bg(t.raised))
      .when(!disabled, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => fn(cx)))
      .when(Boolean(tip), (e) => e.tooltip(tip)).child(label);
  }

  header(t) {
    const f = this.file, kind = previewKind(f.path), name = f.path.split("/").pop() || "-";
    const where = short(dirname(f.path)) + (f.on ? ` · ${f.on}` : "");
    const block = kind === "text" && f.text !== null ? this.block() : null, rendered = this.rendered();
    return h_flex().h(30).flex_none().px(8).gap(4).items_center().border_b(1).border_color(t.border).text_size(12)
      .when(Boolean(this.draft), (e) => e.child(div().flex_none().text_color(t.ansi3).tooltip("Unsaved changes").child("●")))
      .child(div().flex_none().font_semibold().max_w(320).truncate().child(name))
      .when(Boolean(f.line), (e) => e.child(div().flex_none().text_color(t.ansi4).child(`:${f.line}`)))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).tooltip(f.on ? `${f.on}:${f.path}` : f.path).child(where))
      .when(kind === "image", (e) => e.children(this.zoomButtons(t)))
      .when(kind === "text" && Boolean(block) && f.text !== null && !rendered, (e) => e.child(div().flex_none().px(4).text_size(11).text_color(t.dim).tooltip(block).child("read-only")))
      .when(renders(f.path) && f.text !== null, (e) => e.child(this.button("fv-source", rendered ? "✎" : "Rendered", t, (cx) => this.toggleSource(cx),
        { tip: rendered ? (block ? "Show the source" : "Edit the source") : `Render the ${MD.test(f.path) ? "Markdown" : "HTML"}` })))
      .when(kind === "text" && !rendered && f.text !== null, (e) => e.child(this.button("fv-wrap", "Wrap", t, (cx) => {
        this.setPrefs({ wrap: !this.prefs.wrap }); this.code?.set_soft_wrap(this.prefs.wrap); cx.notify();
      }, { active: this.prefs.wrap, tip: "Wrap long lines" })))
      .when(Boolean(this.draft), (e) => e.child(this.button("fv-save", this.saving ? "Saving…" : "Save", t, (cx) => this.save(cx), { disabled: this.saving, tip: "Save (Ctrl+S)" })))
      .child(this.button("fv-files", "⌖", t, () => this.showInFiles(f.path, f.line), { tip: "Show in Files" }));
  }

  // The image's scale: Fit (the default), 100 %, − / +; the size it is shown at and its own size.
  zoomButtons(t) {
    if (!this.file.image) return [];
    const scale = this.scale(), fit = this.zoom === "fit", n = this.natural;
    return [
      div().flex_none().px(4).text_size(11).text_color(t.dim).tooltip(n ? `${Math.round(n.width)} × ${Math.round(n.height)}` : "").child(percent(scale)),
      this.button("fv-fit", "Fit", t, (cx) => { this.zoom = "fit"; cx.notify(); }, { active: fit, tip: "Fit the pane (never above 100 %)" }),
      this.button("fv-100", "100 %", t, (cx) => { this.zoom = 1; cx.notify(); }, { active: !fit && scale === 1, tip: "The image's own size" }),
      this.button("fv-out", "−", t, (cx) => { this.zoom = zoomed(scale, -1); cx.notify(); }, { tip: "Zoom out" }),
      this.button("fv-in", "+", t, (cx) => { this.zoom = zoomed(scale, 1); cx.notify(); }, { tip: "Zoom in" }),
    ];
  }

  // The room for the image: the area minus its padding.
  room() { return this.box && { width: this.box.width - 2 * IMAGE_PAD, height: this.box.height - 2 * IMAGE_PAD }; }

  scale() { return this.zoom === "fit" ? fitScale(this.natural, this.room()) : this.zoom; }

  // The image at its scale, scrolling both ways when larger than the pane. An invisible copy at its own size measures it
  // (until then the image fits the area).
  imageBody(t) {
    const f = this.file, n = this.natural, scale = this.scale();
    return div().id("fv-image").flex_1().min_h(0).relative().overflow_scrollbar().bg(t.background)
      .on_size_change((size, cx) => { if (!this.box || Math.abs(size.width - this.box.width) > 1 || Math.abs(size.height - this.box.height) > 1) { this.box = size; cx.notify(); } })
      .child(div().id("fv-natural").absolute().top(0).left(0).invisible()
        .on_size_change((size, cx) => { if (size.width > 0 && size.height > 0 && (n?.width !== size.width || n?.height !== size.height)) { this.natural = size; cx.notify(); } })
        .child(image(f.image)))
      .child(h_flex().min_w_full().min_h_full().p(IMAGE_PAD).items_center().justify_center()
        .child(n ? image(f.image).flex_none().w(n.width * scale).h(n.height * scale) : image(f.image).w_full().h_full()));
  }

  body(t) {
    const f = this.file, s = settings(), hint = (text) => div().p(12).text_size(12).text_color(t.dim).child(text);
    if (f.error) return hint(f.error);
    if (previewKind(f.path) === "image") return f.image ? this.imageBody(t) : hint("Loading…");
    if (f.text === null) return hint("Loading…");
    const link = (url) => this.followLink(url);
    if (this.rendered()) {
      const text = this.draft?.text ?? f.text;
      return this.own(v_flex().id("fv-rendered").flex_1().min_h(0).overflow_y_scrollbar().px(18).py(12).text_size(14)
        .child(HTML.test(f.path) ? TextView.html(`fv-html-${f.path}`, withoutCode(text)).selectable(true).on_link_click(link)
          : TextView.markdown(`fv-md-${f.path}`, text).selectable(true).on_link_click(link)));
    }
    if (this.code) return this.own(v_flex().id("fv-code").flex_1().min_h(0)
      .child(Editor.new(this.code).font_family(s.font_family).text_size(s.font_size ?? 14).flex_1().min_h(0)));
    return hint("…");
  }

  conflictBar(t) {
    return h_flex().h(30).flex_none().px(8).gap(4).items_center().border_b(1).border_color(t.border).bg(t.raised).text_size(12)
      .child(div().flex_1().min_w(0).truncate().text_color(t.ansi3).child(this.conflict.disk === null ? "Deleted on disk · your edits are not saved" : "Changed on disk · your edits are not saved"))
      .child(this.button("fv-conflict-reload", "Reload", t, (cx) => this.reloadFromDisk(cx), { tip: "Take the disk's version and drop your edits" }))
      .child(this.button("fv-conflict-overwrite", "Overwrite", t, (cx) => this.overwrite(cx), { tip: "Write your version over the disk's" }))
      .child(this.button("fv-conflict-close", "×", t, (cx) => { this.dismissed = this.conflict.disk; this.conflict = null; cx.notify(); }, { tip: "Keep editing (Save will ask again)" }));
  }

  render(cx) {
    const t = theme();
    // Opened to edit (✎ or + in Files): the editor takes the keyboard once it exists.
    if (this.wantFocus && this.code && !checking()) { this.wantFocus = false; if (!this.block()) this.code.focus(); }
    return v_flex().id("file-view").track_focus(this.rootFocus).size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13)
      .on_mouse_down("left", (e) => this.pressed(e)) // not stopped: the buttons and the editor keep their presses
      .child(this.header(t))
      .when(Boolean(this.conflict) && Boolean(this.draft), (e) => e.child(this.conflictBar(t)))
      .child(this.body(t));
  }
}
