// A clone of Herdr's `tabs` (0.1.18): the Files/Changes toggles are gone (the right panel is fixed,
// see panel-tabs) and the + (new tab) sits right after the last tab. Each tab also shows its agents'
// state (read from shared("agent.state"), written by space-tree) and a click on its program icon renames it
// in place. Model and design: docs/central-window.md and docs/left-panel.md ("Agent state model").
// Sessions (docs/sessions.md): a tab rename renames its agent's session too, and a rename inside the agent renames its tab.
// Task done mark (docs/sessions.md "Task done mark"): the shown tab's ✓ button or the `tab-bar.done` command puts `✓ ` before
// the tab's and the session's name, only once its agent has finished (not working or asking); the tab stays shown and is not
// settled (owner, 2026-11-27). On a marked shown tab the ✓ button gives way to an archive button that closes the tab and then
// archives its session (owner, 2026-11-27). The mark goes when the agent works again.
// Settled tabs (docs/central-window.md "Settled tabs"): Herdr's tab.settle, by the `tab-bar.settle` command or by itself after
// 3 h without change; settled tabs are dimmed icon chips at the end of the bar.
// The shown tab's copy button copies its agent's session id (shared "session.ids", written by agent-list). A tab is dragged
// with a ghost under the pointer and an insertion marker; the drop runs Herdr's tab.move {by} (docs/central-window.md "Tab drag").
// Two tabs side by side (docs/central-window.md "Two tabs side by side"): Ctrl+click on a tab shows it beside the shown tab
// (Ctrl+Shift+click: below); the pair of each space is shared "tab-bar.split" (this mod is its one writer) and the companion's
// terminals are written into the layout's slots `companion-right` / `companion-down`. The pair is fixed (no swap on clicks);
// a companion another window shows as its shown tab is not shown here (one terminal has one size): the slot shows a copy of
// this mod with props {held} instead. The pane headers' pair buttons run this mod's commands `tab-bar.pair-*` (pair.js
// PAIR_COMMANDS), which act on the shown space like the chips' buttons; without a pair `pair-right` / `pair-down` open the tab
// picker, a copy of this mod opened as a popup with props {pick} (picker.js).
import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle, InputState, Input } from "gpui-base";
import { spaces, panes, agents, terminals, knownAgents, run, openOverlay, closeOverlay, props, theme, window, layout, settings, shared, setShared, checking, exec, notify, home, appHome, nextCommand, readTextFile, writeTextFile } from "herdr";
// Claude config variants (claude-personal): a tinted tile behind the tab icon (docs/left-panel.md).
import { variantsByAddress, variantLook } from "./variant.js";
// Agent sessions (docs/sessions.md): one name for a tab and its session, the task done mark.
import { appKeyOf, followNames, trackLinks, shortPath, LIVE_RENAME_APPS, hasDoneMark, withoutDoneMark, toggledDoneMark, canRenameNow, markDoneBlocked, doneToClear, sessionIdOf, copyIdTip } from "./session-names.js";
// Settled tabs: which to put away by itself, and the bar's order.
import { tabsToSettle, settledLast } from "./settle.js";
// Tab drag: when a press becomes a drag, the drop slot, the move.
import { dragStarted, dropSlot, clampSlot, moveBy } from "./drag.js";
// Two tabs side by side: the pair state, the companion's tree and its layout slots; the pane header's tab picker.
import { SLOTS, PAIR_COMMANDS, pairAction, openPair, closePair, companionState, shownTabOf, windowName, prunePairs, samePairs, treeFromDoc, companionTree, slotParts, slotPartOf, applyPart, canonical } from "./pair.js";
import { pickerView, pickerHeight } from "./picker.js";

const SESSIONS = "/mods/agent-list/sessions.py"; // appHome()-relative, as agent-list calls it
const RENAME_WAIT_MS = 60000; // how long a rename this mod sent waits for the published names to catch up
const SETTLE_POLL_MS = 60000; // how often stale tabs are looked for (settling is not urgent; never from render)
const COPIED_MS = 1500; // how long the copy button shows that it copied
const ARCHIVE_WAIT_MS = 2000; // archive waits this long after closing the tab, so the agent has exited and wrote its last record
const CLOSE_WAIT_MS = 120000; // how long the archive waits for the tab to be gone (Herdr asks before closing a space's last tab)
const CLOSE_POLL_MS = 500;
const PAIRS = "tab-bar.split"; // {spaceId: {tab, dir}}: the companion of each space (pair.js)
const PAIR_POLL_MS = 1000; // how often the pair follows the shown tab and the layout follows the pair
const TREE_REFRESH_MS = 10000; // how often the companion tab's pane arrangement is read again while shown
const LAYOUT_RECHECK_MS = 15000; // how often the layout file is compared with the pair although nothing changed (after a deploy)
const PICK_WAIT_MS = 50; // the picker popup closes only once its pick is in tab-bar.split: checked this often...
const PICK_TRIES = 20; // ...at most this many times
// Other windows (one Herdr per app home, docs/profiles.md): while the shown space has a pair, which tab each other live
// window shows is read from its view.json every OTHER_WINDOWS_MS; which homes have a live window is asked every
// LIVE_WINDOWS_MS (LIVE_SCRIPT: a home whose herdr-app.sock accepts a connection).
const MAIN_HOME = "/.config/herdr-app"; // home()-relative; the other homes are its ai_env/profiles/<name>
const OTHER_WINDOWS_MS = 3000;
const LIVE_WINDOWS_MS = 10000;
// argv: main home, this window's appHome(). Prints the other homes (main + ai_env/profiles/*) with a live window as JSON.
const LIVE_SCRIPT = `import glob, json, os, socket, sys
main, me = sys.argv[1], os.path.realpath(sys.argv[2])
live = []
for home in [main] + sorted(glob.glob(os.path.join(main, "ai_env", "profiles", "*"))):
    if not os.path.isdir(home) or os.path.realpath(home) == me:
        continue
    s = socket.socket(socket.AF_UNIX)
    s.settimeout(0.3)
    try:
        s.connect(os.path.join(home, "herdr-app.sock"))
        live.append(home)
    except OSError:
        pass
    finally:
        s.close()
print(json.dumps(live))`;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// ---- Agent state marks: a verbatim copy of the block in mods/space-tree/main.js (mod folders cannot
// ---- import each other), plus `worstOf` from mods/space-tree/agent-state.js. Keep the copies identical:
// ---- change them in space-tree first, then here. The model is in docs/left-panel.md ("Agent state model").
// `st` = {status, since, cache} from shared("agent.state") (status = Herdr's: working | blocked |
// done | idle, or sleeping after /compact, /clear or a new session; cache = null | "warn" | "expired");
// `now` = Date.now() read once by the caller.
// Blue is t.done: the one blue Herdr's themes name (t.accent is a grey-blue), and it differs from t.working.
const MARK_SIZE = 14;
const MARK_BEAT = { from: 1, to: 0.4, period: 1400 };

