// Run: node ade/herdr/tests/git-actions.test.mjs   (pure logic of mods/git-panel/actions.js)
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// The mod file is a plain `.js` module without a package.json next to it: load a `.mjs` copy.
const dir = mkdtempSync(join(tmpdir(), "git-actions-"));
copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "../mods/git-panel/actions.js"), join(dir, "actions.mjs"));
const { GIT_TIMEOUT, PULL, FETCH, pickRemote, publishArgs, badgeText, branchNameProblem, actionStates, pullRefusal,
  STASH_SHOWN, stashTip, opTip, GONE_TIP, NO_UPSTREAM_TIP, upstreamTip, worktreesTip, DELETE_SHOWN, deletePlan,
  ownUpstream, foreignUpstream, foreignTip, retrack, UNDO_COMMIT, undoState, LOCK_MIN_AGE_S, lockPath } = await import(join(dir, "actions.mjs"));
rmSync(dir, { recursive: true, force: true });

// index.lock left behind: the path git names, nothing else.
assert.equal(lockPath("fatal: Unable to create '/w/p/.git/index.lock': File exists.\n\nAnother git process seems to be running"), "/w/p/.git/index.lock");
assert.equal(lockPath("fatal: Unable to create '/w/p/.git/worktrees/x/index.lock': File exists."), "/w/p/.git/worktrees/x/index.lock");
assert.equal(lockPath("fatal: Unable to create '/w/p/.git/refs/heads/main.lock': File exists."), null, "only index.lock");
assert.equal(lockPath("error: some other failure"), null);
assert.equal(lockPath(null), null);
assert.ok(LOCK_MIN_AGE_S >= 5);

// Commands and the 2-minute timeout.
assert.equal(GIT_TIMEOUT, 120000);
assert.deepEqual(PULL, ["pull", "--ff-only", "--no-rebase"]);
assert.deepEqual(FETCH, ["fetch", "--prune"]);
assert.deepEqual(publishArgs("origin"), ["push", "-u", "origin", "HEAD"]);

// Remote for Publish: origin if present, else the only one; several without origin, or none → a problem.
assert.deepEqual(pickRemote(["upstream", "origin"]), { remote: "origin", problem: null });
assert.deepEqual(pickRemote(["fork"]), { remote: "fork", problem: null });
assert.equal(pickRemote(["a", "b"]).remote, null);
assert.match(pickRemote(["a", "b"]).problem, /Several remotes and no origin.*a, b/);
assert.equal(pickRemote([]).problem, "No remote to push to");
assert.equal(pickRemote(undefined).problem, "No remote to push to");

// Badges.
assert.equal(badgeText(0, "↑"), null);
assert.equal(badgeText(3, "↑"), "↑3");
assert.equal(badgeText(1500, "↓"), "↓999+");

// Branch names: the pre-checks before `git check-ref-format --branch`.
for (const ok of ["feature/x", "fix-1", "a.b", "user/topic_2", "v1.2"]) assert.equal(branchNameProblem(ok), null, ok);
for (const bad of ["", "has space", "-x", "a~b", "a^b", "a:b", "a?b", "a*b", "a[b", "a\\b", "@", "HEAD", "a@{1}", "a..b", "a//b",
  "/a", "a/", "a.", ".a", "a/.b", "a.lock", "a/b.lock/c", "tab\there"]) assert.ok(branchNameProblem(bad), bad);
assert.equal(branchNameProblem("main", ["main", "dev"]), "A branch named main already exists");
assert.equal(branchNameProblem("new", ["main"]), null);

// Action states for repository shapes.
const repo = { branch: "main", oid: "abc", upstream: "origin/main", gone: false, ahead: 0, behind: 0, remotes: ["origin"], op: null };
const st = (patch, opts) => actionStates({ ...repo, ...patch }, opts);

// In sync: fetch and new branch on, nothing to pull or push.
let s = st({});
assert.deepEqual([s.branch.enabled, s.fetch.enabled, s.pull.enabled, s.push.enabled], [true, true, false, false]);
assert.equal(s.fetch.tip, "git fetch --prune");
assert.match(s.pull.tip, /Nothing to pull/);
assert.equal(s.push.tip, "Nothing to push");
assert.match(s.branch.tip, /git switch --no-track -c <name>, then git push -u origin HEAD/);

