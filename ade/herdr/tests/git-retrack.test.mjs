// Run: node ade/herdr/tests/git-retrack.test.mjs   (mods/git-panel/actions.js against real git, in a temp folder)
// The panel's git sequences for the owner's rule "a branch tracks its own remote counterpart" (2026-11-27):
// a branch created from origin/develop tracks develop (foreign), the Switch re-point, Publish, `switch --no-track -c`.
// Isolated from the owner's git config and hooks (GIT_CONFIG_GLOBAL=/dev/null, GIT_CONFIG_NOSYSTEM).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "git-retrack-"));
copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "../mods/git-panel/actions.js"), join(dir, "actions.mjs"));
const { foreignUpstream, retrack, publishArgs, UNDO_COMMIT, undoState } = await import(join(dir, "actions.mjs"));

const env = { ...process.env, HOME: dir, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
const git = (cwd, ...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const tryGit = (cwd, ...args) => { try { git(cwd, ...args); return 0; } catch (e) { return e.status ?? 1; } };
const commit = (cwd, file, text) => { writeFileSync(join(cwd, file), text); git(cwd, "add", file); git(cwd, "commit", "-q", "-m", text); };

// The repository as the panel reads it: porcelain v2 `branch.head` / `branch.upstream`, `git remote`.
const panelRepo = (cwd) => {
  const repo = { branch: null, upstream: null, remotes: git(cwd, "remote").split("\n").filter(Boolean) };
  for (const line of git(cwd, "status", "--porcelain=v2", "--branch").split("\n")) {
    if (line.startsWith("# branch.head ")) repo.branch = line.slice(14);
    if (line.startsWith("# branch.upstream ")) repo.upstream = line.slice(18);
  }
  return repo;
};
// The panel's switchBranch: switch, read the upstream and which remotes have the branch, then retrack.
const panelSwitch = (cwd, name) => {
  git(cwd, "switch", "-q", name);
  const remotes = git(cwd, "remote").split("\n").filter(Boolean);
  const upstream = git(cwd, "for-each-ref", "--format=%(upstream:short)", `refs/heads/${name}`).trim() || null;
  const published = remotes.filter((remote) => tryGit(cwd, "show-ref", "--verify", "--quiet", `refs/remotes/${remote}/${name}`) === 0);
  const plan = retrack(name, { upstream, remotes, published });
  if (plan.args) git(cwd, ...plan.args);
  return plan;
};

try {
  // A remote with main and develop (built by a bare clone: nothing is sent anywhere), and a working clone.
  const src = join(dir, "src"), bare = join(dir, "remote.git"), work = join(dir, "work");
  git(dir, "init", "-q", "-b", "main", src);
  commit(src, "a.txt", "main 1");
  git(src, "switch", "-q", "-c", "develop");
  commit(src, "b.txt", "develop 1");
  git(src, "switch", "-q", "main");
  git(dir, "clone", "-q", "--bare", src, bare);
  git(dir, "clone", "-q", bare, work);

  // The da-pricer case: a branch created from origin/develop tracks origin/develop (branch.autoSetupMerge).
  git(work, "switch", "-q", "-c", "feature/ETL-609_provider", "origin/develop");
  commit(work, "c.txt", "feature 1");
  let repo = panelRepo(work);
  assert.equal(repo.upstream, "origin/develop");
  assert.equal(foreignUpstream(repo), "origin/develop");

  // Switching to it while the remote has no such branch: the config is left alone; Push offers Publish.
  git(work, "switch", "-q", "main");
  let plan = panelSwitch(work, "feature/ETL-609_provider");
  assert.equal(plan.args, null);
  assert.match(plan.text, /tracks origin\/develop, not its own branch, and no remote has feature\/ETL-609_provider: Push publishes it/);
  assert.equal(panelRepo(work).upstream, "origin/develop");

  // Publish (`push -u origin HEAD`) creates origin/<name> and re-points the upstream to it.
  git(work, ...publishArgs("origin"));
  repo = panelRepo(work);
  assert.equal(repo.upstream, "origin/feature/ETL-609_provider");
  assert.equal(foreignUpstream(repo), null);

  // The remote has the branch but the upstream is foreign again: a Switch re-points it to origin/<name>.
  git(work, "branch", "-q", "--set-upstream-to=origin/develop", "feature/ETL-609_provider");
  git(work, "switch", "-q", "main");
  plan = panelSwitch(work, "feature/ETL-609_provider");
  assert.deepEqual(plan.args, ["branch", "--set-upstream-to=origin/feature/ETL-609_provider", "feature/ETL-609_provider"]);
  assert.equal(plan.text, "Switched to feature/ETL-609_provider; it now tracks origin/feature/ETL-609_provider (was origin/develop)");
  assert.equal(panelRepo(work).upstream, "origin/feature/ETL-609_provider");

  // A branch with no upstream at all whose name the remote has: a Switch sets it.
  git(work, "branch", "-q", "--unset-upstream", "feature/ETL-609_provider");
  git(work, "switch", "-q", "main");
  plan = panelSwitch(work, "feature/ETL-609_provider");
  assert.equal(plan.text, "Switched to feature/ETL-609_provider; it now tracks origin/feature/ETL-609_provider");
  assert.equal(panelRepo(work).upstream, "origin/feature/ETL-609_provider");

  // An own upstream is left as it is.
  git(work, "switch", "-q", "main");
  assert.deepEqual(panelSwitch(work, "feature/ETL-609_provider"), { args: null, text: "Switched to feature/ETL-609_provider" });

  // New branch: `switch --no-track -c` never takes an upstream, even with a remote branch as the start point.
  git(work, "switch", "-q", "--no-track", "-c", "nb");
  assert.equal(panelRepo(work).upstream, null);
  git(work, "switch", "-q", "--no-track", "-c", "nb2", "origin/develop");
  assert.equal(panelRepo(work).upstream, null);

  // Undo of the commit just made (owner 2026-11-28): the panel's read of the new commit, then reset --soft HEAD~1.
  const undoRepo = (cwd) => {
    const repo = { ...panelRepo(cwd), root: cwd, oid: null, gone: false, ahead: 0, op: null };
    for (const line of git(cwd, "status", "--porcelain=v2", "--branch").split("\n")) {
      if (line.startsWith("# branch.oid ")) repo.oid = line.slice(13);
      if (line.startsWith("# branch.ab ")) repo.ahead = Math.abs(Number(line.split(" ")[2]));
    }
    return repo;
  };
  const lastOf = (cwd, message) => {
    const [oid, short, parents, subject] = git(cwd, "log", "-1", "--format=%H%x1f%h%x1f%P%x1f%s", "HEAD").trim().split("\x1f");
    return { root: cwd, oid, short, subject, message, rootCommit: !parents };
  };
  const before = git(work, "rev-parse", "HEAD").trim();
  commit(work, "u.txt", "undo me");
  const last = lastOf(work, "undo me");
  assert.equal(last.subject, "undo me");
  assert.equal(last.rootCommit, false);
  assert.equal(undoState(undoRepo(work), last).enabled, true); // no upstream
  git(work, ...UNDO_COMMIT);
  assert.equal(git(work, "rev-parse", "HEAD").trim(), before);
  assert.equal(git(work, "diff", "--cached", "--name-only").trim(), "u.txt"); // the changes are staged again
  assert.equal(undoState(undoRepo(work), last).shown, false); // HEAD moved: the line goes away
  // Pushed: a tracked branch with nothing ahead keeps the line but turns Undo off.
  git(work, "switch", "-q", "main");
  commit(work, "p.txt", "pushed");
  const pushed = lastOf(work, "pushed");
  assert.equal(undoState(undoRepo(work), pushed).enabled, true); // ahead 1
  git(work, "push", "-q");
  assert.match(undoState(undoRepo(work), pushed).tip, /^Already pushed to origin\/main/);
  // A first commit has no parent.
  const fresh = join(dir, "fresh");
  git(dir, "init", "-q", "-b", "main", fresh);
  commit(fresh, "f.txt", "first");
  assert.equal(lastOf(fresh, "first").rootCommit, true);
  assert.equal(undoState(undoRepo(fresh), lastOf(fresh, "first")).enabled, false);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log("git-retrack: ok");
