// Compare in Branches: which ref the branches are measured against (the base picker), the labels of a
// comparison, and when two refs are the same side. Pure (no herdr / gpui imports), tested by
// tests/git-compare.test.mjs.

// The quick picks of the base picker, saved in prefs.base as these tokens (":" cannot start a ref name) and
// resolved each time (the default branch, the current one, the remote default); any other value is a ref name.
export const QUICK = { default: ":default", current: ":current", remote: ":remote" };
export const FILTER_FROM = 15; // the picker gets a filter field with more refs than this

// prefs.base as saved before 2026-11-27 ("default" | "current" | "remote" | unset) → a quick-pick token.
export function basePref(saved) {
  if (saved === undefined || saved === null || saved === "" || saved === "default") return QUICK.default;
  if (saved === "current") return QUICK.current;
  if (saved === "remote") return QUICK.remote;
  return saved;
}

// The base for a saved pick: {ref, label, missing}. `local` / `remote`: the default branch, local and on the
// remote (either may be null); `current`: the checked-out branch (null when detached); `exists(ref)`: whether
// a picked ref is still there (a deleted one falls back to the default and is reported as `missing`).
export function resolvePick(pick, { local = null, remote = null, current = null, exists = () => true } = {}) {
  const fallback = local ?? remote ?? "HEAD", label = (ref) => (ref === "HEAD" ? current ?? "HEAD" : ref);
  if (pick === QUICK.current) return { ref: "HEAD", label: label("HEAD"), missing: null };
  if (pick === QUICK.remote) { const ref = remote ?? fallback; return { ref, label: label(ref), missing: null }; }
  if (pick === QUICK.default || !pick) return { ref: fallback, label: label(fallback), missing: null };
  return exists(pick) ? { ref: pick, label: pick, missing: null } : { ref: fallback, label: label(fallback), missing: pick };
}

// Whether two refs are the same side of a comparison: HEAD is the current branch; a local branch and its
// remote counterpart (main, origin/main) are different sides.
export function sameRef(a, b, current = null) {
  const norm = (r) => (r === "HEAD" ? current ?? "HEAD" : String(r ?? "").replace(/^refs\/heads\//, ""));
  return norm(a) === norm(b);
}

// `git for-each-ref --format=%(refname) refs/remotes` lines → "origin/x" names, without the */HEAD aliases.
export function remoteNames(lines) {
  return (lines ?? []).filter((l) => l.startsWith("refs/remotes/") && !l.endsWith("/HEAD")).map((l) => l.slice("refs/remotes/".length));
}

// The picker's rows: the quick picks, then local and remote branches (filtered by `filter`, case-insensitive),
// each {kind: "quick" | "title" | "ref", value, label, active, disabled, tip}.
export function pickerItems({ pick, local = null, remote = null, current = null, locals = [], remotes = [], filter = "" } = {}) {
  const items = [], f = filter.trim().toLowerCase(), match = (name) => !f || name.toLowerCase().includes(f);
  const quick = (value, label, extra = {}) => items.push({ kind: "quick", value, label, active: pick === value, disabled: false, tip: null, ...extra });
  if (local || remote) quick(QUICK.default, `default branch (${local ?? remote})`, { tip: "The repository's default branch, whichever it is now" });
  const onDefault = Boolean(current) && current === local;
  quick(QUICK.current, `current (${current ?? "HEAD"})`, onDefault
    ? { disabled: true, tip: `You are on ${local}, the default branch: "current" would be the same base` }
    : { tip: "Whatever branch is checked out at the moment" });
  if (remote) quick(QUICK.remote, `default on remote (${remote})`, { tip: "The remote's default branch as of the last fetch" });
  const group = (title, names) => {
    const shown = names.filter(match);
    if (!shown.length) return;
    items.push({ kind: "title", value: null, label: title, active: false, disabled: true, tip: null });
    for (const name of shown) items.push({ kind: "ref", value: name, label: name, active: pick === name, disabled: false, tip: null });
  };
  group("Local branches", locals);
  group("Remote branches", remotes);
  return items;
}

// The words of a comparison of `branch` with `base`: the header, the counts line and each mode's tooltip.
export function compareLabels(branch, base) {
  const plural = (n) => (n === 1 ? "" : "s");
  return {
    title: `${branch} → ${base}`,
    counts: (only, onlyBase) => `${only} commit${plural(only)} only in ${branch} · ${onlyBase} only in ${base}`,
    modes: [
      ["merge", "If merged", `What ${base} would change if ${branch} were merged into it (a trial merge: nothing is touched)`],
      ["fork", "Branch changes", `${branch}'s own changes since it forked from ${base} (${base}...${branch})`],
      ["full", "Full diff", `The whole difference between the two tips (${base}..${branch})`],
    ],
  };
}