// Ahead and behind: both on, with counts; tips name the command.
s = st({ ahead: 2, behind: 5 });
assert.deepEqual([s.pull.enabled, s.pull.badge, s.push.enabled, s.push.badge], [true, "↓5", true, "↑2"]);
assert.match(s.pull.tip, /^git pull --ff-only --no-rebase/);
assert.equal(s.push.tip, "git push");
// The bypass is said on Push (two clicks).
assert.match(st({ ahead: 1 }, { bypass: true }).push.tip, /ALLOW_PRIVATE_TERMS=1 \(two clicks\)/);
assert.doesNotMatch(st({}, { bypass: true }).push.tip, /ALLOW_PRIVATE_TERMS/);

// No upstream: Publish to the picked remote; pull off; no remote → Publish off with the reason, fetch off.
s = st({ upstream: null });
assert.equal(s.push.enabled, true);
assert.equal(s.push.tip, "Publish: git push -u origin HEAD");
assert.match(s.pull.tip, /No upstream/);
s = st({ upstream: null, remotes: [] });
assert.deepEqual([s.push.enabled, s.push.tip, s.fetch.enabled, s.fetch.tip], [false, "No remote to push to", false, "No remote to fetch from"]);
assert.match(s.branch.tip, /no remote: created only/);
assert.equal(s.branch.enabled, true);
s = st({ upstream: null, remotes: ["a", "b"] });
assert.equal(s.push.enabled, false);
assert.match(s.push.tip, /Several remotes/);

// Upstream gone: push recreates it, pull off, no counts.
s = st({ gone: true, ahead: 0, behind: 0 });
assert.equal(s.push.enabled, true);
assert.match(s.push.tip, /gone: this recreates it/);
assert.equal(s.pull.enabled, false);
assert.equal(s.push.badge, null);

// A branch's own upstream is <remote>/<same name>; anything else is foreign (owner rule, 2026-11-27).
assert.equal(ownUpstream("feature/ETL-609_provider", "origin/feature/ETL-609_provider", ["origin"]), true);
assert.equal(ownUpstream("feature/ETL-609_provider", "origin/develop", ["origin"]), false);
assert.equal(ownUpstream("main", "fork/main", ["origin", "fork"]), true);
assert.equal(ownUpstream("main", "other/main", ["origin"]), false); // not a configured remote
assert.equal(ownUpstream("main", "main", ["origin"]), false); // a local upstream (branch.main.remote = .)
assert.equal(ownUpstream("feature/x", "origin/feature/x", []), true); // remotes unknown: first segment is the remote
assert.equal(ownUpstream("x", "origin/feature/x", []), false);
assert.equal(ownUpstream("main", null, ["origin"]), false);
assert.equal(ownUpstream(null, "origin/main", ["origin"]), false);
assert.equal(foreignUpstream({ branch: "f", upstream: "origin/develop", remotes: ["origin"] }), "origin/develop");
assert.equal(foreignUpstream({ branch: "f", upstream: "origin/f", remotes: ["origin"] }), null);
assert.equal(foreignUpstream({ branch: "f", upstream: null, remotes: ["origin"] }), null);
assert.equal(foreignUpstream({ branch: null, upstream: "origin/develop", remotes: ["origin"] }), null);
assert.equal(foreignTip("origin/develop", "f", "origin"),
  "Tracks origin/develop, not its own branch: Push publishes it as origin/f and tracks that instead. Pull / Push never go to another branch.");
assert.match(foreignTip("origin/develop", "f", null), /publish it from a terminal/);

