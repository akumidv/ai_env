// Agent sessions (docs/sessions.md "UI"): the sessions of every harness, read from mods/agent-list/sessions.py (the one
// owner of the per-harness table). The panel: stack child `sessions` of `panel-body` (third item of panel-tabs): the
// sessions of every harness in the current folder (Files' location: the space's working folder, working-folder.js;
// subfolders count), one collapsible section per agent (Claude per config dir when there are several), newest first; or,
// in the All view, every folder's sessions as a folder tree (folderTree); an Archived switch and Prune (this folder, or all
// folders in All); a click on an open session focuses its terminal, on another opens it in a new tab. Open sessions carry
// an "open" mark and foreground text, the others soft grey (t.muted).
// Each row renames inline (an open session live in its terminal; its tab follows through the reverse direction, see
// tab-bar), archives / unarchives, and deletes after the shipped `confirm` dialog. The dialog can only run a command
// without arguments, so the session to delete waits in shared "session-panel.delete" {app, id, config_dir, by, at, done}
// and the dialog's OK runs `session-panel.delete`; the copy that asked runs it (another shown copy only when the asker
// is gone), always with `--confirmed`. Prune (the panel header) works the same way through "session-panel.prune"
// {cwd, by, at, done}: a dry run fills the dialog, OK runs the same arguments with `--confirmed`. Empty sessions (`empty`)
// are dimmed and marked. Every row shows the session's short id; a click copies the whole id. A row action flips the task
// done mark (`✓ ` before the name, docs/sessions.md "Task done mark"; set on an open session only once its agent has finished);
// a marked row shows a check before its title.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { spaces, panes, agents, exec, run, theme, settings, shared, setShared, home, appHome, checking, openOverlay, notify, knownAgents, nextCommand, layout, window } from "herdr";
import { agentLook, variantOfConfigDir, ageText, visibleSessions, groupByAgent, openPlace, folderTree, flattenTree, displayPath, shortId, sessionKey, blockedReason, deleteDetail, renameArgs, pruneArgs, pruneSummary, pruneReport, PRUNE_DAYS, hasDoneMark, withoutDoneMark, doneName, sessionDoneBlocked } from "./session-list.js";
import { variantLook } from "./variant.js";
import { workingFolder, fromTerminal, workingRoot } from "./working-folder.js";

const SESSIONS = "/mods/agent-list/sessions.py"; // appHome()-relative, as agent-list calls it
const DELETE_KEY = "session-panel.delete";
const PRUNE_KEY = "session-panel.prune";
const REQUEST_TTL_MS = 120000; // a pending delete or prune older than this is ignored
const REQUEST_HANDOVER_MS = 400; // how long another copy waits for the asking copy before it runs a pending request
const REFRESH_MS = 30000;
const TICK_MS = 2000;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const found = find(child, id); if (found) return found; }
  return null;
}

const short = (p) => { const h = home(); return !p ? "" : p === h ? "~" : p.startsWith(h + "/") ? "~" + p.slice(h.length) : p; };

function prefsLoad() { try { return JSON.parse(localStorage.getItem("session-panel.prefs") ?? "{}"); } catch { return {}; } }

