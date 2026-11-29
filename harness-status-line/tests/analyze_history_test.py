#!/usr/bin/env python3
"""Tests for the limit-axis loader, the dip / persistent-reset rule and `--quarantine-history` of shared/statusline-analyze.py:
python3 tests/analyze_history_test.py

Every test works on synthetic `history` / `wkreset` files in a temp folder (honours TMPDIR); the analyzer module is imported with
HOME pointing at that folder, so nothing of the live ~/.local/state/harness-status-line is read or written.
Regression: on 2026-11-26 an idle session re-appended its last rate_limits (wk 4700) between the live rows (4900 -> 5100); a
drop of exactly RESET_DROP was read as a manual reset: a false wkreset line, a credit of 1724 points, fake +3-point pairs.
"""
import importlib.util
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ANALYZER = Path(__file__).resolve().parent.parent / "shared" / "statusline-analyze.py"
WK_RESET = 1796007600          # the weekly reset time of the synthetic window
FIVE_RESET = 1795740000        # the 5h reset time of the synthetic window
T0 = 1795700000                # first epoch of the synthetic series
MIN = 60


def load_analyzer(home: Path):
    """The analyzer module with HOME = `home` (the module computes its state paths at import)."""
    old = os.environ.get("HOME")
    os.environ["HOME"] = str(home)
    try:
        spec = importlib.util.spec_from_file_location("statusline_analyze_history_under_test", ANALYZER)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    finally:
        os.environ["HOME"] = old
    return module


def row(t: int, wk: int, five: int | str = 3000, tag: str | None = None, rwe: int = WK_RESET, r5e: int | str = FIVE_RESET) -> str:
    """One history line: 5 columns, or 6 with the session tag."""
    return "%d %d %s %d %s%s\n" % (t, wk, five, rwe, r5e, " " + tag if tag else "")


def live_series(t_start: int, wk_from: int, steps: int, every: int = 5 * MIN, rise_each: int = 10) -> list[tuple[int, int]]:
    """[(epoch, wk)] rising by `rise_each` x100 per row."""
    return [(t_start + i * every, wk_from + i * rise_each) for i in range(steps)]