// Foreign upstream (the da-pricer case: created from origin/develop, ahead 1 of develop): Pull off, Push = Publish,
// no push / pull counts against develop.
const etl = { branch: "feature/ETL-609_provider", upstream: "origin/develop", ahead: 1, behind: 4 };
s = st(etl);
assert.deepEqual([s.pull.enabled, s.pull.badge, s.push.enabled, s.push.badge], [false, null, true, null]);
assert.match(s.pull.tip, /^Tracks origin\/develop, not its own branch: Push publishes it as origin\/feature\/ETL-609_provider/);
assert.equal(s.push.tip, "Publish as origin/feature/ETL-609_provider (it tracks origin/develop, not its own branch): git push -u origin HEAD");
// Foreign and gone: still Publish, not a plain push that would recreate develop.
s = st({ ...etl, gone: true });
assert.match(s.push.tip, /^Publish as origin\/feature\/ETL-609_provider/);
// Foreign with no usable remote: Publish off with the reason.
s = st({ ...etl, upstream: "a/develop", remotes: ["a", "b"] });
assert.deepEqual([s.push.enabled, s.pull.enabled], [false, false]);
assert.match(s.push.tip, /Several remotes/);
// Its own upstream on another remote is not foreign.
s = st({ upstream: "fork/main", remotes: ["origin", "fork"], ahead: 2 });
assert.deepEqual([s.push.enabled, s.push.tip, s.push.badge], [true, "git push", "↑2"]);

// After a switch: re-point a missing or foreign upstream to <remote>/<name> when the remote has it.
assert.deepEqual(retrack("f", { upstream: "origin/f", remotes: ["origin"], published: ["origin"] }), { args: null, text: "Switched to f" });
assert.deepEqual(retrack("f", { upstream: "origin/develop", remotes: ["origin"], published: ["origin"] }),
  { args: ["branch", "--set-upstream-to=origin/f", "f"], text: "Switched to f; it now tracks origin/f (was origin/develop)" });
assert.deepEqual(retrack("f", { upstream: null, remotes: ["fork", "origin"], published: ["fork", "origin"] }).args,
  ["branch", "--set-upstream-to=origin/f", "f"]); // origin preferred
assert.deepEqual(retrack("f", { upstream: null, remotes: ["fork"], published: ["fork"] }),
  { args: ["branch", "--set-upstream-to=fork/f", "f"], text: "Switched to f; it now tracks fork/f" });
assert.deepEqual(retrack("f", { upstream: "origin/develop", remotes: ["origin"], published: [] }),
  { args: null, text: "Switched to f; it tracks origin/develop, not its own branch, and no remote has f: Push publishes it" });
assert.deepEqual(retrack("f", { remotes: ["origin"] }), { args: null, text: "Switched to f; not on the remote yet: Push publishes it" });

// Detached HEAD: no pull, no push; a new branch from it is fine.
s = st({ branch: null });
assert.deepEqual([s.pull.enabled, s.push.enabled, s.branch.enabled], [false, false, true]);
assert.match(s.push.tip, /Detached HEAD/);
assert.match(s.branch.tip, /New branch from HEAD/);

// No commits yet; an operation in progress.
s = st({ oid: null, upstream: null });
assert.deepEqual([s.branch.enabled, s.push.enabled], [false, false]);
s = st({ op: "REBASING", behind: 3 });
assert.deepEqual([s.branch.enabled, s.pull.enabled, s.pull.badge], [false, false, "↓3"]);
assert.match(s.pull.tip, /REBASING in progress/);

// While one action runs every action is off; the running one says so.
s = st({ ahead: 1, behind: 1 }, { running: "pull" });
assert.ok(Object.values(s).every((x) => !x.enabled));
assert.equal(s.pull.tip, "Running…");
assert.match(s.push.tip, /Busy/);
assert.equal(s.push.badge, "↑1");

