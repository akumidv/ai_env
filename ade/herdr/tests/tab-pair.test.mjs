// Run: node ade/herdr/tests/tab-pair.test.mjs   (pure logic of mods/tab-bar/pair.js: two tabs side by side)
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "tab-pair-"));
copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "../mods/tab-bar/pair.js"), join(dir, "pair.mjs"));
const { SLOTS, HEAD_PX, PAIR_COMMANDS, pairAction, otherDir, openPair, closePair, swapPair, setDir, companionState, shownTabOf, windowName, prunePairs, samePairs, treeFromDoc,
  leaves, companionTree, toNode, companionNode, heldNode, slotParts, slotPartOf, applyPart, canonical } = await import(join(dir, "pair.mjs"));

// ---- pair state: open, close, swap, prune

assert.deepEqual(openPair({}, "sp1", "tb2", "right", "tb1"), { sp1: { tab: "tb2", dir: "right" } });
assert.deepEqual(openPair(null, "sp1", "tb2", "down", "tb1"), { sp1: { tab: "tb2", dir: "down" } });
assert.deepEqual(openPair({ sp1: { tab: "tb2", dir: "right" } }, "sp1", "tb2", "down", "tb1"), { sp1: { tab: "tb2", dir: "down" } }, "the same tab again: a new direction");
assert.deepEqual(openPair({ sp1: { tab: "tb2", dir: "right" } }, "sp1", "tb3", "right", "tb1"), { sp1: { tab: "tb3", dir: "right" } }, "another tab replaces the companion");
assert.deepEqual(openPair({}, "sp1", "tb1", "right", "tb1"), {}, "the shown tab is never its own companion");
assert.deepEqual(openPair({}, "sp1", "tb2", "left", "tb1"), {}, "unknown direction");
const two = { sp1: { tab: "tb2", dir: "right" }, sp2: { tab: "tb9", dir: "down" } };
assert.deepEqual(openPair(two, "sp1", "tb3", "right", "tb1").sp2, two.sp2, "other spaces keep their pair");

assert.deepEqual(closePair(two, "sp1"), { sp2: two.sp2 });
assert.deepEqual(closePair(two, "nope"), two);
assert.deepEqual(two.sp1, { tab: "tb2", dir: "right" }, "closePair does not change its input");

// The swap button: the shown tab becomes the companion (the caller shows the old one); the only swap there is.
assert.deepEqual(swapPair(two, "sp1", "tb1"), { ...two, sp1: { tab: "tb1", dir: "right" } });
assert.deepEqual(two.sp1, { tab: "tb2", dir: "right" }, "swapPair does not change its input");
assert.deepEqual(swapPair(two, "sp1", "tb2"), two, "the companion is the shown tab already: nothing to swap");
assert.deepEqual(swapPair(two, "sp9", "tb1"), two, "no pair");
assert.deepEqual(swapPair(two, "sp1", null), two, "no shown tab");
assert.deepEqual(swapPair(null, "sp1", "tb1"), {});

// The other orientation's button turns the pair; places kept.
assert.deepEqual(setDir(two, "sp1", "down"), { ...two, sp1: { tab: "tb2", dir: "down" } });
assert.deepEqual(setDir(two, "sp1", "left"), two, "unknown direction");
assert.deepEqual(setDir(two, "sp9", "down"), two, "no pair");
assert.deepEqual(setDir(null, "sp1", "down"), {});

