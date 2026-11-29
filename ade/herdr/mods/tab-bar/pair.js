// Two tabs side by side (docs/central-window.md "Two tabs side by side"): the pair of each space and the layout nodes that
// show its companion. Pure functions, no Herdr imports (tests/tab-pair.test.mjs).
//
// Pairs = shared("tab-bar.split") = { [spaceId]: { tab: <companion tab id>, dir: "right" | "down" } }; the other tab of a
// pair is always the space's shown (active) tab, so it is not stored. A pair is fixed: showing its companion some other way
// hides the companion (never one terminal twice) and keeps the pair; only the pair's own swap button swaps (owner, 2026-11-27).
// Other windows (one per profile home): [{ name, tab }] = each live window's shown tab, read from its view.json.
// A companion tree = { addr, weight? } | { dir: "row" | "column", children: [tree, ...], weight? } (the shape panel-shell uses).

export const DIRS = ["right", "down"];
// The layout slots the companion is written into (stacks in layouts/my-main.json, kept by herdr_sync.py as run-time nodes):
// one beside `main` (in the row `main-row`), one under it (in the column `main-split`).
export const SLOTS = { right: "companion-right", down: "companion-down" };
// The companion's header (a copy of pane-header with props {companion: true}): its height, as the main area's pane header.
export const HEAD_PX = 30;
// The pair controls the pane headers run (`tab-bar.<command>`: mod commands carry no arguments, so they act on the shown space).
export const PAIR_COMMANDS = ["pair-right", "pair-down", "pair-swap", "pair-turn", "pair-separate"];

const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

// The pairs with `tabId` opened beside the shown tab `activeId` of space `spaceId`, in direction `dir`. Opening the shown tab
// itself changes nothing.
export function openPair(pairs, spaceId, tabId, dir, activeId) {
  if (!tabId || tabId === activeId || !DIRS.includes(dir)) return pairs ?? {};
  return { ...(pairs ?? {}), [spaceId]: { tab: tabId, dir } };
}

// The pairs without the pair of `spaceId`.
export function closePair(pairs, spaceId) {
  const next = { ...(pairs ?? {}) };
  delete next[spaceId];
  return next;
}

// The pairs after the pair's swap button: the shown tab `activeId` becomes the companion (the caller then shows the old
// companion), same direction. The only swap there is: plain clicks never swap (owner, 2026-11-27). Without a pair, or when
// the companion is the shown tab already, nothing changes.
export function swapPair(pairs, spaceId, activeId) {
  const pair = pairs?.[spaceId];
  if (!pair || !activeId || pair.tab === activeId) return pairs ?? {};
  return { ...pairs, [spaceId]: { ...pair, tab: activeId } };
}

// The pairs with the pair of `spaceId` turned to `dir` ("right" | "down"); places kept. Nothing changes without a pair or
// for an unknown direction.
export function setDir(pairs, spaceId, dir) {
  const pair = pairs?.[spaceId];
  if (!pair || !DIRS.includes(dir)) return pairs ?? {};
  return { ...pairs, [spaceId]: { ...pair, dir } };
}

// What a pair control does in space `spaceId`, whose shown tab is `activeId`: { pairs, select, pick }.
// `command` (PAIR_COMMANDS): an orientation button, `pair-right` (side by side) or `pair-down` (stacked), opens the tab picker
// in its direction (pick) while the space has no pair shown beside its shown tab (none, or the companion is the shown tab
// itself); with one, the current orientation's button swaps the two tabs' places (pairs: the shown tab becomes the
// companion; select: the old companion, for the caller to show) and the other one turns the pair (places kept).
// `pair-swap` / `pair-turn` do the same for the current / the other orientation, and nothing without a pair shown beside.
// `pair-separate` ends the pair (one whose companion is the shown tab too). An unknown command changes nothing.
export function pairAction(pairs, spaceId, activeId, command) {
  const base = pairs ?? {};
  const pair = base[spaceId] ?? null;
  const beside = Boolean(pair && activeId && pair.tab !== activeId);
  const none = { pairs: base, select: null, pick: null };
  if (command === "pair-separate") return pair ? { ...none, pairs: closePair(base, spaceId) } : none;
  let dir = null;
  if (command === "pair-right" || command === "pair-down") dir = command === "pair-down" ? "down" : "right";
  else if (command === "pair-swap" && beside) dir = pair.dir;
  else if (command === "pair-turn" && beside) dir = otherDir(pair.dir);
  if (!dir) return none;
  if (!beside) return { ...none, pick: dir };
  if (dir !== pair.dir) return { ...none, pairs: setDir(base, spaceId, dir) };
  return { pairs: swapPair(base, spaceId, activeId), select: pair.tab, pick: null };
}

// The other orientation.
export const otherDir = (dir) => (dir === "down" ? "right" : "down");

