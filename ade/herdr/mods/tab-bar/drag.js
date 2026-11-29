// Dragging a tab (docs/central-window.md "Tab drag"): when a press becomes a drag, where the tab drops and how far it moves.
// Pure functions, no Herdr imports (tests/tab-drag.test.mjs).

// The pointer must move this far (px, along the bar) from the press before the press is a drag.
export const DRAG_START_PX = 4;

// Whether a press at `pressX` became a drag at `x` (window x, px).
export function dragStarted(pressX, x, threshold = DRAG_START_PX) {
  return Math.abs(x - pressX) >= threshold;
}

// The drop slot while the pointer is over the shown tab at `index`: a gap between tabs, 0 = before the first, n = after the
// last of n. Its left half is the gap before it, its right half the gap after it. `localX` = the pointer's x in that tab,
// `width` = the tab's width.
export function dropSlot(index, localX, width) {
  return width > 0 && localX >= width / 2 ? index + 1 : index;
}

// The slot clamped to the tabs a tab can drop between (`count` = the tabs that are not settled: settled chips at the end of the
// bar are not drop targets, a slot over them is the end of the tabs).
export function clampSlot(slot, count) {
  return Math.max(0, Math.min(count, slot));
}

// How many places the tab at `from` moves when dropped at `slot`, for Herdr's `tab.move {id, by}` (by counts the tabs that are
// not settled, as `tab.next` does); 0 = no move (the gaps on either side of the tab itself).
export function moveBy(from, slot) {
  return slot > from ? slot - from - 1 : slot - from;
}
