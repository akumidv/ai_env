// Two tabs side by side (docs/central-window.md "Two tabs side by side"): the tab picker, a popup the tab bar opens when a pane
// header's split button runs `tab-bar.pair-right` / `tab-bar.pair-down` without a pair (`openOverlay({mod: "tab-bar", kind:
// "popup", props: {pick: {dir, space}}})`). It lists the space's other tabs; the chosen one is shown beside the shown tab in
// that direction. A copy of the tab bar draws it, so `tab-bar.split` keeps one writer (this mod).
import { div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";

export const ROW_PX = 31;
// The popup's height for `count` rows (tabs plus the close row, if any): a title, the rows, padding.
export const pickerHeight = (count) => Math.min(400, 40 + Math.max(1, count) * ROW_PX);

// `rows` = [{ id, name, program, companion }] (the space's tabs other than the shown one); `dir` = "right" | "down";
// `onPick(id, cx)` opens a tab beside; `onClose(cx)` (null without a pair) ends the pair (`cx`: the click's).
export function pickerView(t, rows, dir, onPick, onClose) {
  const icon = (program) => !program?.icon ? svg("mods/workspace-chrome/terminal.svg").size(14).text_color(t.muted)
    : program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14);
  const row = (id, pic, name, mark, action) => h_flex().id(id).h(ROW_PX).px(9).gap(10).rounded(7).items_center().flex_none()
    .text_color(t.foreground).hover((s) => s.bg(t.selected)).cursor_pointer()
    .on_click((_e, cx) => action(cx))
    .child(pic).child(div().flex_1().min_w(0).truncate().child(name))
    .when(Boolean(mark), (el) => el.child(div().text_size(11).text_color(t.accent).child(mark)));
  return v_flex().id("tab-pick").min_h(0).size_full().bg(t.popover).p(5).text_size(12.8)
    .child(div().px(9).pt(4).pb(6).text_size(11).text_color(t.dim).child(dir === "down" ? "Show a tab below this one" : "Show a tab beside this one"))
    .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar()
      .children(rows.map((x) => row(`pick-${x.id}`, icon(x.program), x.name, x.companion ? "shown" : "", (cx) => onPick(x.id, cx))))
      .when(!rows.length, (el) => el.child(div().px(9).py(6).text_color(t.dim).child("No other tab in this space"))))
    .when(Boolean(onClose), (el) => el.child(div().h(1).mx(4).my(4).bg(t.border))
      .child(row("pick-close", svg("mods/tab-bar/unlink.svg").size(12).text_color(t.muted), "Separate the tabs", "", (cx) => onClose(cx))));
}
