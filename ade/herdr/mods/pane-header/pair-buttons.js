// Two tabs side by side (docs/central-window.md "Two tabs side by side"): which pair buttons a pane header shows. Pure, no
// Herdr imports (tests/pane-header.test.mjs). The buttons run the tab bar's mod commands (`tab-bar.pair-*`; tab-bar is the one
// writer of shared "tab-bar.split" and acts on the shown space), the same handlers as the buttons on its chips.

const DIRS = ["right", "down"];
const word = (dir) => (dir === "down" ? "below" : "beside");

// `pair` = shared("tab-bar.split")[the shown space] (or null), `activeId` = that space's shown tab, `others` = how many other
// tabs the space has, `companion` = the header is the companion's (props {companion: true}), not a pane's of the main area.
// Returns [{ key, icon, command, current, tip }] in drawing order:
// - a pair shown beside (its companion is not the shown tab): side by side and stacked (the current orientation `current`:
//   it swaps the two tabs' places; the other turns the pair), then "Separate the tabs";
// - otherwise, on a main-area pane of a space with another tab: side by side and stacked open the tab picker; nothing on the
//   companion's header (there is no companion shown) or when the space has no other tab.
export function pairButtons(pair, activeId, others, companion = false) {
  const beside = Boolean(pair && activeId && pair.tab && pair.tab !== activeId && DIRS.includes(pair.dir));
  const button = (dir, current, tip) => ({ key: dir, icon: `mods/pane-header/split-${dir}.svg`, command: `tab-bar.pair-${dir}`, current, tip });
  if (!beside) {
    if (companion || !(others > 0)) return [];
    return DIRS.map((dir) => button(dir, false, `Show another tab ${word(dir)}`));
  }
  const swap = companion ? `Swap places: show this tab in the main area and the shown tab ${word(pair.dir)} it`
    : `Swap places: show the companion here and this tab ${word(pair.dir)} it`;
  return [
    ...DIRS.map((dir) => pair.dir === dir ? button(dir, true, swap)
      : button(dir, false, dir === "down" ? "Stack them: the companion below the shown tab" : "Side by side: the companion beside the shown tab")),
    { key: "separate", icon: "mods/tab-bar/unlink.svg", command: "tab-bar.pair-separate", current: false, tip: "Separate the tabs" },
  ];
}