// The pair controls (chips and pane headers, `tab-bar.pair-*`): one action per command on the shown space.
assert.deepEqual(PAIR_COMMANDS, ["pair-right", "pair-down", "pair-swap", "pair-turn", "pair-separate"]);
assert.equal(otherDir("right"), "down");
assert.equal(otherDir("down"), "right");
const none = (pairs) => ({ pairs, select: null, pick: null });
// No pair: an orientation button opens the picker in its direction; swap / turn / separate change nothing.
assert.deepEqual(pairAction({}, "sp1", "tb1", "pair-right"), { pairs: {}, select: null, pick: "right" });
assert.deepEqual(pairAction(null, "sp1", "tb1", "pair-down"), { pairs: {}, select: null, pick: "down" });
assert.deepEqual(pairAction(two, "sp9", "tb1", "pair-down").pick, "down", "another space's pair does not count");
for (const c of ["pair-swap", "pair-turn", "pair-separate", "nonsense"]) assert.deepEqual(pairAction({}, "sp1", "tb1", c), none({}), c);
// A pair shown beside: the current orientation swaps (the caller shows the old companion), the other turns, places kept.
assert.deepEqual(pairAction(two, "sp1", "tb1", "pair-right"), { pairs: { ...two, sp1: { tab: "tb1", dir: "right" } }, select: "tb2", pick: null });
assert.deepEqual(pairAction(two, "sp1", "tb1", "pair-swap"), pairAction(two, "sp1", "tb1", "pair-right"), "swap = the current orientation");
assert.deepEqual(pairAction(two, "sp1", "tb1", "pair-down"), none({ ...two, sp1: { tab: "tb2", dir: "down" } }));
assert.deepEqual(pairAction(two, "sp1", "tb1", "pair-turn"), pairAction(two, "sp1", "tb1", "pair-down"), "turn = the other orientation");
assert.deepEqual(pairAction(two, "sp2", "tb8", "pair-turn"), none({ ...two, sp2: { tab: "tb9", dir: "right" } }));
assert.deepEqual(pairAction(two, "sp1", "tb1", "pair-separate"), none({ sp2: two.sp2 }));
assert.deepEqual(pairAction(two, "sp1", "tb1", "nonsense"), none(two));
assert.deepEqual(two.sp1, { tab: "tb2", dir: "right" }, "pairAction does not change its input");
// The companion is the shown tab (shown alone): no pair beside, so an orientation button picks a new companion; separate still ends it.
assert.deepEqual(pairAction(two, "sp1", "tb2", "pair-right"), { pairs: two, select: null, pick: "right" });
assert.deepEqual(pairAction(two, "sp1", "tb2", "pair-swap"), none(two));
assert.deepEqual(pairAction(two, "sp1", "tb2", "pair-turn"), none(two));
assert.deepEqual(pairAction(two, "sp1", "tb2", "pair-separate"), none({ sp2: two.sp2 }));
assert.deepEqual(pairAction(two, "sp1", null, "pair-right").pick, "right", "no shown tab: nothing beside");

// Whether the companion is shown: no swap on its own; the shown companion hides it; another window's shown tab holds it.
const p1 = two.sp1;
assert.deepEqual(companionState(null, "tb1", []), { show: false, reason: null, window: null });
assert.deepEqual(companionState(p1, "tb1", []), { show: true, reason: null, window: null });
assert.deepEqual(companionState(p1, "tb3", undefined), { show: true, reason: null, window: null }, "a third tab shown: the companion stays");
assert.deepEqual(companionState(p1, "tb2", []), { show: false, reason: "active", window: null }, "the companion is the shown tab: shown alone");
const windows = [{ name: "dev", tab: "tb7" }, { name: "ai", tab: "tb2" }];
assert.deepEqual(companionState(p1, "tb1", windows), { show: false, reason: "elsewhere", window: "ai" });
assert.deepEqual(companionState(p1, "tb2", windows).reason, "active", "shown here as the main tab: this window's own rule first");
assert.deepEqual(companionState(p1, "tb1", [{ name: "dev", tab: "tb7" }, null]), { show: true, reason: null, window: null });

// Another window's shown tab, from its view.json (Herdr's own state).
assert.equal(shownTabOf(JSON.stringify({ active: "sp1", spaces: { sp1: "tb2", sp2: "tb9" }, tabs: {} })), "tb2");
assert.equal(shownTabOf(JSON.stringify({ active: "sp3", spaces: { sp1: "tb2" } })), null, "no tab recorded for the active space");
assert.equal(shownTabOf(JSON.stringify({ spaces: { sp1: "tb2" } })), null, "no active space");
assert.equal(shownTabOf(JSON.stringify({ active: "sp1", spaces: { sp1: 7 } })), null);
assert.equal(shownTabOf("not json"), null);
assert.equal(shownTabOf(null), null);
assert.equal(shownTabOf("[]"), null);

// Window names: the main home by its profile.name, another home by its folder.
const main = "/h/.config/herdr-app";
assert.equal(windowName(main, main, "owner\nignored\n"), "owner");
assert.equal(windowName(`${main}/`, main, " owner \r\n"), "owner", "trailing slash, CRLF");
assert.equal(windowName(main, main, null), "main", "a main home without profile.name");
assert.equal(windowName(`${main}/ai_env/profiles/dev`, main, "ignored"), "dev");
assert.equal(windowName(`${main}/ai_env/profiles/dev/`, main, null), "dev");

