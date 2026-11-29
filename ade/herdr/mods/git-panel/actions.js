// The git actions row of the Changes header (New branch · Fetch · Pull · Push): which actions a repository
// state allows, why the others are off, the badges and the remote a branch is published to. Pure (no herdr /
// gpui imports), tested by tests/git-actions.test.mjs.

export const GIT_TIMEOUT = 120000; // fetch, pull and push: 2 min
export const PULL = ["pull", "--ff-only", "--no-rebase"]; // never a merge commit, whatever pull.rebase says
export const FETCH = ["fetch", "--prune"];

// The remote a branch without an upstream is published to: origin if present, else the only one.
export function pickRemote(remotes) {
  const list = remotes ?? [];
  if (list.includes("origin")) return { remote: "origin", problem: null };
  if (list.length === 1) return { remote: list[0], problem: null };
  return { remote: null, problem: list.length ? `Several remotes and no origin: push from a terminal (${list.join(", ")})` : "No remote to push to" };
}

// ---- a branch's own upstream (owner rule, 2026-11-27) -------------------------------------------
// A branch's remote counterpart is the branch of the same name: its upstream must be `<remote>/<branch>`.
// A branch made from another one (`git switch -c x origin/develop`, branch.autoSetupMerge) tracks that other
// branch instead; Pull / Push would then go to develop. Such a "foreign" upstream is treated as no upstream.

// True when `upstream` (`%(upstream:short)`, porcelain v2 `branch.upstream`) is `<remote>/<branch>` for one of
// `remotes` (`git remote`); with no remotes known, the first path segment is taken as the remote.
export function ownUpstream(branch, upstream, remotes = []) {
  if (!branch || !upstream) return false;
  const list = remotes ?? [];
  if (list.length) return list.some((remote) => upstream === `${remote}/${branch}`);
  const slash = upstream.indexOf("/");
  return slash > 0 && upstream.slice(slash + 1) === branch;
}

// The repository's ({branch, upstream, remotes}) upstream when it is another branch's, else null.
export function foreignUpstream(repo) {
  const r = repo ?? {};
  return r.branch && r.upstream && !ownUpstream(r.branch, r.upstream, r.remotes) ? r.upstream : null;
}

// After `git switch <branch>`: re-point a missing or foreign upstream to the branch's own remote counterpart.
// `upstream`: the branch's upstream after the switch (or null); `remotes`: `git remote`; `published`: the remotes
// that have `refs/remotes/<remote>/<branch>`. → {args: the `git branch --set-upstream-to` to run or null, text:
// the info line}. Nothing is set when no remote has the branch: Push then offers Publish.
export function retrack(branch, { upstream = null, remotes = [], published = [] } = {}) {
  if (ownUpstream(branch, upstream, remotes)) return { args: null, text: `Switched to ${branch}` };
  const has = published ?? [];
  if (has.length) {
    const remote = has.includes("origin") ? "origin" : has[0];
    return { args: ["branch", `--set-upstream-to=${remote}/${branch}`, branch],
      text: `Switched to ${branch}; it now tracks ${remote}/${branch}${upstream ? ` (was ${upstream})` : ""}` };
  }
  return { args: null, text: upstream
    ? `Switched to ${branch}; it tracks ${upstream}, not its own branch, and no remote has ${branch}: Push publishes it`
    : `Switched to ${branch}; not on the remote yet: Push publishes it` };
}

