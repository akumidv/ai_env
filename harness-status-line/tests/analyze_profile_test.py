#!/usr/bin/env python3
"""Tests for the profile the daily analysis of shared/statusline-analyze.py writes: python3 tests/analyze_profile_test.py

Slice 3 of docs/analysis-model-a2.md: the profile is flat (line 3 `- - -`, line 4 168 x 100, line 5 168 x 1, line 6 `flat`,
line 8 168 x 0), the scale, the load and the work base are no longer weighted by hour factors, profile.json sums cost by the
registered windows of hypothesis.json (`*_by_window`) and carries a slim `burn_factors`; both files are written atomically. The
profile stays flat until a window is promoted (R1 slice 5; the `modes` shape is tested in tests/analyze_hypothesis_test.py).
Every test runs in a fake HOME under a temp folder (honours TMPDIR) with a synthetic transcript; nothing of the live
~/.claude or ~/.local/state/harness-status-line is read or written. `derive_hourly` stays as an exploratory function only.
"""
import contextlib
import importlib.util
import io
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
from unittest import mock

HERE = Path(__file__).resolve().parent
ANALYZER = HERE.parent / "shared" / "statusline-analyze.py"
ACCOUNT = "api.anthropic.com"
WINDOW_IDS = ["pub-wkday-13-19", "pub-weekend", "pub-wkday-00-08", "wkday-normal"]   # the seeds, then the control
OUTPUT_TOKENS = 100000            # per message; opus-5-5 at $20 / 1M output tokens -> $2.00
MESSAGES = 3
WK_X100 = 1000                    # the overriding weekly level: 10 %


def load_analyzer(home: Path):
    """The analyzer module with HOME = `home` (the module computes its state paths at import)."""
    old = os.environ.get("HOME")
    os.environ["HOME"] = str(home)
    try:
        spec = importlib.util.spec_from_file_location("statusline_analyze_profile_under_test", ANALYZER)
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module                                              # dataclasses look the module up by name
        spec.loader.exec_module(module)
    finally:
        os.environ["HOME"] = old
    return module


def iso(epoch: float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(epoch))


class ProfileCase(unittest.TestCase):
    """A fake home with one transcript of MESSAGES answers in the last hours (each $2.00) and the daily run's inputs."""

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="hsl-profile-test-"))
        self.home = self.tmp / "home"
        self.state = self.home / ".local/state/harness-status-line" / ACCOUNT
        self.state.mkdir(parents=True)
        self.now = int(time.time())
        lines = []
        for i in range(MESSAGES):
            t = self.now // 3600 * 3600 - (i + 1) * 3600 + 600                                      # three full hours before this one
            lines.append({"type": "user", "timestamp": iso(t - 20), "message": {"role": "user", "content": "hi"}})
            lines.append({"type": "assistant", "timestamp": iso(t), "message": {
                "id": "m%d" % i, "model": "claude-opus-5-5", "usage": {"output_tokens": OUTPUT_TOKENS, "input_tokens": 0}}})
        transcript = self.home / ".claude/projects/p/s1.jsonl"
        transcript.parent.mkdir(parents=True)
        transcript.write_text("".join(json.dumps(x) + "\n" for x in lines))
        self.reset = self.now + 3 * 86400                                                           # the week began 4 days ago

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def args(self) -> list[str]:
        return ["--account", ACCOUNT, "--wk-x100", str(WK_X100), "--reset", str(self.reset)]

    def profile_lines(self) -> list[str]:
        return (self.state / "profile").read_text().split("\n")[:-1]


class ProfileTextTest(unittest.TestCase):
    def test_flat_shape(self) -> None:
        mod = load_analyzer(Path(tempfile.gettempdir()) / "hsl-profile-test-no-home")
        text = mod.profile_text(" ".join(["7"] * 168), "5000", 1700000000, 1.25, 14.0)
        self.assertTrue(text.endswith("\n"))
        lines = text.split("\n")[:-1]
        self.assertEqual(len(lines), 8)
        self.assertEqual(lines[0], "1700000000 1.250000 14.0")
        self.assertEqual(lines[1], " ".join(["7"] * 168))
        self.assertEqual(lines[2], "- - -")
        self.assertEqual(lines[3].split(), ["100"] * 168)
        self.assertEqual(lines[4], "1" * 168)
        self.assertEqual(lines[5], "flat")
        self.assertEqual(lines[6], "5000")
        self.assertEqual(lines[7].split(), ["0"] * 168)

    def test_unknown_scale_load_and_work(self) -> None:
        mod = load_analyzer(Path(tempfile.gettempdir()) / "hsl-profile-test-no-home")
        lines = mod.profile_text("-", "-", 5, None, 0.5).split("\n")
        self.assertEqual((lines[0], lines[1], lines[6]), ("5 - 0.5", "-", "-"))


