# Requirements, terminology and decisions (Claude Code status line)

Connections without limits (Qwen, mcode, OpenCode, pi, Claude via API key), the `spd` speed and the activity of all sessions (VS Code extension) — `connections.md`.

This document gathers everything agreed with the user, so work can continue in a new session from the documentation, `AGENTS.md` and the code alone. If the code diverges from this file, work out which is stale and fix it.

## 1. Goal
Show **approximately** when limits burn fast or slowly, so that **heavy work is not planned for the peak**, and forecast whether the weekly limit lasts until the reset. Accuracy is nominal ("without fanaticism"); do not complicate things for it. The status line must be fast (bash + one `jq`, cache in tmpfs); anything heavy only in the background analyzer once a day.

## 2. Terminology (do not mix up)
| Term | What it is | Source |
|---|---|---|
| **mode** | `peak 🔥` / `eco ❄` **from measurement only** (A2, accepted 2026-11-27, `analysis-model-a2.md`; supersedes the data-derived hour map of 2026-11-17): eco = measurably slow burn, peak = measurably fast. Shown only when the profile promotes it (line 6 = `modes`, line 5 digit 0/2 for the hour); otherwise **no mode** (unknown, never "normal"; no published-schedule fallback). A window is promoted only by the full R1 gate and demoted at once when its index falls inside 1 ± 0.15, else after 3 failing daily runs in a row (hysteresis, decided 2026-11-27; `architecture.md` → "Hypotheses and promotion"). Line 8 = the hour's own factor ×100, shown as `burn×` | status line |
| **grid** | 1 hour, 168 cells of the week; index `(epoch/3600) % 168` (epoch 0 = Thursday) | both |
| **matrix 1 — load (L)** | your average weekly-limit usage in this hour of the week, thousandths of a % at normal burn speed | analyzer, once a day |
| **matrix 2 — burn speed (S)** | limit burn coefficient in this hour (×100), 100 = normal | analyzer, once a day |
| **`work`** — work pace | your intensity relative to **your own average while working** — per active hour, idle hours excluded (>1 — more active than usual; decided 2026-11-12) | status line, `calc_rel`; base = profile line 7 |
| **outside use** | limit use this machine's (and imported) transcripts do not explain — another computer, claude.ai. An hour is flagged when its 5h step > 2× the median 5h%-per-U × its U + 3 points (after 24 hours of data; in U since R1 slice 4); the owner's known windows (`known-outside.json`, `architecture.md` → "Known outside use") count without the test; both are left out of the calibration and the hypothesis pairs, but stay in `work` and the forecast (decided 2026-11-12) | analyzer `outside_use`, `read_known_outside` |
| **limit axis / token axis** | two separate raw journals, joined by epoch for any analysis: `history` (wk%, 5h% and both resets) and `tokens` (raw tokens per 5 min × model × reasoning effort × speed, no prices); both kept forever | status line / analyzer |
| **`burn`** — burn speed | how many times faster/slower the limit burns in the current mode relative to normal (normal = 1) | profile line 3 |
| **forecast** `[→N%]` / time | what % of the weekly limit will be used by the reset / when it runs out | `calc_bo` |
| "mode price", "combined number" | **cancelled**: there is no combined `work×burn` number, the components are shown separately | — |

Why separately: the user steers their work — more active when burn is slow, calmer when it is fast.

