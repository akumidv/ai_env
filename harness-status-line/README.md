# harness-status-line

A component of the [ai_env](../README.md) repository; run the commands below from this folder (`ai_env/harness-status-line/`).

Status lines for terminal AI harnesses — **Claude Code**, **Qwen Code**, **Codex**, **MiniMax Code (mcode)** — a shared analyzer that reads the logs of all of them (plus the Claude VS Code extension, OpenCode, pi), and a single Python script that **extracts** the status-line parts of their configs into this repository and **deploys** them back on any machine.

The repository does not store whole configs, only the status line: scripts and small fragments (`statusLine` in `settings.json`, `[tui] status_line*` in `config.toml`, the `tui.statusLine` block in `config.yaml`). Everything else in the configs (keys, providers, projects) stays where it is and never reaches the repository.

## Layout

```
harness_status_line.py          # extract / deploy / status (Python 3.11+, stdlib only)
shared/                         # -> ~/.local/share/harness-status-line
  statusline-analyze.py         # daily analysis of all harness logs + --collect (every <=5 min)
  hsl-lib.sh                    # bash helpers for every status line (load mode, spd, activity)
claude/
  statusline-command.sh         # the status line itself (bash + jq)
  settings.fragment.json        # {"statusLine": {...}} from ~/.claude/settings.json
  claude-personal/              # profile ~/.claude-personal (CLAUDE_CONFIG_DIR): own fragment, same script
    settings.fragment.json
tests/                          # python3 tests/{harness_status_line,history_writer,analyze_history,analyze_hypothesis,analyze_profile,analyze_unit,burn_table}_test.py (fake home + temp caches, never the live ones)
AGENTS.md                       # agent instructions: what is here, how to continue
docs/                           # requirements, architecture, measurements, roadmap
qwen/
  statusline-command.sh
  settings.fragment.json        # {"ui": {"statusLine": {...}}} from ~/.qwen/settings.json
codex/
  config.fragment.toml          # [tui] status_line (item ids), status_line_use_colors
  codex-personal/               # per profile: ~/.codex, ~/.codex-personal
    config.fragment.toml
mcode/
  statusline-command.sh         # the custom-command item
  config.fragment.yaml          # tui.statusLine (items) + tui.customStatusLine (the command)
```

To continue the work (agents included) see [AGENTS.md](AGENTS.md) and [docs/](docs/), first of all [docs/requirements.md](docs/requirements.md) (requirements, the `work`/`burn` terms, the calculation model).

## Usage

```bash
cd ai_env/harness-status-line
python3 harness_status_line.py status                  # live configs vs repository
python3 harness_status_line.py extract [--dry-run]     # live configs -> repository
python3 harness_status_line.py deploy  [--dry-run]     # repository -> live configs
python3 harness_status_line.py deploy --only claude codex-personal
python3 harness_status_line.py deploy --existing-only  # only the harness homes that exist (a server)
```

- `--existing-only` (all three commands): a harness or profile whose home folder does not exist is skipped (`[codex-personal] skipped (no ~/.codex-personal)`) instead of being created (deploy) or listed as `only in repo` (status). `shared` is this tool's own folder and is never skipped. Without the flag every target is deployed (a workstation). `install.sh server` passes it.
- `--only` accepts a harness (`claude`, `qwen`, `codex`, `mcode`) or a profile (`claude-personal`, `codex-personal`); a harness name includes its profiles.
- `deploy` **merges** fragments into existing configs: foreign keys are untouched. A `*.bak-hsl-<time>` copy is made before any edit. `--dry-run` shows the diff and writes nothing. A repeated `deploy` changes nothing.
- The `settings.json` format is normalized on merge (2-space indent); the original is kept in the backup.
- **Secret protection:** `extract` refuses to put anything that looks like `api_key`/`token`/`secret`/`password` into the repository and takes only the blocks listed above from the configs.
- `HSL_HOME=/path` runs everything relative to another home directory (for a risk-free check).

Requirements: Python 3.11+. For the Claude/Qwen status line — `bash` ≥ 4.2, `jq`, `awk`; for the analyzer — `python3`.

## Claude Code status line