// A refused Pull explained: {kind, text, commands: [{label, command}], raw}. `code` and `stderr` are git's,
// `repo` the counts as the panel read them before the pull ({upstream, ahead, behind}). The panel only shows
// the commands (to copy); it never runs a merge or a rebase itself.
//   diverged       - the branch and its upstream both have commits: a merge or a rebase is needed;
//   local-changes  - uncommitted changes to files the pull would update;
//   other          - anything else: git's own message.
export function pullRefusal(code, stderr, repo = {}) {
  const raw = (stderr ?? "").trim(), { upstream = "the upstream", ahead = 0, behind = 0 } = repo ?? {};
  if (/Not possible to fast-forward|Diverging branches can't be fast-forwarded/.test(raw)) {
    const counts = ahead > 0 && behind > 0 ? ` (↑${ahead} ↓${behind})` : "";
    return { kind: "diverged", text: `Branch has diverged from ${upstream}${counts}: a merge or rebase is needed.`, raw,
      commands: [{ label: "merge", command: "git pull --no-rebase" }, { label: "rebase", command: "git pull --rebase" }] };
  }
  if (/Your local changes to the following files would be overwritten/.test(raw)) {
    return { kind: "local-changes", text: "Local changes block the pull.", raw,
      commands: [{ label: "stash, pull, restore", command: "git stash && git pull --ff-only && git stash pop" }] };
  }
  return { kind: "other", text: raw || `git pull failed (exit ${code})`, raw, commands: [] };
}

// ---- tooltips of the header's marks -------------------------------------------------------

export const STASH_SHOWN = 5;

// The `stash N` mark: what a stash is, the newest entries (`git stash list --format=%gd: %gs` lines), how to use them.
export function stashTip(entries) {
  const list = entries ?? [], n = list.length;
  return [`${n} stashed change set${n === 1 ? "" : "s"} — saved with git stash, not in any branch`,
    ...list.slice(0, STASH_SHOWN), ...(n > STASH_SHOWN ? ["…"] : []),
    "Restore the newest: git stash pop · see all: git stash list"].join("\n");
}

// The operation badge (`repo.op` as the panel names it) → what is going on and how to get out.
const OPS = { REBASING: "rebase", MERGING: "merge", "CHERRY-PICKING": "cherry-pick", REVERTING: "revert" };
export function opTip(op) {
  if (op === "BISECTING") return "A bisect is in progress — mark commits good / bad, or end it: git bisect reset";
  const name = OPS[op];
  return name ? `A ${name} is in progress — resolve conflicts and continue, or abort: git ${name} --abort` : `${op} in progress`;
}

export const GONE_TIP = "The upstream branch was deleted on the remote (after fetch --prune). Push recreates it; or delete this local branch.";
export const NO_UPSTREAM_TIP = "This branch is not on the remote yet. Push (publish) creates it with tracking.";
export const upstreamTip = (upstream) => `Tracks ${upstream}: Pull / Push go there.`;
// The header's warning mark and Pull's tip for a foreign upstream (`remote`: the one Publish would use, or null).
export const foreignTip = (upstream, branch, remote) =>
  `Tracks ${upstream}, not its own branch: ${remote ? `Push publishes it as ${remote}/${branch}` : "publish it from a terminal"}`
  + " and tracks that instead. Pull / Push never go to another branch.";
export const LINKED_TIP = "A linked worktree: a second checkout of this repository (git worktree), with its own branch";
export const MAIN_TIP = "The repository's main checkout";
export const worktreesTip = (n) => `${n} checkouts of this repository (git worktree list) — click for Branches & worktrees`;

// ---- the confirmation block of a branch delete (Branches) -----------------------------------

export const DELETE_SHOWN = 10; // commits listed by name; the rest as "… N more"
const ABSORBED = ["rebased", "squashed", "content"];
const STATE_TEXT = {
  merged: (b) => `Fully merged into ${b}: nothing is lost.`,
  rebased: (b) => `Rebased or cherry-picked into ${b}: every commit has a same-change twin there.`,
  squashed: (b) => `Squash-merged into ${b}: its whole change is one commit there.`,
  content: (b) => `Its content is already in ${b}: a merge would change nothing.`,
  unmerged: (b) => `Not merged into ${b}.`,
};