## 3. Calculation model
1. **Two matrices** (L and S) are cached in the profile and recomputed once a day. Expected usage of hour `i`: `L[i] × S[i] / 100`.
2. **Pace `work`** (`calc_rel`, ×100): actual `wk%` usage over the window ÷ what **I usually use per active hour** (profile line 7) × burn speed `S` over the active seconds of the same window.
   - The base (decided 2026-11-12) is the mean over the **active** hours of the last 14 days (an hour is active from its first reply to its end — the same rule as below), not matrix 1: matrix 1 averages the idle weeks of an hour too, so ordinary work read as `work` 2–2.5. Without line 7 the status line falls back to matrix 1. The collector (other connections, frozen Claude limits) uses the same base in its units (`<host>/conn` line 1, field 6).
   - The window is the **current hour and the two previous ones**, nothing older, and **not before the weekly reset**.
   - Only **active hours** count (the hour had an assistant reply; journal `$CACHE_DIR/act` + `/tmp/hsl-$UID/act-api.anthropic.com` from the collector — all sessions, the VS Code extension too; the first reply time in each hour). Empty hours are skipped so they are not averaged with zero: just started — the current hour's pace, second hour began — two hours, and so on.
   - Proportional **by seconds**, not whole hours: an active hour counts from `max(first activity, hour start)` to the end of the hour (the current one — to "now"). Otherwise the first 10 minutes would give activity 6 times smaller than an hour.
   - Actual Δ% = `wk%` now − `wk0` (the last history reading at the window start or earlier, with the same reset, not older than 24 h). Expected is summed over the active seconds **from that reading** to now (the reading can be older than the window when no status line ran, e.g. work only in the extension).
   - The limit arrives in **whole percents** → a short window is noisy. Damping: `rel = ((Δ×10 + K)×100) / (exp + K)`, `K = 1000` (pseudo-observation of 1 % at pace 1). Threshold `got ≥ 120` s, otherwise the week since the reset.
   - `work` does not depend on the mode.
   - **Manual reset of the limits** (decided 2026-11-14). In Claude a manual reset does **not** move the weekly reset time (in Codex it does — that is simply a new weekly window, nothing special; Codex limits are not collected anyway). It may be full or **partial** (e.g. only Fable, which has its **own limit system** in Claude — not collected yet, see roadmap: its limit goes to 0 and its use is taken off the weekly limit, so `wk%` drops by that share, not to 0). Detection: a `wk%` drop ≥ 3 points (`RESET_DROP` = 300 ×100; the history has 1-point backward steps = noise) between consecutive samples **within the same weekly reset time**. The status line accepts such a sample only from a fresh response that is also newer than the last written sample (a smaller drop, or an older / unknown-age response, is a stale replay and is not written; since 2026-11-27), writes the row and notes `weekly_reset_epoch response_epoch wk_x100_after` in `~/.local/state/harness-status-line/api.anthropic.com/wkreset`. From then on: `wstart` = that moment and `wbase` = the `wk%` right after the reset (0 after a full one) — `ew`, the "not before the weekly reset" bound, the baseline `wk0` (samples before the moment are another baseline), the week-to-date expected (actual = `wk% − wbase`), the weekly burn `mw` and the time-to-exhaustion fallback all count from there. A session whose last response is older than the reset is stale (it still carries the old %) and adopts the shared fresh limits. The daily weekly pace (`w_pace`) counts a drop with the same reset time as "nothing used". The analyzer calibrates on `wk% + credit` (`wk_credit_of`: the sum of such drops in this weekly window that are *persistent* — the series stays low for 30 min after them; replay dips and a drop in the last 30 min of the file are not credited — from the history via the one loader `read_history_rows`, see `architecture.md`) over the cost of the whole week, so the scale is unchanged by a reset (since R1 slice 4 this week-to-date ratio only bootstraps the scale: `k_wk` comes from weekly segments, which never cross a drop); fits already skip pairs across a drop (`w2 < w1`). The moment is known only to the first response seen after the reset.