// A refused `git pull --ff-only --no-rebase`, with git 2.53's real stderr (scratch clone, 2026-11-27).
const DIVERGED = `hint: Diverging branches can't be fast-forwarded, you need to either:
hint:
hint: \tgit merge --no-ff
hint:
hint: or:
hint:
hint: \tgit rebase
hint:
hint: Disable this message with "git config set advice.diverging false"
fatal: Not possible to fast-forward, aborting.
`;
const LOCAL = `error: Your local changes to the following files would be overwritten by merge:
\tREADME.md
Please commit your changes or stash them before you merge.
Aborting
`;
let p = pullRefusal(128, DIVERGED, { upstream: "origin/main", ahead: 6, behind: 112 });
assert.equal(p.kind, "diverged");
assert.equal(p.text, "Branch has diverged from origin/main (↑6 ↓112): a merge or rebase is needed.");
assert.deepEqual(p.commands.map((c) => c.command), ["git pull --no-rebase", "git pull --rebase"]);
assert.equal(p.raw, DIVERGED.trim());
// Counts not known (stale before the pull's own fetch): no counts in the text.
assert.equal(pullRefusal(128, DIVERGED, { upstream: "origin/main", ahead: 0, behind: 3 }).text, "Branch has diverged from origin/main: a merge or rebase is needed.");
p = pullRefusal(1, LOCAL, { upstream: "origin/main", ahead: 0, behind: 2 });
assert.equal(p.kind, "local-changes");
assert.equal(p.text, "Local changes block the pull.");
assert.deepEqual(p.commands.map((c) => c.command), ["git stash && git pull --ff-only && git stash pop"]);
// Anything else: git's message as it is, nothing to copy.
p = pullRefusal(1, "fatal: unable to access 'https://example.invalid/': Could not resolve host\n", { upstream: "origin/main" });
assert.deepEqual([p.kind, p.text, p.commands], ["other", "fatal: unable to access 'https://example.invalid/': Could not resolve host", []]);
assert.equal(pullRefusal(1, "", {}).text, "git pull failed (exit 1)");

// Tooltips of the header's marks.
assert.equal(stashTip(["stash@{0}: On main: wip"]),
  "1 stashed change set — saved with git stash, not in any branch\nstash@{0}: On main: wip\nRestore the newest: git stash pop · see all: git stash list");
const seven = Array.from({ length: 7 }, (_, i) => `stash@{${i}}: WIP on main: x`);
const lines = stashTip(seven).split("\n");
assert.equal(STASH_SHOWN, 5);
assert.equal(lines[0], "7 stashed change sets — saved with git stash, not in any branch");
assert.deepEqual(lines.slice(1, 7), [...seven.slice(0, 5), "…"]);
assert.equal(lines.length, 8);
assert.equal(opTip("REBASING"), "A rebase is in progress — resolve conflicts and continue, or abort: git rebase --abort");
assert.match(opTip("MERGING"), /git merge --abort$/);
assert.match(opTip("CHERRY-PICKING"), /A cherry-pick .* git cherry-pick --abort$/);
assert.match(opTip("REVERTING"), /git revert --abort$/);
assert.match(opTip("BISECTING"), /git bisect reset$/);
assert.equal(opTip("ODD"), "ODD in progress");
assert.match(GONE_TIP, /deleted on the remote/);
assert.match(NO_UPSTREAM_TIP, /not on the remote yet/);
assert.equal(upstreamTip("origin/main"), "Tracks origin/main: Pull / Push go there.");
assert.match(worktreesTip(3), /^3 checkouts/);