// Whether the companion of `pair` is shown beside the shown tab `activeId`, and why not: { show, reason, window }.
// reason = null (shown, or no pair) | "active" (the companion is the shown tab: the main area shows it alone) | "elsewhere"
// (another live window shows it as its shown tab; a terminal has one size wherever it is shown, so it would reflow there:
// `window` names that window). `windows` = [{ name, tab }] of the other live windows.
export function companionState(pair, activeId, windows) {
  if (!pair) return { show: false, reason: null, window: null };
  if (pair.tab === activeId) return { show: false, reason: "active", window: null };
  const other = (windows ?? []).find((w) => w?.tab === pair.tab);
  if (other) return { show: false, reason: "elsewhere", window: other.name };
  return { show: true, reason: null, window: null };
}

// The tab a window shows, from its `view.json` text (Herdr's own state: { active: <space id>, spaces: { <space id>: <tab
// id> }, ... }); null when the text is missing, does not parse or names no tab.
export function shownTabOf(viewText) {
  let view;
  try { view = JSON.parse(viewText); } catch { return null; }
  if (!isObject(view) || typeof view.active !== "string" || !isObject(view.spaces)) return null;
  const tab = view.spaces[view.active];
  return typeof tab === "string" && tab ? tab : null;
}

// The name of the window of app home `homePath` (as docs/profiles.md and herdr_profile.py name profiles): the main home's
// first line of `profile.name` (`nameText`), another home's folder name; "main" for a main home without one.
export function windowName(homePath, mainHome, nameText) {
  const trimmed = (homePath ?? "").replace(/\/+$/, "");
  if (trimmed === (mainHome ?? "").replace(/\/+$/, "")) return (nameText ?? "").split(/\r?\n/)[0].trim() || "main";
  return trimmed.slice(trimmed.lastIndexOf("/") + 1) || "main";
}

// The pairs whose companion still has something to show. `spaceList` = spaces() (each with its `tabs`); `withTerminals` = a
// Set of the tab ids that have at least one terminal pane. A pair goes when its tab is closed or has no terminal left (its
// terminals ended), or when its space was closed. A space that is not listed and lives on another machine (an id with
// a `machine/` prefix) keeps its pair: the machine may only be offline.
export function prunePairs(pairs, spaceList, withTerminals) {
  const spacesById = new Map((spaceList ?? []).map((space) => [space.id, space]));
  const next = {};
  for (const [spaceId, pair] of Object.entries(pairs ?? {})) {
    if (!isObject(pair) || typeof pair.tab !== "string" || !DIRS.includes(pair.dir)) continue;
    const space = spacesById.get(spaceId);
    if (!space) { if (spaceId.includes("/")) next[spaceId] = pair; continue; }
    if (!(space.tabs ?? []).some((tab) => tab.id === pair.tab) || !withTerminals.has(pair.tab)) continue;
    next[spaceId] = pair;
  }
  return next;
}

// Whether two pairs objects hold the same pairs.
export function samePairs(a, b) {
  return canonical(a ?? {}) === canonical(b ?? {});
}

// A tab's pane arrangement from the machine's Herdr document (`hc connect`, `doc.get {name: "herdr-app"}`: { spaces: [{ id,
// tabs: [{ id, root }] }] }, root = { type: "row" | "column", children } | { type: "block", content: { terminal } | { mod } }).
// The document is Herdr's own and not a documented API: anything unexpected gives null and the caller falls back to the
// tab's lead terminal. `tabId` is the app's id (`machine/` prefix for a remote tab); `machine` is that prefix's machine (or
// null): the document there uses bare ids and addresses, so the prefix is taken off the tab id and put on each address.
// Mod panes are left out; a split left with one child collapses into it.
export function treeFromDoc(doc, tabId, machine = null) {
  const bare = machine && tabId.startsWith(`${machine}/`) ? tabId.slice(machine.length + 1) : tabId;
  if (!isObject(doc) || !Array.isArray(doc.spaces)) return null;
  for (const space of doc.spaces) {
    const tab = (isObject(space) && Array.isArray(space.tabs) ? space.tabs : []).find((x) => isObject(x) && x.id === bare);
    if (tab) return docNode(tab.root, machine);
  }
  return null;
}

function docNode(node, machine) {
  if (!isObject(node)) return null;
  const weight = isObject(node.size) && Number.isFinite(node.size.weight) ? node.size.weight : null;
  const sized = (tree) => (weight === null ? tree : { ...tree, weight });
  if (node.type === "block") {
    const addr = isObject(node.content) && typeof node.content.terminal === "string" ? node.content.terminal : null;
    return addr ? sized({ addr: machine && !addr.includes("/") ? `${machine}/${addr}` : addr }) : null;
  }
  if ((node.type !== "row" && node.type !== "column") || !Array.isArray(node.children)) return null;
  const children = node.children.map((child) => docNode(child, machine)).filter(Boolean);
  if (!children.length) return null;
  if (children.length === 1) return weight === null ? children[0] : { ...children[0], weight };
  return sized({ dir: node.type, children });
}