3. **Forecast** (`calc_bo`): the sum over the **remaining hours until the reset** of `L × S × work`. Only the remainder from the current hour is recomputed, not the whole week. **The current mode is not used in the forecast** — each hour has its own speed. The result is compared with the remaining limit in normalized units (remaining % ÷ average speed 1). `work` is clamped to 30–400 % in the calculation.
4. **Flat burn in calibration and forecast** (A2 decisions 1 and 8, built in slice 3 on 2026-11-27; supersedes the hourly factors of 2026-11-17): `scale` = % of the weekly limit per U (R1 slice 4: `k_wk` over the weekly segments of the last 14 days; U = the price-table cost with the fitted cache-read weight and family multipliers, or plain $ while not accepted; `architecture.md` → "Unit U") with every hour at weight 1 (no hour factor), so matrix 1 adds up to the real % of the week; matrix 2 is 1 in every hour until a mode is promoted (then that mode's index inside its window, renormalised so that its load-weighted mean over the week stays 1 and the week's forecast total equals the flat one: decided 2026-11-27, format `architecture.md` → "Profile"); the `wk` forecast walks the remaining hours of `L × S × work` (speed `spd` is deliberately not part of it: no correlation with the burn). Notation: `burn`, `work` and `spd` are all `×` multiples where 1 = usual (the promoted mode's burn / my usual pace per active hour / the model's usual t/s).
4a. *Superseded by A2 (slice 3, 2026-11-27):* the hour-of-day fit (48 bins, ridge 0.3) that gave every hour a factor and a mode from ≥ 8 intervals, with `~` = not validated, and the `schedule3` grid with its `fit`/`prelim` verdict, no longer feed the profile. `derive_hourly` remains as an exploratory function only (`docs/analyses/hour-lambda.py`). Modes come only from a promoted hypothesis (`docs/analysis-model-a2.md`).
5. *Superseded:* the mode-boundary search (±2 h, `SHIFT_MARGIN`) no longer exists; candidate windows are registered in advance and a changed window is a new candidate (`analysis-model-a2.md`).
6. Without a profile (the first day) `work` is the old "uniform" pace, `burn` is not shown.

