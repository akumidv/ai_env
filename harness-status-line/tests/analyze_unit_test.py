#!/usr/bin/env python3
"""Tests for the unit U of shared/statusline-analyze.py (Revision R1 of docs/analysis-model-a2.md, slice 4):
python3 tests/analyze_unit_test.py

The segment builder (rollover, cap, gap, reset, stale row, known window), the blocks, the fit on synthetic blocks with a known
alpha and multipliers, the multiplier gate, the acceptance fallback to plain $, the effort diagnostic, the multi-week scale with
its 50-point floor, the known-windows file and determinism. Everything runs on synthetic data, in-process or in a fake HOME under
a temp folder (honours TMPDIR); nothing of the live ~/.claude or ~/.local/state/harness-status-line is read or written.
"""
import importlib.util
import json
import os
import random
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
ANALYZER = HERE.parent / "shared" / "statusline-analyze.py"
ACCOUNT = "api.anthropic.com"
NO_HOME = Path(tempfile.gettempdir()) / "hsl-unit-test-no-home"
T0 = 1795564800                    # a UTC midnight (2026-11-25)
RWE = T0 + 5 * 86400               # a weekly reset time
R5 = T0 + 5 * 3600                 # a 5h reset time


def load_analyzer(home: Path):
    """The analyzer module with HOME = `home` (the module computes its state paths at import)."""
    old = os.environ.get("HOME")
    os.environ["HOME"] = str(home)
    try:
        spec = importlib.util.spec_from_file_location("statusline_analyze_unit_under_test", ANALYZER)
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module                                              # dataclasses look the module up by name
        spec.loader.exec_module(module)
    finally:
        os.environ["HOME"] = old
    return module


MOD = load_analyzer(NO_HOME)
SONNET_OTHER = (MOD.UNIT_REFERENCE * 2 + 0) * 2 + 1          # feature index: sonnet, high effort, other $


def history(*rows) -> list:
    """HistoryRow list (flags set by the one loader) of (epoch, wk_x100, 5h_x100 or '-', wk_reset or '-', 5h_reset or '-')."""
    text = "".join("%s %s %s %s %s\n" % row for row in rows)
    return [r for _, r in MOD.classify_history(text.encode())]


