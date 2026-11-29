#!/usr/bin/env python3
"""Tests for `--burn-table` (and the `--burn` it shares its numbers with) of shared/statusline-analyze.py:
python3 tests/burn_table_test.py

A synthetic history + token axis (real formats) in a fake HOME under a temp folder (honours TMPDIR); the analyzer runs as a
subprocess with HOME and TZ=UTC pointing there, so nothing of the live ~/.local/state/harness-status-line is read or written.
`tests/fixtures/burn_report.golden` is the output of `--burn` on that data; a change of the report's output must be deliberate.
Its history: pinned BEFORE `--burn-table` was added (the report was refactored to share its computation, byte-identical); then
slice 3 of docs/analysis-model-a2.md replaced the mode group (eco / normal / peak from profile line 5) by the candidate windows of
hypothesis.json in both parts, and the extra group shifted the shared bootstrap draws (a few CI digits of later groups); then
slice 4 (unit U, Revision R1) inserted the unit-fit section and the effort diagnostic between the two parts (lines only added:
the synthetic series is one model with no cache reads and one effort, so U is not accepted, the groups stay in plain $ and
the effort diagnostic is not evaluated); then slice 5 (R1) inserted the candidate windows against the control (the hypotheses on
the 5h limit with wk alongside and the gate counters, hypothesis_lines) after the groups (lines only added; the burn_pairs
of the groups now also read imported token axes, which the synthetic home has none of); then slice 6 (R1) retired `burn_fit`
(the part 2 after the unit section: the token model and the burn per token unit over time, replaced by the unit fit), widened
the label column of the groups to the 15-character window ids, and evaluated the weekend window's permutation by whole-day
relabelling (its p and a line on the relabelling instead of "not evaluated"; the CI of its wk index draws from the same seeded
Random after the permutation but is unchanged at two decimals); the gate lines name both nulls and the demotion rule.
"""
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
ANALYZER = HERE.parent / "shared" / "statusline-analyze.py"
GOLDEN = HERE / "fixtures" / "burn_report.golden"
DAY = 86400
START = 1795564800            # a UTC midnight; the synthetic series covers the DAYS days ending with this day
DAYS = 21
WEEK_RESET_STEP = 7 * DAY
FIVE_STEP = 5 * 3600
OUTPUT_TOKENS = 40000          # per 5-min bucket in an active hour; opus-5-5: $20 / 1M output tokens -> $0.80 a bucket