// What an agent is doing with you: working = spinner, asks (blocked) = pulsing ? in a ring,
// answered and waits for you (done, and idle once seen) = a yellow hourglass (the best time to answer: ready
// and the cache warm), sleeping (a fresh context after /compact, /clear or a new session) = an empty light blue ring.
function stateGlyph(status, t) {
  if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
  if (status === "blocked") return div().size(MARK_SIZE).flex_none().rounded(MARK_SIZE / 2).border(1.5).border_color(t.done).flex().items_center().justify_center()
    .text_size(10).font_bold().text_color(t.done).loop("opacity", MARK_BEAT).child("?");
  if (status === "sleeping") return div().size(8).mx(3).flex_none().rounded(4).border(1.5).border_color(t.accent);
  return svg("mods/space-tree/hourglass.svg").size(11).mx(1).flex_none().text_color(t.working);
}

// The prompt cache mark, in red (t.blocked is Herdr's red): from 40 min a clock alone (the agents list
// below shows the minutes); from 60 min (expired) a filled dot in the sleeping ring's footprint. Null while the
// cache is fine. `now` is unused today; it stays so every mark function takes (st, t, now).
function cacheChip(st, t, now) {
  if (!st.cache) return null;
  if (st.cache === "expired") return div().size(8).mx(3).flex_none().rounded(4).bg(t.blocked);
  return svg("mods/workspace-chrome/clock.svg").size(11).mx(1).flex_none().text_color(t.blocked);
}

// One agent's mark, a single indicator (owner's choice 2026-11-26: a glyph and a chip side by side read as two
// agents): a question or work first, then the cache chip, then waits (done, idle) or sleeps.
function stateMarks(st, t, now) {
  if (st.cache && st.status !== "blocked" && st.status !== "working") return cacheChip(st, t, now);
  return stateGlyph(st.status, t);
}

// The colour an aggregate tints a rail mark with: cache red > blue (asks) > yellow (working, waits) > dim.
function stateColor(st, t) {
  if (st.cache) return t.blocked;
  return st.status === "blocked" ? t.done : st.status === "working" || st.status === "done" ? t.working : t.dim;
}

// What an aggregate (space, group, machine, tab) shows: the most urgent interaction among `states`
// (asks > waits > working > idle > sleeping: not in URGENCY, so a lead only when all sleep) plus the cache chip of the one that lost it first. Null for none.
const URGENCY = { blocked: 4, done: 3, working: 2, idle: 1 };
function worstOf(states) {
  let lead = null;
  let chip = null;
  for (const st of states) {
    if (!lead || (URGENCY[st.status] ?? 0) > (URGENCY[lead.status] ?? 0)) lead = st;
    if (!st.cache) continue;
    if (!chip || (st.cache === "expired" && chip.cache === "warn") || (st.cache === chip.cache && st.since < chip.since)) chip = st;
  }
  return lead && { status: lead.status, since: chip ? chip.since : lead.since, cache: chip ? chip.cache : null };
}
// ---- end of the agent state marks

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays. An unnamed tab with no agent shows its folder.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return tab.named ? base : shortPath(lead?.cwd, home()) ?? base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