def flat_buckets(t1: int, t2: int, usd: float = 1.0) -> dict:
    """{bucket: features}: `usd` of sonnet other $ in every 5-min bucket of [t1, t2)."""
    out = {}
    for b in range(t1 // 300, t2 // 300):
        v = [0.0] * MOD.UNIT_FEATURES
        v[SONNET_OTHER] = usd
        out[b] = v
    return out


class SegmentTest(unittest.TestCase):
    def points(self, chains) -> list:
        return [[(s.start, s.end, s.points) for s in chain] for chain in chains]

    def test_steps_to_steps_in_one_chain(self) -> None:
        rows = history((T0, 100, 100, RWE, R5), (T0 + 600, 200, 300, RWE, R5), (T0 + 1200, 200, 300, RWE, R5),
                       (T0 + 1800, 300, 500, RWE, R5), (T0 + 2400, 500, 500, RWE, R5), (T0 + 3000, 500, 900, RWE, R5))
        self.assertEqual(self.points(MOD.limit_segments(rows, "wk")), [[(T0 + 600, T0 + 1800, 1.0), (T0 + 1800, T0 + 2400, 2.0)]])
        self.assertEqual(self.points(MOD.limit_segments(rows, "5h")), [[(T0 + 600, T0 + 1800, 2.0), (T0 + 1800, T0 + 3000, 4.0)]])

    def test_a_gap_breaks_the_chain(self) -> None:
        gap = MOD.BURN_MAX_GAP + 1
        rows = history((T0, 100, 1, RWE, R5), (T0 + 600, 200, 1, RWE, R5), (T0 + 1200, 300, 1, RWE, R5),
                       (T0 + 1200 + gap, 400, 1, RWE, R5),                              # a step after the gap: not observed
                       (T0 + 1800 + gap, 500, 1, RWE, R5), (T0 + 2400 + gap, 600, 1, RWE, R5))
        self.assertEqual(self.points(MOD.limit_segments(rows, "wk")),
                         [[(T0 + 600, T0 + 1200, 1.0)], [(T0 + 1800 + gap, T0 + 2400 + gap, 1.0)]])

    def test_no_segment_across_a_rollover(self) -> None:
        rows = history((T0, 100, 200, RWE, R5), (T0 + 600, 200, 300, RWE, R5), (T0 + 1200, 300, 400, RWE, R5),
                       (T0 + 1800, 400, 500, RWE, R5 + 18000),                          # a new 5h window: no 5h segment across
                       (T0 + 2400, 500, 600, RWE, R5 + 18000), (T0 + 3000, 600, 700, RWE, R5 + 18000),
                       (T0 + 3600, 700, 800, RWE + 604800, R5 + 18000),                 # a new weekly window
                       (T0 + 4200, 800, 900, RWE + 604800, R5 + 18000), (T0 + 4800, 900, 1000, RWE + 604800, R5 + 18000))
        self.assertEqual(self.points(MOD.limit_segments(rows, "5h")), [[(T0 + 600, T0 + 1200, 1.0)],
                                                                        [(T0 + 2400, T0 + 3000, 1.0), (T0 + 3000, T0 + 3600, 1.0),
                                                                         (T0 + 3600, T0 + 4200, 1.0), (T0 + 4200, T0 + 4800, 1.0)]])
        self.assertEqual(self.points(MOD.limit_segments(rows, "wk")), [[(T0 + 600, T0 + 1200, 1.0), (T0 + 1200, T0 + 1800, 1.0),
                                                                        (T0 + 1800, T0 + 2400, 1.0), (T0 + 2400, T0 + 3000, 1.0)],
                                                                       [(T0 + 4200, T0 + 4800, 1.0)]])

    def test_an_unknown_five_hour_reset_gives_no_five_hour_segment(self) -> None:
        rows = history(*((T0 + i * 600, 100 * i, 100 * i, RWE, "-") for i in range(6)))
        self.assertEqual(MOD.limit_segments(rows, "5h"), [])
        self.assertEqual(len(MOD.limit_segments(rows, "wk")[0]), 4)

    def test_a_segment_ending_at_the_cap_is_dropped(self) -> None:
        rows = history((T0, 9700, 1, RWE, R5), (T0 + 600, 9800, 1, RWE, R5), (T0 + 1200, 9900, 1, RWE, R5),
                       (T0 + 1800, 10000, 1, RWE, R5), (T0 + 2400, 10000, 1, RWE, R5))
        self.assertEqual(self.points(MOD.limit_segments(rows, "wk")), [[(T0 + 600, T0 + 1200, 1.0)]])

    def test_a_credited_reset_breaks_the_chain(self) -> None:
        rows = [(T0 + i * 600, 1000 + 100 * i, 1, RWE, R5) for i in range(5)]               # 10 % .. 14 %
        rows += [(T0 + (5 + i) * 600, 100 * i, 1, RWE, R5) for i in range(6)]               # a manual reset to 0 that stays
        segs = self.points(MOD.limit_segments(history(*rows), "wk"))
        self.assertEqual(len(segs), 2)
        self.assertTrue(all(s[1] <= T0 + 4 * 600 for s in segs[0]))
        self.assertEqual(segs[1][0], (T0 + 6 * 600, T0 + 7 * 600, 1.0))                      # the first step after the reset is a start

    def test_a_stale_row_breaks_the_chain(self) -> None:
        rows = history((T0, 100, 1, RWE, R5), (T0 + 600, 200, 1, RWE, R5), (T0 + 1200, 300, 1, RWE, R5),
                       (T0 + 1500, 200, 1, RWE, R5),                                    # a dip (returns at once)
                       (T0 + 1800, 400, 1, RWE, R5), (T0 + 2400, 500, 1, RWE, R5), (T0 + 3000, 600, 1, RWE, R5))
        self.assertTrue(rows[3].stale)
        self.assertEqual(self.points(MOD.limit_segments(rows, "wk")), [[(T0 + 600, T0 + 1200, 1.0)], [(T0 + 2400, T0 + 3000, 1.0)]])

    def test_known_window_until_and_since(self) -> None:
        rows = history(*((T0 + i * 600, 100 * i, 1, RWE, R5) for i in range(8)))
        all_segments = [s.start for chain in MOD.limit_segments(rows, "wk") for s in chain]
        self.assertEqual(all_segments, [T0 + i * 600 for i in range(1, 7)])
        known = MOD.limit_segments(rows, "wk", excluded=[(T0 + 2000, T0 + 2300)])          # overlaps the segment 1800-2400 only
        self.assertEqual([[s.start for s in c] for c in known], [[T0 + 600, T0 + 1200], [T0 + 2400, T0 + 3000, T0 + 3600]])
        self.assertEqual([s.end for c in MOD.limit_segments(rows, "wk", until=T0 + 3000) for s in c][-1], T0 + 3000)
        self.assertEqual([s.start for c in MOD.limit_segments(rows, "wk", since=T0 + 1800) for s in c][0], T0 + 1800)

    def test_blocks(self) -> None:
        x = [0.0] * MOD.UNIT_FEATURES
        x[SONNET_OTHER] = 1.0
        seg = lambda i, p: (MOD.Segment(T0 + i * 600, T0 + (i + 1) * 600, p), list(x))
        chains = [[seg(0, 4.0), seg(1, 4.0), seg(2, 3.0), seg(3, 6.0), seg(4, 5.0), seg(5, 2.0)],   # 11 | 11 + the tail 2
                  [seg(10, 3.0), seg(11, 3.0)]]                                            # 6 < 10: no block
        blocks = MOD.segment_blocks(chains, 10.0)
        self.assertEqual([(b.start, b.end, b.points) for b in blocks], [(T0, T0 + 1800, 11.0), (T0 + 1800, T0 + 3600, 13.0)])
        self.assertEqual(blocks[1].features[SONNET_OTHER], 3.0)
        self.assertEqual(blocks[0].day, T0 // 86400)

    def test_a_segment_without_tokens_splits_the_chain(self) -> None:
        rows = history(*((T0 + i * 600, 100 * i, 1, RWE, R5) for i in range(6)))
        buckets = flat_buckets(T0, T0 + 6000)
        for b in range(T0 // 300 + 4, T0 // 300 + 8):                                     # 1200 .. 2400: no tokens
            del buckets[b]
        chains = MOD.feature_chains(MOD.limit_segments(rows, "wk"), buckets)
        self.assertEqual([[seg.start for seg, _ in c] for c in chains], [[T0 + 600], [T0 + 2400]])
        self.assertAlmostEqual(chains[0][0][1][SONNET_OTHER] * 1, 2.0)                    # two buckets of $1


def synthetic_blocks(alpha: float, multipliers, days: int = 20, per_day: int = 8, noise: float = 0.02, seed: int = 3,
                     high_factor: float = 1.0) -> list:
    """5h blocks whose points = 0.9 * U(alpha, multipliers) x (1 + noise); every family's cache-read and other $ vary at random
    (fable a smaller share), and so does the high-effort share of a block; `high_factor` = the extra burn of the high-effort
    part (the effort diagnostic)."""
    rnd = random.Random(seed)
    out = []
    for d in range(days):
        for i in range(per_day):
            f = [0.0] * MOD.UNIT_FEATURES
            u = 0.0
            high = rnd.uniform(0.05, 0.95)
            for fam in range(len(MOD.UNIT_FAMILIES)):
                share = rnd.uniform(0, 1) * (0.3 if MOD.UNIT_FAMILIES[fam] == "fable" else 1.0)
                for e in (0, 1):
                    part = share * (high if e == 0 else 1 - high)
                    read, other = part * rnd.uniform(2, 8), part * rnd.uniform(1, 4)
                    f[(fam * 2 + e) * 2] += read
                    f[(fam * 2 + e) * 2 + 1] += other
                    u += multipliers[fam] * (alpha * read + other) * (high_factor if e == 0 else 1.0)
            t = T0 + d * 86400 + i * 3600
            out.append(MOD.Block(t, t + 3000, t // 86400, 0.9 * u * (1 + rnd.gauss(0, noise)), tuple(f)))
    return out


def fam(name: str) -> int:
    return MOD.UNIT_FAMILIES.index(name)


class FitTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        m = [1.0] * len(MOD.UNIT_FAMILIES)
        m[fam("fable")] = 3.0
        cls.truth_m = m
        cls.fit = MOD.unit_fit(synthetic_blocks(0.2, m))

    def test_recovers_alpha_and_the_fable_multiplier(self) -> None:
        fit = self.fit
        self.assertTrue(fit.accepted, fit.reason)
        self.assertEqual(fit.unit.name, "U")
        self.assertAlmostEqual(fit.alpha, 0.2, delta=0.03)
        self.assertLess(fit.alpha_ci[0], 0.2 + 0.01)
        self.assertLess(fit.alpha_ci[1], 1)
        self.assertAlmostEqual(fit.unit.multipliers[fam("fable")], 3.0, delta=0.2)
        self.assertAlmostEqual(fit.k_5h, 0.9, delta=0.05)
        self.assertLess(fit.loo_u, (1 - MOD.UNIT_ACCEPT_LOO) * fit.loo_usd)

    def test_the_gate_applies_only_fable(self) -> None:
        m = self.fit.multipliers
        self.assertEqual(set(m), {"opus", "haiku", "fable"})                                # sonnet is the reference
        self.assertEqual({k: v["applied"] for k, v in m.items()}, {"opus": False, "haiku": False, "fable": True})
        self.assertEqual((m["opus"]["used"], m["haiku"]["used"]), (1.0, 1.0))
        self.assertGreater(m["fable"]["ci"][0], 1 + MOD.UNIT_GATE_CI)
        self.assertEqual(m["fable"]["used"], round(self.fit.unit.multipliers[fam("fable")], 3))      # the gated fit; `value` = all free
        self.assertEqual(self.fit.unit.multipliers[fam("opus")], 1.0)

    def test_a_multiplier_inside_the_band_stays_one(self) -> None:
        m = [1.0] * len(MOD.UNIT_FAMILIES)
        m[fam("opus")] = 1.06
        fit = MOD.unit_fit(synthetic_blocks(0.2, m))
        self.assertFalse(fit.multipliers["opus"]["applied"], fit.multipliers)
        self.assertEqual(fit.unit.multipliers, (1.0,) * len(MOD.UNIT_FAMILIES))

    def test_a_family_without_data_stays_one(self) -> None:
        blocks = []
        for b in synthetic_blocks(0.2, self.truth_m):
            f = list(b.features)
            for k in range(4):
                f[fam("haiku") * 4 + k] = 0.0
            blocks.append(MOD.Block(b.start, b.end, b.day, b.points, tuple(f)))
        fit = MOD.unit_fit(blocks)
        self.assertEqual(fit.multipliers["haiku"]["value"], 1.0)
        self.assertFalse(fit.multipliers["haiku"]["applied"])

    def test_plain_dollars_when_u_does_not_win(self) -> None:
        fit = MOD.unit_fit(synthetic_blocks(1.0, [1.0] * len(MOD.UNIT_FAMILIES)))
        self.assertFalse(fit.accepted)
        self.assertEqual(fit.unit, MOD.PLAIN_USD)
        self.assertIn("LOO of U", fit.reason)
        self.assertIn("alpha's CI", fit.reason)
        self.assertEqual({k: v["used"] for k, v in fit.multipliers.items()}, {"opus": 1.0, "haiku": 1.0, "fable": 1.0})

    def test_too_little_data(self) -> None:
        fit = MOD.unit_fit(synthetic_blocks(0.2, self.truth_m, days=3))
        self.assertFalse(fit.accepted)
        self.assertEqual(fit.unit, MOD.PLAIN_USD)
        self.assertIn("too little 5h data", fit.reason)
        self.assertIsNone(fit.alpha)

    def test_deterministic(self) -> None:
        self.assertEqual(MOD.unit_fit(synthetic_blocks(0.2, self.truth_m)), self.fit)
        self.assertEqual(MOD.unit_json(self.fit, None), MOD.unit_json(MOD.unit_fit(synthetic_blocks(0.2, self.truth_m)), None))

    def test_effort_diagnostic(self) -> None:
        effort = MOD.effort_diagnostic(synthetic_blocks(1.0, [1.0] * 4, high_factor=1.5), MOD.PLAIN_USD)
        self.assertAlmostEqual(effort["ratio"], 1.5, delta=0.1)
        self.assertLess(effort["ci"][0], effort["ratio"])
        self.assertGreater(effort["ci"][0], 1.2)
        self.assertAlmostEqual(effort["high_share"], 0.5, delta=0.1)
        only_high = [MOD.Block(b.start, b.end, b.day, b.points, tuple(x if (i // 2) % 2 == 0 else 0.0 for i, x in enumerate(b.features)))
                     for b in synthetic_blocks(1.0, [1.0] * 4)]
        self.assertIsNone(MOD.effort_diagnostic(only_high, MOD.PLAIN_USD))

    def test_the_report_lines(self) -> None:
        text = "\n".join(MOD.unit_lines(self.fit, None, None))
        self.assertIn("alpha (cache read vs the price table) 0.", text)
        self.assertRegex(text, r"fable \d\.\d\d \(\d\.\d\d\.\.\d\.\d\d\) applied: \d\.\d\d")
        self.assertRegex(text, r"opus \d\.\d\d \(\d\.\d\d\.\.\d\.\d\d\) stays 1")
        self.assertIn("-> accepted", text)
        self.assertIn("effort diagnostic (not part of the unit): not evaluated", text)


class UnitArithmeticTest(unittest.TestCase):
    def test_plain_dollars_are_the_record_cost(self) -> None:
        record = [0, 1.2345, "opus-5-5", 10, 20, 30, 40, 0, 0, 15]
        self.assertEqual(MOD.message_u(record, MOD.PLAIN_USD), 1.2345)

    def test_u_of_a_message(self) -> None:
        record = [0, 0.0, "fable-5-2", 1000000, 1000000, 1000000, 3000000, 0, 0, 1000000]   # 1 M of each type (5m = 2 M)
        m = [1.0] * 4
        m[fam("fable")] = 4.0
        unit = MOD.Unit(0.1, tuple(m), "U")
        p = MOD.DEFAULT_PRICE                                                                # Fable's base
        self.assertAlmostEqual(MOD.message_u(record, unit), 4.0 * (0.1 * p[2] + p[0] + p[1] + 2 * p[3] + p[4]))
        self.assertEqual(MOD.family_index("claude-opus-5-5"), fam("opus"))
        self.assertEqual(MOD.family_index("something-new"), fam("sonnet"))

    def test_unit_buckets_keep_family_effort_and_type(self) -> None:
        tmp = Path(tempfile.mkdtemp(prefix="hsl-unit-test-"))
        try:
            path = tmp / "tokens"
            path.write_text('{"t":%d,"ts":"x","model":"haiku-5-5","effort":"medium","speed":"standard","msgs":1,"input":0,'
                            '"output":0,"cache_read":1000000,"cache_write_5m":0,"cache_write_1h":0,"thinking":0}\n' % T0)
            v = MOD.unit_buckets([str(path)])[T0 // 300]
            self.assertAlmostEqual(v[(fam("haiku") * 2 + 1) * 2], MOD.price_for("haiku-5-5")[2])  # medium effort, cache read $
            self.assertEqual(sum(v), v[(fam("haiku") * 2 + 1) * 2])
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


def scale_axes(t1: int, days: int, k_wk: float = 0.1) -> tuple[list, dict]:
    """A weekly series of `days` days from t1: $1 of sonnet tokens in every bucket of 08-18 UTC, the weekly level = k_wk % per $
    in whole points (from 0 in every weekly window), a history row every 10 min with no 5h level."""
    rows, buckets, cum = [], {}, 0.0
    for t in range(t1, t1 + days * 86400, 300):
        if (t - t1) % (7 * 86400) == 0:
            cum = 0.0
        if 8 <= t % 86400 // 3600 < 18:
            v = [0.0] * MOD.UNIT_FEATURES
            v[SONNET_OTHER] = 1.0
            buckets[t // 300] = v
            cum += k_wk
        if t % 600 == 0:
            r5 = t // 18000 * 18000 + 18000
            rows.append((t + 299, int(cum) * 100, "-", t1 + 7 * 86400 * (1 + (t - t1) // (7 * 86400)), r5))
    return history(*rows), buckets


class ScaleTest(unittest.TestCase):
    def test_k_wk_over_several_weeks(self) -> None:
        rows, buckets = scale_axes(T0 - 20 * 86400, 20)
        scale = MOD.unit_scale(rows, buckets, MOD.PLAIN_USD, [])
        self.assertGreaterEqual(scale.wk_points, MOD.UNIT_KWK_MIN_POINTS)
        self.assertAlmostEqual(scale.k_wk, 0.1, delta=0.005)
        self.assertGreater(scale.days, 7)
        self.assertLessEqual(scale.days, MOD.UNIT_KWK_DAYS + 1)
        self.assertIsNone(scale.rho)                                                       # no 5h levels in this series

    def test_under_fifty_points_there_is_no_k_wk(self) -> None:
        rows, buckets = scale_axes(T0 - 4 * 86400, 4)                                      # 4 days x $120 x 0.1 = 48 points
        scale = MOD.unit_scale(rows, buckets, MOD.PLAIN_USD, [])
        self.assertLess(scale.wk_points, MOD.UNIT_KWK_MIN_POINTS)
        self.assertIsNone(scale.k_wk)

    def test_the_unit_changes_the_scale(self) -> None:
        rows, buckets = scale_axes(T0 - 20 * 86400, 20)
        half = MOD.Unit(1.0, tuple(0.5 for _ in MOD.UNIT_FAMILIES), "U")                  # every family m = 0.5: U = $ / 2
        self.assertAlmostEqual(MOD.unit_scale(rows, buckets, half, []).k_wk, 0.2, delta=0.01)

    def test_rho(self) -> None:
        rows = [(T0 + i * 600, 100 * i, 300 * i, RWE, R5) for i in range(30)]           # 5h = 3 x wk
        scale = MOD.unit_scale(history(*rows), flat_buckets(T0, T0 + 30 * 600), MOD.PLAIN_USD, [])
        self.assertAlmostEqual(scale.rho, 3.0)
        self.assertEqual(scale.rho_points, (84.0, 28.0))
        rows[15:] = [(T0 + i * 600, 100 * i, 300 * (i - 14), RWE, R5 + 18000) for i in range(15, 30)]   # a 5h rollover inside:
        # the step across it is the new window's level (3 points), so the sum stays
        scale = MOD.unit_scale(history(*rows), flat_buckets(T0, T0 + 30 * 600), MOD.PLAIN_USD, [])
        self.assertAlmostEqual(scale.rho_points[0], 84.0)


class KnownOutsideTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="hsl-unit-test-"))

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_the_file_format(self) -> None:
        path = self.tmp / "known-outside.json"
        path.write_text(json.dumps({"windows": [
            {"start": "2026-11-12T04:00:00Z", "end": "2026-11-12T09:00:00Z", "reason": "own server, since stopped"},
            {"start": "2026-11-12T09:00:00Z", "end": "2026-11-12T08:00:00Z", "reason": "end before start"},
            {"start": "not a time", "end": "2026-11-12T08:00:00Z"}, "not an object"]}))
        windows = MOD.read_known_outside(str(path))
        self.assertEqual(windows, [MOD.KnownWindow(1794456000, 1794474000, "own server, since stopped")])
        self.assertEqual(sorted(MOD.known_hours(windows)), list(range(1794456000 // 3600, 1794474000 // 3600)))
        self.assertEqual(MOD.read_known_outside(str(self.tmp / "missing.json")), [])
        (self.tmp / "bad.json").write_text("{")
        self.assertEqual(MOD.read_known_outside(str(self.tmp / "bad.json")), [])


class DailyRunTest(unittest.TestCase):
    """The daily run in a fake home: a weekly series of 20 days written as the raw axes, no transcripts."""

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="hsl-unit-daily-test-"))
        self.home = self.tmp / "home"
        self.state = self.home / ".local/state/harness-status-line" / ACCOUNT
        self.state.mkdir(parents=True)
        (self.home / ".claude/projects").mkdir(parents=True)
        self.now = int(time.time())

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write_axes(self, days: int) -> None:
        t1 = (self.now - days * 86400) // 86400 * 86400
        rows, buckets = scale_axes(t1, days)
        (self.state / "history").write_text("".join("%d %d - %d %d\n" % (r.t, r.wk, r.wk_reset, r.five_reset) for r in rows))
        (self.state / "tokens").write_text("".join(
            '{"t":%d,"ts":"x","model":"sonnet-5-5","effort":"high","speed":"standard","msgs":1,"input":0,"output":100000,'
            '"cache_read":0,"cache_write_5m":0,"cache_write_1h":0,"thinking":0}\n' % (b * 300) for b in sorted(buckets)))   # $1 each

    def run_analyzer(self) -> dict:
        env = {k: v for k, v in os.environ.items() if k not in ("HSL_HOME", "CLAUDE_CONFIG_DIR")}
        env.update(HOME=str(self.home), TZ="UTC")
        subprocess.run([sys.executable, "-I", str(ANALYZER), "--account", ACCOUNT], env=env, capture_output=True, text=True,
                       timeout=600, check=True)
        return json.loads((self.state / "profile.json").read_text())

    def test_the_scale_is_k_wk_and_the_unit_block_is_written(self) -> None:
        self.write_axes(20)
        summary = self.run_analyzer()
        unit = summary["unit"]
        self.assertEqual(unit["used"], "$")                                                 # no 5h data: plain $
        self.assertIn("too little 5h data", unit["reason"])
        self.assertAlmostEqual(unit["k_wk"], 0.1, delta=0.005)
        self.assertEqual(summary["scale_unit"], "$")
        self.assertEqual(summary["scale_pct_per_unit"], unit["k_wk"])
        self.assertTrue(summary["calibration"].startswith("multi-week:"), summary["calibration"])
        self.assertEqual(float((self.state / "profile").read_text().split()[1]), round(unit["k_wk"], 6))
        for key in ("alpha", "multipliers", "rho", "k_wk", "loo_u", "loo_usd", "accepted", "fit_days", "blocks"):
            self.assertIn(key, unit)
        cal = json.loads((self.state / "analyze-state.json").read_text())["cal"]
        self.assertEqual((cal["unit"], cal["basis"]), ("$", "multi-week"))

    def test_under_fifty_points_the_previous_scale_is_kept(self) -> None:
        self.write_axes(3)
        (self.state / "analyze-state.json").write_text(json.dumps({"cal": {"scale": 0.0777, "at": 1, "unit": "$", "basis": "multi-week"}}))
        summary = self.run_analyzer()
        self.assertIsNone(summary["unit"]["k_wk"])
        self.assertEqual(summary["scale_pct_per_unit"], 0.0777)
        self.assertTrue(summary["calibration"].startswith("previous calibration"), summary["calibration"])

    def test_a_previous_scale_of_another_unit_is_not_kept(self) -> None:
        self.write_axes(3)
        (self.state / "analyze-state.json").write_text(json.dumps({"cal": {"scale": 0.0777, "at": 1, "unit": "U", "basis": "multi-week"}}))
        summary = self.run_analyzer()
        self.assertNotEqual(summary["scale_pct_per_unit"], 0.0777)

    def test_known_windows_are_reported_and_skipped(self) -> None:
        self.write_axes(20)
        start = (self.now - 2 * 86400) // 86400 * 86400 + 8 * 3600
        known = {"windows": [{"start": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(start)),
                              "end": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(start + 5 * 3600)), "reason": "own server"}]}
        (self.state / "known-outside.json").write_text(json.dumps(known))
        summary = self.run_analyzer()
        windows = summary["outside_use"]["known_windows"]
        self.assertEqual([w["reason"] for w in windows], ["own server"])
        self.assertEqual(windows[0]["start"], MOD.utc_text(start))
        mod = load_analyzer(self.home)
        data = mod.burn_pairs()
        self.assertFalse(any(start // 3600 <= r[0] * 24 + r[1] < start // 3600 + 5 for r in data.rows))
        self.assertGreaterEqual(data.flagged, 5)
        self.assertEqual(json.loads((self.state / "known-outside.json").read_text()), known)  # read, never rewritten


if __name__ == "__main__":
    unittest.main()