// The addresses in a tree, in order.
export function leaves(tree) {
  return !tree ? [] : tree.addr ? [tree.addr] : tree.children.flatMap(leaves);
}

// What the companion shows: the tab's arrangement from the document when it holds exactly the tab's terminal panes
// (`terminals`: their addresses), else the tab's lead terminal `lead` alone; null when there is nothing to show.
export function companionTree(docTree, terminals, lead) {
  const want = [...(terminals ?? [])].sort();
  const got = leaves(docTree).sort();
  if (docTree && want.length && canonical(want) === canonical(got)) return withoutWeight(docTree);
  return lead ? { addr: lead } : null;
}

// The root's own weight means nothing in the slot; the children keep theirs.
function withoutWeight(tree) {
  const { weight: _weight, ...rest } = tree;
  return rest;
}

// The layout node of a companion tree inside its card (companionNode): a bare terminal block, or a row / column of them with
// a 1 px divider, as one pane card holds a split. `id` = the node's id; nested leaves are named after their terminal so a resize
// sticks to the terminals shown.
export function toNode(tree, id) {
  const size = Number.isFinite(tree.weight) ? { size: { weight: tree.weight } } : {};
  if (tree.addr) return { id, type: "block", content: { terminal: tree.addr }, ...size };
  return { id, type: tree.dir, gap: 0, divider: { width: 1, color: "border" }, ...size,
    children: tree.children.map((child, i) => toNode(child, child.addr ? `companion-${child.addr}` : `${id}-${i}`)) };
}

// The companion as the slot shows it: a card like the main area's panes (background, border, 10 px radius, accent focus ring)
// holding a HEAD_PX header (a copy of pane-header with props {companion: true}: the companion's name, swap / turn / separate)
// above the companion's terminals (toNode, id `<id>-body`).
export function companionNode(tree, id) {
  return { id, type: "column", background: "background", border: { width: 1, color: "border" },
    focus: { border: { width: 1, color: "accent" } }, radius: 10,
    children: [{ id: `${id}-head`, type: "block", size: { px: HEAD_PX }, content: { mod: "pane-header", props: { companion: true } } },
      toNode(tree, `${id}-body`)] };
}

// The placeholder the slot shows while another window shows the companion: a copy of this mod (tab-bar) with props
// { held: { window } } that says where the tab is open.
export function heldNode(id, windowLabel) {
  return { id, type: "block", content: { mod: "tab-bar", props: { held: { window: windowLabel } } }, background: "background",
    border: { width: 1, color: "border" }, radius: 10 };
}

// The run-time part of both slots for a pair and the tree it shows: { [slot id]: { type, active?, children, hidden? } }. The
// pair's slot shows the tree in a stack's one child, `<slot>-view` (companionNode: header and terminals; the slot's own look
// fields stay the layout's), or with `heldBy` (the name of the window that shows the companion) the placeholder; the other
// slot, or both without a pair or anything to show, is an empty hidden stack.
export function slotParts(pair, tree, heldBy = null) {
  const out = {};
  for (const [dir, slot] of Object.entries(SLOTS)) {
    if (pair && (tree || heldBy) && pair.dir === dir) {
      const child = `${slot}-view`;
      out[slot] = { type: "stack", active: child, children: [heldBy ? heldNode(child, heldBy) : companionNode(tree, child)] };
    } else {
      out[slot] = { type: "stack", children: [], hidden: true };
    }
  }
  return out;
}

// The run-time part of a slot node as the layout file holds it (Herdr drops `hidden: false`), to compare with slotParts.
export function slotPartOf(node) {
  if (!isObject(node)) return null;
  const out = { type: node.type, children: node.children ?? [] };
  if (node.active !== undefined) out.active = node.active;
  if (node.hidden) out.hidden = true;
  return out;
}

// The fields of a slot node that are the layout's own (id, size, look); everything else is its run-time part. The same
// set as KEEP in herdr_sync.py, so a deploy keeps exactly what this mod writes.
export const KEEP_FIELDS = ["id", "size", "min", "max", "background", "radius", "border", "padding"];

// Replaces the run-time part of a layout node in place with `part`; its id, size and look stay.
export function applyPart(node, part) {
  for (const k of Object.keys(node)) if (!KEEP_FIELDS.includes(k)) delete node[k];
  Object.assign(node, part);
}

// JSON with sorted keys: Herdr rewrites the layout file in its own key order, so equality is checked on this.
export function canonical(x) {
  if (Array.isArray(x)) return `[${x.map(canonical).join(",")}]`;
  if (isObject(x)) return `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${canonical(x[k])}`).join(",")}}`;
  return JSON.stringify(x ?? null);
}
