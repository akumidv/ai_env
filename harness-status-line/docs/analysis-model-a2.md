# Analysis model A2 — flat burn, per-model scales, modes by measurement only

**Status: accepted (2026-11-27)** by the owner with the recommended variant of every decision below (1a, 2a, 3, 4, 5, 6, 7, 8).
**Revision R1 accepted (2026-11-27)** after an independent review: see "Revision R1" at the end; where they differ, R1 wins.
The numbers and the state shape are the accepted draft; slices 1, 2 and 3 are built (see "Implementation slices") and slices 4 (unit U),
5 (hypotheses on 5h, promotion) and 6 (docs and cleanup, with three owner decisions of 2026-11-27: the profile renormalisation, the
hysteresis on demotion and the weekend null) of R1 (see "Slices under R1"). Line numbers are from the working tree of
2026-11-27 and shift: re-check before coding. Figures marked *ad hoc* come from read-only scripts over 18 days and are for the owner
to verify. What stays open: the compat shape (decision 7, on the owner's go) and the items listed under slice 6.

## Decided

1. A flat burn rate plus per-model scales.
2. A time-of-day mode (eco / peak) is a **hypothesis** with a stated minimum evidence, never an assumption.
3. Mode names come from measurement only: eco = measurably slow burn, peak = measurably fast burn. The published schedule
   (peak weekdays 13–19 UTC, eco weekends and weekdays before 08 UTC) is only a candidate window to test, never a name. Hours
   without enough data are *unknown*, not "normal". Without a measured mode the status line shows no mode icon and no fallback.

## Consumers of the mode / burn / hourly state

| Consumer | Now | Under A2 | Compatibility |
|---|---|---|---|
| Profile L1–L2 (`updated scale coverage_days`; load per hour) | cost weighted by the hour factor | cost weighted by model scale only (flat: weight 1) | format kept, values shift once |
| L3 `eco normal peak` ×100 or `-` | hour-fit factors | `eco_idx - peak_idx`, `- - -` when nothing is promoted | the old script uses L3 only as a fallback |
| L4 burn-speed matrix (168 values ×100) | hour factors | all 100 (flat); inside a promoted window that mode's index ×100 | readers default to 100 |
| L5 modes (168 digits 0/1/2) | data-derived, neutral 1 where no data | 0/2 only inside promoted windows, everything else 1 | old script needs 168 digits, else it falls back to the published constants |
| L6 `fit`/`prelim`/`-` | provenance | `flat` or `modes`; the new script reads L5 only when L6 = `modes` | a legacy value means "no mode" |
| L7 base of `work` | per active hour | same format, from model-scaled cost | safe |
| L8 hour factor ×100, 0 = no data | per-hour ridge factor | 0 everywhere except the promoted index in promoted windows | an old script shows a dim dot until redeployed: harmless |
| `profile.json` | `burn_factors`, `cost_usd_*_by_mode` | add `model_scales`; `*_by_mode` → `*_by_window` keyed by candidate id; slim `burn_factors` | readers: `docs/analyses/*.py`, `hsl-import.sh` (unaffected) |
| `measures.jsonl` | per-day cost per model + last wk | unchanged (price-table base cost) | none |
| Status line icon / tone / `burn×`, mode cache | from L5 or the published schedule | icon only for a promoted mode; no `burn`/`next` otherwise; cache renamed `mode2` | an old cache is stale for ≤ 1 h |
| Herdr summary ids `burn`, `next`, tones `mode-*` | `burn` shows `◆`/`·` even without a profile | absent when no mode (the contract already allows it) | keep `TONE_KEY` for one release |
| `--burn` | reads L5 into the mode map | mode group replaced by the candidate windows | read-only |
| Forecast and pace (`calc_rel`, `calc_bo`) | load × speed × pace | no code change (speed = 100) | safe |
| qwen / mcode / `hsl-lib.sh` | speed load modes from `<host>/conn` | unaffected | none |
| Tests | `tests/analyze_mode_factors_test.py`; `tests/statusline_herdr_test.py` (`burn`/`next` with no profile) | rewrite | |

## Proposed state shape

- **Profile stays 8 lines**, `-` = unknown, no new lines. Flat means: L3 `- - -`, L4 all 100, L5 168 × `1`, L6 `flat`, L8 168 zeros.
- **Status line** with no promoted mode shows no `burn` and no `next`; `work`, `spd`, `5h`, `wk` and the forecast are unchanged. On
  promotion, inside the promoted window: `❄`/`🔥`, then `burn×` (the measured index), then the time to the next change.
- **`hypothesis.json`** (per account, written daily and atomically, git-ignored): `{v, updated, gate:{constants}, limit:"wk",
  candidates:[…]}`. A candidate: `id`, `registered`, `window` (days + UTC hours), `control`, `expect` (fast|slow), `inside`/`outside`
  (`usd, points, days, weekends`), `index` (value, 90 % CI, day-block bootstrap), `halves` (two indices), `perm` (p, n),
  `five_h` (replication + `agrees`), `counters` (have/need per gate item), `verdict`
  (`collecting|flat|not_separable|candidate|promoted`) and `mode` (`eco` if the index < 0.85, `peak` if > 1.15, else null; the name
  comes only from the measured sign, a published "peak" window that measures slow is named eco and flagged `contradicts_label`).
  Labels are fixed in advance; changing a window creates a new id and restarts its counters. Seed candidates: published peak
  (Mon–Fri 13–19 UTC), published eco weekend, published eco early (Mon–Fri 00–08 UTC), each against the weekday published-normal
  hours as control.
- **Per-model scales:** the price table stays the base; a ridge-shrunk multiplier per family fitted on weekly points per day
  (prior sd 0.5). Applied only if the family has ≥ $300 and ≥ 7 days with ≥ $5, the jackknife 90 % half-width ≤ 0.5, and
  leave-one-day-out beats one scale by > 5 %; otherwise exactly 1. *Ad hoc:* Opus 0.90 ± 0.10, Sonnet 1.27 ± 0.23, Haiku 0.98 (0.6 % of
  cost, unidentifiable, stays 1). Stored in `profile.json → model_scales`. Needs per-model cost per slot, so `buckets` are built from
  the token axis (`st['frozen']` lost the model).

## Decisions (accepted 2026-11-27, recommended variants)

1. **Compatibility shape:** accepted (a): keep 8 lines, signal with L6 and neutral L5/L8 (recommended) or (b) a new `profile.v2` file.
2. **Gate numbers:** (a) ≥ 3 weekends, ≥ 400 points and $4000 in each compared group, 90 % CI outside 1 ± 0.15, stable across halves,
   day-block permutation pass with ≥ 500 placements (recommended, with a terminal verdict `flat` so the question can close);
   (b) floors $2000 / 200 points; (c) CI only. *Ad hoc ETA:* the control group reaches the floors around late January 2027, eco around
   early February; the third weekend is possible from about 6 December. Revisit the floors on 31 December.
3. **5h limit:** wk only for decisions and scales; 5h as a replication check that must agree in direction (5h and wk indices differ
   and 5h resolves ≈ $2 per % against ≈ $11, so pooling lets 5h dominate; today they are pooled in `build_pairs`).
4. **Per-model scales:** shrunk fit with the gate (recommended) or all 1 until a family clears it.
5. **Herdr tones:** keep `mode-eco|normal|peak` in `TONE_KEY` for one release; the producer stops emitting normal.
6. **Between promoted windows:** nothing, or only `next` (recommended: `next` only when a mode is promoted).
7. **Migration window:** one release writing the compat shape; drop it when the owner says every machine and profile home is redeployed.
8. **Hourly ridge factors:** drop them from the profile (recommended); keep `derive_hourly` only as an exploratory function.

## Implementation slices (each shippable with tests)

1. **Observe only** (no semantic change): a shared row builder extracted from `burn_data`, hypothesis evaluation, `hypothesis.json`,
   the `--burn` mode group replaced by the candidates. New `tests/analyze_hypothesis_test.py`.
   **Built (2026-11-27):** `burn_pairs(mode_at)` split out of `burn_data` (same pairs, `--burn` golden byte-identical), `hypothesis_state` / `hypothesis_write` / `--hypothesis` with the seed candidates and the gate of decision 2a, `hypothesis.json` written by the daily run, `tests/analyze_hypothesis_test.py`. **Not done:** the `--burn` mode group is NOT replaced (it is in the golden file, so replacing it changes `--burn` output: owner's call); nothing is ever `promoted`; the weekend permutation reports "not evaluated". Choices of the draft that the owner has not seen are listed below.
2. **Status line tolerance and no-mode display:** read L6, drop the `PEAK_*` constants and the schedule fallback, `mode2` cache, omit
   `burn`/`next` without a mode; tests rewritten. Safe before slice 3.
   **Built (2026-11-27):** `claude/statusline-command.sh` reads L6 (`modes` = read L5 and L8; `flat`, a legacy value or no profile = no mode), the mode of the hour is eco/peak for digit 0/2 and none for 1 or an invalid L5; no icon, `burn` or `next` without a mode (so also no `burn`/`next` Herdr summary ids and no dim-dot "no data" state); `PEAK_*` and the schedule fallback removed; cache `mode2` (the old `mode` is never read); `next` = the time to the next change of the mode, dim tone when it ends into hours with none; the `~` preliminary mark is gone; `tests/statusline_herdr_test.py` rewritten (+11 cases). **Not done:** the `TONE_KEY` entries stay in Herdr (one release, decision 5; the producer never emits `mode-normal`); no Herdr file was touched (its docs `central-window.md` still list `mode-normal` and the old example); `qwen`/`mcode`/`hsl-lib.sh` have no such logic and are unchanged; the analyzer still writes the old shape (`fit`/`prelim` in L6), so until slices 3-5 the status line shows no mode at all. Choices of the build: `burn×` stays "L8 of the hour, else L3 of the mode" (an L8 of 0 inside a promoted slot falls back to L3); `next` with the mode ending into digit-1 hours is shown with the `dim` tone.
3. **Profile semantics** (changes data semantics): remove `derive_hourly` and the `schedule3` grid from the profile path, write the flat shape,
   rename `*_by_mode`, stop `burn_data` reading L5.
   **Built (2026-11-27):** the daily run writes the flat profile (`profile_text`: L3 `- - -`, L4 168 × `100`, L5 168 × `1`, L6 `flat`, L8 168 × `0`; `modes` is never written, there is no code path for it before slice 5); the scale, L2 and L7 count every hour's cost at weight 1 (the scale keeps its week-to-date estimator, R1 replaces it in slice 4); `analyze_factors`, the `flat`/`schedule3` grid selection, `mode_of`/`MODEMAP`/`mode_factors_of` and the published-schedule constants are removed; `derive_hourly` (with `build_pairs`, `fit_grid`) is kept as an exploratory function off the profile path, without the global mode map, because `docs/analyses/hour-lambda.py` still calls it (decision 8). `burn_pairs()` takes no mode function: the third column of a pair is the registered window of its hour (`hyp_window_of`: the seed candidates, then the control, which together cover the week), so `--burn` and `burn_fit` group by candidate window instead of profile line 5 (`tests/fixtures/burn_report.golden` updated). `profile.json`: `cost_usd_by_window`, `cost_usd_per_hour_by_window`, `output_tokens_per_hour_by_window` and per model `cost_usd_by_window`, keyed by the window ids including the control `wkday-normal`; `burn_factors` = `{shape, promoted: [], candidates: {id: {verdict, index, ci, mode}}, detail: "hypothesis.json"}`; written with `atomic_write` (also the profile). Tests: `tests/analyze_profile_test.py` (replaces `analyze_mode_factors_test.py`), the window column in `burn_table_test.py`, the window cover in `analyze_hypothesis_test.py`, the analyzer's own flat profile in `statusline_herdr_test.py`. **Not done:** the frozen `docs/analyses/burn-split.py` calls the removed `mode_of` and fails against an analyzer deployed from now on (left alone: frozen); `hour-lambda.py` and `schedule-tz.py` still run.
4. **Per-model scales** (changes cost basis, scale, L2, L7). Replaced by R1 slice 4 (unit U), built: see "Slices under R1".
5. **Promotion** (modes appear, L3/L4/L5/L8 non-flat). Replaced by R1 slice 5, built: see "Slices under R1".
6. **Docs and cleanup** (`requirements.md`, `architecture.md`, `measurements.md`, `roadmap.md`, `docs/analyses/README.md`), then the compat shape goes on the owner's go.

Choices made in slice 1 that the doc did not fix (owner to confirm): the index is the window's limit points per $ over the control's (not over the average of all rows); the weekend count applies only to a window that holds weekend days (need 0 for a weekday window); "stable across halves" = both half indices beyond 1 +/- 0.15 on the side of the whole index; the permutation passes at two-sided p <= 0.05; the weekday permutation null = on every day of the window a block of the same length is placed at a random start hour (circular within the day, independent per day), 500 placements, the statistic is the block's index against all other hours of those days; `collecting` is kept while an unmet test could still be met, `not_separable` only when enough data leaves the CI straddling a band edge; `mode` is reported from the measured sign even while collecting (it is a measurement, not a promotion); `contradicts_label` is symmetric (a published eco window that measures fast is flagged too).

Open risks: ~~`profile.json` is not written atomically~~ (fixed in slice 3: `atomic_write`); ~~the day-block null for the weekend window needs an
owner-approved definition~~ (accepted 2026-11-27: whole-day relabelling, built in R1 slice 6); outside use is flagged by 5h steps, so the wk fit inherits its errors, and so do the hypothesis pairs (`burn_pairs` skips the flagged hours, nothing more). `hypothesis.json` is written with `atomic_write`, whose temp file is `<path>.<pid>`; a crash between the two calls could leave that file behind, harmless.

## Revision R1 — token unit, 5h as primary, multi-week scale

**Status: accepted (2026-11-27)** by the owner with the recommended variant (a) of all eight decisions below; the strict 5h
pairing of the bug fix (a 5h step needs both 5h resets known and equal, so the 5h data of 2026-11-09..11 is not used) stands.
The owner asked for the revision after an independent review of the
model (the review found that the limit behaves as a weighted token count and that most of the apparent time-of-day effect came
from the $ unit). Replaces in A2: decision 3 (5h), "Per-model scales", gate 2a, and the scope of slices 4–5. Decisions 1 (flat),
2 (modes are hypotheses), the naming rule and 5–8 stand. Figures marked *ad hoc* come from read-only scripts over 18 days
(2026-11-09..27) and are for the owner to verify. The owner's own proposals that shaped it: fit the cache-read vs new-token
weight as a constant refit every run (→ alpha), a per-model coefficient against Sonnet (→ m_f), effort as a coefficient (→ tested,
kept as a diagnostic).

### Unit U
Per message: `U = m_f * (alpha * p_read*read + p_in*input + p_w5*write_5m + p_w1*write_1h + p_out*output)`, where p = the
price-table USD per token (the ratios between models and between the non-read types come from the table), `alpha` = the cache-read
discount shared by all models, `m_f` = the model-family multiplier (Sonnet = 1). Limit points = `k * U`.
*Ad hoc:* alpha 0.07 (5h, CI 0–0.39) / 0.32 (wk, 0.12–0.47); m_fable ≈ 4 (3.2–6.6); Opus 1.0 without alpha, 0.66–0.88 with it.
- **Fit on segments between steps:** a segment runs from one observed step of a limit to a later one in the same window, with
  every sampling gap ≤ 5400 s, no stale row and no reset inside; y = points (exact, no quantisation); x = the token-axis features
  over the segment (5-minute buckets, overlap-weighted). Segments are chained into blocks of ≥ 10 points (5h) / ≥ 5 (wk). Weighted
  non-negative least squares (weight 1/y) with a ridge prior toward alpha = 1 and log m_f = 0 (sd 0.5).
- **Refit every daily run** on the last 42 days; CI = day-block bootstrap (≥ 200 draws).
- **Acceptance test:** U replaces plain $ only while its leave-one-day-out error is ≥ 5 % below that of one scale on $ and the CI
  of alpha lies below 1; otherwise alpha = 1 and m = 1 (plain $). *Ad hoc:* 5h 1.047 → 0.79.
- **Multipliers:** m_f ≠ 1 only if its CI excludes 1 by > 0.10 and the leave-one-day-out error improves ≥ 3 %. *Ad hoc:* Fable
  passes, Opus (borderline, it trades off against alpha) and Haiku (unidentified) stay 1. Per-model alpha is not fitted (not
  identified: Sonnet 0.03 (0–0.40), Opus 0.29 (0–0.54) *ad hoc*).
- **Effort: out of the unit.** Observable (token axis `effort`, transcript `effort`, stdin `.effort.level`), but with tokens
  counted high vs medium = 1.10 (0.96–1.56) *ad hoc*: thinking is already in the output tokens. Reported in `--burn` as a
  diagnostic; revisit if its CI excludes 1.

### 5h is the primary measurement
5h and wk are one meter: 5h/wk per block 6.0 (IQR 5.6–6.2), per family 5.7/5.7/5.9, per week 5.4/6.1/5.9 *ad hoc*. `rho` = 5h
points / wk points over common segments, refit every run. The structure (alpha, m_f) and the hypothesis indices are fitted on 5h
(6× the resolution); the weekly scale `k_wk` is fitted on wk segments with U fixed. A 5h segment never crosses a 5h reset;
segments ending at a cap (100) are dropped. "5h agrees" is no longer a gate item (it is not independent).

### Scale from several weeks
`k_wk` = wk points / U over all wk segments of the last ≥ 14 days (credits and resets do not matter: no segment crosses a drop).
Replaces the week-to-date ratio. With fewer than 50 wk points the previous value is kept.

### Outside use
The 5h excess detector runs in U (so a mispriced model is no longer flagged as outside use, as Fable was on 2026-11-18 09). A
manual list of known windows with a reason; first entry 2026-11-12 04:00–09:00 UTC (the 04–08 UTC excess of the burn table is this
one morning, 5h index 2.64 that day against 0.84–1.03 on others; likely the owner's server, since stopped; without it the block is
≈ 0.93 *ad hoc*).

### Hypothesis gate (replaces 2a)
Index = the window's 5h points per U over the control's. A candidate needs ≥ 10 days with data in each group (≥ 3 weekends for a
weekend window), a 90 % day-block CI with half-width ≤ 0.10 lying entirely outside 1 ± 0.15, both halves on that side, and
permutation p ≤ 0.05 (weekday windows; the permutation compares against the same control as the index). The wk index is shown,
must not contradict, and is not counted as replication. Verdict `flat` when the CI lies inside the band. Counters restart
(`hypothesis.json` v2).

### Slices under R1
3. Flat profile semantics (unchanged from A2) + drop the hourly factors from L4/L8. **Built (2026-11-27)**, see slice 3 of A2 above.
4. **Unit U** (replaces "per-model scales"): buckets with model and type from the token axis, the segment fit, the acceptance
   test, the multi-week scale, the outside-use detector in U and the known-windows list.
   **Built (2026-11-27):** `unit_buckets` (the token axes `tokens` + `tokens@<host>` as 5-min buckets of family × effort ×
   cache-read / other $ at the price table; Fable has no row, so `DEFAULT_PRICE`, the Sonnet 5 row, is its base, as in the
   reviewer's scripts, and `m_fable` carries the difference), `limit_segments` / `feature_chains` / `segment_blocks` (the
   segment rules above; a stale row, a credited reset, a cap, a gap or a known window breaks a chain), `unit_fit` (MAP fit of
   the R1 formula on the 5h blocks of the last 42 days, the gate, the acceptance test, plain $ otherwise), `unit_scale`
   (`k_wk`, `rho`), the outside-use detector in U (`outside_use(..., unit, known)`) and `known-outside.json` (format:
   `architecture.md` → "Known outside use"; nothing is seeded). The daily run writes L1 = `k_wk` (% per U), L2 and L7 in U,
   `profile.json` → `unit` and `outside_use` in U with `known_windows`; `--burn` and `--burn-table` take their cost unit from
   `profile.json` (U when accepted, the titles say which) and `--burn` prints the unit section and the effort diagnostic;
   `burn_fit` is kept (retired in slice 6). Tests: `tests/analyze_unit_test.py`; `tests/fixtures/burn_report.golden` gains the
   unit section and the effort diagnostic (lines added only: the synthetic series is one model, no cache reads, one effort, so
   U is not accepted there). **Live numbers** (a copy of the live state, 2026-11-27 18:00 UTC, before the owner's known
   window is in place): 102 5h blocks over 15 days; U **accepted**; alpha 0.20 (CI 0.00–0.58); multipliers with every family
   free: Fable 3.24 (CI 1.32–4.12, applied: 4.07 in the gated fit), Opus 0.65 (CI 0.60–0.92: misses the gate by 0.02, stays 1),
   Haiku 1.01 (stays 1); LOO 5h U 0.93 vs plain $ 1.12; `rho` 5.97; `k_wk` 0.1333 %/U over 188 wk points (the week-to-date
   scale was 0.0839 %/$); L7 1496 → 1595; the 2026-11-18 09 UTC hour is no longer flagged as outside use (Fable). With the
   2026-11-12 04–09 UTC window added to the copy: LOO U 0.73 vs $ 1.00, alpha 0.21 (0.01–0.62), Fable 3.32 (2.41–4.54, used
   4.24), `k_wk` 0.1319, and the 5h index of `pub-wkday-00-08` 1.24 → 1.07. Effort diagnostic: high over medium-or-lower 1.08
   (CI 0.92–1.42), high = 85 % of U.
   Choices R1 left open (owner to confirm): the R1 formula applies `m_f` to the cache reads too (`m_f × alpha` on reads; the
   reviewer's scripts shared one read weight across families); the noise scale of the prior = the fit's own residual variance
   per weight (a second pass after a start from the plain-$ fit); the windows (42-day fit, 14-day `k_wk`) are anchored at the
   last history row, not the clock, so `--burn` on a fixed history gives fixed numbers; a short tail of a chain joins its last
   block; a multiplier's CI comes from the fit with every family free, and its LOO test compares the passing set with and
   without it; no fit under 20 blocks or 5 days; fewer than 50 wk points keep the previous scale only if it is of the same unit
   (`analyze-state.json` → `cal.unit`), else the week-to-date ratio in U bootstraps it (also the `--wk-x100` test override);
   the fit skips the known windows but not the detector's flagged hours (a flag in $ may be a mispriced family, which the fit
   must see), while `k_wk` skips both; the hypotheses stay on wk and on plain $ until slice 5 (their gate floors are in $);
   `rho` is reported, not used; `measures.jsonl` is unchanged (no `u` per day).
5. Hypotheses on 5h in U with the gate above; promotion.
   **Built (2026-11-27):** the hypotheses no longer use the `--burn` pairs: `hyp_segment_cells` / `hyp_data` reuse the slice-4
   step-to-step segments (`limit_segments`: same window, gap ≤ 5400 s, no stale row, not ending at the cap, not past the token
   axis) of the 5h and of the wk limit, the known windows and the detector's flagged hours excluded, over all history; a
   segment's exact points are spread over its hours by the cost of its 5-min buckets in the accepted unit (`fit.unit` in the
   daily run, `unit_from_profile` in the reports: U when accepted, else plain $; recorded in `hypothesis.json` → `unit`). The
   index is the window's 5h points per unit over the control's (`wkday-normal`), CI = day-block bootstrap (1000 draws);
   the wk index is computed alongside with its own CI. Gate items (`counters`, each `{have, need | max, ok}`): `days_inside`,
   `days_control` ≥ 10, `weekends` ≥ 3 (weekend window only), `ci_half_width` ≤ 0.10, `ci_outside_band`, `halves_stable`,
   `perm_pass` (p ≤ 0.05). The permutation now compares with the control (the slice-1 statistic compared with all other hours
   of the day): on each weekday of the window a block of the window's length is placed at random within that day's window +
   control hours (circular, in hour order), the statistic is the block against the rest of those hours, so the observed value
   is the index itself; the weekend window stays "not evaluated". Verdicts: `collecting` (a floor or a test unmet), `flat` (CI
   inside 1 ± 0.15), `not_separable` (a CI no wider than the gate straddles a band edge; a wider one stays `collecting`),
   `candidate` (every evaluable item passes but the promotion is held), `promoted` (every item passes and wk does not
   contradict). `hypothesis.json` v2 (`limit: "5h"`, `alongside: "wk"`, `unit`, the R1 gate constants; the $ / points floors
   and `five_h` are gone); it is never read back, so a v1 file is simply overwritten. **Promotion:** `hyp_promotions` (verdict
   `promoted` with a measured mode) is the only input of `profile_modes`: inside a promoted window L4 = L8 = the 5h index ×100
   and L5 = 0 (eco) / 2 (peak), elsewhere 100 / 0 / 1; L3 = `eco - peak` ×100 with `-` for a mode not promoted; L6 `modes`
   (`flat` with no promotion). `profile.json` → `burn_factors` = `{shape, promoted, limit, unit, candidates: {verdict, index,
   ci, mode, wk_index}, detail}`, written once per run (the hypotheses are evaluated before the profile, with the outside-use
   spans passed in, so they no longer read `profile.json` back). `--hypothesis` and a new section of `--burn` (after the
   groups) print the 5h index in the unit, wk alongside and the have/need. The status line is unchanged: it reads L3/L4/L5/L6/L8
   as slice 2 built it (`calc_rel` / `calc_bo` take L4 as the speed). `burn_pairs` (still the `--burn` / `--burn-table` pairs)
   now reads the same token axes as the unit fit (`tokens` + `tokens@<host>`); it already skipped the known windows. Tests:
   `tests/analyze_hypothesis_test.py` rewritten (segment cells, every gate item, the permutation against the control, the
   held candidate, promotion of an eco and a peak window into L3-L8, demotion, the unit, v1 overwritten),
   `tests/statusline_herdr_test.py` (+3: the analyzer's promoted eco / peak profile shows icon, `burn×`, `next`; no
   promotion = no mode), `tests/analyze_profile_test.py` (the new `burn_factors` keys, one `profile.json` write),
   `tests/fixtures/burn_report.golden` (the candidate section added, nothing else changed).
   **Live verdicts** (a copy of the live state with `known-outside.json`, 2026-11-27 ≈ 21:00 local; U accepted, alpha 0.21,
   Fable 4.24; 15 days of 5h segments from 2026-11-12, 18 of wk): `pub-wkday-13-19` 5h 1.04 (CI 0.96–1.16, half-width
   0.099), wk 0.98 (0.93–1.04), halves 0.94 / 1.16, perm p 0.59, days 12 / 12 → `not_separable`; `pub-weekend` 0.97
   (0.93–1.13), wk 0.99, 3 weekend days in 2 weekends → `collecting`; `pub-wkday-00-08` 1.05 (0.94–1.23), wk 0.96, 7 days →
   `collecting`. Nothing promoted: the profile written is flat (L3 `- - -`, L4 all 100, L5 all 1, L6 `flat`, L8 all 0; L1
   scale 0.1317 %/U, L7 1591).
   Choices R1 left open (owner to confirm): (1) "must not contradict" = the wk 90 % CI lies wholly on the other side of 1
   than the 5h index (a wk point estimate alone is within its noise); a contradiction holds the window at `candidate`. (2) The
   weekend window keeps the permutation as a required item, so with its null undefined it can reach `candidate`, never
   `promoted` (R1's "(weekday windows)" could also be read as "no permutation item for the weekend window"). (3) No
   hysteresis: every run recomputes; a window on the edge (e.g. p near 0.05) can flip daily. (4) The data span is all
   history, not a window anchored at the registration date or the last 42 days. (5) `not_separable` needs the half-width
   floor too (a wide straddling CI is still `collecting`). (6) L3 with two promoted windows of one mode takes the index
   nearest 1; overlapping promoted windows: the first seed wins (the seeds are disjoint). (7) **Math, owner to verify:**
   L1/L2/L7 (`k_wk` and the U profile) are averages over all hours, while a promoted index is relative to the control; on a
   promotion the forecast multiplies the two (L2 × L4), so the promoted window's share of use enters twice (e.g. 20 % of U at
   0.8 biases the average scale by ≈ 4 %). Not renormalised here.
   **Owner decisions on these choices (accepted 2026-11-27, the recommended variants; built in slice 6):** (7) renormalise the
   promoted index for the profile; (3) hysteresis on demotion; (2) the weekend window gets a permutation null (whole-day
   relabelling) and can be `promoted`. The others stand as built.
6. Docs and cleanup; retire `burn_fit` (replaced by the segment fit).
   **Built (2026-11-27):**
   - **Profile renormalisation** (decision on choice 7). The status line expects L2[i] × L4[i] / 100 of the weekly limit in hour i
     (`calc_bo`, and `calc_rel` with L7 in place of L2); L1 `k_wk`, L2 and L7 average all hours, while the gate index is relative
     to the control. So `profile_norm` takes m = Σ_i w_i·x_i / Σ_i w_i over the 168 hours of the week, x_i = the gate index of
     the promoted window that holds hour i (1 elsewhere), w_i = the mean U of that hour of the week (L2 up to the scale), and
     `profile_modes` writes L4 = L8 = round(100·x/m) inside a promoted window, L4 = round(100/m) and L8 = 0 elsewhere, L3 = the
     mode's index / m. The load-weighted mean of L4 is then 100, so a week of load gives the flat forecast and only its spread
     over the hours changes (a window at 0.8 with 20 % of the load: m = 0.96, L4 83 inside and 104 elsewhere; without this the
     week's forecast was 4 % low). Since `burn×` reads L8, it now shows index / m. `hypothesis.json` keeps the gate index
     (relative to the control) and the verdicts, and adds per candidate `profile_index` (index / m, promoted windows only) and
     a top-level `profile_norm` {`mean_index`, `basis`}. The mode name still comes from the gate index. Without a promotion
     or without load m = 1 (the flat shape is unchanged).
   - **Hysteresis on demotion** (decision on choice 3). `hyp_hysteresis(state, hypothesis_read())` steps every candidate once per
     daily run. Promotion needs the full gate (this run's verdict `promoted`). A promoted window is demoted at once when its
     gate index is inside 1 ± 0.15 or unknown, or when the gate fails on `HYP_DEMOTE_AFTER` = 3 daily runs in a row. A passing
     run resets the count. An index that crossed to the other mode is promoted afresh under it when it passes, else demoted.
     The state is kept in `hypothesis.json`, which the daily run now reads back (v2 only; an unreadable file or another version
     = nothing promoted). Per candidate: `verdict` = the effective verdict, `gate_verdict` = this run's, and `hysteresis` =
     {`promoted_since`, `mode`, `fail_streak`, `day`, `before`, `change`}. The read-only `--hypothesis` / `--burn` apply the
     step in memory and never write.
   - **Weekend null** (decision on choice 2). `hyp_perm` dispatches: `hyp_perm_block` (unchanged) for a window on the
     control's days, `hyp_perm_days` for a window with other days. It relabels whole days: the window labels go to a random
     set of the days in the data, as many as the real weekend days, 500 seeded placements, two-sided p ≤ 0.05. The statistic
     (window days' points per U over the control days') is taken for both groups on the hours the window and the control
     share. For `pub-weekend` (00–24) against `wkday-normal` (08–13, 19–24 UTC) those are 08–13 and 19–24 UTC. The reason:
     on its other hours a weekday holds the other candidate windows (00–08, 13–19), so with all hours a relabelled day would
     carry its hour mix into the other group, and the null would test the mix of hours rather than the day label. The test
     statistic is therefore the weekend index on these hours (`perm.observed`), not the gate index over all weekend hours.
     The weekend window can now be `promoted`.
   - **Cleanup.** `burn_fit` (the `--burn` part 2) and its `corr_text` helper are removed; `--burn` = groups, candidates, unit
     section, effort diagnostic. `derive_hourly` / `build_pairs` / `fit_grid` stay (decision 8): no non-frozen code calls
     them, only the frozen `docs/analyses/hour-lambda.py` and `schedule-tz.py` and their own tests. The `--burn` label column
     is as wide as the longest window id (15). The `--burn-table` range wording is no longer "a lower bound": it is
     conservative within a stretch (≈ 2× the measured per-point noise) but blind to day-to-day mix variation. The docs were
     synced: `requirements.md`, `architecture.md`, `measurements.md`, `roadmap.md`, `connections.md`, `README.md`,
     `AGENTS.md`, `docs/analyses/README.md` (broken scripts: `burn-split.py`, `ctx-vs-burn.py`, also `burn-by-hour.py` and
     `speed-vs-burn.py`; `schedule-tz.py` has the 5h rollover bug), and Herdr's `central-window.md`. The compat shape is kept
     (decision 7).
   - **Tests.** `tests/analyze_hypothesis_test.py` +16: weekend null (promoted / flat / shared hours only / size kept / needs
     both kinds of day), hysteresis (promotion, 1–2 failing runs keep it and the 3rd demotes, inside the band at once, a
     passing run resets, same-day re-run, mode crossing, unreadable file, inputs unchanged), renormalisation (0.8 at 20 % of
     the load keeps the forecast within 0.5 %, the `profile_index`, the identity), and reports that never advance the
     hysteresis while two daily runs give the same state. `tests/analyze_profile_test.py`: the new `burn_factors` keys.
     `tests/burn_table_test.py`: `BurnFitTest` removed, the legend wording.
   - **Golden** (`tests/fixtures/burn_report.golden`). The label column is +1; the gate text names both nulls and the
     demotion rule (one line added); `pub-weekend` now shows `(p 0.0838, n 500)` and a relabelling line instead of "not
     evaluated"; the 128 lines of `burn_fit` are gone; no number of the groups changed.
   - **Live** (a copy of the live state with `known-outside.json`, 2026-11-27 ≈ 22:00 UTC; U accepted, alpha 0.21; two daily
     runs, equal apart from `updated`). `pub-wkday-13-19` 1.04 (CI 0.96–1.15), perm p 0.60 → `not_separable`. `pub-weekend`
     0.97 (0.93–1.13); the whole-day null is evaluated: p 0.73, index on the shared hours 0.98; 3 days in 2 weekends →
     `collecting`. `pub-wkday-00-08` 1.06 (0.94–1.23), p 0.43, 7 days → `collecting`. Nothing promoted: m = 1, the profile
     is flat (L1 0.1312 %/U, L7 1589).
   - **Open:**
     - The compat shape (decision 7, the owner's go).
     - The frozen scripts listed above stay broken.
     - The `burn-table` skill in `~/.claude/skills/burn-table/SKILL.md` (outside the repo) may still say "lower bound".
     - Choices made here (owner to confirm):
       - The hysteresis counts once per UTC day of the daily run. A second run on the same day starts again from that day's
         `before`, so the last run of the day decides that day's count.
       - A failing run = this run's verdict is not `promoted`, including a contradicting wk.
       - An index crossing to the other mode demotes the window, or re-promotes it under the other mode when it passes.
       - Hours outside the promoted windows get L4 = 100/m: they are at the control's speed, which is above the all-hours
         average when an eco window is promoted.
       - The weight of m is the U load per hour of the week (L2). The pace of `calc_rel` uses L7 (active hours), whose hour
         mix can differ slightly.
       - The weekend permutation tests the index on the shared hours, which can differ from the gate index over all weekend
         hours: a weekend that is slow only at 00–08 has a gate index below 0.85 but fails the permutation.
       - `hypothesis.json` stays v2 with additive fields: the slice-5 files carry no hysteresis state, so nothing restarts.

### Decisions for the owner
1. Unit: (a) U with a shared alpha and gated multipliers (**recommended**); (b) $ + gated multipliers only; (c) plain $.
2. 5h role: (a) primary for structure and indices, wk for the scale (**recommended**); (b) as A2 (replication only).
3. Multiplier gate: (a) CI excludes 1 by > 0.10 and LOO ≥ 3 % (**recommended**); (b) CI excludes 1; (c) none (all 1).
4. Effort: (a) diagnostic only (**recommended**); (b) a gated multiplier like the models.
5. Hypothesis gate: (a) as above (**recommended**); (b) A2 2a unchanged.
6. 2026-11-12 04–09 UTC: (a) known outside use, excluded (**recommended**); (b) kept.
7. Fit window: (a) the last 42 days (**recommended**); (b) all history.
8. Fallback when the acceptance test fails: (a) plain $ (**recommended**); (b) the last accepted U.

### Consumers
| Consumer | Change |
|---|---|
| L1 scale | % of wk per U (was per $); values shift once |
| L2 load, L7 work base | in U |
| L3/L4/L5/L6/L8 | as A2 (flat until a promotion) |
| `profile.json` | new `unit` {alpha, multipliers with CI, rho, LOO vs $, accepted, fit days}; `outside_use` in U + known windows |
| `measures.jsonl` | unchanged ($); optional `u` per day |
| status line | no code change (reads the numbers); forecast and work in U |
| `--burn` | groups in U on 5h (wk alongside); the unit-fit section and the effort diagnostic replace the `burn_fit` part |
| `--burn-table` | cells in U; the range from the measured per-point noise, labelled approximate |
| `hypothesis.json` | v2: `limit:"5h"`, `unit`, new gate constants, counters restarted |
| tests | segment builder, the fit on synthetic data with a known alpha/m, the acceptance fallback, the gate |

Open point of R1: alpha measured on 5h (0.07) and on wk (0.32) differs; the CIs overlap (0.12–0.39), the fit on 5h decides and
the wk value is reported next to it; a lasting gap would mean the two limits weight cache reads differently.
