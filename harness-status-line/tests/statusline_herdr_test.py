#!/usr/bin/env python3
"""Tests for the in-Herdr mode of claude/statusline-command.sh: python3 tests/statusline_herdr_test.py

Every run uses a temp folder (honours TMPDIR) with a fake HOME (a copy of shared/hsl-lib.sh, a synthetic `conn`
profile, synthetic transcripts), HSL_RT_BASE / HSL_RT_COLLECT pointing into it and a synthetic stdin JSON with
rate_limits. The live ~/.claude, real transcripts and the real caches (/tmp/claude-sl-$UID, /tmp/hsl-$UID,
~/.local/state/harness-status-line) are never touched; no analyzer is installed in the fake home, so nothing runs
in the background.

The time-of-day mode (icon, `burn`, `next`) is shown only for a profile whose line 6 is `modes` (docs/analysis-model-a2.md,
slice 2); the profile cases below write a synthetic profile into the fake home's account folder, and the `analyzers_*` cases the
profile exactly as the analyzer writes it (flat, or with promoted windows: R1 slice 5).
"""
import importlib.util
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPT = HERE.parent / "claude" / "statusline-command.sh"
LIB = HERE.parent / "shared" / "hsl-lib.sh"
ANALYZER = HERE.parent / "shared" / "statusline-analyze.py"    # imported only for its profile writer, never installed or run
ANSI = re.compile(r"\x1b\[[0-9;]*m")
MODE_ICON = {"mode-eco": "❄", "mode-peak": "🔥"}
ANY_ICON = ("❄", "◆", "🔥")
SUMMARY_IDS = ["burn", "next", "work", "spd", "five", "wk", "forecast"]
NO_MODE_IDS = [i for i in SUMMARY_IDS if i not in ("burn", "next")]
TONES = {"none", "dim", "good", "cool", "warn", "bad", "mode-eco", "mode-normal", "mode-peak"}
HERDR_ENV = ("HC_TERMINAL_SOCKET", "HC_TERMINAL_ID", "HSL_FULL", "CLAUDE_CONFIG_DIR", "OUT_TTL")


def iso(epoch: float) -> str:
    """UTC timestamp in the transcript format (milliseconds, Z)."""
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(epoch))


def write_transcript(path: Path, now: int) -> None:
    """A user prompt and one 500-token answer 10 s later, 30 s ago: 50 t/s, prompt cache 5 min."""
    path.parent.mkdir(parents=True, exist_ok=True)
    lines = [
        {"type": "user", "timestamp": iso(now - 40), "message": {"role": "user", "content": "hi"}},
        {"type": "assistant", "timestamp": iso(now - 30),
         "message": {"id": "m1", "usage": {"output_tokens": 500, "input_tokens": 10}}},
    ]
    path.write_text("".join(json.dumps(x) + "\n" for x in lines))


class StatuslineHerdrTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="hsl-herdr-test-"))
        self.home = self.tmp / "home"
        self.rt = self.tmp / "rt"
        self.work = self.tmp / "work"
        self.work.mkdir(parents=True)
        share = self.home / ".local/share/harness-status-line"
        share.mkdir(parents=True)
        shutil.copy(LIB, share / "hsl-lib.sh")
        # default account's connection profile: every hour of the week "normal" load (▸), speed 1.2× (green)
        conn = self.home / ".local/state/harness-status-line/api.anthropic.com/conn"
        conn.parent.mkdir(parents=True)
        conn.write_text("0 limited 14 tok 100\n" + " ".join(["1"] * 168) + "\n" + " ".join(["120"] * 168)
                        + "\n" + "1" * 168 + "\nopus-5-5=50\nfit\n")
        self.now = int(time.time())
        if self.now % 3600 > 3590:          # keep the run inside one clock hour: the mode is a per-hour slot
            time.sleep(15)
            self.now = int(time.time())
        self.slot = self.now // 3600 % 168

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write_profile(self, l5: str, l6: str = "modes", l3: str = "80 100 130", l8: str | None = None) -> Path:
        """An 8-line profile: flat load and speed matrices, the given L3 / L5 / L6, L8 = 168 zeros unless given."""
        path = self.home / ".local/state/harness-status-line/api.anthropic.com/profile"
        lines = ["1 1000 14", " ".join(["1000"] * 168), l3, " ".join(["100"] * 168), l5, l6, "5000",
                 l8 if l8 is not None else " ".join(["0"] * 168)]
        path.write_text("\n".join(lines) + "\n")
        return path

    def digits(self, here: str, after: str = "") -> str:
        """168 mode digits, all 1 except this hour's slot (`here`) and the slots after it (`after`, one digit per hour)."""
        d = ["1"] * 168
        d[self.slot] = here
        for i, c in enumerate(after, 1):
            d[(self.slot + i) % 168] = c
        return "".join(d)

    def hour_factors(self, value: int) -> str:
        """L8 with the given factor x100 in this hour's slot and 0 elsewhere."""
        f = ["0"] * 168
        f[self.slot] = str(value)
        return " ".join(f)

    def summary_segments(self, **extra: str) -> dict[str, dict]:
        self.run_line(**self.inside(OUT_TTL="0", **extra))     # no per-session output cache: the summary is rewritten
        summ = self.read_json(self.rt / "summary.json")
        return {s["id"]: s for s in summ["segments"]}

    def payload(self, session: str, transcript: Path) -> str:
        write_transcript(transcript, self.now)
        return json.dumps({
            "session_id": session,
            "model": {"display_name": "Opus 5.5", "id": "claude-opus-5-5"},
            "effort": {"level": "high"},
            "context_window": {"used_percentage": 27, "context_window_size": 1000000,
                               "current_usage": {"input_tokens": 270000}},
            "transcript_path": str(transcript),
            "workspace": {"current_dir": str(self.work)},
            "rate_limits": {"five_hour": {"used_percentage": 40, "resets_at": self.now + 3600},
                            "seven_day": {"used_percentage": 30, "resets_at": self.now + 3 * 86400}},
        })

    def run_line(self, session: str = "s1", transcript: Path | None = None, **extra: str) -> str:
        env = {k: v for k, v in os.environ.items() if k not in HERDR_ENV}
        env.update(HOME=str(self.home), HSL_RT_BASE=str(self.rt), HSL_RT_COLLECT=str(self.tmp / "hsl"), **extra)
        transcript = transcript or self.home / ".claude/projects/p/s1.jsonl"
        res = subprocess.run(["bash", str(SCRIPT)], input=self.payload(session, transcript), env=env,
                             capture_output=True, text=True, timeout=30, check=True)
        return ANSI.sub("", res.stdout)

    def inside(self, terminal: str = "t99", **extra: str) -> dict[str, str]:
        return {"HC_TERMINAL_SOCKET": "x", "HC_TERMINAL_ID": terminal, **extra}

    def read_json(self, path: Path) -> dict:
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600, path)
        return json.loads(path.read_text())

    def test_outside_full_line_and_no_files(self) -> None:
        line = self.run_line()
        self.assertIn("5h 40%↑", line)
        self.assertIn("wk 30%↑", line)
        self.assertIn("▸1.2× 50 [50]", line)
        for icon in ANY_ICON:                                              # no profile: no mode icon
            self.assertNotIn(icon, line)
        self.assertFalse((self.rt / "terminals").exists())
        self.assertFalse((self.rt / "summary.json").exists())

    def test_inside_short_line_and_summary(self) -> None:
        line = self.run_line(**self.inside())
        self.assertNotIn("5h ", line)
        self.assertNotIn("wk ", line)
        self.assertNotIn("▸", line)
        self.assertRegex(line, r"^Opus 5\.5 high · ctx 270K/1M ◷ 4m · 50 \[50\] · ")
        self.assertEqual(stat.S_IMODE((self.rt / "terminals").stat().st_mode), 0o700)
        term = self.read_json(self.rt / "terminals/t99.json")
        self.assertEqual(term, {"v": 1, "t": term["t"], "account": "default", "dir": str(self.rt)})
        self.assertGreaterEqual(term["t"], self.now)
        summ = self.read_json(self.rt / "summary.json")
        self.assertEqual((summ["v"], summ["account"]), (1, "default"))
        self.assertGreaterEqual(summ["t"], self.now)
        segs = {s["id"]: s for s in summ["segments"]}
        self.assertEqual([s["id"] for s in summ["segments"]], NO_MODE_IDS)
        for s in summ["segments"]:
            self.assertEqual(set(s), {"id", "text", "tone", "tip"})
            self.assertIn(s["tone"], TONES)
            self.assertNotIn("\x1b", s["text"])
        self.assertNotIn("burn", segs)                                     # no profile: no mode, so no burn and no next
        self.assertNotIn("next", segs)
        self.assertEqual((segs["work"]["text"], segs["work"]["tone"]), (".5×", "cool"))   # even-spend pace .52
        self.assertEqual((segs["spd"]["text"], segs["spd"]["tone"]), ("▸1.2×", "good"))
        self.assertRegex(segs["five"]["text"], r"^5h 40%↑ (1h00m|59m)$")
        self.assertRegex(segs["wk"]["text"], r"^wk 30%↑ 3d0h$")
        self.assertEqual(segs["five"]["tone"], "none")
        self.assertEqual(segs["wk"]["tone"], "none")
        self.assertRegex(segs["forecast"]["text"], r"^\[~9d\d+h\]$")      # this week's pace: runs out after the reset
        self.assertEqual(segs["forecast"]["tone"], "dim")

    def test_line_cache_does_not_mix_modes(self) -> None:
        self.assertIn("5h 40%↑", self.run_line())
        self.assertNotIn("5h ", self.run_line(**self.inside()))
        self.assertIn("5h 40%↑", self.run_line())

    def test_hsl_full_forces_full_line(self) -> None:
        line = self.run_line(**self.inside(HSL_FULL="1"))
        self.assertIn("5h 40%↑", line)
        self.assertIn("wk 30%↑", line)
        self.assertFalse((self.rt / "terminals").exists())
        self.assertFalse((self.rt / "summary.json").exists())

    def test_personal_account(self) -> None:
        cfg = self.home / ".claude-personal"
        line = self.run_line(session="p1", transcript=cfg / "projects/p/p1.jsonl",
                             CLAUDE_CONFIG_DIR=str(cfg), **self.inside(terminal="t7"))
        self.assertNotIn("5h ", line)
        acct_dir = self.rt / "api.anthropic.com_claude-personal"
        term = self.read_json(self.rt / "terminals/t7.json")
        self.assertEqual((term["account"], term["dir"]), ("personal", str(acct_dir)))
        summ = self.read_json(acct_dir / "summary.json")
        self.assertEqual(summ["account"], "personal")
        ids = [s["id"] for s in summ["segments"]]
        self.assertEqual(ids, [i for i in NO_MODE_IDS if i != "spd"])   # no conn profile for this account yet
        self.assertFalse((self.rt / "summary.json").exists())

    def test_no_profile_no_mode_anywhere(self) -> None:
        line = self.run_line()
        for icon in ANY_ICON:
            self.assertNotIn(icon, line)
        self.assertRegex(line, r"· \.5× ▸1\.2× 50 \[50\] · 5h ")          # work and speed only, no stray separator

    def test_flat_profile_shows_no_mode(self) -> None:
        self.write_profile(self.digits("0", "2"), l6="flat", l8=self.hour_factors(80))   # L5 is ignored unless L6 = modes
        line = self.run_line()
        for icon in ANY_ICON:
            self.assertNotIn(icon, line)
        self.assertEqual([s for s in self.summary_segments() if s in ("burn", "next")], [])

    def test_the_analyzers_flat_profile_shows_no_mode(self) -> None:
        """The profile exactly as the daily analysis writes it now (profile_text of the repo's analyzer, slice 3 of
        docs/analysis-model-a2.md): no icon, no burn and no next, while work, speed, 5h, wk and the forecast stay."""
        path = self.home / ".local/state/harness-status-line/api.anthropic.com/profile"
        path.write_text(self.analyzer().profile_text(" ".join(["1000"] * 168), "5000", self.now, 1.0, 14.0))
        line = self.run_line()
        for icon in ANY_ICON:
            self.assertNotIn(icon, line)
        self.assertRegex(line, r"· \.\d× ▸1\.2× 50 \[50\] · 5h ")         # work and speed only, no stray separator
        self.assertEqual(list(self.summary_segments()), NO_MODE_IDS)

    def analyzer(self):
        """The repo's analyzer module imported under the fake HOME (only its profile writer is used; nothing runs)."""
        old = os.environ.get("HOME")
        os.environ["HOME"] = str(self.home)                                  # the module computes its state paths at import
        try:
            spec = importlib.util.spec_from_file_location("statusline_analyze_for_herdr_test", ANALYZER)
            analyzer = importlib.util.module_from_spec(spec)
            sys.modules[spec.name] = analyzer                                # dataclasses look the module up by name
            spec.loader.exec_module(analyzer)
        finally:
            os.environ["HOME"] = old
        return analyzer

    def promoted_profile(self, *modes: tuple[int, float, str]) -> list[str]:
        """Write the profile as the daily analysis writes it with promoted windows (profile_text + Promotion, R1 slice 5): one
        one-hour window per (slot offset from this hour, 5h index, mode). -> its lines."""
        analyzer = self.analyzer()
        promotions = []
        for offset, index, mode in modes:
            slot = (self.slot + offset) % 168
            window = analyzer.HypWindow(((slot // 24 + 3) % 7,), ((slot % 24, slot % 24 + 1),))
            promotions.append(analyzer.Promotion("w%d" % offset, window, index, mode))
        path = self.home / ".local/state/harness-status-line/api.anthropic.com/profile"
        text = analyzer.profile_text(" ".join(["1000"] * 168), "5000", self.now, 1.0, 14.0, promotions)
        path.write_text(text)
        return text.splitlines()

    def test_the_analyzers_promoted_eco_profile_shows_icon_burn_and_next(self) -> None:
        """An eco window promoted for this hour (5h index .8) and a peak one for the next (1.3), as the analyzer writes them:
        the icon, `burn×` from line 8, `next` into peak; work, speed, 5h, wk and the forecast stay."""
        lines = self.promoted_profile((0, 0.8, "eco"), (1, 1.3, "peak"))
        self.assertEqual((lines[2], lines[5]), ("80 - 130", "modes"))
        line = self.run_line()
        self.assertRegex(line, r"❄\.8× (\d+m|1h00m) ")
        segs = self.summary_segments()
        self.assertEqual(list(segs), SUMMARY_IDS)
        self.assertEqual((segs["burn"]["text"], segs["burn"]["tone"]), ("❄.8×", "good"))
        self.assertEqual((segs["next"]["tone"], segs["next"]["tip"]), ("mode-peak", "until peak mode"))
        self.assertRegex(segs["forecast"]["text"], r"^\[")

    def test_the_analyzers_promoted_peak_profile_ends_into_no_mode(self) -> None:
        self.promoted_profile((0, 1.3, "peak"))
        segs = self.summary_segments()
        self.assertEqual((segs["burn"]["text"], segs["burn"]["tone"]), ("🔥1.3×", "bad"))
        self.assertEqual((segs["next"]["tone"], segs["next"]["tip"]), ("dim", "until this mode ends"))

    def test_the_analyzers_profile_without_promotion_shows_no_mode(self) -> None:
        lines = self.promoted_profile()
        self.assertEqual(lines[5], "flat")
        self.assertEqual(list(self.summary_segments()), NO_MODE_IDS)

    def test_legacy_profile_value_means_no_mode(self) -> None:
        for legacy in ("fit", "prelim", "-", "whatever"):
            with self.subTest(l6=legacy):
                shutil.rmtree(self.rt, ignore_errors=True)
                self.write_profile(self.digits("0", "2"), l6=legacy, l8=self.hour_factors(80))
                line = self.run_line()
                for icon in ANY_ICON:
                    self.assertNotIn(icon, line)
                segs = self.summary_segments()
                self.assertNotIn("burn", segs)
                self.assertNotIn("next", segs)

    def test_modes_profile_eco_shows_icon_burn_and_next(self) -> None:
        self.write_profile(self.digits("0", "2"), l8=self.hour_factors(80))
        line = self.run_line()
        self.assertRegex(line, r"❄\.8× (\d+m|1h00m) ")
        segs = self.summary_segments()
        self.assertEqual([s for s in segs], SUMMARY_IDS)
        self.assertEqual(segs["burn"]["tone"], "good")                      # burn .8 < .95
        self.assertEqual(segs["burn"]["text"], "❄.8×")
        self.assertIn("eco mode", segs["burn"]["tip"])
        self.assertEqual(segs["next"]["tone"], "mode-peak")                 # the next slot is peak
        self.assertRegex(segs["next"]["text"], r"^(\d+m|1h00m)$")
        self.assertEqual(segs["next"]["tip"], "until peak mode")

    def test_modes_profile_peak_ends_into_no_mode(self) -> None:
        self.write_profile(self.digits("2", "11"), l8=self.hour_factors(130))
        segs = self.summary_segments()
        self.assertEqual((segs["burn"]["text"], segs["burn"]["tone"]), ("🔥1.3×", "bad"))
        self.assertEqual(segs["next"]["tone"], "dim")                       # the following hours have no mode: never "normal"
        self.assertEqual(segs["next"]["tip"], "until this mode ends")

    def test_modes_profile_mode_factor_from_line_3_without_hour_factor(self) -> None:
        self.write_profile(self.digits("2", "0"), l3="80 100 130")          # L8 = zeros: the mode's own index (L3)
        segs = self.summary_segments()
        self.assertEqual(segs["burn"]["text"], "🔥1.3×")
        self.assertEqual(segs["next"]["tone"], "mode-eco")

    def test_modes_profile_icon_without_index(self) -> None:
        self.write_profile(self.digits("0", "0"), l3="- - -")               # a promoted slot, no measured index at hand
        segs = self.summary_segments()
        self.assertEqual((segs["burn"]["text"], segs["burn"]["tone"]), ("❄", "mode-eco"))
        self.assertEqual(segs["next"]["tone"], "dim")                       # the following slots have no mode

    def test_modes_profile_digit_one_shows_nothing(self) -> None:
        self.write_profile(self.digits("1", "02"), l8=self.hour_factors(80))
        line = self.run_line()
        for icon in ANY_ICON:
            self.assertNotIn(icon, line)
        segs = self.summary_segments()
        self.assertNotIn("burn", segs)
        self.assertNotIn("next", segs)                                      # no next while no mode is on (decision 6)

    def test_modes_profile_with_bad_digits_shows_nothing(self) -> None:
        for l5 in ("0" * 167, self.digits("0").replace("1", "3", 1), "-"):
            with self.subTest(l5=l5[:12]):
                shutil.rmtree(self.rt, ignore_errors=True)
                self.write_profile(l5)
                self.assertNotIn("burn", self.summary_segments())

    def test_old_mode_cache_is_ignored(self) -> None:
        self.rt.mkdir(parents=True, mode=0o700)
        (self.rt / "mode").write_text(f"{self.now + 3000} 2 0\n{self.now // 3600} 130\n")   # the old shape: peak now, eco next
        line = self.run_line()
        for icon in ANY_ICON:
            self.assertNotIn(icon, line)
        self.assertTrue((self.rt / "mode2").exists())                       # the new cache is its own file
        self.assertEqual((self.rt / "mode").read_text(), f"{self.now + 3000} 2 0\n{self.now // 3600} 130\n")   # and the old one is left alone

    def test_mode2_cache_follows_a_new_profile(self) -> None:
        self.assertNotIn("burn", self.summary_segments())                   # cached: no mode
        time.sleep(0.05)
        self.write_profile(self.digits("0", "2"), l8=self.hour_factors(80)) # a newer profile invalidates the cache
        self.assertIn("burn", self.summary_segments())

    def test_terminal_id_is_sanitised(self) -> None:
        self.run_line(**self.inside(terminal="../t 1"))
        self.assertEqual(sorted(p.name for p in (self.rt / "terminals").iterdir()), ["t1.json"])


if __name__ == "__main__":
    unittest.main()