const spaceList = [{ id: "sp1", tabs: [{ id: "tb1" }, { id: "tb2" }] }, { id: "sp2", tabs: [{ id: "tb8" }, { id: "tb9" }] }];
assert.deepEqual(prunePairs(two, spaceList, new Set(["tb1", "tb2", "tb9"])), two, "all alive");
assert.deepEqual(prunePairs(two, spaceList, new Set(["tb1", "tb9"])), { sp2: two.sp2 }, "a companion without terminals goes");
assert.deepEqual(prunePairs(two, [spaceList[0], { id: "sp2", tabs: [{ id: "tb8" }] }], new Set(["tb1", "tb2", "tb9"])), { sp1: two.sp1 }, "a closed companion tab goes");
assert.deepEqual(prunePairs(two, [spaceList[0]], new Set(["tb2"])), { sp1: two.sp1 }, "a closed space goes");
const remote = { "vps/sp3": { tab: "vps/tb1", dir: "right" } };
assert.deepEqual(prunePairs(remote, [], new Set()), remote, "another machine's space that is not listed (offline) keeps its pair");
assert.deepEqual(prunePairs({ sp1: { tab: "tb2", dir: "sideways" }, sp2: "junk" }, spaceList, new Set(["tb2"])), {}, "malformed entries go");
assert.deepEqual(prunePairs(null, spaceList, new Set()), {});

assert.equal(samePairs({ a: { tab: "x", dir: "right" } }, { a: { dir: "right", tab: "x" } }), true, "key order does not matter");
assert.equal(samePairs({}, null), true);
assert.equal(samePairs({ a: { tab: "x", dir: "right" } }, { a: { tab: "x", dir: "down" } }), false);

// ---- the companion's tree from Herdr's document

const block = (terminal, extra = {}) => ({ id: `p-${terminal}`, type: "block", content: { terminal }, ...extra });
const doc = { spaces: [
  { id: "sp1", tabs: [
    { id: "tb1", root: { id: "tb1", type: "row", children: [block("t1")] } },
    { id: "tb2", root: { id: "tb2", type: "row", children: [
      block("t2", { size: { weight: 2 } }),
      { id: "c", type: "column", children: [block("t3"), { id: "m", type: "block", content: { mod: "files" } }, block("t4")] }] } },
    { id: "tb5", root: { id: "tb5", type: "row", children: [{ id: "m", type: "block", content: { mod: "files" } }] } }] }] };

assert.deepEqual(treeFromDoc(doc, "tb1"), { addr: "t1" }, "one pane: the leaf alone");
assert.deepEqual(treeFromDoc(doc, "tb2"), { dir: "row", children: [{ addr: "t2", weight: 2 }, { dir: "column", children: [{ addr: "t3" }, { addr: "t4" }] }] },
  "splits kept, mod panes left out, weights kept");
assert.equal(treeFromDoc(doc, "tb5"), null, "only mod panes");
assert.equal(treeFromDoc(doc, "tb404"), null, "unknown tab");
assert.equal(treeFromDoc(null, "tb1"), null);
assert.equal(treeFromDoc({ spaces: "x" }, "tb1"), null, "an unexpected document");
assert.equal(treeFromDoc({ spaces: [{ id: "s", tabs: [{ id: "tb1", root: { type: "grid", children: [] } }] }] }, "tb1"), null, "an unknown node type");
// A remote tab: the document there has bare ids and addresses.
assert.deepEqual(treeFromDoc(doc, "vps/tb2", "vps"), { dir: "row", children: [{ addr: "vps/t2", weight: 2 }, { dir: "column", children: [{ addr: "vps/t3" }, { addr: "vps/t4" }] }] });

assert.deepEqual(leaves(treeFromDoc(doc, "tb2")), ["t2", "t3", "t4"]);
assert.deepEqual(leaves(null), []);

// The document's tree when it holds exactly the tab's terminal panes, else the lead terminal alone.
const tree2 = treeFromDoc(doc, "tb2");
assert.deepEqual(companionTree(tree2, ["t4", "t2", "t3"], "t2"), tree2);
assert.deepEqual(companionTree(tree2, ["t2", "t3"], "t2"), { addr: "t2" }, "the document drifted: lead only");
assert.deepEqual(companionTree(null, ["t2"], "t2"), { addr: "t2" }, "no document: lead only");
assert.equal(companionTree(null, [], null), null, "nothing to show");
assert.deepEqual(companionTree({ addr: "t1", weight: 3 }, ["t1"], "t1"), { addr: "t1" }, "the root's own weight is dropped");

// ---- layout nodes