```
Opus 5.5 medium · ctx 270K/1M ◷ 59m · ❄.8× 4h53m 1.2× ▸1.1× 143 [140] · 5h 31%↑ 1h23m · wk 5%↑ 6d19h [→81%] · main · ~/proj
```

| Segment | Meaning |
|---|---|
| `ctx 270K/1M` | tokens in context / window size |
| `◷ 59m` | how long the prompt cache still lives (TTL 5 min or 1 h, per session) |
| `❄.8× 4h53m 1.2× ▸1.1× 143 [140]` | three groups. **burn** (only while a mode is promoted for this hour, otherwise absent): limit mode icon (`❄` eco / `🔥` peak) + limit burn speed in the mode (normal = 1) + time to the **next change** of the mode (its color, dimmed) · **`work`**: your pace relative to your own average · **speed**: endpoint load icon (`🐌` answers slower than usual / yellow `▸` normal / `🐇` faster, all sessions over 15 min) + `spd×` (orange slower, green faster, `~` expected from the matrix) + tokens/s over the last 5 min [whole session] (`–` — no replies in 5 min) |
| `5h 31%↑ 1h23m` | 5-hour limit and time to reset |
| `wk 5%↑ 6d19h [→81%]` | weekly limit, time to reset, **[forecast]**: `→81%` — usage at reset time; red time — when the limit runs out before the reset |

The line is the same full line inside Herdr: Herdr's status bar shows no limits.

**Modes** come from measurement only (`docs/analysis-model-a2.md`): the status line shows `🔥` peak / `❄` eco only when the profile promotes a mode for the current hour; otherwise it shows **no mode, no `burn`, no time** (an hour without a mode is unknown, never "normal"). There is no published-schedule fallback. Rules and cache: `docs/architecture.md` → "Mode source".

**Two separate numbers after the mode icon** — `work` and `burn`; there is no combined value, so you can steer your work: **work more while the limit burns slowly (`burn` < 1, green), and calmer while it burns fast (`burn` > 1, red)**.

1. **`work` — your pace** relative to **your own average while working** (the mean weekly-limit use per **active** hour over 14 days, idle hours excluded — profile line 7): `>1` — you work harder than usual, `<1` — calmer. It is the actual weekly-limit usage over the **current hour and the two before it** (nothing older, and not before the weekly reset) ÷ that usual use × the burn speed of those hours. An "active hour" is an hour in which you had an assistant reply (an activity log on this machine); **inactive hours are skipped**. Just started — the pace of the current hour, the two previous ones are ignored; the second hour began — over two, the third is ignored; and so on up to three. **Computed proportionally, by seconds**, not whole hours: an hour in which work started at :50 counts as 10 minutes; the current hour counts as the minutes elapsed. The base `wk%` measurement is the last one at the window start or earlier. While activity is under 2 minutes, the week since reset is used. The limit arrives in whole percents, so a short window is noisy: a "pseudo-observation" of 1 % at pace 1 is added to the measurement to damp outliers (the cost: in the first minutes `work` is close to 1). `work` does not depend on the mode. Color: **below 0.75 — cyan** (noticeably calmer than usual); **orange** (a warning) — above 1.5, and while the limit burns fast (`burn` > 1.05) — above 1.25; in between — no color. Red is reserved for what is really critical: `burn` > 1.05 (peak) and a forecast that runs out before the reset.
2. **`burn` — limit burn speed** in the current mode relative to normal (normal = 1). This is a **measurement**: the analyzer takes the history of `wk%`/`5h%` readings and the token cost from the transcripts; it is shown only inside a promoted mode. (The analyzer's old preliminary fit, `~`, is gone: the analyzer writes a flat profile, and an old profile's `fit`/`prelim` counts as "no mode".) `burn` color: green below 0.95, red above 1.05, otherwise dim.

**Forecast `wk [..]`** = the sum over **all remaining hours until the reset**: your average load of that hour (matrix 1) × `work` × the burn speed of **that same hour** (matrix 2). The current mode is not used in the forecast — each hour has its own speed. This is "how many tokens will burn", compared with how much limit is left (in normalized units: remaining % divided by average speed 1). Only the remainder of the matrices is recomputed, not the whole week.

Without a profile (the first day) `work` is the old pace relative to uniform limit spending (the worse of 5h and weekly); `burn` is shown only with a promoted mode.