class DailyRunTest(ProfileCase):
    def run_analyzer(self) -> str:
        env = {k: v for k, v in os.environ.items() if k not in ("HSL_HOME", "CLAUDE_CONFIG_DIR")}
        env.update(HOME=str(self.home), TZ="UTC")
        return subprocess.run([sys.executable, "-I", str(ANALYZER), *self.args()], env=env, capture_output=True, text=True,
                              timeout=300, check=True).stdout

    def test_the_daily_run_writes_the_flat_profile(self) -> None:
        self.run_analyzer()
        lines = self.profile_lines()
        self.assertEqual(len(lines), 8)
        self.assertEqual(lines[2:6], ["- - -", " ".join(["100"] * 168), "1" * 168, "flat"])
        self.assertEqual(lines[7], " ".join(["0"] * 168))
        updated, scale, coverage = lines[0].split()
        self.assertEqual(float(scale), round(WK_X100 / 100.0 / (MESSAGES * 2.0), 6))        # 10 % / $6: every hour weighs 1
        self.assertEqual(len(lines[1].split()), 168)
        self.assertTrue(all(x.isdigit() for x in lines[1].split()))
        self.assertTrue(lines[6].isdigit())

    def test_profile_json_sums_by_window_and_has_a_slim_burn_factors(self) -> None:
        self.run_analyzer()
        summary = json.loads((self.state / "profile.json").read_text())
        self.assertEqual([k for k in json.dumps(summary).split('"') if re.search(r"_by_mode\b", k)], [])   # not *_by_model
        self.assertEqual(list(summary["cost_usd_by_window"]), WINDOW_IDS)
        self.assertAlmostEqual(sum(summary["cost_usd_by_window"].values()), MESSAGES * 2.0, places=2)
        self.assertEqual(list(summary["cost_usd_per_hour_by_window"]), WINDOW_IDS)
        self.assertEqual(list(summary["output_tokens_per_hour_by_window"]), WINDOW_IDS)
        model = summary["models"]["opus-5-5"]
        self.assertEqual(list(model["cost_usd_by_window"]), WINDOW_IDS)
        self.assertAlmostEqual(sum(model["cost_usd_by_window"].values()), MESSAGES * 2.0, places=2)
        factors = summary["burn_factors"]
        self.assertEqual(set(factors), {"shape", "promoted", "limit", "unit", "candidates", "detail"})
        self.assertEqual((factors["shape"], factors["promoted"], factors["limit"], factors["detail"]), ("flat", [], "5h", "hypothesis.json"))
        self.assertEqual(list(factors["candidates"]), WINDOW_IDS[:3])
        for c in factors["candidates"].values():
            self.assertEqual(set(c), {"verdict", "gate_verdict", "index", "ci", "profile_index", "mode", "wk_index",
                                      "promoted_since", "fail_streak"})
            self.assertEqual((c["verdict"], c["gate_verdict"]), ("collecting", "collecting"))   # no limit history at all
            self.assertEqual((c["profile_index"], c["promoted_since"], c["fail_streak"]), (None, None, 0))
        hypotheses = json.loads((self.state / "hypothesis.json").read_text())
        self.assertEqual([c["id"] for c in hypotheses["candidates"]], WINDOW_IDS[:3])

    def test_no_temp_file_is_left(self) -> None:
        self.run_analyzer()
        names = sorted(p.name for p in self.state.iterdir())
        self.assertEqual([n for n in names if n.endswith(".tmp") or n.rsplit(".", 1)[-1].isdigit()], [], names)
        self.assertIn("profile", names)
        self.assertIn("profile.json", names)


class AtomicWriteTest(ProfileCase):
    def test_profile_and_profile_json_go_through_atomic_write(self) -> None:
        mod = load_analyzer(self.home)
        out = io.StringIO()
        with mock.patch.object(mod, "atomic_write", wraps=mod.atomic_write) as write, \
                mock.patch.object(sys, "argv", ["statusline-analyze.py", *self.args()]), contextlib.redirect_stdout(out):
            mod.analyze_account()
        targets = [c.args[0] for c in write.call_args_list]
        self.assertEqual(targets.count(mod.OUT), 1)
        self.assertEqual(targets.count(mod.OUT + ".json"), 1)                                 # once: the hypotheses no longer read it back
        self.assertEqual(targets.count(mod.HYPOTHESIS), 1)
        self.assertEqual(json.loads((self.state / "profile.json").read_text())["burn_factors"]["shape"], "flat")


class ExploratoryTest(unittest.TestCase):
    """derive_hourly is kept for docs/analyses/hour-lambda.py only; the profile path does not use it."""

    def setUp(self) -> None:
        self.mod = load_analyzer(Path(tempfile.gettempdir()) / "hsl-profile-test-no-home")

    def test_no_mode_map_or_factor_grid_is_left_in_the_module(self) -> None:
        for name in ("MODEMAP", "mode_of", "default_mode_of", "mode_factors_of", "analyze_factors", "GRIDS"):
            self.assertFalse(hasattr(self.mod, name), name)

    def test_too_few_pairs_give_nothing(self) -> None:
        self.assertIsNone(self.mod.derive_hourly([{"lim": "wk", "yn": 1.0, "cs": {10: 5.0}, "day": 0}]))

    def test_a_fast_afternoon_shows_in_the_hour_factors(self) -> None:
        """One weekly pair per hour of the week, $10 each; weekday hours 13-18 UTC burn twice as fast."""
        pairs = []
        for slot in range(self.mod.SLOTS):
            hour, _, weekend = self.mod._dh(slot)
            pairs.append({"lim": "wk", "cs": {slot: 10.0}, "day": slot // 24, "yn": 20.0 if not weekend and 13 <= hour < 19 else 10.0})
        res = self.mod.derive_hourly(pairs)
        self.assertEqual(set(res), {"hourly_x100", "mode_factors", "windows_utc", "hourly_factor_utc"})
        weekday = next(s for s in range(self.mod.SLOTS) if not self.mod._dh(s)[2])     # the first weekday slot of the week
        afternoon, morning = res["hourly_x100"][weekday - weekday % 24 + 15], res["hourly_x100"][weekday - weekday % 24 + 10]
        self.assertGreater(afternoon, morning * 1.3)


if __name__ == "__main__":
    unittest.main()