class HistoryCase(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="hsl-history-test-"))
        self.mod = load_analyzer(self.tmp)
        self.state = self.tmp / "state"
        self.state.mkdir()
        self.history = self.state / "history"
        self.wkreset = self.state / "wkreset"
        self.mod.HISTORY, self.mod.WKRESET = str(self.history), str(self.wkreset)   # the readers without a path argument

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write(self, lines: list[str], path: Path | None = None) -> Path:
        path = path or self.history
        path.write_text("".join(lines))
        return path

    def rows(self) -> list:
        return self.mod.read_history_rows(str(self.history))

    def flicker_lines(self) -> list[str]:
        """A clean start, 10 min of alternation live (4900 / 5000 / 5100) and replay (wk 4700, 5h 600), a clean live tail."""
        lines = [row(T0 + i * 5 * MIN, 4800 + i * 10) for i in range(4)]                   # 4800 .. 4830, every 5 min
        t = T0 + 20 * MIN
        for i in range(30):                                                                 # every 20 s: live, replay
            live = 4900 + (i // 10) * 100
            lines.append(row(t, live, tag="aaaaaaaa"))
            lines.append(row(t + 10, 4700, 600, tag="bbbbbbbb"))
            t += 20
        t += 20
        lines += [row(t + i * 5 * MIN, 5100 + i * 10) for i in range(8)]                  # 40 min of clean live rows
        return lines


    def plateau_lines(self) -> list[str]:
        """The 2026-11-26/27 shape: live rows (wk 5100, 5h known) alternating with replays (4700), then the live writer stops and
        a stale writer appends a constant plateau (wk 4700, 5h and 5h_reset `-`, one row per 30 min for 9 h), then a live row at
        EXACTLY the old maximum (5100) in a fresh 5h window, then a normal climb."""
        lines = [row(T0 + i * MIN, 5100, 3000, tag="aaaaaaaa") if i % 2 == 0 else row(T0 + i * MIN, 4700, 600, tag="bbbbbbbb")
                 for i in range(40)]
        t = T0 + 40 * MIN
        lines += [row(t + i * 30 * MIN, 4700, "-", r5e="-") for i in range(18)]
        t_return = t + 18 * 30 * MIN + 100 * MIN
        lines += [row(t_return, 5100, 0, r5e=FIVE_RESET + 18000)]
        lines += [row(t_return + (i + 1) * 5 * MIN, 5100 + (i + 1) * 100, i, r5e=FIVE_RESET + 18000) for i in range(8)]
        return lines


class LoaderTest(HistoryCase):
    def test_replay_flicker_is_all_dips_no_credit_no_pair(self) -> None:
        lines = self.flicker_lines()
        self.write(lines)
        rows = self.rows()
        replay = [r for r in rows if r.wk == 4700]
        self.assertEqual(len(replay), 30)
        self.assertTrue(all(r.stale and not r.pending for r in replay))
        self.assertFalse(any(r.stale for r in rows if r.wk != 4700))
        self.assertEqual(self.mod.wk_credit_of(WK_RESET), 0)
        self.assertEqual(self.mod.last_limits(), (rows[-1].wk, WK_RESET))
        # only the flicker part of the file: no two neighbouring rows are both settled -> no pair at all
        flicker_only = self.write(lines[4:4 + 61], self.state / "flicker")                  # the alternation and the first live row after it
        buckets = {s: 5.0 for s in range(T0 // 3600 - 1, T0 // 3600 + 3)}
        self.assertEqual(self.mod.build_pairs(self.mod.read_history_rows(str(flicker_only)), buckets), [])

    def test_no_pair_bridges_a_dip(self) -> None:
        buckets = {s: 5.0 for s in range(T0 // 3600 - 1, T0 // 3600 + 3)}
        # settled, dip, settled: the two settled rows are not paired with each other nor with the dip
        self.write([row(T0, 5000), row(T0 + 5 * MIN, 4700, 600), row(T0 + 10 * MIN, 5100), row(T0 + 15 * MIN, 5200),
                    row(T0 + 50 * MIN, 5200)])
        pairs = self.mod.build_pairs(self.rows(), buckets)
        wk_steps = [p["y"] for p in pairs if p["lim"] == "wk"]
        self.assertEqual(wk_steps, [1.0, 0.0])                        # 5100 -> 5200, 5200 -> 5200 only

    def test_clean_data_keeps_every_pair(self) -> None:
        self.write([row(T0 + i * 5 * MIN, 5000 + i * 100, 3000 + i * 100) for i in range(8)])
        rows = self.rows()
        self.assertFalse(any(r.stale for r in rows))
        buckets = {s: 5.0 for s in range(T0 // 3600 - 1, T0 // 3600 + 3)}
        pairs = self.mod.build_pairs(rows, buckets)
        self.assertEqual(sorted((p["lim"], p["y"]) for p in pairs), [("5h", 1.0)] * 7 + [("wk", 1.0)] * 7)

    def test_no_five_hour_pair_across_a_five_hour_rollover(self) -> None:
        """Regression: a 5h step was formed whenever f2 >= f1, even when the two rows belong to different 5h windows (the new
        window's level is not a continuation of the old one). Only the weekly pair survives a rollover; an unknown 5h reset
        cannot rule a rollover out, so it forms no 5h pair either."""
        buckets = {s: 5.0 for s in range(T0 // 3600 - 1, T0 // 3600 + 3)}
        nxt = FIVE_RESET + 5 * 3600
        self.write([row(T0, 5000, 200), row(T0 + 5 * MIN, 5100, 900, r5e=nxt),                # rollover, 5h 2% -> 9% of a new window
                    row(T0 + 10 * MIN, 5200, 1000, r5e=nxt),                                    # same new window: a 5h step
                    row(T0 + 15 * MIN, 5300, 1100, r5e="-")])                                   # unknown 5h reset
        pairs = self.mod.build_pairs(self.rows(), buckets)
        self.assertEqual(sorted((p["lim"], p["y"]) for p in pairs), [("5h", 1.0)] + [("wk", 1.0)] * 3)

    def test_persistent_partial_reset_is_credited(self) -> None:
        """The 2026-11-19 -> 20 Fable-only reset: wk 10000 (a 100% cap) -> 8500 and it stays low."""
        lines = [row(T0 + i * 5 * MIN, 10000) for i in range(6)]
        lines += [row(T0 + (6 + i) * 5 * MIN, 8500 + (i // 6) * 100) for i in range(30)]    # 2.5 h at 8500 .. 8900
        self.write(lines)
        rows = self.rows()
        self.assertFalse(any(r.stale for r in rows))
        self.assertEqual([r.credit for r in rows if r.credit], [1500])
        self.assertEqual(self.mod.wk_credit_of(WK_RESET), 1500)
        self.assertEqual(self.mod.wk_credit_of(WK_RESET + 1), 0)

    def test_persistent_full_reset_is_credited(self) -> None:
        lines = [row(T0 + i * 5 * MIN, 9200) for i in range(4)]
        lines += [row(T0 + (4 + i) * 5 * MIN, 0 + i * 5) for i in range(20)]
        self.write(lines)
        self.assertEqual(self.mod.wk_credit_of(WK_RESET), 9200)
        self.assertFalse(any(r.stale for r in self.rows()))

    def test_two_step_reset_credits_both_steps(self) -> None:
        lines = [row(T0 + i * 5 * MIN, 5000) for i in range(3)]
        lines += [row(T0 + (3 + i) * 5 * MIN, 2000) for i in range(2)]
        lines += [row(T0 + (5 + i) * 5 * MIN, 0) for i in range(12)]
        self.write(lines)
        self.assertEqual(self.mod.wk_credit_of(WK_RESET), 5000)

    def test_drop_that_returns_within_30_minutes_is_a_dip(self) -> None:
        lines = [row(T0 + i * 5 * MIN, 5000) for i in range(3)]
        lines += [row(T0 + 15 * MIN, 4000), row(T0 + 20 * MIN, 4000), row(T0 + 25 * MIN, 4000)]
        lines += [row(T0 + (6 + i) * 5 * MIN, 5000) for i in range(10)]                    # back to the old level after 15 min
        self.write(lines)
        rows = self.rows()
        self.assertEqual([r.wk for r in rows if r.stale], [4000, 4000, 4000])
        self.assertFalse(any(r.pending for r in rows))
        self.assertEqual(self.mod.wk_credit_of(WK_RESET), 0)

    def test_stale_plateau_with_an_exact_one_step_return_is_a_replay(self) -> None:
        """Rule b: a constant plateau that the first higher row leaves in ONE step, exactly to the old maximum, never moved."""
        self.write(self.plateau_lines())
        rows = self.rows()
        plateau = [r for r in rows if r.wk == 4700]
        self.assertEqual(len(plateau), 20 + 18)
        self.assertTrue(all(r.stale and not r.pending for r in plateau))
        self.assertFalse(any(r.stale for r in rows if r.wk != 4700))
        self.assertEqual(self.mod.wk_credit_of(WK_RESET), 0)
        self.assertEqual(self.mod.last_limits(), (rows[-1].wk, WK_RESET))

    def test_drop_with_a_climb_in_steps_stays_a_reset(self) -> None:
        lines = [row(T0 + i * 5 * MIN, 5100) for i in range(4)]
        lines += [row(T0 + (4 + i) * 30 * MIN, 4700) for i in range(4)]                     # a 2 h plateau
        lines += [row(T0 + 6 * 3600 + i * 5 * MIN, 4800 + i * 100) for i in range(4)]        # 4800 4900 5000 5100: in steps
        lines += [row(T0 + 7 * 3600 + i * 10 * MIN, 5100) for i in range(6)]
        self.write(lines)
        rows = self.rows()
        self.assertFalse(any(r.stale for r in rows))
        self.assertEqual(self.mod.wk_credit_of(WK_RESET), 400)

    def test_small_backward_step_is_a_dip_not_a_reset(self) -> None:
        self.write([row(T0, 5000), row(T0 + 60, 4900), row(T0 + 120, 5000), row(T0 + 40 * MIN, 5000)])
        rows = self.rows()
        self.assertEqual([r.stale for r in rows], [False, True, False, False])
        self.assertEqual(self.mod.wk_credit_of(WK_RESET), 0)

    def test_pending_drop_at_the_tail_is_not_credited(self) -> None:
        lines = [row(T0 + i * 5 * MIN, 5000) for i in range(6)]
        lines += [row(T0 + 30 * MIN, 4000), row(T0 + 35 * MIN, 4000), row(T0 + 45 * MIN, 4010)]    # 15 min of later data only
        self.write(lines)
        rows = self.rows()
        self.assertEqual([(r.wk, r.stale, r.pending) for r in rows[-3:]], [(4000, True, True), (4000, True, True), (4010, True, True)])
        self.assertEqual(self.mod.wk_credit_of(WK_RESET), 0)
        self.assertEqual(self.mod.last_limits(), (5000, WK_RESET))                           # not the pending value
        self.assertEqual(sum(1 for r in rows if r.pending), 3)

    def test_drop_judged_by_the_rows_of_a_closed_window(self) -> None:
        """A drop shortly before a new weekly window begins: the new window's rows do not make it pending."""
        new = WK_RESET + 604800
        lines = [row(T0 + i * 5 * MIN, 5000) for i in range(4)]
        lines += [row(T0 + 20 * MIN, 4000), row(T0 + 25 * MIN, 4000)]
        lines += [row(T0 + 26 * MIN, 100, rwe=new), row(T0 + 60 * MIN, 150, rwe=new)]
        self.write(lines)
        rows = self.rows()
        self.assertFalse(any(r.stale for r in rows))
        self.assertEqual(self.mod.wk_credit_of(WK_RESET), 1000)

    def test_five_hour_dip_inside_one_window(self) -> None:
        self.write([row(T0, 5000, 3000), row(T0 + 60, 5000, 2600), row(T0 + 120, 5000, 3100), row(T0 + 40 * MIN, 5100, 3200)])
        self.assertEqual([r.stale for r in self.rows()], [False, True, False, False])

    def test_malformed_lines_are_skipped_and_columns_are_tolerated(self) -> None:
        self.write(["\0\0\0\0\0\n", "garbage line\n", row(T0, 5000, 3000, "ab12cd34"), "1795700300 5010 - 1796007600 - -\n",
                    "1795700400 5020\n", "1795700500 5030 3000\n", "\n", "1795700600 x 3000\n", "1795700700\x00 5040\n",
                    row(T0 + 900, 5050, 3000, "?!"), "1795701000 5060 3000 1796007600 1795740000 -\n"])
        rows = self.rows()
        self.assertEqual([r.wk for r in rows], [5000, 5010, 5020, 5030, 5050, 5060])
        self.assertEqual([r.tag for r in rows], ["ab12cd34", None, None, None, None, None])
        self.assertEqual([r.five for r in rows], [3000, None, None, 3000, 3000, 3000])
        self.assertEqual([r.wk_reset for r in rows], [WK_RESET, WK_RESET, None, None, WK_RESET, WK_RESET])
        self.assertFalse(any(r.stale for r in rows))

    def test_missing_file_is_empty(self) -> None:
        self.assertEqual(self.mod.read_history_rows(str(self.tmp / "nope")), [])


class QuarantineTest(HistoryCase):
    STAMP = "20261127T120000"

    def false_wkreset(self) -> str:
        return "%d %d %d\n" % (WK_RESET, T0 + 21 * MIN, 4700)

    def prepare(self) -> tuple[list[str], list[str]]:
        """A history with the flicker, a NUL line and 6-column rows; the wkreset holds the false line left by the replays and
        a genuine one (a persistent 10000 -> 8500 later in the file). -> (all lines, the lines that must be quarantined)."""
        lines = self.flicker_lines()
        junk = "\0\0\0 not a row\n"
        lines.insert(10, junk)
        bad = [l for l in lines if " 4700 600 " in l or l == junk]
        t = T0 + 3 * 3600
        genuine_t = t + 10 * MIN
        lines += [row(t + i * 5 * MIN, 10000, tag="cccccccc") for i in range(2)]
        lines += [row(genuine_t + i * 5 * MIN, 8500, tag="cccccccc") for i in range(24)]
        self.write(lines)
        self.wkreset.write_text(self.false_wkreset() + "%d %d %d\n" % (WK_RESET, genuine_t - 20, 8500))
        return lines, bad

    def run_quarantine(self, **kw) -> tuple[dict, list[str]]:
        out: list[str] = []
        res = self.mod.quarantine_history(str(self.history), str(self.wkreset), out=out.append, **kw)
        return res, out

    def files(self) -> set[str]:
        return {p.name for p in self.state.iterdir()}

    def test_dry_run_writes_nothing(self) -> None:
        lines, bad = self.prepare()
        before = (self.history.read_bytes(), self.wkreset.read_bytes(), self.files())
        res, out = self.run_quarantine(dry_run=True, stamp=self.STAMP)
        self.assertEqual((self.history.read_bytes(), self.wkreset.read_bytes(), self.files()), before)
        self.assertEqual(res, {"flagged": len(bad), "kept": len(lines) - len(bad), "wkreset_moved": 1})
        text = "\n".join(out)
        self.assertIn("to quarantine: %d (30 dips of stale replays, 1 malformed lines)" % len(bad), text)
        self.assertIn("first %d (" % (T0 + 20 * MIN + 10), text)
        self.assertIn("UTC", text)
        self.assertIn("%d lines remain" % (len(lines) - len(bad)), text)
        self.assertIn("dry run: nothing written", text)

    def test_real_run_moves_exactly_the_flagged_lines(self) -> None:
        lines, bad = self.prepare()
        original = self.history.read_bytes()
        os.utime(self.history, (1700000000, 1700000000))
        wk_original = self.wkreset.read_bytes()
        res, out = self.run_quarantine(stamp=self.STAMP)
        self.assertEqual(res["flagged"], len(bad))
        bak = self.state / ("history.bak-" + self.STAMP)
        self.assertEqual(bak.read_bytes(), original)
        self.assertEqual(int(bak.stat().st_mtime), 1700000000)                               # the copy keeps the mtime
        self.assertEqual((self.state / ("history.quarantine-" + self.STAMP)).read_bytes(), "".join(bad).encode())
        self.assertEqual(self.history.read_text(), "".join(l for l in lines if l not in bad))
        # the false wkreset line moved aside (with a backup); the genuine one stays
        self.assertEqual((self.state / ("wkreset.bak-" + self.STAMP)).read_bytes(), wk_original)
        self.assertEqual((self.state / ("wkreset.quarantine-" + self.STAMP)).read_text(), self.false_wkreset())
        self.assertEqual(self.wkreset.read_text(), wk_original.decode().splitlines(keepends=True)[1])
        # nothing else was created or touched
        self.assertEqual(self.files(), {"history", "wkreset", "history.bak-" + self.STAMP, "history.quarantine-" + self.STAMP,
                                        "wkreset.bak-" + self.STAMP, "wkreset.quarantine-" + self.STAMP})
        self.assertIn("history rewritten", "\n".join(out))
        # the settled data: no dip is left, the genuine reset still counts
        self.assertFalse(any(r.stale for r in self.rows()))
        self.assertEqual(self.mod.wk_credit_of(WK_RESET), 1500)

    def test_second_run_is_a_no_op(self) -> None:
        self.prepare()
        self.run_quarantine(stamp=self.STAMP)
        after = (self.history.read_bytes(), self.wkreset.read_bytes(), self.files())
        res, out = self.run_quarantine(stamp="20261127T130000")
        self.assertEqual(res, {"flagged": 0, "kept": res["kept"], "wkreset_moved": 0})
        self.assertEqual((self.history.read_bytes(), self.wkreset.read_bytes(), self.files()), after)
        self.assertIn("nothing to do", "\n".join(out))

    def test_plateau_wkreset_line_is_moved_aside(self) -> None:
        lines = self.plateau_lines()
        self.write(lines)
        self.wkreset.write_text("%d %d %d\n" % (WK_RESET, T0 + 40 * MIN, 4700))              # the false reset the plateau left
        res, out = self.run_quarantine(stamp=self.STAMP)
        self.assertEqual(res["wkreset_moved"], 1)
        self.assertEqual(self.wkreset.read_text(), "")
        self.assertEqual((self.state / ("wkreset.quarantine-" + self.STAMP)).read_text(), "%d %d %d\n" % (WK_RESET, T0 + 40 * MIN, 4700))
        self.assertNotIn(" 4700 ", self.history.read_text())
        self.assertEqual(self.mod.wk_credit_of(WK_RESET), 0)
        self.assertFalse(any(r.stale or r.pending for r in self.rows()))

    def test_pending_drop_and_its_wkreset_line_stay(self) -> None:
        lines = [row(T0 + i * 5 * MIN, 5000) for i in range(6)] + [row(T0 + 30 * MIN, 4000), row(T0 + 35 * MIN, 4000)]
        self.write(lines)
        self.wkreset.write_text("%d %d %d\n" % (WK_RESET, T0 + 29 * MIN, 4000))
        res, _ = self.run_quarantine(stamp=self.STAMP)
        self.assertEqual(res, {"flagged": 0, "kept": len(lines), "wkreset_moved": 0})
        self.assertEqual(self.history.read_text(), "".join(lines))
        self.assertEqual(self.files(), {"history", "wkreset"})

    def test_stamp_collision_never_overwrites(self) -> None:
        _, bad = self.prepare()
        old = self.state / ("history.bak-" + self.STAMP)
        old.write_text("earlier backup\n")
        self.run_quarantine(stamp=self.STAMP)
        self.assertEqual(old.read_text(), "earlier backup\n")
        self.assertEqual((self.state / ("history.quarantine-" + self.STAMP + "-1")).read_text(), "".join(bad))
        self.assertTrue((self.state / ("history.bak-" + self.STAMP + "-1")).exists())

    def test_bytes_appended_during_the_run_are_carried_over(self) -> None:
        self.prepare()
        late = row(T0 + 4 * 3600, 8600, tag="dddddddd")
        real_copy = shutil.copy2

        def copy_then_append(src, dst, *a, **k):          # a status line appends while the backup is being made
            res = real_copy(src, dst, *a, **k)
            if Path(dst).name == "history.bak-" + self.STAMP:
                with open(self.history, "a") as f:
                    f.write(late)
            return res

        with mock.patch.object(self.mod.shutil, "copy2", side_effect=copy_then_append):
            _, out = self.run_quarantine(stamp=self.STAMP)
        self.assertTrue(self.history.read_text().endswith(late))
        self.assertEqual(self.history.read_text().count(late), 1)
        self.assertIn("carried over", "\n".join(out))

    def test_cli_dry_run_and_real_run_with_account(self) -> None:
        home = self.tmp / "clihome"
        for key in ("api.anthropic.com", "api.anthropic.com_claude-alt"):
            (home / ".local/state/harness-status-line" / key).mkdir(parents=True)
        (home / ".claude-alt/projects").mkdir(parents=True)
        (home / ".claude/projects").mkdir(parents=True)
        lines = self.flicker_lines()
        hist = {key: home / ".local/state/harness-status-line" / key / "history"
                for key in ("api.anthropic.com", "api.anthropic.com_claude-alt")}
        for p in hist.values():
            p.write_text("".join(lines))
        env = {**os.environ, "HOME": str(home)}

        def cli(*args: str) -> str:
            return subprocess.run([sys.executable, "-I", str(ANALYZER), *args], env=env, capture_output=True, text=True,
                                  timeout=60, check=True).stdout

        out = cli("--quarantine-history", "--dry-run")
        self.assertIn("dry run: nothing written", out)
        self.assertEqual(hist["api.anthropic.com"].read_text(), "".join(lines))
        cli("--quarantine-history", "--account", "api.anthropic.com_claude-alt")
        self.assertEqual(hist["api.anthropic.com"].read_text(), "".join(lines))             # the default account is untouched
        self.assertEqual(hist["api.anthropic.com_claude-alt"].read_text(), "".join(l for l in lines if " 4700 600 " not in l))
        self.assertEqual(len(list(hist["api.anthropic.com_claude-alt"].parent.glob("history.quarantine-*"))), 1)
        self.assertEqual(list(hist["api.anthropic.com"].parent.glob("history.*")), [])


if __name__ == "__main__":
    unittest.main()