def activity(day_index: int, hour: int) -> float:
    """Output-token multiplier of an hour: nothing at night, a lot on weekdays 7-18 UTC, half of it 18-21, a little on weekends."""
    weekday = (START // DAY + day_index + 3) % 7           # 0 = Mon
    if weekday >= 5:
        return 0.3 if 10 <= hour < 16 else 0.0
    if hour < 7 or hour >= 21:
        return 0.0
    return 0.5 if hour >= 18 else 1.0 + (hour % 3) * 0.5


def burn_rate(hour: int) -> float:
    """Limit points per $ of an hour: a mild hour-of-day shape, so the index is not flat."""
    return 0.9 + 0.2 * (hour // 6) / 3


def build_axes(first_day: int = START // DAY - DAYS + 1) -> tuple[str, str]:
    """(history text, tokens text): a history row every 10 min, a token bucket every 5 min; wk and 5h grow by the cost spent in whole points."""
    history, tokens = [], []
    wk_x100 = five_x100 = 0
    wk_reset = five_reset = None
    t0 = first_day * DAY
    for t in range(t0, t0 + DAYS * DAY, 300):
        day_index, hour = t // DAY - START // DAY, t % DAY // 3600
        new_wk = (t - t0) // WEEK_RESET_STEP
        new_five = (t - t0) // FIVE_STEP
        if wk_reset != new_wk:
            wk_reset, wk_x100 = new_wk, 0
        if five_reset != new_five:
            five_reset, five_x100 = new_five, 0
        mult = activity(day_index, hour)
        if mult > 0:
            out = int(OUTPUT_TOKENS * mult)
            tokens.append('{"t":%d,"ts":"x","model":"claude-opus-5-5","effort":"high","speed":"standard","msgs":3,"input":10,'
                          '"output":%d,"cache_read":0,"cache_write_5m":0,"cache_write_1h":0,"thinking":0}\n' % (t, out))
            usd = out * 20 / 1e6
            wk_x100 += usd * burn_rate(hour) * 100 / 4
            five_x100 += usd * burn_rate(hour) * 100
        if (t - t0) % 600 == 0:
            history.append('%d %d %d %d %d\n' % (t + 299, int(wk_x100) // 100 * 100, int(five_x100) // 100 * 100,
                                                  t0 + (wk_reset + 1) * WEEK_RESET_STEP, t0 + (five_reset + 1) * FIVE_STEP))
    return ''.join(history), ''.join(tokens)


def tree(root: Path) -> dict[str, tuple[int, int]]:
    """{relative path: (size, mtime_ns)} of every entry under `root`."""
    out = {}
    for path in sorted(root.rglob('*')):
        st = path.stat()
        out[str(path.relative_to(root))] = (st.st_size, st.st_mtime_ns)
    return out


class BurnCase(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix='hsl-burn-test-'))
        self.home = self.tmp / 'home'
        self.state = self.home / '.local/state/harness-status-line/api.anthropic.com'
        self.state.mkdir(parents=True)
        history, tokens = build_axes()
        (self.state / 'history').write_text(history)
        (self.state / 'tokens').write_text(tokens)

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def run_analyzer(self, *args: str) -> str:
        env = {k: v for k, v in os.environ.items() if k not in ('HSL_HOME', 'CLAUDE_CONFIG_DIR')}
        env.update(HOME=str(self.home), TZ='UTC')
        done = subprocess.run([sys.executable, '-I', str(ANALYZER), *args], env=env, capture_output=True, text=True, timeout=900, check=True)
        return done.stdout


class BurnReportTest(BurnCase):
    def test_burn_output_is_unchanged(self) -> None:
        self.assertEqual(self.run_analyzer('--burn'), GOLDEN.read_text())


DOT = "·"
CELL = re.compile(r"^(\d\.\d\d) \((\d\.\d)–(\d\.\d)\)$")


class Grid:
    """The parsed table: `.title`, `.header` (the header row's cell texts), `.rows` = [(local label, [weekly-limit cells x 8],
    [5h-limit cells x 8])] for the 12 blocks and the `all` row, `.table` = the table's lines, `.legend` = the text after the table."""

    def __init__(self, text: str) -> None:
        lines = text.splitlines()
        self.title = lines[0]
        end = max(i for i, l in enumerate(lines) if l[:1] == "└")
        self.table = lines[1:end + 1]
        self.legend = "\n".join(lines[end + 1:])
        body = [[c.strip() for c in l.strip("│").split("│")] for l in self.table if l[:1] == "│"]
        self.header = body[0]
        self.rows = [(top[0], top[1:], bottom[1:]) for top, bottom in zip(body[1::2], body[2::2])]


def grid_of(mod, data, gmtoff: int = 0) -> Grid:
    """The table of `data` as the analyzer draws it (burn_table_lines), parsed."""
    return Grid("title\n" + "\n".join(mod.burn_table_lines(data, gmtoff)))


class BurnTableTest(BurnCase):
    def grid(self) -> Grid:
        return Grid(self.run_analyzer("--burn-table", "--width", "200"))

    def test_narrow_width_splits_into_two_stacked_tables(self) -> None:
        for args in (("--width", "100"), ()):                                   # explicit, and a pipe (unknown width)
            text = self.run_analyzer("--burn-table", *args)
            lines = text.splitlines()
            tops = [i for i, l in enumerate(lines) if l[:1] == "┌"]
            self.assertEqual(len(tops), 2, text)
            first = [l for l in lines[tops[0]:] if l[:1] == "│"][0]
            second = [l for l in lines[tops[1]:] if l[:1] == "│"][0]
            self.assertEqual([c.strip() for c in first.strip("│").split("│")], ["local", "Mon", "Tue", "Wed", "Thu"])
            self.assertEqual([c.strip() for c in second.strip("│").split("│")], ["local", "Fri", "Sat", "Sun", "all"])
            self.assertTrue(all(len(l) <= 100 for l in lines[tops[0]:] if l[:1] in "┌│├╞└"), text)
            self.assertEqual(lines[tops[1] - 1], "")

    def test_wide_width_keeps_one_table(self) -> None:
        text = self.run_analyzer("--burn-table", "--width", "160")
        self.assertEqual(sum(1 for l in text.splitlines() if l[:1] == "┌"), 1)

    def test_shape(self) -> None:
        text = self.run_analyzer("--burn-table", "--width", "200")
        grid = Grid(text)
        self.assertTrue(all(len(l) < 160 for l in text.splitlines()), max(text.splitlines(), key=len))
        self.assertEqual(grid.title, "burn index by local weekday and 2-hour local block; local = UTC+0")          # TZ=UTC
        self.assertEqual(grid.header, ["local"] + "Mon Tue Wed Thu Fri Sat Sun all".split())
        self.assertEqual(len(grid.rows), 13)                                                                   # 12 blocks + `all`
        self.assertEqual([r[0] for r in grid.rows], ["%02d-%02d" % (h, (h + 2) % 24) for h in range(0, 24, 2)] + ["all"])
        for _, weekly, five in grid.rows:
            self.assertEqual((len(weekly), len(five)), (8, 8))                                                 # 7 weekdays + `all`, two lines per cell
            for cell in weekly + five:
                self.assertTrue(cell == DOT or CELL.match(cell), cell)
        self.assertEqual(len({len(l) for l in grid.table}), 1)                                                 # one rectangle
        first = [l[0] for l in grid.table]
        self.assertEqual("".join(c for c in first if c != "│"), "┌" + "├" * 12 + "╞" + "└")   # a rule above every row, a double one above `all`
        self.assertEqual(grid.table[first.index("╞") + 1].split("│")[1].strip(), "all")
        self.assertEqual(first.count("│"), 2 * 13 + 1)                                                    # two lines per row + the header

    def test_bottom_right_is_the_average(self) -> None:
        weekly, five = self.grid().rows[-1][1][-1], self.grid().rows[-1][2][-1]
        self.assertRegex(weekly, r"^1\.00 \(")
        self.assertRegex(five, r"^1\.00 \(")

    def test_margins_are_the_index_of_the_whole_row_and_column(self) -> None:
        mod = load_analyzer(self.home)
        data = mod.burn_data()
        grid = self.grid()
        for limit, line in (("wk", 1), ("5h", 2)):
            rows = [r for r in data.rows if r[3] == limit]
            total = (sum(r[4] for r in rows), sum(r[5] for r in rows))

            def shown(part: list) -> str:
                return mod.burn_cell_text(sum(r[4] for r in part), sum(r[5] for r in part), *total)

            for index, block in enumerate(range(0, 24, 2)):                                   # the `all` column of each hour row
                part = [r for r in rows if r[1] // 2 * 2 == block]
                self.assertEqual(grid.rows[index][line][-1], shown(part) if part else DOT)
            for weekday in range(7):                                                          # the `all` row of each weekday
                part = [r for r in rows if (r[0] + 3) % 7 == weekday]
                self.assertEqual(grid.rows[12][line][weekday], shown(part) if part else DOT)
            self.assertEqual(grid.rows[12][line][-1], shown(rows))                            # the whole span: index 1.00 by construction
            self.assertTrue(grid.rows[12][line][-1].startswith("1.00 ("))

    def test_dot_for_cells_with_too_little_data(self) -> None:
        grid = self.grid()
        self.assertEqual((grid.rows[0][1][0], grid.rows[0][2][0]), (DOT, DOT))                # Mon 00-02: no usage at all
        self.assertRegex(grid.rows[4][1][0], CELL)                                            # Mon 08-10: plenty
        self.assertRegex(grid.rows[4][2][0], CELL)
        self.assertEqual((grid.rows[11][1][6], grid.rows[11][2][6]), (DOT, DOT))              # Sun 22-24

    def test_a_limit_with_too_little_data_dots_only_its_half(self) -> None:
        mod = load_analyzer(self.home)
        # Friday block 8-10: wk 3 points / $100, 5h 2.9 points / $100; block 10-12: wk 3 points / $39, 5h 3 points / $40
        day = 1                                                                               # (1 + 3) % 7 == 4: a Friday
        rows = [(day, 8, 1, "wk", 3.0, 100.0), (day, 8, 1, "5h", 2.9, 100.0),
                (day, 10, 1, "wk", 3.0, 39.0), (day, 10, 1, "5h", 3.0, 40.0),
                (day + 7, 0, 1, "wk", 1.0, 100.0), (day + 7, 0, 1, "5h", 1.0, 100.0)]
        grid = grid_of(mod, mod.BurnData(rows, sorted({r[0] for r in rows}), 0, 1, 0))
        by_label = {r[0]: r for r in grid.rows}
        self.assertRegex(by_label["08-10"][1][4], CELL)
        self.assertEqual(by_label["08-10"][2][4], DOT)
        self.assertEqual(by_label["10-12"][1][4], DOT)
        self.assertRegex(by_label["10-12"][2][4], CELL)
        self.assertEqual((mod.BURN_CELL_MIN_POINTS, mod.BURN_CELL_MIN_USD), (3.0, 40.0))

    def test_range_formula(self) -> None:
        mod = load_analyzer(self.home)
        low, high = mod.burn_range(1.2, 9.0)                                                  # spread = 1.645 / sqrt(9)
        self.assertAlmostEqual(low, 1.2 * (1 - 1.645 / 3))
        self.assertAlmostEqual(high, 1.2 * (1 + 1.645 / 3))
        self.assertEqual(mod.burn_range(0.5, 1.0)[0], 0.0)                                    # spread > 1: the low end is floored at 0
        # a group of 9 points over $60 in a limit of 90 points over $600 (0.15 points/$): index 1.00, range 0.4517 .. 1.5483
        self.assertEqual(mod.burn_cell_text(9.0, 60.0, 90.0, 600.0), "1.00 (0.5–1.5)")
        self.assertEqual(mod.burn_cell_text(4.0, 100.0, 40.0, 1000.0), "1.00 (0.2–1.8)")  # spread 0.8225
        self.assertEqual(mod.burn_cell_text(9.0, 40.0, 9.0, 80.0), "2.00 (0.9–3.1)")      # index 2.0, spread 0.5483
        self.assertEqual(mod.burn_cell_text(3.0, 40.0, 3.0, 40.0), "1.00 (0.1–1.9)")      # the whole span of 3 points: 0.0503 .. 1.9497

    def test_cells_never_overflow(self) -> None:
        mod = load_analyzer(self.home)
        cases = {(3.0, 40.0, 0.5, 40.0): "6.00 (0.3–10+)",                                # high end 11.7
                 (9990.0, 100000.0, 10.0, 1000.0): "9.99 (9.8–10+)",                     # both ends near 10
                 (50.0, 41.0, 60.0, 5000.0): ">9.99",                                         # index 101.6: no range
                 (9.0, 40.0, 9.0, 400.0): ">9.99"}                                            # index 10.0
        for args, expected in cases.items():
            text = mod.burn_cell_text(*args)
            self.assertEqual(text, expected)
            self.assertLessEqual(len(text), mod.BURN_TABLE_CELL, text)

    def test_hours_and_weekdays_follow_the_local_offset(self) -> None:
        mod = load_analyzer(self.home)
        days = list(range(21))                                                                # three of every weekday
        # (offset seconds, title text, UTC hour of the usage, expected block label, weekday shift in days)
        cases = ((0, "UTC+0", 10, "10-12", 0), (3 * 3600, "UTC+3", 10, "12-14", 0), (-4 * 3600, "UTC-4", 10, "06-08", 0),
                 (19800, "UTC+5:30", 10, "14-16", 0),                                         # the half hour is floored: +5
                 (3 * 3600, "UTC+3", 22, "00-02", 1), (-4 * 3600, "UTC-4", 2, "22-00", -1))   # local day after / before the UTC day
        for gmtoff, text, hour, label, shift in cases:
            data = mod.BurnData([(d, hour, 1, "wk", 1.0, 50.0) for d in days], days, 0, 1, 0)
            grid = grid_of(mod, data, gmtoff)
            shown = [(r[0], [i for i, c in enumerate(r[1][:7]) if c != DOT]) for r in grid.rows[:12] if any(c != DOT for c in r[1][:7])]
            self.assertEqual([name for name, _ in shown], [label], (gmtoff, hour))
            self.assertEqual(shown[0][1], list(range(7)))                                     # every weekday has its three days
            self.assertEqual(mod.local_offset_text(gmtoff), text)
        # the weekday itself: only UTC Thursdays (day 0, 7, 14) at 22:00 UTC; +3 puts them on Friday, -4 keeps Thursday
        data = mod.BurnData([(d, 22, 1, "wk", 1.0, 50.0) for d in (0, 7, 14)] + [(d, 12, 1, "wk", 1.0, 50.0) for d in range(21) if d % 7],
                            days, 0, 1, 0)
        friday = {r[0]: r[1][4] for r in grid_of(mod, data, 3 * 3600).rows}
        self.assertRegex(friday["01-03"] if "01-03" in friday else friday["00-02"], CELL)
        thursday = {r[0]: r[1][3] for r in grid_of(mod, data, -4 * 3600).rows}
        self.assertRegex(thursday["18-20"], CELL)

    def test_legend_and_forbidden_words(self) -> None:
        text = self.run_analyzer("--burn-table", "--width", "200")
        for word in ("eco", "peak", "normal"):
            self.assertNotIn(word, text.lower())
        self.assertNotIn("CI", text)
        legend = Grid(text).legend
        self.assertIn("idx 1.00 = the average burn per weighted $", legend)
        self.assertIn("line 1 = weekly limit, line 2 = 5-hour limit", legend)
        self.assertIn("90 % interval from the count of limit points only", legend)
        self.assertIn("conservative (about 2x the measured per-point noise)", legend)
        self.assertIn("ignores day-to-day\nvariation of the mix", legend)
        self.assertNotIn("lower bound", legend)
        self.assertIn("neighbouring cells overlap: read `all` first", legend)
        self.assertRegex(legend, r"span 2026-\d\d-\d\d \.\. 2026-\d\d-\d\d local, \d+ days, wk [\d.]+ pts, 5h [\d.]+ pts, \$\d+")
        self.assertIn("about 5 each", legend)

    def test_writes_nothing(self) -> None:
        before = tree(self.home)
        self.run_analyzer("--burn-table")
        self.run_analyzer("--burn-table", "--account", "api.anthropic.com")
        self.assertEqual(tree(self.home), before)

    def test_no_data_message(self) -> None:
        shutil.rmtree(self.state)
        self.state.mkdir(parents=True)
        self.assertIn("no usable intervals yet", self.run_analyzer("--burn-table"))


def token_line(t: int, output: int, cache_read: int = 0) -> str:
    """One bucket of the token axis (opus-5-5, the real JSON format)."""
    return ('{"t":%d,"ts":"x","model":"claude-opus-5-5","effort":"high","speed":"standard","msgs":3,"input":0,'
            '"output":%d,"cache_read":%d,"cache_write_5m":0,"cache_write_1h":0,"thinking":0}\n' % (t, output, cache_read))


class BurnPairsTest(BurnCase):
    def test_outside_use_hours_are_read_from_the_profile_keys(self) -> None:
        """Regression: the profile writes the flagged hours as 'YYYY-MM-DD HH' (UTC), the reader kept only all-digit keys, so
        no outside-use hour was ever skipped. A malformed key is ignored."""
        mod = load_analyzer(self.home)
        before = mod.burn_data()
        hour = (START // DAY - 1) * 24 + 10                                                   # Tue 10:00 UTC: an active hour
        self.assertTrue(any(r[0] * 24 + r[1] == hour for r in before.rows))
        key = time.strftime('%Y-%m-%d %H', time.gmtime(hour * 3600))
        (self.state / 'profile.json').write_text(json.dumps({'outside_use': {
            'flagged_hours_utc (excess 5h points)': {key: 12.5, 'not a time': 3.0}}}))
        after = mod.burn_data()
        self.assertEqual(after.flagged, 1)
        self.assertFalse(any(r[0] * 24 + r[1] == hour for r in after.rows))
        self.assertEqual(mod.outside_use_hours({key: 1, '2026-13-01 00': 1}), {hour})

    def test_no_five_hour_step_across_a_rollover(self) -> None:
        """Regression: a 5h step was taken whenever the 5h level did not fall, also across a 5h rollover. Only the rows of one
        known 5h window form a 5h step; the weekly step is kept."""
        t0, rwe, r5 = START + 10 * 3600, START + 3 * DAY, START + 11 * 3600
        (self.state / 'tokens').write_text(''.join(token_line(t, 40000) for t in range(t0, t0 + 1800, 300)))
        (self.state / 'history').write_text(''.join('%d %d %d %d %s\n' % row for row in (
            (t0, 1000, 200, rwe, r5), (t0 + 600, 1100, 900, rwe, r5 + 5 * 3600),            # rollover: 5h 2% -> 9% of a new window
            (t0 + 1200, 1200, 1000, rwe, r5 + 5 * 3600), (t0 + 1800, 1300, 1100, rwe, '-'))))   # one 5h step; unknown 5h reset
        data = load_analyzer(self.home).burn_data()
        points = {lim: round(sum(r[4] for r in data.rows if r[3] == lim), 6) for lim in ('wk', '5h')}
        self.assertEqual(points, {'wk': 3.0, '5h': 1.0})


    def test_the_window_column_ignores_the_profile_mode_line(self) -> None:
        """Slice 3 of docs/analysis-model-a2.md: the third column of a pair is the registered window of its hour
        (hyp_window_of), never profile line 5 (which used to set the mode map of --burn)."""
        mod = load_analyzer(self.home)
        before = mod.burn_data()
        (self.state / 'profile').write_text('\n'.join(['1 1.0 14', '-', '80 100 130', ' '.join(['100'] * 168), '2' * 168, 'modes', '-',
                                                       ' '.join(['0'] * 168)]) + '\n')
        after = mod.burn_data()
        self.assertEqual(after.rows, before.rows)
        self.assertTrue(all(r[2] == mod.hyp_window_of(r[0], r[1]) for r in after.rows))
        self.assertEqual({r[2] for r in after.rows}, {'pub-wkday-13-19', 'pub-weekend', 'pub-wkday-00-08', 'wkday-normal'})


def load_analyzer(home: Path):
    """The analyzer module with HOME = `home` (the module computes its state paths at import)."""
    old = os.environ.get('HOME')
    os.environ['HOME'] = str(home)
    try:
        spec = importlib.util.spec_from_file_location('statusline_analyze_burn_under_test', ANALYZER)
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module                                              # dataclasses look the module up by name
        spec.loader.exec_module(module)
    finally:
        os.environ['HOME'] = old
    return module


if __name__ == '__main__':
    unittest.main()