// What deleting `branch` ({name, vs: {state}, upstream, gone}) would lose, measured against `base` (the branch
// the Branches statuses use): {title, lines, commits, flag, danger, args}. `commits`: `git log --format=%h %s
// <base>..<name>` lines (the first DELETE_SHOWN), `total`: how many there are. With `worktree` (a path) it is
// the clean-up of that worktree and the branch; `dirty`: the worktree's uncommitted changes. `remotes`: `git
// remote`; only the branch's own upstream (ownUpstream) counts as a remote copy, never another branch's.
export function deletePlan(branch, { base, commits = [], total = commits.length, worktree = null, dirty = 0, remotes = [] } = {}) {
  const { name, vs, upstream, gone } = branch, state = vs?.state ?? "unknown";
  const flag = state === "merged" ? "-d" : "-D", absorbed = ABSORBED.includes(state);
  const lines = [(STATE_TEXT[state] ?? ((b) => `Its status against ${b} is not known.`))(base)];
  if (total > 0) lines.push(`${total} commit${total === 1 ? "" : "s"} not in ${base}${absorbed ? " (their changes are already there)" : ""}:`);
  const shown = [...commits.slice(0, DELETE_SHOWN), ...(total > DELETE_SHOWN ? [`… ${total - DELETE_SHOWN} more`] : [])];
  const remote = ownUpstream(name, upstream, remotes) && !gone
    ? `Also on ${upstream}: deleting it here keeps the remote copy.`
    : `Not on the remote${total > 0 && !absorbed ? ": these commits exist only here" : ""}.`;
  const tail = [remote];
  if (worktree) {
    tail.push(`Removes the worktree ${worktree} first.`);
    if (dirty > 0) tail.push(`It has ${dirty} uncommitted change${dirty === 1 ? "" : "s"}: git worktree remove refuses while they are there.`);
  }
  return {
    title: worktree ? `Clean up the worktree and branch ${name}?` : `Delete branch ${name}?`,
    lines, commits: shown, tail, flag, danger: state !== "merged" && !absorbed,
    args: [...(worktree ? [["worktree", "remove", worktree]] : []), ["branch", flag, name]],
  };
}

// `git push -u <remote> HEAD`: Publish and the new branch's publish run exactly this.
export const publishArgs = (remote) => ["push", "-u", remote, "HEAD"];

// "↑3", "↓120"; nothing for 0.
export function badgeText(count, arrow) {
  return count > 0 ? `${arrow}${count > 999 ? "999+" : count}` : null;
}