export default class SessionPanel extends View {
  init(_props, cx) {
    this.copyId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    this.sessions = null; // null until the first list
    this.error = null;
    this.loading = false;
    this.refreshAt = 0;
    this.wasShown = false;
    this.busy = new Set(); // session keys with an action running
    this.pruning = false; // a prune (dry run or confirmed) is running
    this.hovered = null;
    this.renaming = null; // {key, session} while a row's name is edited
    this.nameInput = InputState.new({ placeholder: "Session name" });
    this.nameInput.on("submit", (_e, cx) => this.finishRename(true, cx));
    this.nameInput.on("blur", (_e, cx) => this.finishRename(false, cx)); // a rename reaches another program: only Enter saves
    // view: "folder" (the current folder by harness) | "all" (every folder as a tree); collapsed: folded harness sections;
    // folders: the All tree's folders opened or closed by hand ({key: bool}; by default only the top level is open).
    this.prefs = { view: "folder", archived: false, collapsed: {}, folders: {}, ...prefsLoad() };
    delete this.prefs.scope; delete this.prefs.app; // older prefs (This project | All, the agent chips), gone
    this.copied = null; // the key of the row whose id was just copied
    this.project = null; this.projectKey = null; this.projectRemote = false;
    this.known = [];
    if (checking()) return;
    cx.spawn(async (cx) => { try { this.known = await knownAgents(); cx.notify(); } catch {} });
    cx.timer.every(TICK_MS, (cx) => this.tick(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "show") { run("layout.show", { id: "panel" }); run("layout.select", { stack: "panel-body", child: "sessions" }); }
        else if (c === "delete") await this.runPendingDelete(cx);
        else if (c === "prune") await this.runPendingPrune(cx);
        cx.notify();
      }
    });
  }

  setPrefs(p, cx) {
    Object.assign(this.prefs, p);
    try { localStorage.setItem("session-panel.prefs", JSON.stringify(this.prefs)); } catch {}
    cx?.notify();
  }

  // The panel is shown while `sessions` is the stack's child, the panel is not hidden and the window is presented.
  isShown() {
    const root = layout();
    return find(root, "panel-body")?.active === "sessions" && !find(root, "panel")?.hidden && window()?.visible !== false;
  }

  tick(cx) {
    const shown = this.isShown();
    if (!shown) { this.wasShown = false; return; }
    if (this.followProject(cx)) { this.refreshAt = 0; cx.notify(); } // another space or folder: list again
    if (!this.loading && Date.now() > this.refreshAt) this.refresh(cx);
  }

  // ---- data -------------------------------------------------------------------------------

  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (cx) => { await this.load(cx); });
  }

  async load(cx) {
    this.loading = true;
    try {
      const r = await exec("python3", [appHome() + SESSIONS, "list", "--home", appHome()], { timeout: 60000 });
      if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim());
      this.sessions = JSON.parse(r.stdout).sessions ?? [];
      this.error = null;
    } catch (e) {
      this.error = String(e?.message ?? e).slice(0, 400);
    } finally {
      this.loading = false;
      this.refreshAt = Date.now() + REFRESH_MS;
      cx.notify();
    }
  }

  // "This folder" = the active space's working folder W (working-folder.js, as Files shows it): the folder the space was
  // made with, else its first terminal's git toplevel (else that folder). Sessions are this computer's, so a remote space
  // has no folder here. Returns whether the folder changed (the caller redraws).
  followProject(cx) {
    const space = spaces().find((s) => s.active), loc = workingFolder(space, panes(), home()), key = JSON.stringify([loc.cwd, loc.on]);
    if (key === this.projectKey) return false;
    this.projectKey = key;
    this.projectRemote = Boolean(loc.on);
    this.project = loc.on ? null : loc.cwd;
    if (!loc.cwd || loc.on || !fromTerminal(space, home())) return true;
    cx.spawn(async (cx) => {
      const root = await workingRoot(space, panes(), home(), exec);
      if (this.projectKey === key) this.project = root.cwd;
      cx.notify();
    });
    return true;
  }

  // ---- actions ----------------------------------------------------------------------------

  // Runs a sessions.py action for a session; a failure (exit 1, the reason on stderr) is a toast. The list reloads after.
  act(session, args, failTitle, cx) {
    const key = sessionKey(session);
    if (this.busy.has(key)) return;
    this.busy.add(key);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("python3", [appHome() + SESSIONS, ...args], { timeout: 60000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim());
      } catch (e) {
        notify({ title: failTitle, body: String(e?.message ?? e).slice(0, 300), level: "error", timeout: 8000 });
      } finally {
        this.busy.delete(key);
        await this.load(cx);
      }
    });
  }

  open(s, cx) {
    if (s.open) { run("agent.focus", { terminal: s.open }); return; }
    const space = spaces().find((p) => p.active);
    if (space?.machine) { notify({ title: "Session not opened", body: "Sessions are this computer's: show a space of this computer first.", level: "warning", timeout: 6000 }); return; }
    const args = { argv: ["sh", "-lc", s.resume] };
    if (space) args.space = space.id;
    if (s.cwd) args.folder = s.cwd;
    if (s.name) args.name = s.name;
    run("tab.new", args);
    cx?.notify();
  }

  // Copies the whole id (the owner passes ids between sessions); the short id reads "copied" for a moment.
  copyId(s, cx) {
    const key = sessionKey(s);
    cx.write_to_clipboard(String(s.id));
    this.copied = key;
    cx.timer.after(1500, (cx) => { if (this.copied === key) { this.copied = null; cx.notify(); } });
    cx.notify();
  }

  startRename(s, cx) {
    this.renaming = { key: sessionKey(s), session: s };
    const shown = s.name ?? s.title ?? "";
    this.nameInput.set_value(shown);
    this.nameInput.set_selected_range({ start: 0, end: shown.length });
    this.nameInput.focus();
    this.focusName = true;
    cx.notify();
  }

  // Enter saves, Escape or a click elsewhere cancels; `renaming` is cleared first so the blur it causes is a no-op.
  finishRename(save, cx) {
    const target = this.renaming;
    if (!target) return;
    this.renaming = null;
    const name = this.nameInput.value().trim();
    this.nameInput.blur();
    if (save && name && name !== (target.session.name ?? "")) this.act(target.session, renameArgs(target.session, name), "Session not renamed", cx);
    cx.notify();
  }

  // The task done mark: a rename to the name with `✓ ` flipped (an open session live by `--terminal`; its tab follows through
  // the reverse direction). An open session is marked only once its agent has finished (sessionDoneBlocked; the button is
  // dimmed then, this checks again with fresh statuses).
  toggleDone(s, cx) {
    const name = doneName(s);
    if (!name || sessionDoneBlocked(s, this.openStatuses(s, agents(), shared("agent.state") ?? {}))) return;
    this.act(s, renameArgs(s, name), "Session not renamed", cx);
  }

  // The statuses known for an open session's agent: Herdr's (`list` = agents()) and agent.state's (`states`); empty when closed.
  openStatuses(s, list, states) {
    if (!s.open) return [];
    return [list.find((a) => a.address === s.open)?.status ?? null, states[s.open]?.status ?? null];
  }

  archive(s, cx) {
    this.act(s, [s.archived ? "unarchive" : "archive", "--app", s.app, "--id", s.id], s.archived ? "Session not unarchived" : "Session not archived", cx);
  }

  // Every delete asks first (owner's rule): the confirm dialog names the session, and only its OK runs the delete.
  askDelete(s, look) {
    setShared(DELETE_KEY, { app: s.app, id: s.id, config_dir: s.config_dir ?? null, by: this.copyId, at: Date.now(), done: false });
    openOverlay({ mod: "confirm", kind: "dialog", width: 460, height: 220, props: {
      title: "Delete this session?",
      detail: deleteDetail(s, look.name, short(s.cwd)),
      command: { name: "session-panel.delete" },
    } });
  }

  // The confirm dialog's OK (`session-panel.delete` reaches every shown copy): the asking copy runs it at once; another
  // copy only when the asker did not take it in time (it was gone under the dialog).
  async runPendingDelete(cx) {
    const req = await this.takeRequest(DELETE_KEY, cx);
    if (!req) return;
    const args = ["delete", "--app", req.app, "--id", req.id, ...(req.config_dir ? ["--config-dir", req.config_dir] : []), "--confirmed"];
    this.act({ app: req.app, id: req.id, config_dir: req.config_dir }, args, "Session not deleted", cx);
  }

  // Takes a pending request (delete, prune) a confirm dialog's OK runs: null when there is none, it is stale or done, or
  // another copy asked and took it within the handover time. Marks it done before returning it.
  async takeRequest(key, cx) {
    const req = shared(key);
    if (!req || req.done || Date.now() - (req.at ?? 0) > REQUEST_TTL_MS) return null;
    if (req.by !== this.copyId) {
      await cx.sleep(REQUEST_HANDOVER_MS);
      const again = shared(key);
      if (!again || again.done || again.at !== req.at) return null;
    }
    setShared(key, { ...req, done: true });
    return req;
  }

  // Prune: a dry run lists the empty sessions and the archived ones older than PRUNE_DAYS in the current
  // folder (every folder in the All view); with nothing to delete it is a toast, else the confirm dialog with the summary,
  // and only its OK deletes.
  askPrune(cx) {
    const all = this.prefs.view === "all";
    const folder = all ? null : this.project;
    if ((!all && !folder) || this.pruning) return;
    this.pruning = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("python3", [appHome() + SESSIONS, ...pruneArgs(folder, appHome(), false)], { timeout: 60000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim());
        const programs = [...this.known, ...panes().map((p) => p.program).filter(Boolean)];
        const sum = pruneSummary(JSON.parse(r.stdout), folder ? short(folder) : null, (app) => agentLook(app, programs).name, (cwd) => displayPath(cwd, home()));
        if (!sum.count) { notify({ title: "Nothing to prune", body: `No empty sessions and no archived ones older than ${PRUNE_DAYS} days in ${folder ? short(folder) : "any folder"}.`, level: "info", timeout: 5000 }); return; }
        setShared(PRUNE_KEY, { cwd: folder, by: this.copyId, at: Date.now(), done: false });
        openOverlay({ mod: "confirm", kind: "dialog", width: 540, height: folder ? 260 : 320, props: { title: sum.title, detail: sum.detail, command: { name: "session-panel.prune" } } });
      } catch (e) {
        notify({ title: "Prune failed", body: String(e?.message ?? e).slice(0, 300), level: "error", timeout: 8000 });
      } finally {
        this.pruning = false;
        cx.notify();
      }
    });
  }

  // The prune dialog's OK: the same arguments as the dry run, confirmed; a toast with what happened, then a fresh list.
  async runPendingPrune(cx) {
    const req = await this.takeRequest(PRUNE_KEY, cx);
    if (!req) return;
    this.pruning = true;
    cx.notify();
    try {
      const r = await exec("python3", [appHome() + SESSIONS, ...pruneArgs(req.cwd, appHome(), true)], { timeout: 300000 });
      if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim());
      notify({ ...pruneReport(JSON.parse(r.stdout)), timeout: 10000 });
    } catch (e) {
      notify({ title: "Prune failed", body: String(e?.message ?? e).slice(0, 300), level: "error", timeout: 8000 });
    } finally {
      this.pruning = false;
      await this.load(cx);
    }
  }

  // ---- render -----------------------------------------------------------------------------

  button(id, label, t, fn, { tip, active, disabled } = {}) {
    return div().id(id).h(22).px(7).flex().flex_none().items_center().gap(5).rounded(5).text_size(11)
      .text_color(disabled ? t.dim : active ? t.foreground : t.muted).when(Boolean(active), e => e.bg(t.raised))
      .when(!disabled, e => e.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => fn(cx)))
      .when(Boolean(tip), e => e.tooltip(tip)).child(label);
  }

  // A row's action: dimmed with the reason as its tooltip when the session does not allow it.
  rowAction(id, icon, tip, blocked, t, fn) {
    return div().id(id).size(20).flex_none().flex().items_center().justify_center().rounded(4)
      .text_color(blocked ? t.dim : t.muted).tooltip(blocked ?? tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .when(Boolean(blocked), e => e.opacity(0.45))
      .when(!blocked, e => e.cursor_pointer().hover(s => s.bg(t.border).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); }))
      .child(svg(icon).size(13));
  }

  // The agent's icon, on its variant's tile for a Claude config variant.
  agentIcon(s, programs, t, size = 18) {
    const look = agentLook(s.app, programs);
    const variant = s.app === "claude-code" ? variantOfConfigDir(s.config_dir, home()) : null;
    const tile = variant ? variantLook(variant, this.known) : null;
    const glyph = look.tint ? svg(look.icon).size(size - 5).text_color(t.muted) : image(look.icon).size(size - 5);
    return div().size(size).flex_none().rounded(4).flex().items_center().justify_center()
      .when(Boolean(tile), e => e.bg(tile.tile)).tooltip(tile?.name ?? look.name).child(glyph);
  }

  // `indent`: px left of the row (under a section header or a folder of the tree).
  row(s, programs, t, nowSec, indent = 0) {
    const key = sessionKey(s), look = agentLook(s.app, programs), mono = settings().font_family || "monospace";
    const editing = this.renaming?.key === key, hovered = this.hovered === key, busy = this.busy.has(key);
    // Open sessions read in the foreground with the "open" mark; the others a step darker; empty ones dim and italic.
    const ink = s.empty ? t.dim : s.open ? t.foreground : t.muted;
    const renameBlocked = blockedReason(s, "rename", look.name), deleteBlocked = blockedReason(s, "delete", look.name);
    const done = hasDoneMark(s.name);
    const actions = h_flex().flex_none().gap(1).items_center()
      .child(this.rowAction(`ren-${key}`, "mods/session-panel/pencil.svg", s.open ? "Rename (live, in its terminal)" : "Rename", renameBlocked, t, (cx) => this.startRename(s, cx)))
      .child(this.rowAction(`done-${key}`, "mods/workspace-chrome/circle-check.svg", done ? "Mark not done (remove ✓ from the name)" : "Mark done (✓ before the name)",
        renameBlocked ?? (doneName(s) ? null : "No name would be left") ?? sessionDoneBlocked(s, this.openStatuses(s, this.frame?.agents ?? [], this.frame?.states ?? {})),
        t, (cx) => this.toggleDone(s, cx)))
      .child(this.rowAction(`arc-${key}`, `mods/session-panel/${s.archived ? "unarchive" : "archive"}.svg`, s.archived ? "Unarchive" : "Archive", null, t, (cx) => this.archive(s, cx)))
      .child(this.rowAction(`del-${key}`, "mods/session-panel/trash.svg", "Delete…", deleteBlocked, t, () => this.askDelete(s, look)));
    const tip = [s.title, s.name && s.name !== s.title ? `name: ${s.name}` : null, short(s.cwd), s.open ? `open in ${s.open}` : null].filter(Boolean).join("\n");
    return h_flex().id(`s-${key}`).h(28).flex_none().px(6).ml(indent).gap(7).items_center().rounded(6).text_size(12.5)
      .on_hover((h, cx) => { if (h) this.hovered = key; else if (this.hovered === key) this.hovered = null; cx.notify(); })
      .when(!editing, e => e.cursor_pointer().hover(st => st.bg(t.hover)).on_click((_e, cx) => this.open(s, cx)))
      .child(this.agentIcon(s, programs, t))
      .when(done && !editing, e => e.child(svg("mods/workspace-chrome/check.svg").size(12).flex_none().text_color(t.ansi2)))
      .child(editing
        ? div().id(`name-${key}`).flex_1().min_w(0).h(22).px(6).flex().items_center().rounded(4).border_1().border_color(t.accent).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); this.finishRename(false, cx); } })
          .child(Input.new(this.nameInput).h_full().text_size(12.5).text_color(t.foreground))
        : div().id(`title-${key}`).flex_1().min_w(0).truncate().text_color(ink).when(Boolean(s.empty), e => e.italic()).tooltip(tip).child(done && hasDoneMark(s.title) ? withoutDoneMark(s.title) : s.title))
      .when(Boolean(s.empty) && !editing, e => e.child(div().flex_none().px(4).rounded(3).border(1).border_color(t.border).text_size(10).text_color(t.dim)
        .tooltip("No messages in this session").child("empty")))
      .child(div().id(`id-${key}`).flex_none().px(3).rounded(3).font_family(mono).text_size(10.5).cursor_pointer()
        .text_color(this.copied === key ? t.working : t.dim).hover(st => st.bg(t.border).text_color(t.foreground))
        .tooltip(`${s.id}\nclick to copy`)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.copyId(s, cx); })
        .child(this.copied === key ? "copied" : shortId(s.id)))
      .when(Boolean(s.open), e => e.child(div().id(`open-${key}`).flex_none().flex().items_center().gap(3).text_size(10).text_color(t.ansi2)
        .tooltip(`Open in ${openPlace(s.open, this.frame?.spaces, this.frame?.panes)} — click to go there`)
        .child(div().size(6).rounded(3).bg(t.ansi2)).child("open")))
      .when(busy, e => e.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.dim).spin(900)))
      .child((hovered || editing) && !busy ? actions : div().flex_none().text_size(11).text_color(t.dim).child(ageText(s.updated, nowSec)));
  }

  note(text, t) { return div().p(10).text_size(12).text_color(t.dim).child(text); }

  listBody(shown, programs, t, emptyText) {
    const nowSec = Date.now() / 1000;
    if (this.sessions === null) return [this.note(this.error ?? "Loading sessions…", t)];
    const out = [];
    if (this.error) out.push(this.note(this.error, t));
    if (!shown.length) { out.push(this.note(emptyText, t)); return out; }
    return out.concat(shown.map((s) => this.row(s, programs, t, nowSec)));
  }

  // A section per agent: header (chevron, icon, name, count) that folds it; the folded keys are kept in the prefs.
  section(g, programs, t, nowSec) {
    const folded = Boolean(this.prefs.collapsed?.[g.key]);
    const look = agentLook(g.app, programs);
    const name = g.variant ? variantLook(g.variant, this.known).name : look.name;
    const header = h_flex().id(`sec-${g.key}`).h(26).flex_none().px(6).mt(2).gap(6).items_center().rounded(6).cursor_pointer().text_size(12)
      .text_color(t.muted).hover(st => st.bg(t.hover))
      .on_click((_e, cx) => this.setPrefs({ collapsed: { ...this.prefs.collapsed, [g.key]: !folded } }, cx))
      .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(12).flex_none().text_color(t.dim))
      .child(this.agentIcon(g.sessions[0], programs, t, 16))
      .child(div().flex_1().min_w(0).truncate().font_semibold().child(name))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(String(g.sessions.length)));
    return folded ? [header] : [header, ...g.sessions.map((s) => this.row(s, programs, t, nowSec, 14))];
  }

  // The All view: the folder tree, flattened to the rows of open folders (a closed folder is one row, so a long history stays
  // cheap). A folder row: chevron, folder icon, its label (single-child chains joined), count and newest age.
  treeRows(shown, programs, t, nowSec) {
    const prefs = this.prefs.folders ?? {};
    const isOpen = (node, depth) => prefs[node.key] ?? depth === 0;
    return flattenTree(folderTree(shown, home()), isOpen).map((item) => {
      if (item.kind === "session") return this.row(item.session, programs, t, nowSec, item.depth * 14);
      const { node, depth, open } = item;
      return h_flex().id(`dir-${node.key}`).h(26).flex_none().px(6).ml(depth * 14).mt(1).gap(6).items_center().rounded(6).cursor_pointer().text_size(12)
        .text_color(t.muted).hover(st => st.bg(t.hover)).tooltip(node.key)
        .on_click((_e, cx) => this.setPrefs({ folders: { ...this.prefs.folders, [node.key]: !open } }, cx))
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim))
        .child(svg("mods/workspace-chrome/folder.svg").size(13).flex_none().text_color(t.dim))
        .child(div().flex_1().min_w(0).truncate().font_semibold().child(node.label))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(`${node.count} · ${ageText(node.newest, nowSec)}`));
    });
  }

  panelView(t, programs) {
    const p = this.prefs, all = this.sessions ?? [];
    const homeDir = home();
    const everywhere = p.view === "all";
    const shown = everywhere ? visibleSessions(all, { archived: p.archived })
      : this.project ? visibleSessions(all, { archived: p.archived, project: this.project, homeDir }) : [];
    const empty = everywhere ? (p.archived ? "No archived sessions" : "No sessions")
      : !this.project ? (this.projectRemote ? "Sessions are this computer's; this space is on another machine" : "No folder")
      : p.archived ? "No archived sessions in this folder" : "No sessions in this folder";
    const nowSec = Date.now() / 1000;
    const body = this.sessions === null || !shown.length ? this.listBody(shown, programs, t, empty)
      : [...(this.error ? [this.note(this.error, t)] : []),
        ...(everywhere ? this.treeRows(shown, programs, t, nowSec) : groupByAgent(shown, homeDir).flatMap((g) => this.section(g, programs, t, nowSec)))];
    return v_flex().id("session-panel").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.surface).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(32).flex_none().px(12).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("Sessions"))
        .child(div().text_size(11).text_color(t.dim).child(this.sessions ? String(shown.length) : ""))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).tooltip(everywhere ? "Every folder" : this.project ?? "-").child(everywhere ? "" : short(this.project)))
        .child(this.button("sp-view-folder", "This folder", t, cx => this.setPrefs({ view: "folder" }, cx), { active: !everywhere, tip: this.project ?? "The space's working folder" }))
        .child(this.button("sp-view-all", "All", t, cx => this.setPrefs({ view: "all" }, cx), { active: everywhere, tip: "Every folder, as a tree" }))
        .child(this.button("sp-prune", this.pruning ? svg("mods/workspace-chrome/spinner.svg").size(12).spin(900) : svg("mods/session-panel/scissors.svg").size(13), t, cx => this.askPrune(cx),
          { tip: everywhere ? `Prune: delete the empty sessions and the archived ones older than ${PRUNE_DAYS} days in all folders (asks first)`
            : this.project ? `Prune: delete the empty sessions and the archived ones older than ${PRUNE_DAYS} days here (asks first)` : "Prune: no folder",
            disabled: (!everywhere && !this.project) || this.pruning }))
        .child(this.button("sp-archived", "Archived", t, cx => this.setPrefs({ archived: !p.archived }, cx), { active: p.archived, tip: p.archived ? "Show the sessions in use" : "Show the archived sessions" }))
        .child(this.button("sp-refresh", this.loading ? svg("mods/workspace-chrome/spinner.svg").size(12).spin(900) : "⟳", t, cx => this.refresh(cx), { tip: "Refresh" })))
      .child(v_flex().id("sp-list").flex_1().min_h(0).overflow_y_scrollbar().p(4).children(body));
  }

  render(cx) {
    const t = theme();
    if (this.focusName && this.renaming) { this.focusName = false; this.nameInput.focus(); }
    if (this.renaming && !(this.sessions ?? []).some((s) => sessionKey(s) === this.renaming.key)) this.renaming = null; // the session is gone
    if (!checking()) {
      const shown = this.isShown();
      if (shown && !this.wasShown) { this.followProject(cx); this.refresh(cx); } // refresh on show
      this.wasShown = shown;
    }
    // Read once per render: the panes (program looks: knownAgents() first, then what the panes run now), the spaces
    // (where an open session runs) and the agents' statuses (whether an open session may be marked done).
    const ps = panes();
    this.frame = { spaces: spaces(), panes: ps, agents: agents(), states: shared("agent.state") ?? {} };
    const programs = [...this.known, ...ps.map((p) => p.program).filter(Boolean)];
    return this.panelView(t, programs);
  }
}

