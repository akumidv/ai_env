// The list / diff split of the Changes panel: pure (no herdr / gpui imports), tested by tests/git-split.test.mjs.
// Each view's list (above the diff) keeps a SHARE of the height the list and the diff share (the room), as the
// Files divider does; only a drag on the divider under it changes the share, so the diff does not jump when the
// number of rows changes. Each side keeps at least MIN_PANE. Either side can be collapsed from the divider
// (`list`: the diff takes the whole room, `diff`: the list does); expanding brings the saved share back.

export const SPLIT = {
  files: { share: "filesShare", fold: "filesCollapsed", def: 0.35 },
  history: { share: "historyShare", fold: "historyCollapsed", def: 0.45 },
  compare: { share: "compareShare", fold: "compareCollapsed", def: 0.3 },
};
export const MIN_PANE = 60;
export const OLD_KEYS = ["filesH", "historyH", "compareH"]; // the px heights before shares (2026-11-27)

// The prefs without the old px keys.
export function withoutOldKeys(prefs) {
  const out = { ...(prefs ?? {}) };
  for (const k of OLD_KEYS) delete out[k];
  return out;
}

// The saved share of a view's list, else its default (an unset, reset (null) or out-of-range value).
export function savedShare(prefs, view) {
  const s = prefs?.[SPLIT[view].share];
  return Number.isFinite(s) && s > 0 && s < 1 ? s : SPLIT[view].def;
}

// Which side of a view is collapsed: "list", "diff" or null.
export function collapsedSide(prefs, view) {
  const c = prefs?.[SPLIT[view].fold];
  return c === "list" || c === "diff" ? c : null;
}

// A chevron on the divider: ▲ ("list") hides the list, ▼ ("diff") hides the diff; with one side hidden the
// other chevron (the only one shown) brings both back.
export function foldAfter(current, side) {
  return current === null ? side : current === side ? side : null;
}

// The list's height in px for a share of `room`, each side at least MIN_PANE; a room too small for both
// gives each half.
export function listHeight(share, room) {
  if (room < 2 * MIN_PANE) return Math.max(0, Math.floor(room / 2));
  return Math.min(room - MIN_PANE, Math.max(MIN_PANE, Math.round(share * room)));
}

// A drag starts from the list's laid-out height `from` (0 when the list is collapsed, `room` when the diff is).
export function startDrag(view, from, room, y) {
  return { view, y, from, room, h: from, moved: false };
}

// The list height with the pointer at window `y`.
export function dragHeight(drag, y) {
  return drag.room > 0 ? listHeight((drag.from + y - drag.y) / drag.room, drag.room) : drag.from;
}

// The share a drag leaves (saved on release).
export function dragShare(drag) {
  return drag.room > 0 ? listHeight(drag.h / drag.room, drag.room) / drag.room : SPLIT[drag.view].def;
}