// What is wrong with a branch name before git is asked (`git check-ref-format --branch` has the last word),
// or null. `existing`: the local branch names known so far.
export function branchNameProblem(name, existing = []) {
  if (!name) return "Type a branch name";
  if (/\s/.test(name)) return "A branch name has no spaces";
  if (name.startsWith("-")) return "A branch name cannot start with -";
  if (/[~^:?*[\\\x00-\x1f\x7f]/.test(name)) return "A branch name cannot contain ~ ^ : ? * [ \\";
  if (name === "@" || name === "HEAD" || name.includes("@{")) return `${name} is not a valid branch name`;
  if (name.includes("..") || name.includes("//")) return "A branch name cannot contain .. or //";
  if (name.startsWith("/") || name.endsWith("/") || name.endsWith(".")) return "A branch name cannot start with / or end with / or .";
  if (name.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock"))) return "No part of a branch name may start with . or end with .lock";
  if (existing.includes(name)) return `A branch named ${name} already exists`;
  return null;
}

// Each action's state for a repository as the panel reads it ({branch, oid, upstream, gone, ahead, behind,
// remotes, op}): {enabled, tip, badge}; the tip names the git command, or says why the action is off.
// `running`: the action in progress (it shows a spinner; every action is off meanwhile). `bypass`: the
// one-shot ALLOW_PRIVATE_TERMS=1 is on (Push says so). A foreign upstream (another branch's, foreignUpstream)
// counts as none: Pull is off, Push is Publish, its counts are not shown.
export function actionStates(repo, { running = null, bypass = false } = {}) {
  const r = repo ?? {}, remotes = r.remotes ?? [], { remote, problem } = pickRemote(remotes);
  const on = (tip, badge = null) => ({ enabled: true, tip, badge });
  const off = (tip, badge = null) => ({ enabled: false, tip, badge });
  const foreign = foreignUpstream(r);
  const tracked = Boolean(r.upstream) && !r.gone && !foreign;
  const pushBadge = tracked ? badgeText(r.ahead, "↑") : null, pullBadge = tracked ? badgeText(r.behind, "↓") : null;
  const states = {
    branch: r.op ? off(`${r.op} in progress: finish it first`)
      : !r.oid ? off("No commits yet: commit first")
      : on(`New branch from ${r.branch ?? "HEAD"}: git switch --no-track -c <name>, then ${remote ? `git ${publishArgs(remote).join(" ")}` : "(no remote: created only)"}`),
    fetch: remotes.length ? on(`git ${FETCH.join(" ")}`) : off("No remote to fetch from"),
    pull: !r.branch ? off("Detached HEAD: no branch to pull into")
      : r.op ? off(`${r.op} in progress: finish it first`, pullBadge)
      : !r.upstream ? off("No upstream: publish the branch first")
      : foreign ? off(foreignTip(foreign, r.branch, remote))
      : r.gone ? off(`The upstream ${r.upstream} is gone`)
      : r.behind > 0 ? on(`git ${PULL.join(" ")} (fast-forward only: never a merge commit)`, pullBadge)
      : off("Nothing to pull as of the last fetch (Fetch first)"),
    push: !r.branch ? off("Detached HEAD: no branch to push")
      : !r.oid ? off("No commits yet: nothing to push")
      : foreign ? (remote ? on(`Publish as ${remote}/${r.branch} (it tracks ${foreign}, not its own branch): git ${publishArgs(remote).join(" ")}`) : off(problem))
      : r.gone ? on(`git push (the upstream ${r.upstream} is gone: this recreates it)`)
      : r.upstream ? (r.ahead > 0 ? on("git push", pushBadge) : off("Nothing to push"))
      : remote ? on(`Publish: git ${publishArgs(remote).join(" ")}`)
      : off(problem),
  };
  if (bypass && states.push.enabled) states.push.tip += " with ALLOW_PRIVATE_TERMS=1 (two clicks)";
  if (running) for (const [id, s] of Object.entries(states)) Object.assign(s, { enabled: false, tip: id === running ? "Running…" : "Busy: another git command is running" });
  return states;
}

// Undo of the commit just made in the panel: `git reset --soft HEAD~1` (its changes come back staged).
export const UNDO_COMMIT = ["reset", "--soft", "HEAD~1"];

// The undo line under the commit box, for the panel's last commit ({root, oid, rootCommit}) and the repository as
// the panel reads it: {shown, enabled, tip}. Shown only while HEAD is still that commit in the same repository.
// Off while busy, during an operation, for a first commit (no parent), and once the commit is on the remote:
// an upstream (own or another branch's, not gone) with nothing ahead of it holds HEAD, and undoing would rewrite
// published history.
export function undoState(repo, last, { busy = false } = {}) {
  const r = repo ?? {};
  if (!last || !r.oid || r.root !== last.root || r.oid !== last.oid) return { shown: false, enabled: false, tip: null };
  const off = (tip) => ({ shown: true, enabled: false, tip });
  if (busy) return off("Busy: another git command is running");
  if (r.op) return off(`${r.op} in progress: finish it first`);
  if (last.rootCommit) return off("The first commit has no parent to go back to");
  if (r.upstream && !r.gone && !(r.ahead > 0)) return off(`Already pushed to ${r.upstream}: undoing it would rewrite published history`);
  return { shown: true, enabled: true,
    tip: `git ${UNDO_COMMIT.join(" ")}: the commit goes away, its changes come back staged and its message returns to the field` };
}

// The lock file git names in "Unable to create '<path>/index.lock': File exists" (another git still running, or one
// killed while it held the lock), or null. Only an index.lock (a worktree's too) is ever offered for removal, and only
// when it is at least LOCK_MIN_AGE_S old (a younger one may belong to a git that is still running).
export const LOCK_MIN_AGE_S = 10;
export function lockPath(message) {
  const m = /Unable to create '([^'\n]*\/index\.lock)': File exists/.exec(message ?? "");
  return m ? m[1] : null;
}