// The delete confirmation block: what would be lost, against the Branches base.
const commits12 = Array.from({ length: DELETE_SHOWN }, (_, i) => `abc${i} subject ${i}`);
let plan = deletePlan({ name: "feat", vs: { state: "unmerged" }, upstream: "", gone: false }, { base: "develop", commits: commits12, total: 12 });
assert.equal(DELETE_SHOWN, 10);
assert.equal(plan.title, "Delete branch feat?");
assert.deepEqual(plan.lines, ["Not merged into develop.", "12 commits not in develop:"]);
assert.deepEqual(plan.commits, [...commits12, "… 2 more"]);
assert.deepEqual(plan.tail, ["Not on the remote: these commits exist only here."]);
assert.deepEqual([plan.flag, plan.danger, plan.args], ["-D", true, [["branch", "-D", "feat"]]]);
// Merged and on the remote: -d, no danger, the remote keeps a copy.
plan = deletePlan({ name: "done", vs: { state: "merged" }, upstream: "origin/done", gone: false }, { base: "develop" });
assert.deepEqual(plan.lines, ["Fully merged into develop: nothing is lost."]);
assert.deepEqual(plan.commits, []);
assert.deepEqual(plan.tail, ["Also on origin/done: deleting it here keeps the remote copy."]);
assert.deepEqual([plan.flag, plan.danger], ["-d", false]);
// A foreign upstream is no remote copy of the branch.
plan = deletePlan({ name: "feat", vs: { state: "merged" }, upstream: "origin/develop", gone: false }, { base: "develop", remotes: ["origin"] });
assert.deepEqual(plan.tail, ["Not on the remote."]);
plan = deletePlan({ name: "feat", vs: { state: "merged" }, upstream: "origin/feat", gone: false }, { base: "develop", remotes: ["origin"] });
assert.deepEqual(plan.tail, ["Also on origin/feat: deleting it here keeps the remote copy."]);
// Rebased / squashed: their changes are already in the base; -D, but not a danger. A gone upstream is no copy.
plan = deletePlan({ name: "sq", vs: { state: "squashed" }, upstream: "origin/sq", gone: true }, { base: "main", commits: ["a1 x"], total: 1 });
assert.match(plan.lines[0], /Squash-merged into main/);
assert.equal(plan.lines[1], "1 commit not in main (their changes are already there):");
assert.deepEqual(plan.tail, ["Not on the remote."]);
assert.deepEqual([plan.flag, plan.danger], ["-D", false]);
assert.match(deletePlan({ name: "r", vs: { state: "rebased" } }, { base: "main" }).lines[0], /Rebased or cherry-picked into main/);
assert.match(deletePlan({ name: "c", vs: { state: "content" } }, { base: "main" }).lines[0], /already in main/);
assert.equal(deletePlan({ name: "u" }, { base: "main" }).lines[0], "Its status against main is not known.");
assert.equal(deletePlan({ name: "u" }, { base: "main" }).danger, true);
// Clean-up of a worktree and its branch: the worktree first, its uncommitted changes said.
plan = deletePlan({ name: "wt", vs: { state: "merged" }, upstream: "origin/wt" }, { base: "main", worktree: "/w/wt", dirty: 3 });
assert.equal(plan.title, "Clean up the worktree and branch wt?");
assert.deepEqual(plan.args, [["worktree", "remove", "/w/wt"], ["branch", "-d", "wt"]]);
assert.deepEqual(plan.tail.slice(1), ["Removes the worktree /w/wt first.", "It has 3 uncommitted changes: git worktree remove refuses while they are there."]);

// Undo of the commit just made in the panel.
assert.deepEqual(UNDO_COMMIT, ["reset", "--soft", "HEAD~1"]);
const last = { root: "/r", oid: "c2", short: "c2", subject: "s", message: "s", rootCommit: false };
const local = { root: "/r", branch: "main", oid: "c2", upstream: "origin/main", gone: false, ahead: 1, behind: 0, remotes: ["origin"], op: null };
const undo = (patch, l = last, opts) => undoState({ ...local, ...patch }, l, opts);
// Not shown: no commit made here, HEAD moved on, another repository, no commits.
assert.equal(undoState(local, null).shown, false);
assert.equal(undo({ oid: "c3" }).shown, false);
assert.equal(undo({ root: "/other" }).shown, false);
assert.equal(undo({ oid: null }).shown, false);
// On: unpushed (ahead of its upstream), no upstream at all, a gone upstream, a foreign upstream it is ahead of.
for (const patch of [{}, { upstream: null, ahead: 0 }, { gone: true, ahead: 0 }, { upstream: "origin/develop", ahead: 2 }]) {
  const s = undo(patch);
  assert.deepEqual([s.shown, s.enabled], [true, true], JSON.stringify(patch));
  assert.match(s.tip, /^git reset --soft HEAD~1: .*staged/);
}
// Off, shown with the reason: already on the remote (own or foreign upstream), first commit, operation, busy.
assert.deepEqual([undo({ ahead: 0 }).enabled, undo({ ahead: 0 }).tip], [false, "Already pushed to origin/main: undoing it would rewrite published history"]);
assert.equal(undo({ upstream: "origin/develop", ahead: 0 }).enabled, false);
assert.match(undo({}, { ...last, rootCommit: true }).tip, /first commit has no parent/);
assert.match(undo({ op: "rebase" }).tip, /^rebase in progress/);
assert.match(undo({}, last, { busy: true }).tip, /^Busy/);
assert.equal(undo({}, last, { busy: true }).shown, true);

console.log("git-actions: ok");
