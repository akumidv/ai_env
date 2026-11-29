# Data incidents of the limit axis

Records of cases where the raw limit history (`~/.local/state/harness-status-line/<account>/history`) did not describe reality,
what was checked, and what is still open. Raw rows of an incident are kept aside (never deleted) so a later case can be compared.
The runtime files stay on the machine (see the root AGENTS.md); this file holds the findings.

## 2026-11-26 — alternating wk readings (stale replay written as a "manual reset")

**Symptom.** `api.anthropic.com/history` (main account) holds ~450 alternating rows between 2026-11-26 15:24 and 22:23 UTC
(917 rows in the whole 15:00–23:00 window): a live series (wk 4900 → 5100, 5h 1900 → 2500, later a 5h window ending 23:40 UTC)
and a frozen series (wk 4700, 5h 600, 5h window ending 18:00 UTC), one row every ~10 s, all with the weekly reset
`1796007600`. Row 1096 of the file is NUL-padded (a non-atomic write, earlier day). The same pair 5000 → 4700 also flickered once
on 2026-11-18 09:42 (reset `1795402800`).

**Mechanism (verified in the code and the data).** The status line treats a wk drop of at least `RESET_DROP` (300) inside one
weekly window as a manual reset (`claude/statusline-command.sh`, the `hx - seven_x100 >= RESET_DROP` branch). The gap 5000 − 4700 is
exactly 300, so every replay of the stale reading counted as a reset: `hist-last` was lowered, the next live row passed as a
normal rise, and the file flipped. A false line `1796007600 1795731821 4700` was left in `wkreset` (22:23 UTC). In the analyzer
`wk_credit_of` summed every such drop (credit 172400 = 1724 points), `build_pairs` formed a fake +3-point pair on ~$0 for each
flip, the calibration scale became 2.49 %/$ (the analyst's estimate of the normal value is ~0.1), and the data-derived mode map
lost every eco slot (see the analysis model decision below).

**Who wrote the stale rows — not proven.** Checked and ruled out:
- *The personal account (`claude-personal`).* Its own history has the weekly reset `1795712400`, then `1796317200`, and its wk never
  exceeded 36 % before its own reset; the incident rows carry the main account's reset and 46–51 %. The accounts' caches are
  separate (`CACHE_DIR` per account), and a limit is adopted from another session only with the same weekly reset.
- *A Fable session.* No Fable message exists in the incident window (local transcripts: opus 880, sonnet 111, haiku 19 messages),
  and neither series correlates with the model of the nearest response (both only with opus).
- *Responses.* ~90 % of the incident rows have no response of any session within 20 s, so they were written by an idle session that
  re-appends its last `rate_limits`, not by new responses.

Still open: a **second local session of the same account** that stayed idle with a stale reading (the likeliest: the owner says the
accounts often idle) versus an **inconsistent counter on the provider's side** (not excluded; the data cannot tell). The writer tag
(backlog C5) makes the next case decidable: a tag per session on every row, compared with the transcripts. A claude.ai chat or
another device would not write here, but its use burns the same weekly counter (outside use; relevant for the unexplained
03–12 UTC excess found in the burn analysis).

**Reference events of the same axis** (genuine, kept in `history`): 2026-11-13 small drops 8200 → 8100; 2026-11-14 full manual
reset 9200 → 0 (reset time unchanged); 2026-11-19 23:19 → 11-20 09:33 UTC 10000 → 8500, a Fable-only reset by the owner (100 % was
a cap, so the real Fable share is at least the visible 15 points; the weekly reset time did not move).

**Handling.**
- Guards (backlog C4): the writer accepts a lower reading only from a response newer than the last written sample; the readers treat
  a drop as a reset only if it persists (no return to the old level within 30 minutes), otherwise it is a flagged dip that is
  ignored in pairs and credit.
- Quarantine (backlog C5): `statusline-analyze.py --quarantine-history` moves flagged rows and the false `wkreset` line to
  `history.quarantine-<stamp>` / `wkreset.quarantine-<stamp>` after a backup `history.bak-<stamp>`; nothing is deleted.
  The raw rows of this incident and the owner's comment are in the state folder next to them (`history.quarantine-*` and its
  `.md` note).
- Done 2026-11-27 (stamp `20261127T142301`, main account): 463 rows moved (462 dips + 1 NUL line; 456 of the dips in the 11-26 block
  and earlier small dips, 7 are the stale plateau 4700 that kept pulsing after the live series stopped and ended with an exact one-step
  return to 5100, see the plateau rule in the architecture doc) and the false `wkreset` line. Result of the next analysis: scale
  0.088 %/$ (was 2.49), profile line 7 = 1522 (was 43170), the analyzer itself reports `flat`, no time-of-day effect.
- If it happens again: do not clean first. Run `--quarantine-history --dry-run`, read the writer tags of the flagged rows, compare
  with the open sessions and the transcripts of that time, then decide.

## Analysis model decision (2026-11-27)

The owner chose option **A** of the methodology review: a flat burn rate plus per-model scales; a time-of-day mode (eco / peak) is a
**hypothesis** with a stated minimum evidence, not an assumption. Names come from measurement only: eco = measurably slow burn,
peak = measurably fast burn; the published schedule is only a candidate window to test, never a name, and hours without enough
data are *unknown*, not "normal". The state shape (profile lines, `hypothesis.json`, what the status line shows without a mode)
is to be drafted and accepted before code (backlog A2). Evidence behind it: with the incident rows removed, the indices by the
published windows were eco 0.98 (CI 0.89–1.23), normal 1.14, peak 0.91 (analyst's figures) — no separable difference; about 330
weekly points exist, enough to exclude ±30–50 % effects but not ±15 %.

## Fable limit source

Fable has its own limit counter; a Fable-only reset lowers the weekly % by its share. The documented status line JSON
(`rate_limits`) has only `five_hour`, `seven_day` and, for gateways, `spend_limit` (checked 2026-11-27,
https://code.claude.com/docs/en/statusline); no per-model field is documented. Backlog C6 is blocked until the raw stdin of a
session that used Fable is captured and shows an undocumented field, or another source is found.
