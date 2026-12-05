# Right panel

Rules and design procedure: [../AGENTS.md](../AGENTS.md). Status: **built**; only the improvement ideas below are open.
What each mod does for the user: [../README.md](../README.md). This doc: structure, state and constraints for changing it.

## Now

Layout column `panel` (weight 2, min 320, max 2400, gap 8) = `panel-tabs` (34 px) + `panel-body` (stack, weight 3) + `panel-shell` (column, weight 2, the dock).

| Block | Mod | State it owns |
|---|---|---|
| `panel-tabs` | `panel-tabs` | selects the stack child `changes` / `files` / `sessions` (`layout.select`); Changes comes first and is the default |
| `panel-body` → `files` | `file-panel` (+ `link.js`, `preview.js`, `center.js`, `edit.js`, `translate.js`, `working-folder.js`); it opens `file-view` panes in the central window | tree root (the active space's working folder, or a manual "up"), open file, history (back/forward) **per space** (localStorage `file-panel.spaces`: `{spaceId: {file, history, ahead, at}}`, paths only, newest 60 spaces); localStorage prefs `file-panel.prefs` (`tree`: the tree's share of the height, `collapsed`: `null`/`"tree"`/`"preview"`, `wrap`, `rendered`); image copies in `<appHome>/ai_env/preview/` (newest 20, shared with `file-view`); in memory, the file-view panes it opened (pane id → file); command `file-panel.open` |
| `panel-body` → `changes` | `git-panel` (+ `split.js`, `actions.js`, `sections.js`, `compare.js`, `working-folder.js`) | the repo of the active space's working folder; prefs in localStorage `git-panel.prefs` (size, wrap, mode, tab, tree, allRefs; `base`: the Branches base, a ref name or `:default`/`:current`/`:remote`; `filesShare`, `historyShare`, `compareShare`: the list's share of the height above the diff, null = default; `filesCollapsed`, `historyCollapsed`, `compareCollapsed`: `null`/`"list"`/`"diff"`); commands `git-panel.changes|history|branches|tree|list|graph-all|graph-head` |
| `panel-body` → `sessions` | `session-panel` (+ `session-list.js`, `variant.js`, `working-folder.js`) | views This folder | All: the sessions of the current folder (the space's working folder, as Files shows it; subfolders count) in a collapsible section per harness, or every folder's as a folder tree (All); every harness (Claude per config dir when several), newest first, open ones marked, short ids (a click copies the whole id); localStorage prefs `session-panel.prefs` (`view`: `folder`/`all`, `archived`, `collapsed`: `{section key: true}`, `folders`: `{tree folder: open}`); shared `session-panel.delete`, `session-panel.prune` (the pending delete / prune the confirm dialog runs; Prune in the header: empty sessions and archived ones older than 90 days in this folder, or in all folders in the All view); command `session-panel.show`. Design: [sessions.md](sessions.md) |
| `panel-shell` → `panel-shell-bar` + `panel-shell-term` | `panel-shell` (+ `working-folder.js`) | shared `panel-shell.dock` = `{<space>: {tabs: [{id,name,tree}], active, seq}}`, tree = `{addr}` or `{dir: "row"|"column", children}`; shared `panel-shell.addrs` |

- **Where the panel looks: the active space's working folder `W`** ([left-panel.md](left-panel.md#working-folder-of-a-space-accepted-2026-11-27-built-2026-11-27)): `space.folder` when the space was made with one (space-tree's New space asks for it), else the live folder of its first terminal at its git toplevel. Files, Changes, Sessions and the dock all use it, whatever pane or dock terminal has focus (owner's choice b). `space.folder` alone was not enough before: a space made without a folder has home there, and the name follows the first terminal while the folder does not; the fallback covers that case.
- The dock's terminals are core terminals (`hc run --keep --name ps-<space16>-<n>`), cwd = `W`. An existing dock terminal keeps its folder; the `cd` button sends it back to `W`. On a remote space the terminal is started `--on <machine> --cwd W` (a shell on that machine); the name uses the id without the machine prefix (`hostshield/sp…` → `ps-<space16>-<n>`, a slash is not allowed in a name), and the dock's error chip copies its text on click.
  The mod rewrites the stack `panel-shell-term` **in the layout file** (`writeTextFile`); never `layout.set`. `herdr_sync.py` compares that stack as a placeholder and keeps the live value.
- `panel-shell.addrs` (the dock's terminals) has no reader since the panel shows `W`: it once made `git-panel` / `file-panel` ignore focus on dock terminals. panel-shell still writes it; dropping it is open.
- `file-panel/link.js` handles terminal Ctrl-clicks (rule by extension in `mod.json`, layout root `link_handlers: ["file-panel"]`) and resolves relative paths against the terminal's cwd, the repo root, the space folder and their direct subfolders. A folder path (second rule in `mod.json`: no extension; `test -d` decides) is sent as `file-panel.open {dir: true}`: the tree expands to it, or it becomes the tree root when it is outside the current root; the open file stays. Not verified with a real click yet. The header's `Open` button (hidden for remote files) opens the previewed file with the system default app (macOS `open`; a Linux guest on Windows hands the file to the host's explorer when `wslpath` and `explorer.exe` exist; `xdg-open` elsewhere), next to `↗` (VS Code).
- The commit message is a multi-line field (`TextareaState`, auto-grow 1–3 rows, then it scrolls): Enter adds a line,
  Ctrl+Enter (Cmd+Enter on macOS) or the Commit button commits; the whole text is passed as one `-m` message.
- `git-panel` runs git through `exec(...)` (`on` = the space's machine); long diffs go through a linear-time wrapper (a quadratic regex hit QuickJS's interrupt once).

Data: `spaces()` (the active space, its `folder`, `tabs`, `machine`) and `panes()` (its first terminal's cwd) for `W`, `watchFolder` for refreshes.

## Images and HTML in Files, and the Sessions tab (accepted 2026-11-27)

- **Images** (built 2026-11-27): a click on `.png .jpg .jpeg .gif .webp .bmp .svg .ico` in the tree (or a Ctrl-click on such a path
  in a terminal: the extensions are in `mod.json`'s file rule) previews it at the panel's width, its own aspect ratio, scrolling when tall.
  `image()` loads only from the app folder, so `preview.js` `COPY_IMAGE` (one `exec sh`) first copies the file to
  `<appHome>/ai_env/preview/<cksum of path + mtime>.<ext>` (`appHome()`: a profile window keeps its own copies in its own folder) and
  keeps the newest 20 (a copy shown again is touched); an edited image gets a new name, since the image loader caches by path.
  Images never go through `readTextFile`. A remote file (`on`) shows "Remote image · no preview".
- **HTML** (`.html .htm`, built 2026-11-27) renders with `TextView.html` (no CSS, no scripts: `<script>` and `<style>` blocks are
  dropped first so their code does not show as text), with the same rendered/source switch (and the same `rendered` pref) as Markdown;
  relative links open in the panel like Markdown's.
- **Russian translation** (built 2026-11-27, owner request; live check pending): a Markdown preview has an **RU** button in its header.
  It shows the file translated into Russian by Qwen Code, always rendered, in place of the file; the button then reads **Original** and
  goes back. While qwen works the button spins and the original stays shown (a click then goes back to it; the translation still lands
  in the cache). `translate.js` `TRANSLATE` (one `exec sh`; a local file goes to qwen by its path, a remote one's text, read by the panel,
  as an argument; a file over 120 KB is refused with a toast, since the translation must fit in one model reply) runs
  `qwen --safe-mode --chat-recording false --max-tool-calls 0 -p <prompt>` in the cache folder: no project context, no hooks or MCP,
  no session recorded (nothing shows in Sessions), no tools. The translation is not stored with the file: only a cache in
  `$TMPDIR/herdr-translate/` (else `/tmp`, cleared by the system) keyed by a hash of the content and the prompt, so an unchanged file is
  shown at once. A failure is a toast. Only a click (RU, ↻) starts qwen; a load takes the cache only (`TRANSLATE cached`).
  So a file that changes while its translation shows (an agent saving a document many times, each reload by the file watch)
  keeps the earlier translation, marked out of date by a **↻** button that translates it again, instead of a run per save.
  One file has at most one qwen at a time: a new run stops the file's earlier run still working (pid file per host + path in
  the cache folder; only a process whose working folder is that folder is stopped). The shown translation is part of the
  file's remembered state (`translated` in `file-panel.spaces` and back/forward), so switching to another file or space and
  back shows it again from the cache, or waits for the run still working on that text; with neither (the temp folder
  cleared, the file changed meanwhile) the original shows and RU is not pressed by itself. Test
  `node tests/file-translate.test.mjs` (a fake `qwen`).
- **Open** (built 2026-11-27): the header button stays for every previewed file (hidden for remote files, as before: it runs locally).
  Binaries with no preview (`preview.js` `NO_PREVIEW`: PDF, office files, archives, media, fonts, …) are not read at all and show
  "No preview · Open shows it with the default app"; any other binary found on reading still shows "Binary file · no preview".
- **Sessions** (built 2026-11-27, live check pending): a third item in `panel-tabs`, the `session-panel` mod in stack child `sessions`; owner doc [sessions.md](sessions.md) ("UI as built").

## Tree / preview divider (built 2026-11-27)

Owner requests 2026-11-27: no automatic resizing in Files, and either side collapsible. The "Tree 35% / 55% / hidden" toggle is
gone; only the divider moves the split or collapses a side: opening a file, ⌖ and a folder link leave it alone. One exception: a
file the user asks to see expands a collapsed preview (below).

- A horizontal divider row (16 px: a 1 px line, `cursor_row_resize`, then the ▲ / ▼ chevrons) between the tree and the preview.
  A press on it starts a drag; the panel's `on_window_mouse_move` / `on_window_mouse_up("left")` follow the pointer anywhere in the
  window (a move with no left button held ends a drag whose release was missed). A double-click resets to the default (45 %, both
  sides shown).
- **Collapse** (`file-panel.prefs.collapsed`: `null` | `"tree"` | `"preview"`, survives a restart): ▲ (`chevron-up.svg`, added)
  hides the tree down to the divider row and the preview takes the full height; ▼ hides the preview and the tree takes the full
  height. With one side collapsed, the other chevron restores both (the saved share comes back) and the collapsing one is dimmed.
  Dragging the divider of a collapsed side expands it at the dragged height. Logic in `preview.js` `collapse` / `treeHeightFor`.
- **What expands a collapsed preview:** a click on a file in the tree, and a `file-panel.open` file request (a terminal Ctrl-click,
  and also Changes' **Files** button, which writes the same request). Nothing expands a collapsed tree except ▼, a drag or a
  double-click: a Ctrl-click or ⌖ still expands the folders and the scroll happens when the tree is shown again.
- The tree's height is saved as its share of the height both sides share (localStorage `file-panel.prefs.tree`), so it keeps its
  proportion when the panel resizes; each side keeps at least 60 px (`preview.js` `treeHeight` / `treeShare`, test
  `node tests/file-preview.test.mjs`).
- With no open file the preview collapses at once: the tree takes the full height and the divider is hidden (owner, 2026-12-05).
  The saved split and collapse prefs are not touched and come back with the next file.
- Not verified with a real drag or chevron click yet (`herdr-app check` rendered the normal, both collapsed and drag-from-collapsed
  states, not the pointer events).

## List / diff dividers in Changes (built 2026-11-27)

Owner request 2026-11-27: no automatic resizing in Changes either. The changed-files list, the History graph and the Compare
commits list used to size themselves to their rows (capped at 38 % / 40 % / 28 % of the panel), so the diff jumped when the
number of rows changed; now only a drag on the divider under each list moves the split.

- A horizontal divider row right under each list (Changes `git-files`, History `git-log-box`, Compare `cmp-commits`), the
  same as the Files divider: 16 px, a 1 px line (`cursor_row_resize`), then the ▲ / ▼ chevrons. The drag follows the pointer
  with the panel's `on_window_mouse_move` / `on_window_mouse_up("left")`; a move with no left button held ends it. A
  double-click resets the default share with both sides shown.
- **Share, not px** (owner 2026-11-27, as in Files): the list keeps its share of the room the list and what is below it share
  (`git-panel.prefs` `filesShare` / `historyShare` / `compareShare`; defaults 0.35 / 0.45 / 0.3 in `split.js` `SPLIT`), so it
  keeps its proportion when the panel resizes. Drawn as flex grow `share` / `1 − share` over a zero basis, each side `min_h`
  60 px, so the clamp happens at layout time; the room for a drag is the measured column minus the divider. Saved on release
  only after a real move. The old px keys (`filesH`, `historyH`, `compareH`) are dropped when the prefs load.
- **Collapse either side** (`filesCollapsed` / `historyCollapsed` / `compareCollapsed`: `null` | `"list"` | `"diff"`, survives a
  restart): ▲ hides the list down to the divider row and what is below takes the full height; ▼ hides what is below (the diff,
  in History the opened commit) and the list takes the full height. With one side collapsed, the other chevron restores both
  (the saved share comes back) and the collapsing one is dimmed. Dragging the divider of a collapsed side expands it at the
  dragged height.
- **What expands a collapsed diff:** only an explicit click in that view's list — a file in Changes, a commit in History, a
  file of a commit in Compare (a click on the item already open keeps it open). Nothing else expands a side: not a refresh,
  not a request from Files (`git-panel.open`).
- Logic in `split.js` (`savedShare`, `collapsedSide`, `foldAfter`, `listHeight`, `startDrag` / `dragHeight` / `dragShare`),
  test `node tests/git-split.test.mjs`.
- Not verified with a real drag or chevron click yet (`herdr-app check` rendered the three views, both collapsed sides and a
  drag from a collapsed side, not the pointer events).

## Folding a Changes row (built 2026-12-05)

The head of `Merge changes` / `Staged changes` / `Changes` folds its list by its **chevron and its name** only (the group
`fold-<section>` inside the row); a folder row does it by its **chevron, folder icon and name** (`dfold-<folder>`, the group
inside a holder that keeps the row's room so the name still truncates). The count, the empty space and the action buttons
take no fold: the row is 24 px and a button 22 px, so a click landing on the row rather than on the button (a miss beside
`+`, Stage all / Stage folder) folded the list. A file row is still picked by a click anywhere on it — a near miss there
selects a file, which is the row's own action, not a hidden list.
Code: `mods/git-panel/main.js` `section`, `dirRow`.

## Download and upload in Files (built 2026-12-05)

Owner request 2026-12-05: take a file off the machine it is on (download) and put a file onto it (upload), with one approach
for both directions and for this computer («но и на локальную тоже — какой-то единый подход») — so the panel has no local-only
special case. `+` was switched off for a tree on another machine; it is open now. `Open` stays hidden there, honestly: it starts
the system's default app, which only exists where the panel itself runs.

**The primitive.** `runXfer({path, on} src, {path, on} dst, {exec})`, `on` null for this computer. Remote→local (download),
local→remote (upload) and local→local (a copy) are the same call; only the machine names differ, and a local side simply carries
no flag. Remote→remote is refused by `plan` (it would need a staging file here; nothing in the panel asks for it).

**Why the bytes stay out of the mod.** `exec` hands stdout back as a *string* (invalid UTF-8 would not survive) and hc cuts a
command's output at 8 MiB, so a file cannot travel through JS. The mod runs a small **local** `sh -c` per chunk and that script
calls `hc` itself, redirecting bytes to and from files. Measured 2026-12-05 against a connected remote machine, scratch files in
its `/tmp`, removed after:

| step | command | measured |
|---|---|---|
| a remote chunk out | `hc exec --on <m> -- dd if=<path> bs=<n> skip=<i> count=1 status=none`, stdout redirected to a local file (`dd` needs no shell) | 7 MB byte-exact; two 4 MB chunks joined match the source's sha256 |
| the first chunk in | `hc file write [--on <m>] <path> < <chunk>` | 200 KB and 7 MB byte-exact; makes missing folders; refuses more than 8 MB piped in |
| the rest in | `hc exec -i [--on <m>] -- sh -c 'cat >> "$1"' sh <path> < <chunk>` | 5 MB + 5 MB match the joined file's sha256 — raw bytes do survive hc's stdin |
| a side that is this computer | the same two commands with the flag left out | the local run below asks no machine at all (the test reads the calls) |
| an empty file | `hc file write --on <m> <path> < /dev/null` | created, 0 bytes — this is what the remote `+` does |

Throughput 1.5–4 MB/s (8 MB up in 1.8 s, 8 MB down in 4.5 s); one `hc exec` round trip costs 0.09 s, so chunking is free.
The 8 MiB ceiling is hc's own on both stdin and stdout, so **CHUNK = 6 MB** of raw bytes and any size works as a sequence.

**How a run goes** (built). The destination is written as `<dst>.herdr-part` (`hc file write < /dev/null` first, which also makes
the folders) and renamed at the end (`mv -f` on the machine that holds it), so a broken run never leaves half a file under the
name the person asked for; the part is removed on any failure. The byte count of the part is read back and compared before the
rename — hc's own stdout ceiling truncates *silently* (it cuts at 8 MiB and still exits 0), so trusting the exit code is not
enough. One `exec` per chunk (120 s timeout) so the header can show progress (`name · 12 MB / 34 MB`); `exec` has no cancel, so
a run is not interruptible — it ends when the mod reloads. Over **500 MB** is refused with a toast. There is no staging file:
each download chunk is pulled straight into the part, each upload chunk is read from the local source. Between two *other*
machines `plan` refuses (it would need one), and the panel never asks for that.

**Where it shows** (built). The tree row's right-click menu gained an action group beside its Path group (`copy-menu.js
rowActions`): a **file** offers *Transfer → Save to this computer*; a **folder** offers *Folder → New file here* (the owner
asked for making a file from a folder's menu, 2026-12-05 — it opens the `+` row with that folder's path already typed, so only
the name is left to add) and *Folder → Upload files here*. A menu item now carries `{label, act}` where a copy item
carries `{label, text}`; the popup is another copy of the mod, so the act travels as data and comes back through shared
`file-panel.row-action` `{mode, path, on, token, at}` — taken by a 250 ms timer, and only by the copy whose `token` it is (the
`git-panel` harness menu's pattern). `git-panel`'s byte-identical copy of the helper is unchanged in behaviour; its test keeps
checking the two files match. Buttons: **↓** in the preview header (the open file) and **Upload** in the panel header (the tree's
folder) — a text label rather than the proposed tree-header `↑`, which would have read as the row's "parent folder" arrow.

**Both directions ask the same way** (built, the owner's 1a/2a/3/4). Upload is `pickFiles({multiple: true})` (the system's picker,
this computer) into the folder the row is in, several files one after another; download is `pickFolder({prompt: "Save here"})`.
Cancel does nothing. **Neither picker has been run on this box** (no synthetic clicks from here), so both have a fallback:
a download whose picker *fails* (rejects, not cancels) takes the remembered folder, `~/Downloads` the first time; an upload whose
picker fails opens a row where the file's path is typed instead, `+` row's pattern. The last answer of each is remembered in
localStorage `file-panel.prefs` (`downloadDir`, `uploadDir`; `downloadDir` is the fallback). A taken name gets ` (2)`, ` (3)` …
(up to 20 asked of the machine that holds the folder) rather than replacing.

**A local tree offers the same two items** — *Save to this computer* copies a file into another folder, *Upload files here*
copies one in; the primitive's local case is the same call with `on` null, and its steps carry no `--on` at all (the test asserts
that). The remote `+` is open too (the owner's choice): an empty file is made on the other machine the same way. It cannot be
edited there yet (`edit.js editBlock` still refuses a remote file), so a remote `+` reveals the file and shows it in the preview
instead of opening the centre editor, which `Open` in the preview header stays hidden for.

Built as `mods/file-panel/xfer.js` (pure: `XFER`, `plan`, `xferArgv`, `runXfer`, `sizeOf`, `freeName`, `clashCandidates`,
`partOf`, `bytesLabel`, the limits) wired in `mods/file-panel/main.js` (`takeXfer`, `download`, `upload`, `copyAll`, `xferLine`,
`pickRow`). `node tests/file-xfer.test.mjs` runs real bytes against a fake `hc` on PATH whose machines are folders (a machine's
disk is `<temp>/<name>`): 2.4 KB in 1 KB chunks up, down, and copied here, sha256 equal in all three; the ` (2)` clash; the size
refusal naming the run's own limit; a refused call at chunk 2 removing the part on both sides; a local run that asks no machine.
End to end through the real hc: 13 MB in 3 chunks, 7.4 s up and 6.6 s down, sha256 equal, scratch removed after. `herdr-app check
mods/file-panel` passed, `herdr-app status` reports no errors, the Files header with **Upload** was seen in a screenshot of the
running window. Not verified: a real click on any of it — the menu group, both pickers, the progress line, the typed-path row.

## Git actions row in Changes (built 2026-11-27)

Backlog C2 (owner 2026-11-27). The header's text buttons Push/Publish and Fetch became one compact row of icon buttons at the
right of the branch line, in the order **New branch · Fetch · Pull · Push** (`branch-new.svg`, `fetch.svg`, `pull.svg`,
`push.svg` in the mod, tinted with `svg()`, 14 px in a 22 px button like the other header buttons).

- Each tooltip names the exact git command; an action that cannot run now is dimmed, takes no click and its tooltip says why
  (detached HEAD, no remote, no upstream, upstream gone, nothing to pull / push, no commits yet, a rebase / merge … in
  progress). While one runs its icon is the spinner and every action is off ("Busy"). Counts as a badge: Pull `↓N`, Push
  `↑N` (the separate ↑ / ↓ texts in the branch line are gone); a gone upstream shows a `gone` badge next to it.
- **Fetch**: `git fetch --prune`, as before. Off without a remote.
- **Pull** (new): `git pull --ff-only --no-rebase` (never a merge commit; `--no-rebase` so a `pull.rebase` config cannot turn
  it into a rebase). On only with a live upstream and the branch behind (as of the last fetch: Fetch first otherwise).
  Timeout 2 min; refresh after; "Pulled at …".
- **A refused Pull is explained** (owner 2026-11-27), from git's exit code and stderr plus the counts the panel had
  (`actions.js` `pullRefusal`); the note says what happened and lists the commands to run by hand, each with a **Copy**
  button (`cx.write_to_clipboard`); git's own output stays behind a "Show git output" toggle. The panel never merges or
  rebases itself.
  - Diverged (stderr "Not possible to fast-forward" / "Diverging branches can't be fast-forwarded"): "Branch has diverged
    from `<upstream>` (↑A ↓B): a merge or rebase is needed." (the counts only when both are known) — `git pull --no-rebase`
    (merge), `git pull --rebase` (rebase).
  - Local changes in the way ("Your local changes to the following files would be overwritten"): "Local changes block the
    pull." — `git stash && git pull --ff-only && git stash pop`.
  - Anything else: git's message as the note, as before.
- **Push**: as in the section below, as an icon — **disabled, not hidden**, when there is nothing to push or HEAD is
  detached. Without an upstream of its own it is Publish (badge `publish`): no upstream, or another branch's (see "A branch
  tracks its own branch" below). With its own upstream gone it is on: `git push` recreates it.
- **New branch** (new): opens an inline name field under the branch line (the tab bar's rename pattern: `InputState`,
  placeholder `new-branch`, Enter creates, Escape or a blur cancels). The name is checked before git (`actions.js`
  `branchNameProblem`: spaces, `~ ^ : ? * [ \`, `..`, `@{`, `@`, `HEAD`, a part starting with `.` or ending in `.lock`, a known
  local branch; a bad name keeps the field open with the reason as the note), then `git check-ref-format --branch <name>`
  and `git show-ref --verify refs/heads/<name>` (an existing branch is refused). Then `git switch --no-track -c <name>` from
  HEAD (uncommitted changes come along; `--no-track` so a start point never becomes the upstream) and at once Publish's push, `git push -u <remote> HEAD` with the same remote rule. The
  private-terms hooks run; the one-shot bypass is **not** used by this push (Push with "Allow private terms" afterwards if
  the hook blocks it). No remote → created only, with a note. A failed push leaves the branch created and the note says so.
  Off with no commits yet or an operation in progress; from a detached HEAD it works.
- The header's marks explain themselves in tooltips (owner 2026-11-27): the operation badge (what is in progress and its
  `--abort` / `bisect reset`), `→ <upstream>` (only its own; another branch's is the `⚠ tracks <upstream>` mark), `gone` (also the `upstream gone` badge in Branches), `no upstream`,
  `⑂ worktree` / `▣ repo`, `N worktrees`, and `stash N` with up to 5 entries (`git stash list --format=%gd: %gs`,
  `repo.stashes`) and how to restore one (`actions.js` `opTip`, `stashTip`, …).
- Logic in `actions.js` (`actionStates`, `pickRemote`, `publishArgs`, `branchNameProblem`, `badgeText`, `ownUpstream`,
  `foreignUpstream`, `retrack`), test
  `node tests/git-actions.test.mjs`. The remotes come from `git remote` on every refresh; "gone" = an upstream with no
  `branch.ab` line in `git status --porcelain=v2 --branch`.
- Not verified with real clicks or a real push from the panel yet; the git command sequence was run in a scratch clone
  (switch -c carrying changes, pull fast-forward with `pull.rebase=true`, refusal on divergence, gone upstream).

### A branch tracks its own branch (built 2026-11-27)

Owner bug report 2026-11-27: a branch made earlier outside the panel with "Created from origin/develop" got `origin/develop`
as its upstream (git's `branch.autoSetupMerge` default). After Switch to it in Changes the header said "Tracks
origin/develop: Pull / Push go there" with ↑1, so Push and Pull targeted develop. **Rule (owner):** a branch's remote
counterpart is the branch of the same name; its upstream is `<remote>/<name>` and never another branch. Why: Pull would
bring develop's commits in and Push would send the branch's commits to develop, behind a header that looks normal.

- **Foreign upstream** (`actions.js` `ownUpstream`, `foreignUpstream`): an upstream that is not `<remote>/<branch>` for one of
  the configured remotes (`git remote`; a local upstream such as `main` is foreign too). The panel treats it as no upstream:
  - Pull is off, tooltip "Tracks origin/develop, not its own branch: Push publishes it as origin/<name> and tracks that
    instead. …" (`foreignTip`); the panel never runs a plain `git pull` / `git push` while the upstream is foreign.
  - Push is Publish (badge `publish`): `git push -u <remote> HEAD` with the usual remote rule (`pickRemote`); that creates
    `<remote>/<name>` and re-points the upstream. Also when the foreign upstream is gone.
  - The ahead / behind counts against the foreign upstream are not shown as Push / Pull counts, and History marks no
    commits as unpushed against it.
  - The header shows a warning badge `⚠ tracks origin/develop` (the `foreignTip` tooltip) in place of `→ <upstream>`.
  - The delete block (Branches) counts only the branch's own upstream as "Also on <upstream>"; another branch's is "Not on
    the remote".
- **Switch** (Branches row, `switchBranch`): `git switch <name>`, then the upstream is read
  (`for-each-ref --format=%(upstream:short) refs/heads/<name>`) and each remote checked for `refs/remotes/<remote>/<name>`
  (`actions.js` `retrack`). A missing or foreign upstream with the branch on a remote (origin preferred) →
  `git branch --set-upstream-to=<remote>/<name> <name>`; info "Switched to X; it now tracks origin/X (was origin/develop)".
  No remote has it → the config is left alone, info "… not its own branch, and no remote has X: Push publishes it". This
  is the panel's only switch path (New branch creates with `--no-track`).
- Tests: `node tests/git-actions.test.mjs` (helpers, action states, delete block), `node tests/git-retrack.test.mjs` (the
  sequences against real git in a temp folder with a bare remote: a branch from `origin/develop` tracks develop, Switch
  leaves it alone without `origin/<name>`, Publish re-points it, Switch re-points a foreign or missing upstream when
  `origin/<name>` exists, `switch --no-track -c` takes no upstream). `herdr-app check mods/git-panel` passed. Not yet
  verified with real clicks in the running app.

## Opened commit in History (built 2026-11-27)

Owner request 2026-11-27: the opened commit used to be a detail block (hash, author, message) above a separate small diff.
Now everything under the History divider is one scroll area (one virtual `list`):

- First the commit's header (hash, author, date) and its message (selectable text, subject first) in a box of at most about
  7 lines (`MESSAGE_H` 120 px) that scrolls by itself; then the changed files, each a collapsible section: chevron, file,
  folder, tags, `+N` / `−N`; a click on it shows or hides its diff, drawn as every diff (inline / side by side, wrap, font).
- All files open when the commit touches at most 5 (`sections.js` `AUTO_OPEN_MAX`), else all folded. The open set lives
  only as long as that commit is open (not saved).
- **Fold-all icon in the panel's toolbar** (next to wrap / font): one toggle, "Collapse every file's diff" while any is open,
  else "Expand every file's diff". Shown wherever several files' diffs are listed: the opened commit in History and the
  whole comparison in Compare (which got the same file sections; a file picked from a commit there stays a single diff).
- The History divider splits the log from this view; its ▼ collapses the whole view.
- Right-click: on the header the commit's copy menu, on a section its file's path menu (the list's `on_item_secondary_click`;
  rows cannot hold handlers).
- Logic in `sections.js` (`fileSections`, `defaultOpen`, `toggled`, `foldAll`, `sectionItems`), test
  `node tests/git-sections.test.mjs`.
- Not verified live: the message box's own scrolling and text selection inside a virtual-list row (`herdr-app check` does not
  run list rows; the row builders were checked by building them eagerly in a scratch copy).

## Compare in Branches (built 2026-11-27)

Owner request 2026-11-27: make Compare understandable and let any branch be the base.

- **Base = any branch.** "Compare with" is a dropdown drawn inside the panel (a backdrop closes it on a press elsewhere,
  Escape too): quick picks on top — *default branch (<local>)*, *current (<branch>)*, *default on remote (<remote>)* — then
  the local branches and the remote branches (`refs/remotes`, without `*/HEAD`), with a filter field when there are more
  than 15. Saved in `git-panel.prefs.base`: a ref name, or a quick-pick token `:default` / `:current` / `:remote` that is
  resolved each time (the old values `default` / `current` / `remote` are migrated to them on load). A picked ref that is
  gone falls back to the default and the button's tooltip says so. Every branch status in the list is measured against it.
- **Never a branch with itself:** the row's Compare button and the statuses skip the branch that IS the base (by name, HEAD =
  the current branch; `main` and `origin/main` are different sides). On the default branch the quick pick *current* is
  disabled with a tooltip (it would be the same base).
- **Compare view header:** `<branch> → <base>`, then "N commits only in <branch> · M only in <base>" (`git rev-list --count`
  both ways). Mode tooltips: *If merged* — what <base> would change if <branch> were merged into it (a trial merge, nothing
  touched); *Branch changes* — <branch>'s own changes since it forked; *Full diff* — the whole difference between the two
  tips. The row button's tooltip is "Compare <branch> with <base>".
- **⇄ swap** in the header: the base becomes the compared side and the other way round, for this comparison only (the
  status chip is hidden while swapped: it is measured against the list's base); disabled when both sides are the same.
- A comparison keeps its own two sides (`cmp.name` / `cmp.base`). The dropdown is in-panel rather than an overlay so the
  choice needs no shared key between the panel and a popup copy.
- Logic in `compare.js` (`basePref`, `resolvePick`, `sameRef`, `remoteNames`, `pickerItems`, `compareLabels`), test
  `node tests/git-compare.test.mjs`. Not verified with real clicks yet (`herdr-app check` rendered the open picker with and
  without the filter and a swapped comparison).

## Deleting a branch in Branches (built 2026-11-27)

Owner request 2026-11-27: a branch row's actions (a click opens them) were Switch to, Open space, Merge into <current>,
Clean up worktree + branch, Remove worktree, Delete branch, the dangerous ones armed by a second click. Now:

- **Merge into <current> is gone** (it moves to the `⋯` menu, backlog C3 below).
- **Delete branch** and **Clean up worktree + branch** open a confirmation block under the row instead of arming; it shows
  what would be lost, measured against the base the Branches statuses use (named in the block, e.g. `develop`):
  - the state in plain words (fully merged; rebased or cherry-picked in; squash-merged; content already there; not merged);
  - the commits not in the base (`git log -n10 --format=%h %s <base>..<branch>` + "… N more" from `git rev-list --count`),
    and for rebased / squashed / content that their changes are already there;
  - the remote: an upstream that is not gone → "Also on <upstream>: deleting it here keeps the remote copy", else "Not on
    the remote" (": these commits exist only here" when unmerged commits are listed);
  - for a clean-up: the worktree removed first and its uncommitted-changes count (`git worktree remove` refuses then);
  - **Delete** (red when not merged; its tooltip is the exact command: `git branch -d` when merged, else `-D`, after
    `git worktree remove <path>` for a clean-up) and **Cancel**; Escape cancels, and so does closing the row. Nothing is
    deleted without pressing Delete in the block.
- Remove worktree keeps its two-click confirm (git refuses a worktree with changes anyway).
- Text of the block in `actions.js` `deletePlan`, test `node tests/git-actions.test.mjs`. Not verified with real clicks yet
  (`herdr-app check` rendered the block for an unmerged branch and for a clean-up still reading its commits).

## Search: in the project's files, in a file, in a terminal (accepted 2026-11-28; files and file built 2026-11-28, terminals built 2026-11-28 (not verified live))

The owner asked for search in all project files and in the terminal or the open file; the keys follow the focused window
(owner, 2026-11-28): the same keys search what has focus.

| Focus | Ctrl+Shift+F | Ctrl+F |
|---|---|---|
| a terminal (central or dock) | the Files search, scope **project terminals** (`panel-tabs.find-in-terminals`; replaces Herdr's default `terminal.search` there, owner 2026-11-28) | Herdr's find bar in that terminal (`terminal.search`; added: it takes Ctrl+F from programs: readline's "forward char", less/vim "page down") |
| Files (`file-panel`) | the Files search, scope **files** (`file-panel.find-in-files`) | find in the open file (`file-panel.find`) |
| anywhere | Ctrl+Alt+Shift+F: the Files search, scope **all terminals** (`panel-tabs.find-in-all-terminals`) | |

- **Keys** come from the repo fragment `ade/herdr/keys.json` (`terminal`: `ctrl-f`, `ctrl-shift-f`, `ctrl-alt-shift-f`;
  `global`: `ctrl-alt-shift-f`; `mod:file-panel`: `ctrl-shift-f`, `ctrl-f`), merged into every home's `keys.json` by
  `herdr_sync.py deploy`: a key missing from its section is added; a key the owner already bound otherwise is left alone and
  reported (Herdr's guide: ask before replacing a key in use); backup first. The one exception is `terminal` `ctrl-shift-f`:
  it replaces the live binding only while that is still Herdr's default `terminal.search` (the owner chose it, 2026-11-28).
- **The terminal keys are hosted by `panel-tabs`**: a `<mod>.<command>` reaches shown copies only, and `file-panel` is not shown
  while Changes or Sessions is the active tab. `panel-tabs` (above the stack) shows the panel, selects Files and writes the
  request in shared `panel-tabs.find` = `{scope: "terminals" | "all-terminals", at}`; `file-panel` (its only reader) opens
  the search in that scope. With the right panel hidden, `panel-tabs` is not shown either: `layout.show` cannot be reached
  from the key then (open the panel first).
- **Scope switch (owner asked how to switch, 2026-11-28).** The search field has a segmented switch above it:
  **Files | Project terminals | All terminals**. The keys only choose the starting scope; a click switches and re-runs the
  query. Each scope keeps its own results; the query is shared.
- **Search in terminals.** The text is `hc read <address> --lines 100000` (screen + the history Herdr keeps; a full-screen
  program such as vim, less or an agent TUI gives its screen only), read in parallel (8 at a time), 3 s per terminal (a busy
  agent with a long history took up to 7 s when measured); the ones that do not answer are listed as "no answer".
  *Project terminals* = the terminals of the active space's panes (`panes()` of its tabs) and of its dock
  (`panel-shell.dock[space]`); *all terminals* = `terminals()` (every machine; a remote one is read over `hc` too).
  Matching is the same as for files (smart case or `Aa`, literal or `.*`), done in JS; up to 2000 matching lines.
  Results: per terminal its place (space / tab, from the terminal's `where`) and program, then the matching lines.
  A click focuses that terminal (`pane.focus {terminal}`, `agent.focus` for an agent in another space) and opens its find
  bar (`terminal.search`, which takes no query: the query is typed again; the panel does not touch the clipboard).
  `status` reports a fragment key that is missing.
- **Focus.** A `mod:<name>` section applies while that mod holds the keyboard. Files had no focus of its own (a tree click left
  the keyboard in the terminal), so a press anywhere in Files now focuses the panel (a focus handle on its root); the code view
  and the search fields focus themselves.
- **Search in files (owner's choice: in Files, not a fourth tab or a popup).** Ctrl+Shift+F, or `⌕` in the tree header, shows a
  search field above the tree (focused, the selection of the open code view as the starting query) and expands a collapsed
  tree. While the field has a query, the tree's place shows the results: per file its path from the root and the match count
  (a click folds it), under it each matching line (line number, the line with the match marked). A click opens the file in the
  preview at that line (the same `open(…, {line})` as a terminal Ctrl-click: a Markdown/HTML file shows its source, the line
  selected). Escape or `×` closes the search and brings the tree back. Toggles `Aa` (match case; off = smart case) and `.*`
  (regex; off = literal).
  - Runs `rg` in the tree's root (the space's working folder, or a manual "up") on the folder's machine (`exec … {on}`): `.gitignore`
    respected, hidden files included except `.git`, binary files skipped, 300 characters of a line at most; `grep -rnI` when
    `rg` is missing. Limits: 2000 matches, 10 s; the count says when the list was cut.
  - Starts 300 ms after the last keystroke or on Enter; an older run's answer is dropped. Nothing is cached or stored:
    the query lives in the mod's memory only (lost on reload).
- **Find in the open file.** Ctrl+F (or `⌕` in the preview header) shows a find row under the preview header: query, `n/m`,
  `↑` `↓`, `×`; Enter / Shift+Enter next / previous, Escape closes. Plain text, case-insensitive unless the query has a capital.
  - Code view and Markdown source: the match is selected in the editor (`set_selected_range`).
  - Rendered Markdown and the RU translation: every match is painted (`highlight_range`), the current one in the accent colour.
    The API cannot scroll a `TextView` to an offset, so in a long document `↓` may land off screen: the count still moves.
    Rendered HTML and images: no find (the row says so).
- Code: `mods/file-panel/search.js` (the rg/grep script, parsing, marking, find offsets; test `node tests/file-search.test.mjs`),
  `main.js`; keys merge in `herdr_sync.py` (test `python3 tests/herdr_sync_test.py`). Not verified live yet: the keys reaching
  Files after a click (the panel focus), Shift+Enter in the find row (relies on the field's `submit` event), the editor
  scrolling to a selected match.

## Git-ignored entries in the tree (built 2026-11-29, not verified live)

The tree's `git status` also asks `--ignored=matching` (an ignored folder comes once, not file by file; same cost on
this repo). Ignored files and folders, and everything under an ignored folder, show their name and icon in the theme's
`dim` colour with the tip "Ignored by git"; a git mark (A / M / D / U) keeps its own colour. Ignored paths have their
own cap (5000) and do not use up the marks'. Code: `mods/file-panel/main.js` (`refresh`, `rows`).

## Editing the open file in Files (accepted 2026-11-29; built 2026-11-29, not verified live)

Superseded 2026-12-05 by the next section: the panel no longer edits; these rules (save, drafts, the conflict bar, the not-editable
cases) now apply in the `file-view` pane, a draft per pane instead of per path.

- **Mode**: the code view (and the Markdown / HTML source) stays read-only until **✎** in the preview header; ✎ on a
  rendered Markdown / HTML switches to its source. ✎ again makes it read-only; unsaved text stays. Opening another
  file leaves the mode; coming back to a file with a draft opens it in edit mode.
- **Save**: **Ctrl+S** (`keys.json` `mod:file-panel` → `file-panel.save`, also in the palette) or **Save** in the
  header; no autosave. A **●** before the name marks unsaved changes. Herdr's `writeTextFile(path, text, expected)`
  writes only while the disk still holds the text the edit started from, so another writer is never overwritten silently.
- **Drafts**: unsaved text is kept per path in the copy's memory (other files, Back, ×, another space keep it; a
  Herdr restart or a layout switch drops it). No "save?" prompt when leaving a file.
- **Changed on disk** (an agent, git) under a draft: the preview does not reload; a bar says "Changed on disk" (or
  "Deleted") with **Reload** (take the disk's text, drop the draft), **Overwrite** (write the draft over it) and **×**
  (keep editing; the next Save raises the bar again). The same bar appears when Save is refused for that reason. A disk
  that already holds the draft's text (our own save seen by the watcher) just clears the draft.
- **Not editable** (✎ disabled with the reason as its tip): a file on another machine (`writeTextFile` writes only here),
  a file shown truncated (over 400 000 characters: saving would cut it), the RU translation, images and binaries.
- Code: `mods/file-panel/edit.js` (pure rules: `editBlock`, `nextDraft`, `diskChange`, `clampRange`; test
  `node tests/file-edit.test.mjs`), the rest in `main.js` (`toggleEdit`, `edited`, `save`, `write`, the conflict bar).
- Not verified live: Ctrl+S reaching the mod while the editor has the keyboard; whether the editor's `change` event
  fires only on user edits; the undo history is lost when the editor is rebuilt (✎, a reload of an unchanged file).

## Editor and image viewer in the central window (accepted 2026-12-05; built 2026-12-05)

Owner, 2026-12-05: a file is edited in the central window, not in the right panel, and not as a tab of its own.
Changes / Files / Sessions stay as they are. Of the variants offered, the owner took the editor as a pane to the right of the terminal.
Rejected: closable file tabs in the right panel's tab strip, with the editor either in the companion slot or in the panel.

- **Pane, not tab.** A new mod `file-view` runs as a Herdr mod pane. It is opened with
  `pane.split {direction: "right", pane: <a terminal pane of the active tab>, mod: "file-view", props: {path, on, line?, edit?}}`.
  - It lives inside the active tab. Herdr closes it (× in its `pane-header`), zooms it and saves it with the tab.
  - tab-bar keeps labelling the tab by its lead terminal and leaves mod panes out of a pair (central-window.md "Two tabs side by side").
  - If a `file-view` pane in that tab already shows the same path (and machine), it is focused instead of opened again.
  - If the tab has a `file-view` pane with another file, the new one splits **down** from it, so the terminal keeps its width.
- **What it shows.**
  - Code and plain text: the editor (`Editor` / `EditorState`), editable at once for a local file.
  - Markdown / HTML: rendered, with ✎ switching to the source.
  - Images: at full size with fit / 100 % / − / +.
  - The not-editable cases and their reasons are those of "Editing the open file in Files" (`edit.js` `editBlock`).
- **Save and conflicts** follow "Editing the open file in Files": Ctrl+S (`keys.json` `mod:file-view` → `file-view.save`), **●** for
  unsaved changes, `writeTextFile(path, text, expected)`, and the "Changed on disk" bar with Reload / Overwrite / ×. Each pane keeps
  its own draft in memory.
- **Files panel.**
  - ✎ in the preview header opens the file in the central `file-view` with editing on. Editing inside the panel is dropped, and so are
    its drafts. The panel stays a read-only preview.
  - An image's header gets **⤢** (open in the centre).
- **New file.**
  - A **+** in the Files header asks for a name, relative to the folder the tree shows; `a/b.txt` makes the folders.
  - The file is created empty and is refused if the name exists.
  - It then opens in `file-view` with editing on.
- **Remote images.** An image on another machine (`on`) is copied here before it is shown, in Files and in `file-view`.
  - The machine sends it as base64 (`exec … {on}`, capped at 10 MB). The text is written into the preview folder and decoded
    there, under the same `<cksum>.<ext>` naming and the keep-newest-20 rule as a local copy.
  - Over the cap: "Image too large for a remote preview".

**Built 2026-12-05.** Code: `mods/file-view/` (`main.js`, `zoom.js`: fit / 100 % / − / +; `edit.js` and `preview.js` are
byte-identical copies of file-panel's, since mods cannot import each other: `tests/file-view.test.mjs` fails when they differ),
`mods/file-panel/center.js` (`centerTarget`, `newFilePath`, `NEW_FILE`; test `tests/file-center.test.mjs`), `preview.js`
`previewImage` / `REMOTE_IMAGE` / `STORE_IMAGE` (test `tests/file-preview.test.mjs`).

What differs from the design:
- **Which pane shows which file.** `panes()` gives a mod pane's id and mod name, not its props. Files keeps a map
  `pane id → file` in its memory for the panes it opened. After a Herdr restart (or a layout switch that restarts Files),
  the map is empty: the same file opens again in a new pane below, instead of focusing the old one.
- **Remote image transfer.** `exec` returns at most 8 MiB of output, so a 10 MB file does not fit in one base64 answer. The machine
  first answers the copy's name and size (exit 3 over 10 MB). Nothing more is sent when the copy is already here. Otherwise the
  file comes in 768 KiB chunks (1 MiB of base64 each), written as `<cksum>.<i>.b64` and joined when decoded. The name is
  COPY_IMAGE's (path + mtime), so a same-path, same-second file on two machines would share a copy.
- **New file on another machine.** + is disabled for a remote tree ("A file on another machine is read-only here"): the new file
  could not be edited.
- **Keys.** `ctrl-s` → `file-panel.save` and the palette's "Files: save file" are gone. `deploy` only adds keys, so an app home
  that already had the binding keeps it; it does nothing now. `file-view.save` is not in the palette: every shown copy gets a mod
  command, and only the copy holding the keyboard saves, which no copy does while the palette is open.
- **File view details.** A relative link in rendered Markdown, and ⌖ in the header, show the file in Files (`file-panel.open`).
  Fit never scales above 100 %. A local file is watched (`watchFolder` on its folder) and also read again every 10 s while the
  window is active. A remote one is only read every 10 s. × on the conflict bar keeps it closed until the disk changes again.
  `mod.json` sets `focusable: true`, so `pane.go` reaches the pane.

Not verified live (only `herdr-app check`, which renders the pane with no props, and the node tests):
- `pane.split {mod: "file-view", props}`, the new pane showing up in `panes()` within 2 s (the map entry), and `pane.focus {pane}`
  on a mod pane.
- Ctrl+S reaching the pane while the editor has the keyboard. The EditorState `focus` / `blur` events, which decide which copy saves.
- The image's own size, measured by an invisible copy at natural size (`on_size_change`), and the scrolling at 100 % and above.
- A remote image end to end, and `writeTextFile` with a 1 MiB part.

## A stale index.lock (built 2026-11-29, not verified live)

Git commands in a repo kept failing with `Unable to create '…/.git/index.lock': File exists`, the lock being empty and days old.
Cause found: `status-bar` ran a plain `git status` every few seconds with an 8 s timeout. A plain `git status` refreshes the index
under `index.lock` (an optional lock); when a slow moment made the timeout kill it, the lock stayed. It now runs with
`--no-optional-locks`, as `git-panel` and `file-panel` already did (no other mod runs `git status`).

For a lock left anyway (a git killed by a crash, an agent's command cut off): when a Changes action fails with that message, the
red note gets **Remove index.lock** (`actions.js lockPath`: only an `index.lock` git named, a worktree's too). It deletes the file on
the repo's machine only when it is at least `LOCK_MIN_AGE_S` (10 s) old, since a running git keeps its lock young; else the note says
to try again. Test: `node tests/git-actions.test.mjs`.

## Commit message from Qwen in Changes (accepted 2026-12-03; built 2026-12-03, not clicked live)

Owner request 2026-12-03: a button in Changes runs Qwen to write the commit message, a short title and one paragraph about the changes, and the
result goes into the message field by itself. The button is on only when there are changes and the field is empty.

- **Button**: an icon button next to Commit, tooltip "Write the message with Qwen". On when the repo has changes (staged,
  unstaged or conflicts — the same test as Commit), the field is empty (`this.message.trim() === ""`), nothing runs
  (`busy`, `loading`) and no generation is in flight. While it runs: the spinner icon, the button off; Commit stays as it is.
- **What it describes** — the same set Commit would commit: the staged changes when anything is staged, else everything
  (`add -A` semantics: tracked changes plus the names of new files). Nothing is staged or written by the button.
- **How it runs** — one `exec` on the repo's machine (`on`, as every git call of the panel), `cwd` = the repo root:
  `bash -ic '<git diff …> | head -c 60000 | qwen --approval-mode plan --chat-recording false "<prompt>"'`.
  - The diff goes to Qwen through a pipe on that machine, never as an argument (`exec` has no stdin, and one argument is
    capped at 128 KB on Linux). `--stat` first, then the patch, cut at 60 KB; a cut diff is said so in the prompt.
  - `bash -ic`: Qwen gets the project's `.env` the same way agents from the + menu do (`add-menu` `projectEnvArgv`).
  - `--approval-mode plan`: Qwen cannot edit files or run commands. `--chat-recording false`: the run leaves no session
    behind, so it never shows up in the Sessions tab or in `qwen --resume`.
  - Timeout 90 s. Qwen must be installed and logged in on that machine; a remote space uses the remote Qwen.
- **Prompt** — built in: "Write a git commit message for this diff: a title line of at most 72 characters in the
  imperative mood, an empty line, then one paragraph of plain text (at most 5 sentences) on what changed and why; in
  English; no lists, no Markdown, no quotes; output only the message." The owner can
  replace it with `~/.config/herdr-app/ai_env/commit-prompt.txt` (read with `readTextFile`, like agent-list's stop prompt).
- **The result** — Qwen's stdout, trimmed; a wrapping code fence or quotes are removed. It is put into the field
  (`input.set_value`) only if the field is still empty when Qwen answers (the owner may have started typing meanwhile); the
  owner then reads it and commits as usual — the button never commits.
- **Errors** — a non-zero exit, a timeout or an empty answer become the panel's usual one-line note with the first line of
  Qwen's stderr; `qwen` not found → "Qwen Code is not installed on <machine>".
- **Privacy** — the diff leaves the machine for Qwen's model provider. The private-terms hooks run only on the commit itself,
  not on this path; generation is opt-in per click, nothing runs in the background.
- Logic (which diff, the shell line, cleaning the answer, when the button is on) in a small module with a test, like
  `actions.js`; the panel only wires it.

Decided 2026-12-03 (owner): a short title line, an empty line, then one paragraph; the model is Qwen's default.

Built (`mods/git-panel/commit-ai.js`, the sparkle button `commit-ai`; test `node tests/git-commit-ai.test.mjs`). Differs from
the design: the new files' names come right after `--stat`, before the patch, so a cut patch keeps them; with no commit yet and
nothing staged only the new files' names are sent (nothing tracked can differ); an empty diff stops before Qwen with a note;
the prompt is the script's `"$1"`, not a `--`-separated argument (Qwen then ignores it), and a custom prompt starting with `-` gets
a leading space so it is not read as an option. Plan mode still lets Qwen read files in the repo (a smoke run read `.git`), and it
loads the owner's global Qwen context; a run took 25–50 s.

### Choice of the harness (accepted 2026-12-03; built 2026-12-03, not clicked live)

Owner request 2026-12-03: the same button can also run Claude or Codex, the ones installed; held down it offers them; the last
choice is remembered.

- **Which harnesses**: Qwen Code, Claude Code, Codex — those found on the repo's machine (`command -v qwen claude codex` through
  `exec` with `on`, once per machine while the panel lives). One installed → no menu, the button runs it.
- **Model**: the middle tier where the harness has tiers, else its default. Claude: `--model sonnet`. Codex and Qwen: their own
  default model from their settings (no model is named by the panel).
- **The click** runs the remembered harness. **Held ≥ 0.5 s, or a right-click,** opens a small menu under the button: one row per
  installed harness with its model (`Claude · sonnet`, `Codex · default`, `Qwen · default`), a check mark at the remembered one.
  Picking a row runs it and remembers it. Herdr mods have no timers, so a hold opens the menu when the button is released
  (mouse down → up after ≥ 0.5 s, measured with `Date.now()`), not while it is still pressed. The tooltip names the harness and
  says "hold or right-click for others".
- **Remembered** in the panel's per-viewer prefs (`localStorage` `git-panel.prefs`, a new field `commitAi`: `"qwen"` |
  `"claude"` | `"codex"`), default `"qwen"`. If the remembered one is not installed on that machine, the first installed in the
  order Qwen, Claude, Codex is used, without changing the remembered choice.
- **How each runs** (the same diff, prompt and cut as above; no tools, no session left behind, nothing written):
  - Qwen: as now, plus no tools (`--exclude-tools` for the file and shell tools), so it answers from the diff only and faster.
  - Claude: `claude -p --model sonnet --tools "" --no-session-persistence "$1"` with the diff on stdin.
  - Codex: `codex exec --ephemeral --sandbox read-only --skip-git-repo-check --color never -o <temp file> "$1"` with the diff on
    stdin (Codex appends it as a `<stdin>` block); the answer is read from the temp file, then the file is removed.
  - The exact flags are checked against each CLI's `--help` on the machine when built; all three go through `bash -ic` for the
    project's `.env`.
- Errors as above, with the harness's name ("Claude Code is not installed on hostshield").

Built (`commit-ai.js`: `HARNESSES`, `DETECT_ARGV`, `installedHarnesses`, `chooseHarness`, `isHold`, `harnessMenu`, `aiTip`, and a
harness id on `aiArgv` / `aiError` / `aiResult`; test `node tests/git-commit-ai.test.mjs`, with fake harnesses on a PATH that holds
no real one). Flags checked against Qwen Code 0.29.1, Claude Code 2.1.332 and codex-cli 0.171.0; a smoke run on a one-file
diff gave a clean message from Claude (5 s) and Codex (9 s). Differs from the design:
- Qwen's tools go out as one word, `--exclude-tools=read_file,write_file,edit,list_directory,glob,grep_search,run_shell_command,exec,notebook_edit`
  (the names are Qwen Code's own `ToolNames`; as separate words the array option would take the prompt too). Not smoke-run.
- Codex's stdout is dropped (it repeats the answer among its run chatter); the answer is the `-o` file, removed by a `trap` on exit
  (also when Codex fails or is missing).
- The menu opens at the pointer, as the copy menu does (a hold opens it on release, with the pointer on the button). Its
  check mark is at the harness a click would run, which is the remembered one whenever it is installed.
- The detection runs when Changes is shown for a repo; a failed one (machine unreachable) is tried again on the next draw,
  and while it is unknown a click runs the remembered harness. A right-click with one harness installed does nothing; a
  hold then runs it.
- The popup hands the pick back through shared `git-panel.commit-ai` `{harness, token, at}`, taken on the panel's 200 ms
  request timer by the copy whose menu it was.

## Ideas not done (from the 2026-11-25 handoff)

- Rename dock tabs.
- Changes merge menu (backlog C3, owner 2026-11-27): merging is an extra command, not a header icon — a `⋯` dropdown next to
  the git actions row. First item: **Merge develop into this branch** (the repo's base branch: `develop`, else `main`/`master`;
  fetch first, then merge `origin/<base>`), then **Merge branch…** / **Rebase onto…** with a branch picker. A conflict leaves the
  repo in the merge state that Changes already shows (conflicted files), with the abort command offered in the note; the
  private-terms hooks apply as for commit. Open: merge commit vs fast-forward policy, whether rebase is offered at all.
  Branches' per-branch "Merge into <current>" was removed on 2026-11-27 (owner): merging another branch in belongs to
  this menu.
- Move a tab / terminal between the central area and the dock: `hc label <t> herdr.space=<id> herdr.tab=<id>` adopts a terminal into a central tab, `terminal.park` takes one out.
- Not verified live: real mouse Ctrl-click on a terminal path (the handler was tested by a direct call); Files, Changes, Sessions and the dock on `W` (built 2026-11-27, not yet on the running app).

## Gotchas (this area)

- Long lists go in a virtual `list` (History: up to 300 rows, each drawing graph paths). Built in one render they overran the script's time budget: "This view could not be re-rendered: interrupted" (fixed 2026-11-26).
- A virtual list's rows may not register handlers (`on_click`, `on_mouse_down`): the list takes them, `on_item_click(key)` / `on_item_secondary_click(key, event)`; the error shows only in the launch log, the row just stays blank.
- Files and Changes show the space's working folder, not the focused pane: a pane `cd`'d into another repo does not move them (a manual "up" in Files, or a new space for that repo). A `cd` of the space's first terminal (when the space has no folder of its own) does move them, and resets the Changes view.
- A terminal has one size wherever it is shown, so moving one between the dock and the central area resizes it.
- Herdr rewrites the layout file, so anything that edits it must tolerate reordered keys and dropped `hidden:false`.

## Undo the commit just made (built 2026-11-28)

Owner request 2026-11-28: undo a commit just made, `git reset --soft HEAD~1`, from Changes, under the commit box.

- After a successful Commit the panel reads the new commit (`git log -1 --format=%H %h %P %s`) and keeps it in memory
  (`lastCommit`: root, hash, subject, the message, whether it is a first commit; not saved, cleared on a space switch).
- A line under the message box: "Committed `<hash>` `<subject>`" and **↶ Undo commit**, shown only while HEAD is still that
  commit in the same repository (another commit, a pull, a switch, a reset elsewhere hide it). So only a commit made in the
  panel can be undone here, not one made in a terminal.
- Undo is off, the tooltip says why (`actions.js` `undoState`): busy; a rebase / merge … in progress; a first commit (no parent;
  `HEAD~1` does not exist); already on the remote (an upstream, own or another branch's, not gone, with nothing ahead: undoing
  would rewrite published history). Otherwise the tooltip names the command.
- A click checks `git rev-parse HEAD` is still that commit (else a note "HEAD is no longer …: nothing undone"), then runs
  `git reset --soft HEAD~1` (`UNDO_COMMIT`): the commit's changes come back staged, and its message returns to the field
  unless something new was typed there. Info "Undid commit `<hash>`: its changes are staged again". One click, no confirm:
  nothing is lost (the changes stay staged, the commit stays in the reflog).
- Tests: `node tests/git-actions.test.mjs` (`undoState`), `node tests/git-retrack.test.mjs` (the read and the reset against real
  git: changes staged again, the line hides when HEAD moves, off once pushed and for a first commit). `herdr-app check
  mods/git-panel` passed. Not yet verified with a real click in the running app.

## Jumps between Changes and Files (built)

- **Changes → Files:** the **Files** button in the diff header (not for deleted files) writes shared `file-panel.open {path, on, at}` (the same request a terminal Ctrl-click makes; `path` = repo root + the file) and selects the stack child `files`: the file opens as it is now and the tree reveals it.
- **Files → Changes:** the **Changes** button in the preview header writes shared `git-panel.open {path (absolute), on, at}` and selects `changes`. `git-panel` reads it on a 200 ms timer (a shared read only), switches to its Changes tab, refreshes and selects the file (unstaged before staged before conflict). A file outside the repository, or one without changes, leaves the selection alone and shows a one-line note.
- Both keys are request channels: the asker writes, the owning mod reads, the newest `at` wins, and a request older than the mod's start is not replayed. Not verified with a real click yet.

## Push and the private-terms bypass in Changes (built 2026-11-26)

The owner's global git hooks (`~/.config/git/personal-hooks`: `pre-commit`, `commit-msg`, `pre-push`) block a commit or
push that contains a private term; `ALLOW_PRIVATE_TERMS=1` lets one through. The panel had Fetch and Commit, no Push.

- **Push** in the header (since 2026-11-27 the last icon of the git actions row above): badge `↑N` while the branch is
  ahead; Publish (badge `publish`) when it has no upstream (`git push -u <remote> HEAD`, remote `origin` if present, else
  the only one; several and no `origin`, or none → disabled, the tooltip says why). Disabled (no longer hidden) when there
  is nothing to push or HEAD is detached. Timeout 2 min.
- **Allow private terms** checkbox under the commit message. Checked → the next Commit and Push run as
  `env ALLOW_PRIVATE_TERMS=1 git …` (`exec` has no env option). One-shot: it clears after a successful commit or push,
  and is not remembered. While it is checked, Push asks for a second click (the icon turns red with an `again?` badge
  and the tooltip "Push without the private-terms guard? Click again"). After a hook block (the note contains
  `guard`) the checkbox is highlighted.

## Copying from Changes and Files (built 2026-11-26)

Nothing in either panel could be copied: names, hashes and paths are plain labels.

- **Context menu on right-click**, drawn by the mod itself as a popup (`openOverlay({mod: <self>, kind: "popup",
  props: {menu: …}})`, the pattern of `agent-list`'s sort menu), items grouped under a dim group title; a click copies
  with `cx.write_to_clipboard` and closes the popup; Esc closes it.
- **Files** (`file-panel`), on a file or folder row — group **Path**: *Copy full path*, *Copy path from project root*
  (relative to the git repository root that holds it, else to the Files root).
- **Changes** (`git-panel`):
  - a file row (Changes, Staged, Merge changes, a commit's files, Compare) — group **Path**, the same two items, plus
    *Copy name*;
  - the branch name in the header and a branch row in Branches — *Copy branch name*;
  - a commit (the header's last commit, a History row, the opened commit) — *Copy hash*, *Copy short hash*,
    *Copy subject*.
- **Selectable text** where it reads as text, not as a control: the opened commit's hash, subject and message.
- The menu helper is a small pure module copied verbatim into both mods (mods cannot import each other; `file-panel`
  is the source of the copy, a test keeps the copies identical).
- As built: the popup opens in the click's own call at `"pointer"` (as the tab bar's menu); Files opens it at once with
  the Files root and the popup copy asks `git rev-parse --show-toplevel` itself. Fetch, Pull, Push and New branch report
  success in a dim line ("Fetched at …", "Pulled at …", "Pushed at …", "Created branch … and published it …").