## 4. Display
```
🔥1.2× 2h45m .8× 🐌.8× 52 [48] · 5h 16%↑ 3h36m · wk 13%↑ 6d12h [→81%]
❄.8× 4h53m 1.2× ▸1.1× 143 [140]          (eco mode promoted, normal answer speed)
1.2× ▸1.1× 143 [140]                     (no mode promoted: no icon, no burn, no time)
```
- Order (decided 2026-11-10): **burn group** = mode icon + `burn` + time to the next change of the mode (the next mode's color, dim) — only while a mode is promoted (decided 2026-11-27: no `burn`, no time otherwise); then **`work`**; then the **speed group** = load icon (`🐌` slower than usual / `▸` normal / `🐇` faster, `api.anthropic.com` over 15 min, all sessions) + `spd×` (orange slower, green faster, `~` from the matrix) + `speed [session]` t/s. Zeros without the integer part (`.8×`). Without limits the burn group is absent and the speed group carries the time to the next load mode. Without any load data the old `⚡speed [session]`.
- Icons (decided 2026-11-10): limit modes `❄` eco / `🔥` peak (the green `◆` normal is no longer shown: no promoted mode = nothing); answer speed `🐇` faster / yellow `▸` normal / `🐌` slower.
- `burn`: green `<0.95`, red `>1.05`, otherwise dim.
- `work`: cyan `<0.75`; orange (warning; red is only for peak `burn` and the forecast) `>1.5` (and while burn is fast, `burn` >1.05, — `>1.25`); otherwise the terminal's normal color (like the limit percents).
- There is **no** coefficient in the `wk` segment: only `[→N%]` (lasts until the reset) or the time to exhaustion (red if before the reset).
- The speed `– [session]` when idle >5 min stays as is (the user's decision).
- Inside Herdr (accepted 2026-11-26): the line keeps only the per-session part (model, agent/worktree, `ctx` + `◷`, `t/s [session]`, git, cwd); burn group, `work`, `spd×`, `5h`, `wk` + forecast go to Herdr's status bar through `summary.json`; `HSL_FULL=1` forces the full line. Format: `architecture.md` → "Herdr summary".

## 5. Implementation (where things are in the code)
| What | Where |
|---|---|
| activity journal `act` | the transcript parsing block in `statusline-command.sh` (epoch of the first reply in the hour; the old "hours" format <10 000 000 is read too) |
| `load_matrix`, `calc_rel`, `calc_bo` | `statusline-command.sh` |
| `burn` cache | line 1 — epoch; line 2 — `bk b_mult rel bo proj pre mfe mfn mfp`; current part (`b_mult rel bo proj`) recomputed on key `r5e:5h%:wk%` change or every 5 min; history part (`pre mfe mfn mfp`) re-read only when the profile is newer; `b_mult` is the obsolete "uniform" pace, only without a profile |
| profile (8 lines) | `statusline-analyze.py` (`profile_text`, flat shape) → `~/.local/state/harness-status-line/api.anthropic.com/profile`; format — `architecture.md` → "Profile"; line 7 = base of `work` (thousandths of % per active hour) |
| outside use, imports | `outside_use` (history rows with the 5h reset × message U by end time; known windows `read_known_outside`); imports: `IMPORTS/<host>/**/*.jsonl` scanned with `scan(..., host)` — records get an 14th field `host`; connection profiles use local messages only |
| raw axes | `append_tokens` (analyzer, daily: completed 5-min buckets after the file's last one, so reruns do not duplicate) → `tokens`; history line written by the status line (`epoch wk_x100 5h_x100 wk_reset 5h_reset [session_tag]`); the one reader `read_history_rows` (analyzer) flags dips / pending drops; `--quarantine-history` moves stale rows aside |
| calibration and matrices | `analyze_account`: the unit (`unit_blocks`, `unit_fit`), the scale `k_wk` (`unit_scale`; else the previous `cal` of the same unit, else the week-to-date ratio in U), then the matrices in U (`message_u`) and `profile_text`; hypotheses `hypothesis_state` (windows `HYP_WINDOWS`, `hyp_window_of`); `STATE_VERSION = 7` (version change = rescan of transcripts, `frozen` and `cal` are kept; 7 added effort, speed, thinking tokens; 6 added cache write 1h; 5 added request start/end per message for speed); `SLOT, SLOTS = 3600, 168`; exploratory only: `derive_hourly` (`PRELIM_PAIRS = 8`, `HOUR_LAMBDA`) |

Speed: ≈13 ms per run with recompute, ≈8 ms on a `burn` cache hit, ≈2 ms on a line cache hit — no Python is needed in the status line.

## 6. Known limitations
- The activity journal sees **only this machine** (all harnesses and the VS Code extension on it, via the collector, up to 5 min late); work from other devices does not enter "active hours", although the limit is shared.
- Whole percents → the first minutes of the window are noisy (damped by `K`).
- While no mode is promoted (not enough evidence yet; also with a profile from an older analyzer, whose line 6 `fit`/`prelim`/`-` counts as no mode) the burn group is simply absent — this is normal, not an error.
- Price assumptions (cache 1.25×/2×, Haiku 5.5 read 0.1×) — to be checked against the table.

## 7. What was decided not to do
- A combined `work×burn` number; a coefficient in the `wk` segment; grids finer than an hour; invented peak coefficients (the clamp `eco ≤ 1 ≤ peak` and the ±2 h boundary search were replaced by the data-derived hour map on 2026-11-17, itself superseded by A2 on 2026-11-27: modes only by promotion, §3.4a).

## 8. Verification and working rules
```bash
bash -n ~/.claude/statusline-command.sh && python3 -I ~/.local/share/harness-status-line/statusline-analyze.py
python3 harness_status_line.py extract && python3 harness_status_line.py status
```
- Edit the live files (`~/.claude/...`), then `extract`; `git init`/commit only at the user's request.
- Tests write to the real tmpfs cache: afterwards delete `burn`, `out-tst`, `mode2` (and an old `mode`), `act` (keep and restore the real `act`). Do not touch transcripts.
- Analyzer `--wk-x100 N --reset EPOCH` is a test override (it writes the profile, then rerun without it).