// Inside the card the terminals are bare blocks; a split is a row / column with a 1 px divider, as one pane card holds a split.
assert.deepEqual(toNode({ addr: "t1" }, "x"), { id: "x", type: "block", content: { terminal: "t1" } });
assert.deepEqual(toNode({ addr: "t1", weight: 2 }, "x").size, { weight: 2 });
const split = toNode(tree2, "companion-down-view-body");
assert.equal(split.type, "row");
assert.equal(split.gap, 0);
assert.deepEqual(split.divider, { width: 1, color: "border" });
assert.deepEqual(split.children.map((c) => c.id), ["companion-t2", "companion-down-view-body-1"]);
assert.deepEqual(split.children[0].size, { weight: 2 });
assert.deepEqual(split.children[1].children.map((c) => c.content.terminal), ["t3", "t4"]);

// The slot's child: a card (the main area's pane look) holding the companion's header above its terminals.
assert.equal(HEAD_PX, 30);
const leaf = companionNode({ addr: "t1" }, "companion-right-view");
assert.deepEqual(leaf, { id: "companion-right-view", type: "column", background: "background", border: { width: 1, color: "border" },
  focus: { border: { width: 1, color: "accent" } }, radius: 10, children: [
    { id: "companion-right-view-head", type: "block", size: { px: 30 }, content: { mod: "pane-header", props: { companion: true } } },
    { id: "companion-right-view-body", type: "block", content: { terminal: "t1" } }] });
assert.deepEqual(companionNode(tree2, "companion-down-view").children[1], split, "a split tab: its split under the header");

const hidden = { type: "stack", children: [], hidden: true };
assert.deepEqual(slotParts(null, null), { [SLOTS.right]: hidden, [SLOTS.down]: hidden }, "no pair: both slots hidden");
assert.deepEqual(slotParts({ tab: "tb2", dir: "right" }, null), { [SLOTS.right]: hidden, [SLOTS.down]: hidden }, "nothing to show: hidden");
const right = slotParts({ tab: "tb1", dir: "right" }, { addr: "t1" });
assert.deepEqual(right[SLOTS.right], { type: "stack", active: "companion-right-view", children: [leaf] });
assert.deepEqual(right[SLOTS.down], hidden);
// Another window shows the companion: the pair's slot holds the placeholder (a tab-bar copy with props {held}).
const held = slotParts({ tab: "tb1", dir: "down" }, null, "ai");
assert.deepEqual(held[SLOTS.down], { type: "stack", active: "companion-down-view", children: [heldNode("companion-down-view", "ai")] });
assert.deepEqual(held[SLOTS.right], hidden);
assert.deepEqual(heldNode("x", "ai").content, { mod: "tab-bar", props: { held: { window: "ai" } } });
assert.deepEqual(slotParts({ tab: "tb1", dir: "right" }, { addr: "t1" }, "ai")[SLOTS.right].children[0].content.mod, "tab-bar", "held wins over a tree");
assert.deepEqual(slotParts(null, null, "ai"), { [SLOTS.right]: hidden, [SLOTS.down]: hidden }, "no pair: nothing held");
const down = slotParts({ tab: "tb1", dir: "down" }, { addr: "t1" });
assert.equal(down[SLOTS.down].active, "companion-down-view");
assert.deepEqual(down[SLOTS.right], hidden);

// As the layout file holds it: Herdr drops hidden:false and reorders keys; the comparison ignores both.
assert.deepEqual(slotPartOf({ id: "companion-right", size: { weight: 3 }, children: [], type: "stack", hidden: true }), hidden);
assert.deepEqual(slotPartOf({ id: "companion-right", type: "stack", active: "x", children: [{ id: "x" }] }), { type: "stack", active: "x", children: [{ id: "x" }] });
assert.equal(slotPartOf(null), null);
assert.equal(canonical(slotPartOf({ children: [leaf], active: "companion-right-view", type: "stack" })), canonical(right[SLOTS.right]));

const node = { id: "companion-right", size: { weight: 3 }, radius: 4, type: "stack", children: [], hidden: true };
applyPart(node, right[SLOTS.right]);
assert.deepEqual(node, { id: "companion-right", size: { weight: 3 }, radius: 4, ...right[SLOTS.right] }, "id, size and look stay; hidden goes");
applyPart(node, hidden);
assert.deepEqual(node, { id: "companion-right", size: { weight: 3 }, radius: 4, ...hidden });

assert.equal(canonical({ b: 1, a: [{ d: 2, c: null }] }), '{"a":[{"c":null,"d":2}],"b":1}');
assert.equal(canonical(undefined), "null");

console.log("tab-pair: ok");
