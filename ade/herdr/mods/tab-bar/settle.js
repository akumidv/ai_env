// Settled tabs (docs/central-window.md "Settled tabs"): which tabs the tab bar puts away by itself. Pure functions, no Herdr
// imports (tests/settle.test.mjs). Settling and unsettling are Herdr's own (`tab.settle`, `TabInfo.settled`); this only decides.

// Nothing changed in a tab for this long: it may be settled.
export const SETTLE_AFTER_MS = 3 * 60 * 60 * 1000;
// Herdr's agent statuses that keep a tab out: at work, asking, or an answer the person has not seen yet.
const BUSY = new Set(["working", "blocked", "done"]);

// The ids of the tabs to settle now. `spaceList` = spaces() (each with its `tabs`, TabInfo); `statuses` = {tabId: [Herdr's
// agent status, ...]} from agents(). Options: `owned` = shared("space.owned") (the space ids this window owns; not an array:
// profiles are off, every space counts), `now` (ms), `startedAt` (ms, when the tab bar started: the age of a tab whose
// `changed_at` is null, as Herdr has seen no change in it since the app started).
// A tab qualifies when it is not settled yet, not its space's shown tab, runs at least one agent, none of them busy, and its last
// change is SETTLE_AFTER_MS old. A tab without agents is never settled by itself (a shell's output is not a change Herdr records).
export function tabsToSettle(spaceList, statuses, { owned = null, now, startedAt }) {
  const mine = Array.isArray(owned) ? new Set(owned) : null;
  const out = [];
  for (const space of spaceList ?? []) {
    if (mine && !mine.has(space.id)) continue;
    for (const tab of space.tabs ?? []) {
      if (tab.settled || tab.active) continue;
      const list = statuses?.[tab.id] ?? [];
      if (!list.length || list.some((s) => BUSY.has(s))) continue;
      if (now - (tab.changed_at ?? startedAt) >= SETTLE_AFTER_MS) out.push(tab.id);
    }
  }
  return out;
}

// The tab bar's order: the tabs in their places, then the settled ones (still in their places among themselves).
export function settledLast(tabs) {
  const list = tabs ?? [];
  return [...list.filter((tab) => !tab.settled), ...list.filter((tab) => tab.settled)];
}
