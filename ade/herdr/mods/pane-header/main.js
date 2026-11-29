// A clone of Herdr's `pane` (0.1.18), the pane header of layouts/my-main.json:
//   { "tab": "active", "pane": { "header": { "content": { "mod": "pane-header" } } } }
// Shows the program's icon (the app's program table), the agent's name or
// the terminal's title, the folder, and the agent's status; buttons zoom and close
// this pane. Props from the app: { pane, terminal }. Click: focus the pane.
// Changed from the shipped one (docs/central-window.md "Two tabs side by side"): the split right / split down buttons are the
// pair controls of two tabs side by side instead of splitting a new shell (the split keys in keys.json still split). Without a
// pair they open the tab bar's tab picker (shown only when the space has another tab); with one, the current orientation's
// button swaps the two tabs' places, the other turns the pair, and "Separate the tabs" ends it (pair-buttons.js). They run the
// tab bar's commands `tab-bar.pair-*`: tab-bar is the one writer of shared "tab-bar.split", which this mod only reads.
// A copy with props {companion: true} is the companion's header (the companion slot's card, pair.js companionNode): the
// companion tab's lead pane (name, folder, status) and the same pair buttons; no zoom or close.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, home, layout, spaces, shared } from "herdr";
import { pairButtons } from "./pair-buttons.js";

// Match the first visible tab frame, including the active child of a stack.
function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter(child => !child.hidden);
    children = [visible.find(child => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = paneFrame(child);
    if (frame) return frame;
  }
  return null;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

export default class Pane extends View {
  init() { this.hovered = false; }

  me() {
    return panes().find((p) => p.pane === props()?.pane);
  }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane-header/${icon}.svg`).size(14));
  }

  // A pair button (pair-buttons.js): runs the tab bar's command. The press stops here too, so it reaches neither the header
  // (pane focus) nor the pane frame under it; the current orientation is in accent.
  pairButton(t, id, b) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(b.current ? t.accent : t.dim)
      .hover((s) => s.bg(t.hover).text_color(b.current ? t.accent : t.foreground))
      .tooltip(b.tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(b.command);
      })
      .child(svg(b.icon).size(14));
  }

  // The header row: icon, name, folder, status, then `buttons` while the pointer is on it. `id` names the row, `onClick` is
  // the click on the row itself, `companion` rounds the top corners inside the companion's card.
  head(t, id, lead, name, onClick, buttons, companion) {
    const pic = icon(lead?.program, 14, t.dim);
    const st = lead?.status;
    const bottom = !companion && paneFrame(layout())?.header?.position === "bottom";
    return h_flex()
      .id(id)
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.background)
      .when(companion, el => el.rounded_t(9))
      .when(bottom, el => el.border_t(1))
      .when(!bottom, el => el.border_b(1))
      .border_color(t.border)
      .text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(onClick)
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
      .child(div().flex_1().truncate().text_color(t.dim).child(folder(lead?.cwd)))
      .when(st === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, el => el.children(buttons()));
  }

  // The companion's header: the shown space's pair, its companion tab's lead pane (first agent pane, else first pane); the
  // tab's own name when it has one. A click focuses the companion (pane.focus {terminal} prefers the visible layout block).
  renderCompanion(t) {
    const space = spaces().find((s) => s.active);
    const active = space?.tabs.find((x) => x.active)?.id ?? null;
    const pair = space ? pairsOf(shared("tab-bar.split"))[space.id] ?? null : null;
    const tab = pair ? space.tabs.find((x) => x.id === pair.tab) : null;
    if (!tab) return div().size_full().bg(t.background).rounded_t(9);
    const ps = panes().filter((p) => p.tab === tab.id);
    const lead = ps.find((p) => p.program?.agent) ?? ps[0];
    const name = tab.named ? tab.name : paneName(lead) ?? tab.name;
    const buttons = pairButtons(pair, active, space.tabs.length - 1, true);
    return this.head(t, "companion-head", lead, name, () => { if (lead?.terminal) run("pane.focus", { terminal: lead.terminal }); },
      () => buttons.map((b) => this.pairButton(t, `ch-${b.key}`, b)), true);
  }

  render(cx) {
    const t = theme();
    if (props()?.companion) return this.renderCompanion(t);
    const p = this.me();
    if (!p) return div();
    const pane = p.pane;
    const space = spaces().find((s) => s.tabs.some((x) => x.id === p.tab));
    const active = space?.tabs.find((x) => x.active)?.id ?? null;
    const pair = space ? pairsOf(shared("tab-bar.split"))[space.id] ?? null : null;
    const buttons = pairButtons(pair, active, space ? space.tabs.length - 1 : 0);
    return this.head(t, `pane-head-${pane}`, p, paneName(p), () => run("pane.focus", { pane }), () => [
      ...buttons.map((b) => this.pairButton(t, `ph-${b.key}-${pane}`, b)),
      this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }),
      this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane }),
    ], false);
  }
}

// What a header calls a pane: its given name, an agent's or shell's program name, the terminal's title.
function paneName(p) {
  if (!p) return null;
  return p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
}

// shared("tab-bar.split") as an object (tab-bar writes it; anything else reads as no pairs).
function pairsOf(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}
