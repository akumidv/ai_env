#!/usr/bin/env python3
"""Tests for the limit-history writer of claude/statusline-command.sh: python3 tests/history_writer_test.py

Same fixture style as tests/statusline_herdr_test.py: a temp folder (honours TMPDIR) with a fake HOME, HSL_RT_BASE /
HSL_RT_COLLECT inside it, synthetic stdin JSON with rate_limits and synthetic transcripts. No analyzer is installed in the fake
home, nothing runs in the background, and the live state (~/.local/state/harness-status-line, /tmp/claude-sl-$UID) is never touched.
Regression: on 2026-11-26 an idle session re-appended its last rate_limits (wk 4700) every refresh; a drop of exactly RESET_DROP
(300) below the last sample was read as a manual reset (a false wkreset line, hist-last lowered, the next live row flip-flopped).
"""
import json
import os
import shutil
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPT = HERE.parent / "claude" / "statusline-command.sh"
LIB = HERE.parent / "shared" / "hsl-lib.sh"
HERDR_ENV = ("HC_TERMINAL_SOCKET", "HC_TERMINAL_ID", "HSL_FULL", "CLAUDE_CONFIG_DIR", "OUT_TTL")
LIVE_ID = "7F3A9C2E-0000-4000-8000-000000000001"      # tag: 7f3a9c2e
OTHER_ID = "b0b0b0b0-1111-4111-8111-000000000002"


def iso(epoch: int) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(epoch))


class HistoryWriterTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="hsl-history-writer-test-"))
        self.home = self.tmp / "home"
        self.rt = self.tmp / "rt"
        self.work = self.tmp / "work"
        self.work.mkdir(parents=True)
        share = self.home / ".local/share/harness-status-line"
        share.mkdir(parents=True)
        shutil.copy(LIB, share / "hsl-lib.sh")
        self.state = self.home / ".local/state/harness-status-line/api.anthropic.com"
        self.state.mkdir(parents=True)
        self.history = self.state / "history"
        self.wkreset = self.state / "wkreset"
        self.hist_last = self.rt / "hist-last"
        self.now = int(time.time())
        self.runs = 0
        self.week_reset = self.now + 3 * 86400
        self.five_reset = self.now + 3600

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def run_line(self, session: str, wk: float, response_at: int, five: float = 40.0) -> None:
        """One status-line run for a session whose last assistant response is at `response_at` and whose rate_limits say `wk`."""
        self.runs += 1                                                               # a new transcript name: the line caches the parse per file for 20 s
        transcript = self.home / ".claude/projects/p" / ("%s-%d.jsonl" % (session, self.runs))
        transcript.parent.mkdir(parents=True, exist_ok=True)
        lines = [{"type": "user", "timestamp": iso(response_at - 10), "message": {"role": "user", "content": "hi"}},
                 {"type": "assistant", "timestamp": iso(response_at),
                  "message": {"id": "m-" + session, "usage": {"output_tokens": 500, "input_tokens": 10}}}]
        transcript.write_text("".join(json.dumps(x) + "\n" for x in lines))
        payload = json.dumps({
            "session_id": session,
            "model": {"display_name": "Opus 5.5", "id": "claude-opus-5-5"},
            "transcript_path": str(transcript),
            "workspace": {"current_dir": str(self.work)},
            "rate_limits": {"five_hour": {"used_percentage": five, "resets_at": self.five_reset},
                            "seven_day": {"used_percentage": wk, "resets_at": self.week_reset}},
        }, separators=(",", ":"))                                                    # compact, as Claude Code sends it (the script's session_id regex)
        self.run_payload(payload)

    def run_payload(self, payload: str) -> None:
        env = {k: v for k, v in os.environ.items() if k not in HERDR_ENV}
        env.update(HOME=str(self.home), HSL_RT_BASE=str(self.rt), HSL_RT_COLLECT=str(self.tmp / "hsl"), OUT_TTL="0")
        subprocess.run(["bash", str(SCRIPT)], input=payload, env=env, capture_output=True, text=True, timeout=30, check=True)

    def rows(self) -> list[list[str]]:
        return [l.split() for l in self.history.read_text().splitlines()] if self.history.exists() else []

    def age_last_sample(self, seconds: int) -> None:
        """Makes the last written sample `seconds` old (hist-last's first field), so a response of a given age compares as
        older or newer than it without depending on the clock."""
        fields = self.hist_last.read_text().split()
        fields[0] = str(self.now - seconds)
        self.hist_last.write_text(" ".join(fields) + "\n")

    def test_replay_is_not_written_and_a_newer_persistent_drop_is_a_reset(self) -> None:
        self.run_line(LIVE_ID, 50.0, self.now - 30)                                  # live: wk 5000
        rows = self.rows()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0][1:], ["5000", "4000", str(self.week_reset), str(self.five_reset), "7f3a9c2e"])   # 6th column = tag
        self.age_last_sample(100)                                                    # the last sample is 100 s old
        before = (self.history.read_text(), self.hist_last.read_text())

        # a replay: an idle session whose last response (300 s ago) is OLDER than the last sample, wk exactly RESET_DROP below
        self.run_line(OTHER_ID, 47.0, self.now - 300)
        self.assertEqual((self.history.read_text(), self.hist_last.read_text()), before)
        self.assertFalse(self.wkreset.exists())

        # the same value from a response NEWER than the last sample (30 s ago vs 100 s) = the limits were reset by hand
        self.run_line(OTHER_ID, 47.0, self.now - 30)
        rows = self.rows()
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[1][1], "4700")
        self.assertEqual(rows[1][5], "b0b0b0b0")
        self.assertEqual(self.wkreset.read_text().split(), [str(self.week_reset), str(self.now - 30), "4700"])
        self.assertEqual(self.hist_last.read_text().split()[4], "4700")

    def test_unknown_response_time_counts_as_a_replay(self) -> None:
        self.run_line(LIVE_ID, 50.0, self.now - 30)
        self.age_last_sample(100)
        before = self.history.read_text()
        # no assistant record in the transcript: c_epoch is unknown (0)
        transcript = self.home / ".claude/projects/p/empty.jsonl"
        transcript.write_text(json.dumps({"type": "user", "timestamp": iso(self.now - 10), "message": {"role": "user", "content": "hi"}}) + "\n")
        payload = json.dumps({"session_id": OTHER_ID, "transcript_path": str(transcript),
                              "rate_limits": {"five_hour": {"used_percentage": 40.0, "resets_at": self.five_reset},
                                              "seven_day": {"used_percentage": 40.0, "resets_at": self.week_reset}}},
                             separators=(",", ":"))
        self.run_payload(payload)
        self.assertEqual(self.history.read_text(), before)
        self.assertFalse(self.wkreset.exists())

    def test_rising_and_smaller_readings_are_unchanged(self) -> None:
        self.run_line(LIVE_ID, 50.0, self.now - 30)
        self.age_last_sample(100)
        self.run_line(LIVE_ID, 51.0, self.now - 20)                                  # a normal rise is written
        self.assertEqual([r[1] for r in self.rows()], ["5000", "5100"])
        self.age_last_sample(100)
        self.run_line(OTHER_ID, 50.0, self.now - 10)                                 # a lower value below RESET_DROP: stale, even if newer
        self.assertEqual([r[1] for r in self.rows()], ["5000", "5100"])
        self.assertFalse(self.wkreset.exists())

    def test_tag_charset_and_unknown_session(self) -> None:
        self.run_line("Ab-Cd_E!f-1234", 30.0, self.now - 30)
        self.assertRegex(self.rows()[0][5], r"^[a-z0-9]{1,8}$")
        self.assertEqual(self.rows()[0][5], "abcdef12")                              # lower-cased, [a-z0-9] only, first 8
        shutil.rmtree(self.rt)
        os.remove(self.history)
        payload = json.dumps({"rate_limits": {"five_hour": {"used_percentage": 40.0, "resets_at": self.five_reset},
                                              "seven_day": {"used_percentage": 30.0, "resets_at": self.week_reset}}})
        self.run_payload(payload)
        self.assertEqual(self.rows()[0][5], "-")                                      # no session id: tag "-"


    def test_dump_stdin_is_opt_in_and_writes_the_raw_input(self) -> None:
        state = self.home / ".local/state/harness-status-line"
        flag, dump = state / "dump-stdin", state / "stdin-7f3a9c2e.json"
        self.run_line(LIVE_ID, 50.0, self.now - 30)
        self.assertEqual(list(state.glob("stdin-*")), [])                            # flag absent: nothing is written
        flag.touch()
        payload = json.dumps({"session_id": LIVE_ID, "model": {"id": "claude-opus-5-5"}, "unknown_field": {"x": 1}}, separators=(",", ":"))
        self.run_payload(payload)
        self.assertEqual(list(state.glob("stdin-*")), [dump])                        # the tag is in the name; no temp file is left
        self.assertEqual(dump.read_text(), payload)
        self.assertEqual(json.loads(dump.read_text())["unknown_field"], {"x": 1})
        self.assertEqual(dump.stat().st_mode & 0o777, 0o600)
        self.run_payload(payload.replace("claude-opus-5-5", "claude-fable-1"))         # the next refresh overwrites it
        self.assertIn("claude-fable-1", dump.read_text())
        self.assertEqual(dump.stat().st_mode & 0o777, 0o600)
        flag.unlink()
        dump.unlink()
        self.run_payload(payload)
        self.assertFalse(dump.exists())                                              # the flag is gone: capture stops


if __name__ == "__main__":
    unittest.main()