#### How the analyzer handles modes (once a day)

The purpose is to show **roughly** when the limit burns measurably faster or slower, so heavy work is not planned for the fast hours. The model is `docs/analysis-model-a2.md` (accepted, with its revision R1): the burn is **flat** (every hour counts with weight 1) until a time-of-day window is measured to differ.

- **The profile is flat** (since slice 3) while nothing is promoted: no hour-of-day factors and no mode (profile lines 3–6 and 8 say so, `docs/architecture.md` → "Profile"), so the status line shows no mode icon, no `burn` and no time. The scale, your load and the `work` base count every hour's use at weight 1, in the **unit U** (below).
- **Modes are hypotheses**: registered candidate windows (the published peak and eco hours, tested against the weekday control) are evaluated daily into `hypothesis.json` against a stated evidence gate (`--hypothesis` below). A mode reaches the profile only when a window is **promoted** by that gate (R1 slice 5): then line 6 becomes `modes` and only that window gets an icon, named by the measured sign (eco = slow, peak = fast), with its measured 5h index as `burn×` and as the burn speed of the forecast (rescaled so that, weighted by your load, the week's burn speed still averages 1 and the forecast over a whole week equals the flat one). The verdict is re-evaluated every day with a hysteresis: a promoted window drops back at once when its index comes inside 1 ± 0.15, otherwise only after 3 daily runs in a row that fail the gate; then the profile is flat again (`docs/architecture.md` → "Hypotheses and promotion").
- `profile.json` → `burn_factors` shows the shape (`flat` or `modes`), the promoted windows and each candidate's verdict, 5h index, CI, measured mode and the wk index.

Pace and forecast are recomputed on every change of `5h%`/`wk%` and at least every 5 minutes (new active hours from the collector).

**`[time to exhaustion]`** is computed in three ways, the best available:
1. from the **token cost profile**: `statusline-analyze.py` reads transcripts once a day (read-only, incremental), weights tokens by model price and type (input/output/cache) into **hourly** slots of the week and calibrates "% of limit per U" on the weekly limit's own steps over the last 14 days. **U** (since slice 4 of `docs/analysis-model-a2.md`, Revision R1) is the price-table cost with two fitted corrections, refit every day on the 5-hour limit: cache reads weigh `alpha` of their price (≈ 0.2 now) and a model family may carry a multiplier against Sonnet (Fable ≈ 4 now); U is used only while it predicts the 5h limit clearly better than plain $, otherwise U = plain $ (the numbers and the rules: `profile.json` → `unit`, `docs/architecture.md` → "Profile"). This gives **two matrices** (168 hours of the week), both recomputed daily: **1) your load** (how much % of the limit you usually spend in this hour) and **2) limit burn speed** (the hour's burn coefficient: 1 everywhere while the profile is flat, a promoted mode's index inside its window, rescaled so the load-weighted week still averages 1). The status line takes only the **remainder** of the matrices from the current hour to the reset and multiplies each hour by your pace: load × speed × pace; the sum is the forecast;
2. from the 7-day pace in the reading history;
3. from this week's average pace (marked `~`).

Red — if the limit runs out before the reset, dim — if you make it. If you make it, the **forecast usage at reset time** `[→97%]` is shown (the remaining profile × your current pace); `∞` — only when there is no forecast or it is far away. The profile is a typical week (nights and weekends with almost no usage), so "7 % in 7 hours" does not mean "will burn out": pace is measured against how much you usually spend by this time of the week.

**Pace window** — the last 3 active hours (details in the section on price above). Recomputed on every `wk%` change, at least every 5 minutes.

### Token and model measurements

`statusline-analyze.py` (once a day, ≈4 s), besides the profile, writes a 14-day summary to `~/.local/state/harness-status-line/api.anthropic.com/profile.json`: tokens by type (input / output / cache read / cache write), token and cost usage **by model** (cost share, output tokens per hour), **by window** (the registered windows of `hypothesis.json`: the three candidates and the weekday control, which together cover the week; total and per wall-clock hour) and by UTC hour of day, plus the unit block `unit` (alpha, the family multipliers with their CIs and whether they apply, `rho` = 5h points per weekly point, the weekly scale `k_wk`, the leave-one-day-out errors of U and of plain $, `accepted`). Separately, once per completed day, it appends a line to `~/.local/state/harness-status-line/api.anthropic.com/measures.jsonl` (cost, tokens and per-model breakdown for the day + the last `wk%` reading) — this journal outlives the analysis window and accumulates history for future per-model calibration.

### Reading the burn speed: `--burn`, `--burn-table` and `--hypothesis`

All three are read-only (they write nothing) and work from the two raw axes (limit history + token axis); `--account KEY` picks another account (default: `api.anthropic.com`).

- `python3 -I ~/.local/share/harness-status-line/statusline-analyze.py --burn` — the full report: the index (1.00 = the average limit burn per unit of cost: U when the daily run accepted it, else weighted $; the first lines say which) by candidate window (the ids of `hypothesis.json`, the control included; the index is against the average, not the control: `--hypothesis` compares with the control), 3-hour UTC block, weekday and day, with a 90 % bootstrap CI over days; then the **candidate windows against the control** (the `--hypothesis` evaluation below: 5h index in the accepted unit, wk alongside, the gate counters), the **unit section** (the fit of U done now: alpha with its CI, the family multipliers and whether they apply, the leave-one-day-out error of U against plain $ and the verdict, `rho`, `k_wk`) and the **effort diagnostic** (5h points per U at high effort over medium-or-lower, with a CI: not part of the unit), and nothing more (the former structured token model is retired: the fit of U replaces it).
- `python3 -I ~/.local/share/harness-status-line/statusline-analyze.py --burn-table` — one boxed summary table: rows = the 2-hour blocks of the machine's LOCAL time (`00-02` … `22-24`, from its current UTC offset; a part of an hour is floored, daylight-saving changes inside the span are not followed) plus an `all` row; columns = the LOCAL weekdays (a late-evening hour that is already tomorrow in UTC counts to the next local day) plus an `all` column. Every cell has two lines: the weekly-limit index, then the 5-hour-limit index, each as `1.19 (0.9–1.5)` (index, approximate 90 % range). A limit with fewer than 3 limit points or less than 40 of cost (U or $, the unit of the table) in the group shows just `·` on its line. The cells use U when the daily run accepted it (the title then ends with `; unit U`). The bottom-right cell is the whole span (index `1.00` by construction). The range is `index × (1 ± 1.645/√points)` from the count of limit points only — not a bound either way: a review measured it as conservative within a stretch of data (about 2× the measured per-point noise), but it is blind to day-to-day variation of the token mix; neighbouring cells overlap (they hold only a few points each): read `all` first. It uses no bootstrap and no mode names, only the measured index; pairs and index are the same as in `--burn`. **Width:** one table is 153 columns; when the terminal is narrower (`--width N`, else `$COLUMNS`, else the terminal of stdout, else 120 for a pipe) it is printed as two tables, one under the other: Mon–Thu, then Fri–Sun and `all`, each with its own hour labels. `--width 160` forces one table.
- `python3 -I ~/.local/share/harness-status-line/statusline-analyze.py --hypothesis [--account KEY]` — the time-of-day **hypotheses** (design `docs/analysis-model-a2.md`, Revision R1, slice 5): three registered candidate windows, each against the weekday hours the published schedule calls normal (the control): Mon–Fri 13–19 UTC (published peak), Sat–Sun (published eco), Mon–Fri 00–08 UTC (published eco early). The first line says how many days of 5h and weekly segments there are and the cost unit. Per candidate, on the **5-hour limit**: the index (limit points per unit of cost inside over the control; U when the daily run accepted it, else $) with a 90 % day-block bootstrap CI, two half-span indices, the permutation p, the **weekly index alongside** (shown; it must not contradict the 5h direction, but it is not a gate item), the have/need of every gate item and the verdict `collecting | flat | not_separable | candidate | promoted`. The gate (R1): ≥ 10 days with data in each compared group (≥ 3 weekends for the weekend window), the CI half-width ≤ 0.10 and the CI wholly outside 1 ± 0.15, both halves beyond the band on the same side, and a permutation against the control with p ≤ 0.05 (500 placements; a weekday window: a block of its length moved within each day; the weekend window: the weekend/weekday labels reshuffled among whole days, compared on the hours both groups share, 08–13 and 19–24 UTC); a CI wholly inside 1 ± 0.15 closes the question as `flat`; a CI of the gate's width that still touches a band edge is `not_separable`. A window that passes everything is `promoted` (it then reaches the profile); `candidate` = everything passed but the promotion is held because the weekly CI lies wholly on the other side of 1. The verdict shown is the effective one, with the demotion hysteresis of the daily run applied (a promoted window stays `promoted` through up to 2 failing days in a row, unless its index comes inside 1 ± 0.15); this run's own gate result is shown next to it. The names come only from the measured sign: `eco` if the index < 0.85, `peak` if > 1.15, else none; a published-peak window that measures slow is named `eco` and flagged "contradicts the published label". The profile's `burn_factors` (in `profile.json`) repeats each candidate's verdict, index, CI, measured mode and wk index.
- `hypothesis.json` (per account, `~/.local/state/harness-status-line/<account>/`, runtime data, git-ignored) — the same evaluation as JSON `{v: 2, updated, limit: "5h", alongside: "wk", unit, gate, candidates: [...]}`, rewritten atomically by the daily analysis run from the raw axes; the run reads the previous v2 file back only for the hysteresis state (anything else is ignored and overwritten); `--hypothesis` recomputes it on the spot and writes nothing. Its fields: `docs/architecture.md` → "Hypotheses and promotion".

### Dump the raw input (diagnostics, off by default)

Claude Code's documented status line JSON has no per-model limit field, but `/usage` shows separate weekly bars (e.g. "Current week (Fable)"). To see what a session really sends:

1. `touch ~/.local/state/harness-status-line/dump-stdin`
2. work one turn in a session that uses that model;
3. read `~/.local/state/harness-status-line/stdin-<session tag>.json` (the raw JSON of the last refresh of that session; the tag is the first 8 characters of the session id, as in the history column 6; written atomically, mode 600, overwritten on every refresh);
4. `rm ~/.local/state/harness-status-line/dump-stdin`.

The file holds local paths and the session id — **never leave the flag on**, and do not copy the file into the repository. With the flag absent the status line only does one `[ -f ]` test (no extra process). The `stdin-*.json` files are never read by anything of ours; delete them by hand.

### Recording without an open session and the stop on errors

The limit axis is written only from the responses of the open CLI sessions (the status line); work in sessions without a status line (VS Code extension) leaves a gap in it, tokens are still collected from the transcripts. A poll of the account usage endpoint was tried (2026-11-13..14) and **removed on 2026-11-14**: it answered `403 Forbidden {"type":"forbidden","message":"Request not allowed"}` (Cloudflare) every time, a decision of the user. The status line starts `--collect` (the collector: activity of all sessions, `work`, `spd`) itself every ≥5 min while a session is open. **There is no system cron** (a crontab line for `--collect` was tried and removed on 2026-11-27, a decision of the user: it did not work); nothing runs while no CLI session with the status line is open.

**Fallback (not tried yet): a pinging terminal.** If work does not go through a terminal CLI (the VS Code extension, a long stretch with no session) and the limit axis must not have a gap, start one terminal with Claude Code on the **Haiku** model and give it Claude Code's own session cron job (`CronCreate`, recurring, every 10–15 minutes, prompt `ping`). Every reply carries the current limits; the status line of that terminal records them into `history`, so the real work can go on in the extension. Notes: the job is session-only (it vanishes when that Claude Code exits, recurring jobs expire after 30 days), a ping spends a little of the same limit (the cheapest model keeps it small), and it fires only while the session is idle.

- **Stops on crashes.** Three crashes of the collector in a row write `~/.local/state/harness-status-line/collect-stopped.lock` with the reason; the collector does not run, and the status lines do not start it, until you have understood the cause. **Look and resume:** `python3 -I ~/.local/share/harness-status-line/statusline-analyze.py --health` (state and reason); `--resume` (or deleting the stop file) after the cause is fixed.
- **Stale rows in the limit history.** An idle session re-passes the limits of its last response, which can be lower than the last sample (2026-11-26: ~450 alternating rows, a false "manual reset", a wrong calibration). The status line now writes a lower reading only from a response newer than the last sample, and the analyzer reads the history through one loader that flags such rows (a lower reading that returns within 30 min is a *dip*; a drop is a genuine reset only if the series stays low for 30 min and does not come back to the old maximum in one exact step (a stale constant plateau); a drop at the very end of the file is *pending*) and ignores them in pairs, calibration credit and the fits. To move the rows already written aside (nothing is deleted): `python3 -I ~/.local/share/harness-status-line/statusline-analyze.py --quarantine-history [--account KEY] [--dry-run]` — `--dry-run` prints the plan and writes nothing; otherwise it makes `history.bak-<UTC stamp>`, writes the flagged lines verbatim to `history.quarantine-<stamp>`, rewrites `history` without them, and moves the `wkreset` lines no persistent drop explains to `wkreset.quarantine-<stamp>` (with a backup). Run it when no CLI session is working (a line appended in the last instant of the rewrite could be lost).

### How resources are saved

- one `jq` per input, the rest is bash arithmetic (no `cat`/`printf` subprocesses);
- the finished line is cached for 15 s per session (refresh bursts ≈ 1 ms);
- the transcript is read incrementally (offset + accumulated state), not whole;
- the runtime cache lives in **tmpfs** (`/tmp/claude-sl-$UID`, mode 700), durable data in `~/.claude`.

| File | Where | Purpose |
|---|---|---|
| `/tmp/claude-sl-$UID/*` | RAM | caches of the line, transcript, git, mode, coefficient — safe to delete |
| `~/.local/state/harness-status-line/api.anthropic.com/history` | disk | `wk%`/`5h%` reading (+ weekly and 5h reset times) on **every whole-percent change** + a pulse every 30 min; kept forever — the **limit axis**. Written only by CLI status lines (the headers of their own responses), so work in sessions without a status line (VS Code extension) leaves gaps (the usage-endpoint poll was removed 2026-11-14, it got `403`). A `wk%` lower than the last sample of the same week is not written (an idle session keeps passing the limits of its last response); a drop of ≥ 3 points counts as a manual reset only from a response newer than the last sample. Row format: `epoch wk_x100 5h_x100 wk_reset 5h_reset [session_tag]` — the tag (8 chars of the writer's session id, `-` unknown) is the 6th column since 2026-11-27, older rows have 5 |
| `~/.local/state/harness-status-line/{dump-stdin, stdin-<tag>.json}` | disk | opt-in diagnostics: the flag file and the raw status-line input it captures (see "Dump the raw input"); absent by default |
| `~/.local/state/harness-status-line/api.anthropic.com/daily` | disk | 7-day pace, recomputed once a day (UTC) |
| `~/.local/state/harness-status-line/api.anthropic.com/profile[.json]` | disk | line 1 — `updated scale coverage_days`; line 2 — matrix 1 (load by 168 hours of the week, thousandths of a % of the limit); line 3 — mode index `eco norm peak` (×100, `- - -` = none); line 4 — matrix 2 (burn speed by 168 hours, ×100); line 5 — the mode of each of the 168 hours (0 eco / 1 none / 2 peak; read by the status line only when line 6 = `modes`); line 6 — `flat` or `modes` (only for windows the gate promoted; a legacy `fit`/`prelim`/`-` = no mode); line 7 — base of `work`: thousandths of a % per active hour; line 8 — the hour's own burn factor ×100 (0 = none). The scale is % of the weekly limit per U, lines 2 and 7 are in U. Flat = lines 3–6, 8: `- - -`, all 100, all 1, `flat`, all 0 (format: `docs/architecture.md` → "Profile"); `.json` — summary (by model, by window, `unit`, `outside_use`, `burn_factors`) |
| `~/.local/state/harness-status-line/api.anthropic.com/tokens` | disk | the **token axis**: raw tokens per 5 min, model, reasoning effort and speed as **JSONL**, one JSON object per line, readable by hand (`t`/`ts` bucket start as epoch / UTC, `model`, `effort`, `speed`, `msgs`, `input`, `output`, `cache_read`, `cache_write_5m`, `cache_write_1h`, `thinking`; `thinking` is part of `output`), no prices; kept forever. Old files are **rotated, not deleted**: when the format changes the original is renamed to `tokens.<epoch>` (the legacy whitespace format is still read and converted losslessly). Imported machines: `tokens@<host>`. Join with the history by epoch |
| `~/.local/state/harness-status-line/imports/<host>/` | disk | **other machines** under the same account: copies of their `~/.claude/projects`, made by `~/.local/share/harness-status-line/hsl-import.sh <user@address | ssh alias>` (rsync of `*.jsonl` over ssh, the dir name = the parameter: `user@address` → `user_address`, an alias as is; then reruns the analyzer), read-only; their use counts as mine. Use not imported is detected as **outside use** (5h step far above the median 5h%-per-U of local use) and kept out of calibration and the hypothesis pairs — see `outside_use` in the profile JSON. Use you know about (a server of yours, claude.ai) goes into `known-outside.json` in the account's folder (below) |
| `~/.local/state/harness-status-line/api.anthropic.com/known-outside.json` | disk | **yours to edit, optional**: limit use you know did not come from this machine's transcripts (an own server, claude.ai), as UTC windows with a reason. Those hours are kept out of the fit of U, the scale, the outside-use median and the hypothesis pairs, and listed in `profile.json` → `outside_use.known_windows`. The analyzer only reads it. Format and the first entry: `docs/architecture.md` → "Known outside use" |
| `~/.local/state/harness-status-line/api.anthropic.com/analyze-state.json` | disk | incremental analysis state |
| `~/.local/state/harness-status-line/api.anthropic.com/measures.jsonl` | disk | daily journal: tokens and cost by model |

Analyzer assumptions (in `profile.json`): prices come from the Anthropic table, but cache-write prices (1.25× / 2× of input) and Haiku 5.5 cache-read (0.1×) are **assumptions**; only the ratios matter, the absolute scale is calibrated against the real `wk%`, and the unit U corrects the cache-read weight and a family's multiplier where the 5h limit shows the table is off (Fable has no row in the table: its base is the Sonnet 5 row, its multiplier carries the difference). Transcripts see only this machine while the limit covers the whole account, so the estimate is more accurate the more work is done here.

## Other harnesses

Connections **without limits** (Qwen Code, mcode, pay-per-token, Claude via API key) have no burn group: `work×` (your token pace vs usual), then the speed group `🐌`/`▸`/`🐇` + `spd×` (how fast the models answer now vs their own median, all harnesses on that endpoint; `~` — expected from the matrix) + time to the next load mode + tokens/s [session], and today's usage `day Σ3.2M` / `day $1.23`. Activity for `work` comes from the logs of **all** sessions, including the VS Code extension where there is no status line. Details — [docs/connections.md](docs/connections.md).

- **Qwen Code** — `ui.statusLine` (type `command`) and its own `statusline-command.sh`, adapted to the fields Qwen passes on stdin; 5 s execution limit, 2 lines. `1.5× 🐌.9× – [115] · day Σ528K · Σ 900K→12K · main`.
- **Codex** — built-in status line: `[tui] status_line = [...]` (item identifiers) and `status_line_use_colors`. The `~/.codex` and `~/.codex-personal` profiles are extracted separately; for profiles without these keys `extract` creates nothing. The list is Codex's own choice, made in its `/statusline` picker and pulled back here by `extract` (never hand-written): model · project · context left · 5 h limit · weekly limit · window size — with the key unset Codex shows model · dir · thread name. The measured items are drawn from what the server sends with `token_count` (`model_context_window`, `rate_limits.primary` 300 min / `.secondary` 10080 min), so in a fresh session they stay empty until the first reply. Built-in items cannot show burn, modes or cache — that would need Codex's script provider (`status_line_provider`, since 0.174), not done.
- **mcode (MiniMax Code)** — `tui.statusLine` is a list of built-in items (setting it replaces the defaults, so the fragment lists them + `custom-command`); `tui.customStatusLine` runs `~/.minimax/statusline-command.sh` (no shell: `bash -c '…"$HOME"…'`). mcode passes no tokens on stdin, so the segment is built from the shared collector: `1.5× 🐌.9× · day Σ528K`. Format checked against the mcode 0.7.6 bundle.