export default class Tabs extends View {
  init(_props, cx) {
    // The tab picker (a popup copy of this mod, opened by pairDo): no timers, no commands, only the list. It takes the
    // keyboard, as Herdr's own popups do (Escape closes it).
    this.pick = props()?.pick ?? null;
    if (this.pick) {
      this.pickFocus = cx.focus_handle();
      this.pickFocus.focus();
      return;
    }
    // The companion slot's placeholder (props {held: {window}}) while another window shows the companion: text only.
    this.held = Boolean(props()?.held);
    if (this.held) return;
    // Two tabs side by side: the companion tree shown and when it was read, the layout part last written, the other live
    // windows' shown tabs ([{name, tab}]) with the homes they come from.
    this.windows = [];
    this.windowsAt = 0;
    this.liveHomes = [];
    this.liveAt = 0;
    this.homeNames = {};
    this.pairBusy = false;
    this.tree = null;
    this.treeKey = null;
    this.treeAt = 0;
    this.pairWritten = null;
    this.pairCheckedAt = 0;
    this.noSlots = false;
    if (!checking()) cx.timer.every(PAIR_POLL_MS, (cx) => this.syncPair(cx));
    // A press on a tab: {index, id, x, grab} (its shown index and id, the window x of the press, the pointer's x inside the tab);
    // it becomes `drag` = {from, id, slot, x, grab} once the pointer moves DRAG_START_PX (x: the pointer in the bar).
    this.pressed = null;
    this.drag = null;
    this.copied = null; // the tab whose session id was just copied
    this.quiet = false; // the press began on the icon or the rename field: its release must not select the tab
    this.scroll = ScrollHandle.new();
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    // Inline rename of one tab (started by a click on its icon): one retained text state, drawn in that tab.
    this.renaming = null; // { id, shown } while a tab's name is edited; `shown` = the name it started from
    this.nameInput = InputState.new({ placeholder: "Tab name" });
    this.nameInput.on("submit", (_e, cx) => { this.finishRename(true, cx); cx.notify(); });
    this.nameInput.on("blur", (_e, cx) => { this.finishRename(true, cx); cx.notify(); });
    // Renames made inside the agents (shared "session.names", published by agent-list): {address: last name seen}, and
    // the renames this mod sent that the published names have not caught up with yet.
    this.seenNames = {};
    this.pendingNames = {};
    this.links = {}; // tabs whose name came from their agent's session (trackLinks)
    // Task done marks: the marked tabs with their agent's state stamp (doneToClear), and session renames waiting for an
    // idle-only agent to finish its turn ({terminal: {app, name}}).
    this.doneStamps = {};
    this.waitingRenames = {};
    if (!checking()) cx.timer.every(5000, (cx) => this.followSessionNames(cx));
    // A redraw every 30 s so the cache chip's minutes advance (the state itself is written by space-tree).
    if (!checking()) cx.timer.every(30000, (cx) => cx.notify());
    // programs.json entries (names, tiles) for the Claude config variants.
    this.known = [];
    if (!checking()) cx.spawn(async (cx) => { try { this.known = await knownAgents(); cx.notify(); } catch {} });
    // Settled tabs: put away the stale ones every minute; a tab Herdr saw no change in since it started counts from now.
    this.startedAt = Date.now();
    if (!checking()) cx.timer.every(SETTLE_POLL_MS, () => this.autoSettle());
    // Commands (keys.json, palette, `herdr-app do`, the pane headers): tab-bar.settle settles the shown tab, tab-bar.done toggles
    // its done mark, tab-bar.pair-* are the pair controls of the shown space (the pane headers' buttons).
    if (!checking()) cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "settle") run("tab.settle");
        else if (c === "done") this.toggleDone(null, null, cx);
        else if (PAIR_COMMANDS.includes(c)) this.pairDo(spaces().find((s) => s.active), c, cx);
        cx.notify();
      }
    });
  }

  // The copy button: the session id to the clipboard (the same id the Sessions panel's rows copy); the button shows it for a moment.
  copySessionId(tabId, id, cx) {
    cx.write_to_clipboard(id);
    this.copied = tabId;
    cx.timer.after(COPIED_MS, (cx) => { if (this.copied === tabId) { this.copied = null; cx.notify(); } });
    cx.notify();
  }

  // Every pointer move in the window while a tab is pressed: past DRAG_START_PX the press becomes a drag and the ghost follows
  // the pointer (`local_position`: in the bar). A move without the left button held ends it (released where nothing reported it).
  dragMove(e, cx) {
    const press = this.pressed;
    if (!press) return;
    if (e.pressed_button !== "left") { this.pressed = null; this.drag = null; cx.notify(); return; }
    if (!this.drag) {
      if (!dragStarted(press.x, e.position.x)) return;
      this.drag = { from: press.index, id: press.id, slot: press.index, x: 0, grab: press.grab };
    }
    this.drag.x = e.local_position.x;
    cx.notify();
  }

  // The pointer over a tab (or a settled chip, `index` past the tabs) while dragging: the slot the marker shows.
  dragOver(index, e, count, cx) {
    if (!this.drag) return;
    const slot = clampSlot(dropSlot(index, e.local_position.x, e.bounds.width), count);
    if (slot !== this.drag.slot) { this.drag.slot = slot; cx.notify(); }
  }

  // A release anywhere in the window: a drag moves its tab to the marked slot (Herdr's tab.move {by} counts the tabs that are not
  // settled, so the settled ones in between do not matter). A press that did not become a drag is left to the tab's own release.
  endDrag(cx) {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    this.pressed = null;
    const by = moveBy(d.from, d.slot);
    if (by) run("tab.move", { id: d.id, by });
    cx.notify();
  }

  // Settles the tabs of this window's spaces whose agents all rest (none working, asking or with an unseen answer) and that
  // nothing changed in for 3 h (settle.js). Unsettling is Herdr's: it brings a tab back when shown or when an agent needs you.
  autoSettle() {
    const statuses = {};
    for (const a of agents()) if (a.program?.agent) (statuses[a.tab] ??= []).push(a.status);
    // A companion is on screen beside its shown tab: it is not put away either.
    const companions = new Set(Object.values(this.pairs()).map((pair) => pair?.tab));
    for (const id of tabsToSettle(spaces(), statuses, { owned: shared("space.owned"), now: Date.now(), startedAt: this.startedAt }))
      if (!companions.has(id)) run("tab.settle", { id });
  }

  // ---- Two tabs side by side (docs/central-window.md "Two tabs side by side"; pure logic in pair.js)

  pairs() {
    const value = shared(PAIRS);
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  }

  setPairs(next) {
    if (!samePairs(next, this.pairs())) setShared(PAIRS, next);
  }

  // Ctrl+click (Ctrl+Shift+click: below) on a tab: show `tabId` beside the shown tab of `space` (the tab picker writes through
  // pickDone). The shown tab itself cannot be its own companion.
  pairWith(space, tabId, dir, cx) {
    const active = space?.tabs.find((x) => x.active)?.id;
    if (!space || !active || tabId === active) return;
    if (this.noSlots) notify({ title: "Not shown side by side", body: "This layout has no companion slots (companion-right / companion-down).", level: "info", timeout: 4000 });
    this.setPairs(openPair(this.pairs(), space.id, tabId, dir, active));
    this.syncPair(cx);
  }

  // A plain click on a tab: shows it. A click on the companion while it is shown beside does not swap (the pair is fixed,
  // owner 2026-11-27): the shown tab stays and the companion's block gets the focus (pane.focus {terminal} prefers the
  // visible layout terminal block). A companion not shown here (another window shows it, another profile's space) is
  // selected like any tab: the main area then shows it alone and the pair is kept.
  selectTab(space, tabId) {
    const pair = space ? this.pairs()[space.id] : null;
    const active = space?.tabs.find((x) => x.active)?.id ?? null;
    if (pair?.tab === tabId && shared("space.foreign") !== space.id && companionState(pair, active, this.windows).show) {
      const ps = panes().filter((p) => p.tab === tabId && p.terminal);
      const lead = (ps.find((p) => p.program?.agent) ?? ps[0])?.terminal;
      if (lead) { run("pane.focus", { terminal: lead }); return; }
    }
    run("tab.select", { id: tabId });
  }

  // A pair control of `space` (pair.js pairAction; `command` in PAIR_COMMANDS), from the chips' buttons and the pane headers'
  // (`tab-bar.pair-*`): the current orientation's button swaps the two tabs' places (the only swap: the shown tab becomes the
  // companion and the companion is shown), the other one turns the pair, places kept; "separate" ends the pair. Without a pair
  // shown beside, an orientation button opens the tab picker in its direction.
  pairDo(space, command, cx) {
    if (!space) return;
    const active = space.tabs.find((x) => x.active)?.id ?? null;
    const act = pairAction(this.pairs(), space.id, active, command);
    if (act.pick) { this.openPicker(space, act.pick); return; }
    this.setPairs(act.pairs);
    if (act.select) run("tab.select", { id: act.select });
    this.syncPair(cx);
  }

  // The tab picker at the pointer (the pane header's button the command came from): a popup copy of this mod listing the
  // space's other tabs; with a pair it also ends it ("Separate the tabs").
  openPicker(space, dir) {
    const others = space.tabs.filter((x) => !x.active).length;
    openOverlay({ mod: "tab-bar", kind: "popup", width: 280, height: pickerHeight(others + 1), props: { pick: { dir, space: space.id } } });
  }

  // Every PAIR_POLL_MS: drop pairs whose companion is gone and write the companion of the shown space into the layout (or
  // hide the slots). Nothing swaps here: a companion that became the shown tab (sidebar, keys) is shown alone and comes
  // back beside once another tab is shown; one that another window shows as its shown tab gives the slot a placeholder.
  syncPair(cx) {
    if (this.pairBusy) return;
    const list = spaces(), space = list.find((s) => s.active) ?? null, ps = panes();
    const withTerminals = new Set(ps.filter((p) => p.terminal).map((p) => p.tab));
    const pairs = prunePairs(this.pairs(), list, withTerminals);
    this.setPairs(pairs);
    const active = space?.tabs.find((x) => x.active)?.id ?? null;
    // Another profile's space: its window shows its tabs (a terminal has one size wherever it is shown).
    const pair = space && shared("space.foreign") !== space.id ? pairs[space.id] ?? null : null;
    if (!pair) { this.windows = []; this.windowsAt = 0; }
    const terms = pair ? ps.filter((p) => p.tab === pair.tab && p.terminal) : [];
    const lead = (terms.find((p) => p.program?.agent) ?? terms[0])?.terminal ?? null;
    const key = pair ? canonical([space.id, pair, terms.map((p) => p.terminal)]) : null;
    this.pairBusy = true;
    cx.spawn(async (cx) => {
      try {
        if (pair) await this.readWindows();
        const state = companionState(pair, active, this.windows);
        if (state.show && (key !== this.treeKey || Date.now() - this.treeAt > TREE_REFRESH_MS)) {
          const doc = await this.readDoc(space.machine ?? null).catch(() => null);
          this.tree = companionTree(treeFromDoc(doc, pair.tab, space.machine ?? null), terms.map((p) => p.terminal), lead);
          this.treeKey = key;
          this.treeAt = Date.now();
        }
        if (state.show) await this.showPair(pair, this.tree, null);
        else if (state.reason === "elsewhere") await this.showPair(pair, null, state.window);
        else await this.showPair(null, null, null);
        this.pairError = null;
      } catch (e) {
        this.pairError = String(e?.message ?? e);
      } finally {
        this.pairBusy = false;
        cx.notify();
      }
    });
  }

  // The other live windows' shown tabs into `this.windows` ([{name, tab}]), at most every OTHER_WINDOWS_MS: which homes have a
  // live window (LIVE_SCRIPT, every LIVE_WINDOWS_MS), then each one's view.json (Herdr's own state, read, never copied). A
  // failed probe counts as no other window (the companion is then shown as before).
  async readWindows() {
    const now = Date.now();
    if (now - this.windowsAt < OTHER_WINDOWS_MS) return;
    this.windowsAt = now;
    const mainHome = home() + MAIN_HOME;
    if (now - this.liveAt > LIVE_WINDOWS_MS) {
      this.liveAt = now;
      const r = await exec("python3", ["-c", LIVE_SCRIPT, mainHome, appHome()], { timeout: 5000 }).catch(() => null);
      let live = [];
      try { live = r?.code === 0 ? JSON.parse(r.stdout) : []; } catch {}
      this.liveHomes = Array.isArray(live) ? live.filter((x) => typeof x === "string") : [];
    }
    const windows = [];
    for (const dir of this.liveHomes) {
      const tab = shownTabOf(await readTextFile(`${dir}/view.json`).catch(() => null));
      if (!tab) continue;
      if (!(dir in this.homeNames)) this.homeNames[dir] = windowName(dir, mainHome, await readTextFile(`${dir}/profile.name`).catch(() => null));
      windows.push({ name: this.homeNames[dir], tab });
    }
    this.windows = windows;
  }

  // The machine's Herdr document (its spaces, tabs and each tab's pane arrangement), read with `hc connect` (`doc.get`); null
  // when it cannot be read. Not a documented API: pair.js falls back to the tab's lead terminal when it does not parse.
  async readDoc(machine) {
    const params = machine ? { name: "herdr-app", on: machine } : { name: "herdr-app" };
    const request = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "doc.get", params });
    const r = await exec("sh", ["-c", 'printf "%s\\n" "$1" | hc connect', "sh", request], { timeout: 5000 });
    if (r.code !== 0) return null;
    for (const line of r.stdout.split("\n")) {
      try { const m = JSON.parse(line); if (m?.id === 1) return m.result?.value ?? null; } catch {}
    }
    return null;
  }

  // Writes the slots' run-time part for `pair` / `tree` (or the placeholder for window `heldBy`) into the shown layout's file (never layout.set: it drops the layout's
  // clicks); compare-and-swap with the text read, as panel-shell does (a stale write fails and the next poll retries). The
  // file is read again only when the wanted part changed or every LAYOUT_RECHECK_MS (a deploy puts the placeholder back).
  async showPair(pair, tree, heldBy) {
    const parts = slotParts(pair, tree, heldBy), want = canonical(parts);
    if (want !== this.pairWritten || Date.now() - this.pairCheckedAt > LAYOUT_RECHECK_MS) {
      const path = `${appHome()}/layouts/${shared("layout") ?? "my-main"}.json`;
      const text = await readTextFile(path);
      if (!text) return;
      const root = JSON.parse(text);
      const nodes = Object.values(SLOTS).map((id) => find(root, id));
      this.noSlots = nodes.some((node) => !node);
      if (!this.noSlots && nodes.some((node) => canonical(slotPartOf(node)) !== canonical(parts[node.id]))) {
        for (const node of nodes) applyPart(node, parts[node.id]);
        await writeTextFile(path, JSON.stringify(root, null, 2) + "\n", text);
      }
      this.pairWritten = want;
      this.pairCheckedAt = Date.now();
    }
    // Herdr picks the file up a moment later; until then the next poll selects the child (a click may have left another).
    for (const [slot, part] of Object.entries(parts)) {
      if (!part.active) continue;
      const live = find(layout(), slot);
      if (live?.active !== part.active && live?.children?.some((c) => c.id === part.active)) run("layout.select", { stack: slot, child: part.active });
    }
  }

  // The tab picker popup: the shown space's other tabs (or the space in props), a pick opens one beside in the popup's
  // direction and closes the popup; Escape closes it.
  renderPicker() {
    const t = theme(), list = spaces();
    const space = list.find((s) => s.id === this.pick.space) ?? list.find((s) => s.active);
    const pair = space ? this.pairs()[space.id] : null;
    const ps = panes();
    const rows = (space?.tabs ?? []).filter((x) => !x.active).map((x) => {
      const lead = ps.find((p) => p.tab === x.id && p.program?.agent) ?? ps.find((p) => p.tab === x.id);
      return { id: x.id, name: label(x, lead), program: lead?.program, companion: pair?.tab === x.id && pair?.dir === this.pick.dir };
    });
    return pickerView(t, rows, this.pick.dir, (id, cx) => this.pickDone(openPair(this.pairs(), space.id, id, this.pick.dir, space.tabs.find((x) => x.active)?.id), cx),
      pair ? (cx) => this.pickDone(closePair(this.pairs(), space.id), cx) : null)
      .track_focus(this.pickFocus)
      .on_key_down((e) => { if (e.key === "escape") closeOverlay(props().overlay); });
  }

  // The picker's choice: writes the pairs, and closes the popup only once tab-bar.split holds them (closing a copy cancels
  // its pending calls, so a close in the same click could drop the write; the write is repeated while it has not landed).
  pickDone(next, cx) {
    this.setPairs(next);
    cx.spawn(async (cx) => {
      for (let i = 0; i < PICK_TRIES && !samePairs(this.pairs(), next); i++) {
        await cx.sleep(PICK_WAIT_MS);
        if (!samePairs(this.pairs(), next)) setShared(PAIRS, next);
      }
      closeOverlay(props().overlay);
    });
  }

  // The companion slot's placeholder: the companion is the shown tab of another window, so it is not shown here.
  renderHeld() {
    const t = theme(), name = props()?.held?.window ?? "another window";
    return v_flex().id("held").size_full().items_center().justify_center().gap(4).p(12).bg(t.background).text_size(12.8)
      .child(div().text_color(t.foreground).child(`Open in window ${name}`))
      .child(div().text_size(11.5).text_color(t.dim).child("Shown there, not here: one terminal has one size."));
  }

  // A click on a tab's icon: rename that tab in place, prefilled with the name it shows (a named tab: its
  // name, marker included), all selected. The field is drawn on the next render, so the focus is asked again then.
  startRename(tab, shown, cx) {
    this.finishRename(true, cx);
    this.renaming = { id: tab.id, shown };
    this.nameInput.set_value(shown);
    this.nameInput.set_selected_range({ start: 0, end: shown.length });
    this.nameInput.focus();
    this.focusName = true;
    cx.notify();
  }

  // Ends the rename (Enter, blur, Escape); `renaming` is cleared first so the blur it causes is a no-op.
  // An empty or unchanged name writes nothing (an unchanged one would turn a live-titled tab into a named one).
  // A tab whose lead pane runs an agent with a live rename renames its session too, with the whole name (docs/sessions.md);
  // other tabs (opencode, no agent) are renamed alone, silently.
  finishRename(save, cx) {
    const target = this.renaming;
    if (!target) return;
    this.renaming = null;
    const name = this.nameInput.value().trim();
    this.nameInput.blur();
    if (!save || !name || name === target.shown) return;
    this.renameLinked(target.id, name, false, cx);
  }

  // Renames a tab and, when its lead pane runs an agent with a live rename, its session (an empty name: the tab alone, back to
  // Herdr's automatic name). `wait`: an idle-only harness whose agent is busy gets the session rename when its turn ends
  // (followSessionNames); otherwise sessions.py is called at once and a refusal is a toast. A newer rename replaces a waiting one.
  renameLinked(tabId, name, wait, cx) {
    run("tab.rename", { id: tabId, name });
    const lead = panes().find(p => p.tab === tabId && p.program?.agent);
    const agent = lead?.terminal ? agents().find(a => a.address === lead.terminal) : null;
    const app = lead?.terminal ? appKeyOf(lead, agent?.app) : null;
    if (!app || !LIVE_RENAME_APPS.has(app)) return;
    delete this.waitingRenames[lead.terminal];
    if (!name) return;
    if (wait && !canRenameNow(app, agent?.status)) { this.waitingRenames[lead.terminal] = { app, name }; this.holdName(lead.terminal, name); }
    else this.renameSession(lead.terminal, app, name, cx);
  }

  // A session rename that waits: its name counts as seen and sent, so the published old name neither renames the tab back
  // nor ends its link (followNames, trackLinks). Refreshed on every poll while it waits.
  holdName(terminal, name) {
    this.seenNames[terminal] = name;
    this.pendingNames[terminal] = { name, until: Date.now() + RENAME_WAIT_MS };
  }

  // The statuses known for the lead agent of a tab (`lead`: its pane): Herdr's and agent.state's (`states`), for
  // markDoneBlocked. Empty without an agent.
  leadStatuses(lead, states) {
    if (!lead?.program?.agent || !lead.terminal) return [];
    return [agents().find(a => a.address === lead.terminal)?.status ?? null, states[lead.terminal]?.status ?? null];
  }

  // The ✓ button (unmarked tabs only) and `tab-bar.done` (tab = null: the shown tab of the shown space): flips the mark in the
  // tab's name as it shows (`shown`, else computed) and in its session's. Only the name changes: the tab is neither settled nor deselected
  // (owner, 2026-11-27). The mark is set only once the tab's agent has finished (markDoneBlocked; the command then shows a
  // toast); removing it is always allowed.
  toggleDone(tab, shown, cx) {
    const target = tab ?? spaces().find(p => p.active)?.tabs.find(x => x.active);
    if (!target) return;
    const ps = panes();
    const lead = ps.find(p => p.tab === target.id && p.program?.agent) ?? ps.find(p => p.tab === target.id);
    const name = toggledDoneMark(shown ?? label(target, lead));
    const states = shared("agent.state") ?? {};
    if (hasDoneMark(name)) {
      const blocked = markDoneBlocked(this.leadStatuses(lead, states));
      if (blocked) { notify({ title: "Not marked done", body: blocked, level: "info", timeout: 4000 }); return; }
    }
    this.renameLinked(target.id, name, true, cx);
    if (!hasDoneMark(name)) return;
    // The agent's stamp now, so a whole turn before the next poll still clears the mark (doneToClear).
    const since = lead?.program?.agent ? states[lead.terminal]?.since : null;
    if (Number.isFinite(since)) this.doneStamps[target.id] = { since };
  }

  // Clears the done mark of the tabs whose agent works again (doneToClear), in this window's spaces (shared "space.owned" when
  // profiles are on), and runs the session renames that waited for their agent to finish a turn.
  followDoneMarks(cx) {
    const list = agents();
    for (const [terminal, w] of Object.entries(this.waitingRenames)) {
      const agent = list.find(a => a.address === terminal);
      if (!agent) delete this.waitingRenames[terminal];
      else if (canRenameNow(w.app, agent.status)) { delete this.waitingRenames[terminal]; this.renameSession(terminal, w.app, w.name, cx); }
      else this.holdName(terminal, w.name);
    }
    const owned = shared("space.owned");
    const mine = Array.isArray(owned) ? new Set(owned) : null;
    const states = shared("agent.state") ?? {};
    const ps = panes();
    const tabs = [];
    for (const space of spaces()) {
      if (mine && !mine.has(space.id)) continue;
      for (const tab of space.tabs) {
        const lead = ps.find(p => p.tab === tab.id && p.program?.agent);
        const agent = lead?.terminal ? list.find(a => a.address === lead.terminal) : null;
        tabs.push({ id: tab.id, name: tab.name, status: agent?.status ?? null, since: states[lead?.terminal]?.since ?? null });
      }
    }
    const next = doneToClear(this.doneStamps, tabs);
    this.doneStamps = next.stamps;
    for (const id of next.clear) this.renameLinked(id, withoutDoneMark(tabs.find(x => x.id === id).name), true, cx);
  }

  // The archive button of a marked tab (owner, 2026-11-27): the tab closes at once, its agent exits, and then the session
  // goes to the harness's own archive (`sessions.py archive`, as the Sessions panel's Archive). Archiving waits for the exit
  // so a harness writing on exit (Codex's rollout) cannot write past the move. A failure is a toast; the tab is gone anyway.
  // The close may be asked about first (a space's last tab), so the archive waits until the tab is really gone;
  // a cancelled close archives nothing.
  archiveTab(tabId, app, sessionId, cx) {
    run("tab.close", { id: tabId });
    if (!app || !sessionId) return;
    cx.spawn(async (cx) => {
      const tabExists = () => spaces().some((s) => s.tabs.some((t) => t.id === tabId));
      for (let waited = 0; tabExists(); waited += CLOSE_POLL_MS) {
        if (waited >= CLOSE_WAIT_MS) return;
        await cx.sleep(CLOSE_POLL_MS);
      }
      await cx.sleep(ARCHIVE_WAIT_MS);
      try {
        const r = await exec("python3", [appHome() + SESSIONS, "archive", "--app", app, "--id", sessionId], { timeout: 30000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim());
      } catch (e) {
        notify({ title: "Session not archived", body: `${sessionId}: ${String(e?.message ?? e)}`.slice(0, 200), level: "warning", timeout: 8000 });
      }
    });
  }

  // `sessions.py rename --terminal`: the agent renames itself live. The name is recorded as seen first so it does not
  // come back as a rename from inside; a failure is a short toast and the tab keeps its new name.
  renameSession(terminal, app, name, cx) {
    this.seenNames[terminal] = name;
    this.pendingNames[terminal] = { name, until: Date.now() + RENAME_WAIT_MS };
    cx.spawn(async () => {
      try {
        const r = await exec("python3", [appHome() + SESSIONS, "rename", "--app", app, "--terminal", terminal, "--name", name], { timeout: 30000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim());
        let kept = name;
        try { kept = JSON.parse(r.stdout)?.name || name; } catch {}
        // The harness may keep another name (Claude changes one another live session holds): the tab follows it once
        // the published names show it.
        this.pendingNames[terminal] = { name: kept, until: Date.now() + RENAME_WAIT_MS };
      } catch (e) {
        delete this.pendingNames[terminal];
        this.seenNames[terminal] = (shared("session.names") ?? {})[terminal] ?? null;
        notify({ title: "Session not renamed", body: String(e?.message ?? e).slice(0, 200), level: "warning", timeout: 6000 });
      }
    });
  }

  // Runs every 5 s, also when shared "session.names" is not published yet (the drop on exit needs only panes()).
  // A rename inside the agent (`/rename`, `/name`) renames its tab: the lead agent's published name changed to one that
  // differs from the tab's (docs/sessions.md "Reverse direction"). Every space's tabs, not only the shown one. The done marks
  // go first, so a mark cleared now holds its new name before the published old one is compared.
  followSessionNames(cx) {
    this.followDoneMarks(cx);
    const published = shared("session.names");
    const names = published && typeof published === "object" ? published : {};
    const ps = panes();
    const tabs = new Map();
    const all = [];
    for (const space of spaces()) for (const tab of space.tabs) {
      const lead = ps.find(p => p.tab === tab.id && p.program?.agent);
      if (lead?.terminal) tabs.set(lead.terminal, { id: tab.id, name: tab.name, named: tab.named });
      all.push({ id: tab.id, name: tab.name, named: tab.named, terminal: lead?.terminal ?? null });
    }
    const now = Date.now();
    const next = followNames(this.seenNames, names, tabs, this.pendingNames, now);
    this.seenNames = next.seen;
    this.pendingNames = next.pending;
    for (const r of next.renames) run("tab.rename", r);
    // The agent exited back to the shell: a tab named after its session gets Herdr's automatic name again, so it shows the
    // folder; resuming the session brings the name back (followNames, first sight on an unnamed tab).
    const linked = trackLinks(this.links, all, this.seenNames, now);
    this.links = linked.links;
    for (const id of linked.drops) run("tab.rename", { id, name: "" });
  }

  // A settled tab: a dimmed chip with its program icon (on the variant's tile) at the end of the bar, the name in the tooltip.
  // A click shows the tab and Herdr unsettles it; it takes no part in dragging. The first chip keeps a gap from the tabs.
  settledChip(tab, program, look, name, space, first, count, t) {
    const spaceId = space.id;
    const icon = !program?.icon ? svg("mods/workspace-chrome/terminal.svg").size(14).text_color(t.muted)
      : program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14);
    return div().id(`tab-${tab.id}`).h(29).px(6).flex().items_center().justify_center().flex_none().rounded(7).opacity(0.5)
      .when(first, e => e.ml(8))
      .tooltip(`${name} · settled — click to show`)
      .hover(s => s.bg(t.hover).opacity(1))
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation(); this.pressed = null; this.quiet = false;
        const dir = this.pairClick(e);
        if (dir) { this.quiet = true; this.pairWith(space, tab.id, dir, cx); }
      })
      .when(Boolean(this.drag), e => e.on_mouse_move((ev, cx) => this.dragOver(count, ev, count, cx))) // not a drop target: after the last tab
      .on_mouse_up("left", () => {
        if (this.drag) return;
        this.pressed = null;
        if (this.quiet) { this.quiet = false; return; }
        this.selectTab(space, tab.id);
      })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: tab.id, space: spaceId } } }); })
      .on_mouse_up("middle", (_e, cx) => { cx.stop_propagation(); run("tab.close", { id: tab.id }); })
      .child(div().px(2).py(2).rounded(4).flex_none().when(Boolean(look), e => e.bg(look.tile)).child(icon));
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The direction a press on a tab asks for: Ctrl (Cmd on macOS) = beside ("right"), with Shift = below ("down"); null for a
  // plain press.
  pairClick(e) {
    const m = e?.modifiers;
    if (!m || !(m.control || (m.platform && window()?.platform === "macos"))) return null;
    return m.shift ? "down" : "right";
  }

  render() {
    if (this.pick) return this.renderPicker();
    if (this.held) return this.renderHeld();
    const t = theme();
    const bar = shared("profile.tint") ?? t.chrome; // the title row: chrome with the profile colour mixed in (space-tree writes it)
    const space = spaces().find(p => p.active);
    const shown = settledLast(space?.tabs ?? []); // settled tabs go last, as chips
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    if (this.renaming && !shown.some(tab => tab.id === this.renaming.id)) this.renaming = null; // its tab or space is gone
    if (this.focusName && this.renaming) { this.focusName = false; this.nameInput.focus(); }
    // Agent states, read once per render: the tab's agents are the agents() entries of that tab. An agent the
    // sidebar has not stamped yet shows by Herdr's own status.
    const now = Date.now();
    const states = shared("agent.state") ?? {};
    const byTab = {};
    const reported = {}; // address -> the app the agent reports (appKeyOf)
    for (const a of agents()) {
      reported[a.address] = a.app;
      if (a.program?.agent) (byTab[a.tab] ??= []).push(states[a.address] ?? { status: a.status, since: now, cache: null });
    }
    const ids = shared("session.ids");
    const ps = panes();
    const variants = variantsByAddress(terminals());
    const stop = (_e, cx) => cx.stop_propagation();
    const pair = space ? this.pairs()[space.id] ?? null : null; // the shown space's two tabs side by side
    // Whether the companion is shown here; "elsewhere": another window shows it as its shown tab (this.windows, from the poll).
    const pairState = companionState(pair, shown[active]?.id ?? null, this.windows);
    const dirWord = (dir) => (dir === "down" ? "below" : "beside");
    // The pair's two orientation buttons: the current one (accent) swaps the two tabs' places, the other turns the pair.
    const orientButtons = (c) => ["right", "down"].map((dir) => {
      const current = pair.dir === dir;
      const tip = current ? "Swap places: show the companion here and this tab " + dirWord(dir) + " it"
        : dir === "down" ? "Stack them: the companion below the shown tab" : "Side by side: the companion beside the shown tab";
      return div().id(`pair-${dir}-${c.id}`).p(1).rounded(4).flex_none().text_color(current ? t.accent : t.dim)
        .hover(s => s.bg(t.hover).text_color(current ? t.accent : t.foreground)).tooltip(tip)
        .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); this.pairDo(space, `pair-${dir}`, cx); })
        .child(svg(`mods/pane-header/split-${dir}.svg`).size(14));
    });
    const separate = (c) => div().id(`pair-separate-${c.id}`).p(1).rounded(4).flex_none().text_color(t.dim)
      .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Separate the tabs")
      .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); this.pairDo(space, "pair-separate", cx); })
      .child(svg("mods/tab-bar/unlink.svg").size(14));
    const firstSettled = shown.findIndex(tab => tab.settled);
    const count = firstSettled < 0 ? shown.length : firstSettled; // the tabs that are not settled: the drop slots are 0..count
    if (this.drag && shown[this.drag.from]?.id !== this.drag.id) { this.drag = null; this.pressed = null; } // its tab moved or went
    const drag = this.drag;
    const by = drag ? moveBy(drag.from, drag.slot) : 0; // the marker shows only where the drop would move the tab
    let ghost = null; // the dragged tab's chip, drawn under the pointer
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const lead = ps.find(p => p.tab === c.id && p.program?.agent) ?? ps.find(p => p.tab === c.id);
      const program = lead?.program;
      const look = lead?.terminal && variants.has(lead.terminal) ? variantLook(variants.get(lead.terminal), this.known) : null;
      const name = label(c, lead);
      const editing = this.renaming?.id === c.id;
      if (c.settled) return this.settledChip(c, program, look, name, space, i === firstSettled, count, t);
      // A new element per place (the tab and the ghost each get their own).
      const icon = () => program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14);
      const dragged = drag?.from === i;
      if (dragged) ghost = h_flex().h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8).opacity(0.9).shadow_md()
        .border(1).border_color(t.accent).bg(t.raised).text_color(t.foreground)
        .when(Boolean(program?.icon), el => el.child(div().px(2).py(2).rounded(4).flex_none().when(Boolean(look), e => e.bg(look.tile)).child(icon())))
        .child(div().max_w(170).truncate().child(name));
      // The insertion marker: a 2 px accent bar in the gap before this tab, or after the last one.
      const marker = (edge) => div().absolute().top(4).bottom(4).w(2).rounded(1).bg(t.accent).when(edge === "left", e => e.left(i === 0 ? 0 : -2.5)).when(edge === "right", e => e.right(-2.5));
      const sessionId = c.active && lead?.terminal ? sessionIdOf(ids, lead.terminal, appKeyOf(lead, reported[lead.terminal])) : null;
      const worst = byTab[c.id] ? worstOf(byTab[c.id]) : null;
      // A tab stays quiet (no mark for idle) while its agents are idle with the cache fine.
      const marks = worst && (worst.status !== "idle" || worst.cache) ? stateMarks(worst, t, now) : null;
      // Two tabs side by side: the shown tab and the companion carry the orientation buttons; the companion's chip is tinted
      // in accent and ends the pair with "separate". A companion that is the shown tab itself shows alone (a dim mark).
      const companion = pair?.tab === c.id && !c.active;
      const alone = pair?.tab === c.id && c.active;
      const mainOfPair = Boolean(pair) && c.active && !alone;
      const heldBy = companion && pairState.reason === "elsewhere" ? pairState.window : null;
      return h_flex().id(`tab-${c.id}`).relative().h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .border(1).border_color(c.active ? t.border : companion ? t.accent : bar).bg(c.active ? t.raised : companion ? t.accent + "1f" : bar).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .when(dragged, el => el.opacity(0.35))
        .when(by !== 0 && drag?.slot === i, el => el.child(marker("left")))
        .when(by !== 0 && drag?.slot === count && i === count - 1, el => el.child(marker("right")))
        // A double-click starts the same inline rename as the icon (prefilled with the name shown, so the session follows);
        // its release neither selects nor moves the tab.
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          if (e.click_count === 2) { this.quiet = true; this.pressed = null; if (!editing) this.startRename(c, name, cx); return; }
          // Ctrl+click: show this tab beside the shown one (Shift: below); neither a select nor a drag.
          const dir = this.pairClick(e);
          if (dir) { this.quiet = true; this.pressed = null; this.pairWith(space, c.id, dir, cx); return; }
          // The press may become a drag (dragMove); the window handlers that follow it are attached on the next render.
          this.quiet = false; this.pressed = { index: i, id: c.id, x: e.position.x, grab: e.local_position?.x ?? 0 }; cx.notify();
        })
        .when(Boolean(drag), el => el.on_mouse_move((e, cx) => this.dragOver(i, e, count, cx)))
        .on_mouse_up("left", () => {
          if (this.drag) return; // a drag ends in endDrag (the window's release), wherever the pointer is
          const from = this.pressed?.index ?? null; this.pressed = null;
          if (this.quiet) this.quiet = false; // the release of a press on the icon or the field: no select
          else if (from === i) this.selectTab(space, c.id);
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        // A middle click closes the tab, as its ✕ does (owner, 2026-12-05).
        .on_mouse_up("middle", (_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); })
        // The icon is the quick-rename handle: the press does not reach the tab (no drag, no select).
        .when(Boolean(program?.icon), el => el.child(div().id(`tab-icon-${c.id}`).px(2).py(2).rounded(4).flex_none().cursor_pointer()
          .tooltip(look ? `${look.name} · rename tab` : "Rename tab")
          .when(Boolean(look), e => e.bg(look.tile))
          .hover(s => s.bg(t.border))
          .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.quiet = true; })
          .on_click((_e, cx) => { cx.stop_propagation(); this.startRename(c, name, cx); })
          .child(icon())))
        .child(editing
          ? div().id(`tab-name-${c.id}`).w(150).h(21).px(6).flex().items_center().rounded(4).border_1().border_color(t.accent).cursor_text()
            .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.quiet = true; })
            .on_key_down((e, cx) => { if (e.key === "escape") { this.finishRename(false, cx); cx.notify(); } })
            .child(Input.new(this.nameInput).h_full().text_size(12.8).text_color(t.foreground))
          : div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(Boolean(marks), el => el.child(marks))
        // The companion is the shown tab of another window: shown there, not here (the slot says so).
        .when(Boolean(heldBy), el => el.child(div().id(`pair-held-${c.id}`).size(14).flex_none().rounded(7).border(1.5).border_color(t.blocked)
          .flex().items_center().justify_center().text_size(10).font_bold().text_color(t.blocked)
          .tooltip(`Also open in window ${heldBy}: shown there, not here (one terminal has one size)`).child("!")))
        .when(companion || mainOfPair, el => el.children(orientButtons(c)))
        .when(alone, el => el.child(div().id(`pair-alone-${c.id}`).flex_none().text_color(t.dim)
          .tooltip(`Companion of a pair, shown alone while it is the shown tab: it comes back ${dirWord(pair.dir)} the next tab you show`)
          .child(svg(`mods/pane-header/split-${pair.dir === "down" ? "down" : "right"}.svg`).size(14))))
        .when(companion || alone, el => el.child(separate(c)))
        // Task done (docs/sessions.md "Task done mark"): ✓ before the tab's and the session's name; the tab stays shown.
        // It is set only once the tab's agent has finished: while it works or asks the button is dimmed and does nothing.
        // A marked tab shows an archive button instead, which closes the tab and archives its session (owner, 2026-11-27); the mark is taken off by the
        // Sessions panel's "Mark not done", by `tab-bar.done`, or by itself when the agent works again.
        .when(c.active, el => {
          if (hasDoneMark(name)) {
            const app = lead?.terminal ? appKeyOf(lead, reported[lead.terminal]) : null;
            return el.child(div().id(`archive-${c.id}`).text_color(t.dim)
            .tooltip(sessionId ? "Archive: close this finished tab and archive its session (Sessions → Archived)"
              : "Archive: close this finished tab (its session is not known: nothing to archive)")
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => { cx.stop_propagation(); this.archiveTab(c.id, app, sessionId, cx); })
            .child(svg("mods/workspace-chrome/archive.svg").size(12)));
          }
          const blocked = markDoneBlocked(this.leadStatuses(lead, states));
          return el.child(div().id(`done-${c.id}`).text_color(t.dim)
            .tooltip(blocked ?? "Done: put ✓ before the tab's and its session's name")
            .on_mouse_down("left", stop)
            .when(Boolean(blocked), e => e.opacity(0.45))
            .when(!blocked, e => e.on_click((_e, cx) => { cx.stop_propagation(); this.toggleDone(c, name, cx); }))
            .child(svg("mods/workspace-chrome/check.svg").size(12)));
        })
        // Copy the agent's session id (docs/central-window.md "Copy session id"): only with a known id; green for a moment after a copy.
        .when(Boolean(sessionId), el => el.child(div().id(`copy-id-${c.id}`).text_color(this.copied === c.id ? t.ansi2 : t.dim)
          .tooltip(copyIdTip(sessionId, this.copied === c.id))
          .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); this.copySessionId(c.id, sessionId, cx); })
          .child(svg("mods/tab-bar/copy.svg").size(12))))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const tabs = shown.map(item); // fills `ghost`
    return h_flex().relative().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(bar).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { if (!this.drag) this.pressed = null; this.quiet = false; })
      // A pressed tab follows the pointer anywhere in the window (on_mouse_move stops at the element's edge), until the release.
      .when(Boolean(this.pressed), el => el.on_window_mouse_move((e, cx) => this.dragMove(e, cx)).on_window_mouse_up("left", (_e, cx) => this.endDrag(cx)))
      .when(Boolean(drag), el => el.cursor_grabbing())
      .on_scroll_wheel(e => this.wheel(e))
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
        .children(tabs)
        // New tab: right after the tabs, like a browser; our add-menu (new tabs start in the space's working folder).
        .child(button("tab-new", "+", () => openOverlay({ mod: "add-menu", kind: "popup", width: 250, height: 512 }))))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/tab-bar/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/tab-bar/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/tab-bar/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))))
      // The dragged tab under the pointer, where it was grabbed; it takes no pointer events (no handlers).
      .when(Boolean(ghost), el => el.child(div().absolute().top(0).bottom(0).left(drag.x - drag.grab).flex().items_center().child(ghost)));
  }
}
