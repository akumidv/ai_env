// Clone of Herdr's `new-menu` (0.1.18): the tab bar's `+` popup (Terminal, the agents, New space, worktrees).
// Design: docs/central-window.md "Our own + menu". What changed from the shipped menu:
// - every `tab.new` (Terminal, an agent, its 1-9 key) starts in the active space's working folder W (working-folder.js:
//   its chosen folder, else its first terminal's git toplevel or folder; on a remote space a path on that machine);
//   W is read once when the menu opens, its git toplevel a moment later;
// - "New space" asks for the folder first, as space-tree does (menu.js createSpace); the popup stays open while the
//   picker is up, because closing a mod copy cancels its pending calls;
// - an agent starts through `bash -ic` on this computer, so ~/.bashrc loads the project's .env (menu.js projectEnvArgv);
// - the agents cache is its own shared key ("add-menu.agents": one writer per key), the root id is "add-menu";
// - the tools (lazygit, fresh, revdiff, LazyVim: programs.json entries with `run`, so knownAgents() lists them) get their
//   own group "Tools" under the agents, numbered after them (menu.js TOOL_IDS, menuGroups; docs/remote.md "Tools").
// Pure logic in ./menu.js.
import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, spaces, panes, knownAgents, run, openOverlay, closeOverlay, props, window, keys, shared, setShared, exec, home, pickFolder } from "herdr";
import { workingFolder, workingRoot } from "./working-folder.js";
import { tabNewArgs, createSpace, projectEnvArgv, menuGroups } from "./menu.js";

// The last agents each machine reported, shown at once while knownAgents() checks again.
const KNOWN = "add-menu.agents";

function shortcut(name) {
  const k = keys().find(b => b.section === "global" && b.action === name);
  if (!k?.keys.trim()) return "";
  const mac = window()?.platform === "macos";
  const names = mac ? { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘", fn: "fn" } : { ctrl: "Ctrl", alt: "Alt", shift: "Shift", cmd: "Super", fn: "Fn" };
  const alias = { secondary: mac ? "cmd" : "ctrl", super: "cmd", win: "cmd" };
  return k.keys.trim().split(/\s+/).map(stroke => {
    const parts = stroke.split("-");
    let key = parts.pop();
    if (key === "") { key = "-"; parts.pop(); }
    const held = new Set(parts.map(m => alias[m.toLowerCase()] ?? m.toLowerCase()));
    if (/^[A-Z]$/.test(key)) held.add("shift");
    const label = key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1).toLowerCase();
    return [...Object.keys(names).filter(m => held.has(m)).map(m => names[m]), label].join(mac ? "" : "+");
  }).join(" ");
}

export default class AddMenu extends View {
  init(_props, cx) {
    const space = spaces().find(s => s.active);
    const machine = space?.machine;
    const where = machine ?? "";
    // W of the active space: at once from the panes, then at its git toplevel when it comes from a terminal.
    this.folder = workingFolder(space, panes(), home()).cwd;
    cx.spawn(async cx => {
      this.folder = (await workingRoot(space, panes(), home(), exec)).cwd;
      cx.notify();
    });
    this.agents = shared(KNOWN)?.[where] ?? [];
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.spawn(async cx => {
      try {
        this.agents = await knownAgents({ on: machine });
        setShared(KNOWN, { ...shared(KNOWN), [where]: this.agents });
      }
      catch { this.failed = true; }
      cx.notify();
    });
  }
  // `closes`: false for a row whose action closes the menu itself (after an await).
  row(id, icon, name, action, hint = "", enabled = true, closes = true) {
    const t = theme();
    return h_flex().id(id).h(31).px(9).gap(10).rounded(7).items_center().flex_none()
      .text_color(enabled ? t.foreground : t.dim).when(enabled, el => el.hover(s => s.bg(t.selected)))
      .on_click((_e, cx) => { if (!enabled) return; if (closes) closeOverlay(props().overlay); action(cx); })
      .child(icon).child(div().flex_1().child(name)).child(div().text_size(11).text_color(t.dim).child(hint));
  }
  newSpace(machine, cx) {
    if (this.picking) return;
    this.picking = true;
    const overlay = props().overlay;
    cx.spawn(async () => {
      try { await createSpace(machine ?? null, { pick: pickFolder, run, close: () => closeOverlay(overlay) }); }
      finally { this.picking = false; }
    });
  }
  // A program's row (an agent or a tool): its key 1-9 when installed, else dimmed "not installed".
  programRow({ program, number }, spaceId, remote) {
    const t = theme();
    const icon = program.tint ? svg(program.icon).size(14).text_color(t.foreground) : image(program.icon).size(14);
    return this.row(program.key, icon, program.name, () => this.start(program, spaceId, remote),
      program.installed ? (number ? String(number) : "") : "not installed", program.installed);
  }
  start(program, spaceId, remote) {
    run("tab.new", tabNewArgs(spaceId, this.folder, { name: program.name, argv: projectEnvArgv(program.run, remote) }));
  }
  render() {
    const t = theme();
    const space = spaces().find(s => s.active);
    const remote = Boolean(space?.machine);
    const groups = menuGroups(this.agents, this.failed);
    const header = text => div().px(9).pt(8).pb(4).flex_none().text_size(11).text_color(t.dim).child(text);
    const agentsHeight = Math.max(1, groups.agents.length + (this.failed ? 1 : 0)) * 31;
    const toolsHeight = groups.tools.length ? 26 + groups.tools.length * 31 : 0;  // 26: the "Tools" header
    return v_flex().min_h(0).w_full().h(Math.min(491, 167 + agentsHeight + toolsHeight)).bg(t.popover).p(5).text_size(12.8)
      .id("add-menu").track_focus(this.handle)
      .on_key_down((e) => {
        if (e.modifiers.control || e.modifiers.platform || e.modifiers.alt) return;
        const program = /^[1-9]$/.test(e.key) ? groups.numbered[Number(e.key) - 1] : null;
        if (!program) return;
        closeOverlay(props().overlay);
        this.start(program, space?.id, remote);
      })
      .child(this.row("terminal", svg("icons/shell.svg").size(14), "Terminal", () => run("tab.new", tabNewArgs(space?.id, this.folder)), shortcut("tab.new")))
      .child(header("Start an agent"))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar()
        .children(groups.agents.map(r => this.programRow(r, space?.id, remote)))
        .when(this.failed || this.agents.length === 0, el => el.child(div().px(9).py(6).text_color(t.dim).child(this.failed ? "Could not check installed agents" : "Checking installed agents…")))
        .when(groups.tools.length > 0, el => el.child(header("Tools")).children(groups.tools.map(r => this.programRow(r, space?.id, remote)))))
      .child(div().h(1).mx(4).my(5).bg(t.border))
      .child(this.row("space", div().w(14).child("+"), "New space", (cx) => this.newSpace(space?.machine, cx), shortcut("space.new"), true, false))
      .child(this.row("worktree", svg("mods/workspace-chrome/branch.svg").size(14), "New worktree…", () => openOverlay({ mod: "worktree", kind: "dialog", width: 460, height: 280, props: { space: space?.id, folder: panes().find(p => p.focused)?.cwd, action: "new" } }), "", Boolean(space)))
      .child(this.row("worktree-open", svg("mods/workspace-chrome/branch.svg").size(14), "Open worktree\u2026", () => openOverlay({ mod: "worktree", kind: "dialog", width: 560, height: 480, props: { space: space?.id, folder: panes().find(p => p.focused)?.cwd, action: "open" } }), "", Boolean(space)));
  }
}
