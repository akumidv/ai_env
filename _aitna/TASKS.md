# TASKS — project backlog

The single backlog for this project. **Index, not a document:** one line per task, detail by
reference; a finished entry moves to `TASKS_ARCHIVE.md`. No dates — git history is the
timeline. Format (akmon `pipelines/tasks.md`):

`- <id> · <title> · <status> · <goal, 12 words max> · [detail](link)`

The id is typed — `A` architecture · `C` code · `N` analysis · `L` learning · `V` release —
and the owning role follows from that letter, so it is not a separate field. Status is one of
`active | blocked | deferred | done`.

- A1 · classify archetype and language · active · pick archetype/language per ARCHETYPES.md; import its language profile
- C1 · pin the test runner · active · record `[test].runner` in `_aitna/.akmon.toml`, reusing this project's manager
- C2 · Herdr Changes: new branch + compact git actions · done · icon row: new branch (from current, pushed to origin), fetch, pull, push · [detail](ade/herdr/docs/right-panel.md#git-actions-row-in-changes-built-2026-11-27)
- C3 · Herdr Changes: merge menu (develop into feature, …) · deferred · a ⋯ menu by the git actions: merge/rebase another branch into current · [detail](ade/herdr/docs/right-panel.md#ideas-not-done-from-the-2026-11-25-handoff)
- C4 · limit history: guard against stale replays · done · writer rejects a reading older than the last sample; readers ignore non-persistent drops; false resets stop · [detail](harness-status-line/docs/data-incidents.md)
- C5 · limit history: writer tag + quarantine tool · done · a session tag on every row; `--quarantine-history` moves stale rows aside, never deletes · [detail](harness-status-line/docs/data-incidents.md)
- C6 · collect the Fable limit · active · /usage shows a weekly Fable bar; capture the raw status line input (flag file) to find the field · [detail](harness-status-line/docs/data-incidents.md#fable-limit-source)
- A2 · analysis model: flat burn + per-model scales, modes by measurement only · active · time-of-day modes become a gated hypothesis; design accepted 2026-11-27 (recommended variants) and revised by R1 the same day (unit U: cache-read discount + gated model multipliers, 5h primary, multi-week scale, new gate); slices 1-6 built and deployed 2026-11-27 (live: U accepted, flat profile, no window promoted); left: drop the compat shape on the owner's go (decision 7), stale lines in roadmap.md:12 and requirements.md §8 · [detail](harness-status-line/docs/analysis-model-a2.md)
- N1 · provider-side limit changes vs a second local writer · active · decide from the writer tag if the next flip is local or the provider's · [detail](harness-status-line/docs/data-incidents.md)
- C7 · burn table on request · done · `--burn-table` (weekday x hour, wk and 5h, margins with CI) + a skill that prints it · [detail](harness-status-line/README.md)
