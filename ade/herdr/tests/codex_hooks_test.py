"""Tests of the compact marker commands in codex-hooks.json, run as Codex runs them: `sh -c <command>` with the event's
JSON on stdin, exit 0 being success (hooks guide: a command handler is a shell command, the JSON arrives on stdin).
Run: python3 -m unittest tests/codex_hooks_test.py (from ade/herdr).

Codex marks a hand-made `/compact` and an automatic one alike (owner, 2026-12-06), so its PostCompact group has neither a
matcher nor a grep on the trigger — the second test below is what keeps that decision from being edited away quietly.
Claude Code's hook is the opposite (manual only, tests/claude_hooks_test.py) and stays that way.

Every run uses a temp HOME; the real ~/.config/herdr-app and the real ~/.codex are never touched."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))
sys.dont_write_bytecode = True
import herdr_sync as hs  # noqa: E402

FRAGMENT = json.loads((HERE / "codex-hooks.json").read_text())
HOOKS = FRAGMENT["hooks"]
POST_COMPACT = HOOKS["PostCompact"][0]
SESSION_START = next(g for g in HOOKS["SessionStart"] if g.get("matcher") == "startup|clear")


def payload(trigger, summary="Summary of the compacted conversation..."):
    """The PostCompact input as the Codex hooks guide documents it: the common fields plus `turn_id` and `trigger`."""
    return json.dumps({"session_id": "01a247be", "transcript_path": "/home/x/.codex/sessions/rollout.jsonl",
                       "cwd": "/w", "hook_event_name": "PostCompact", "model": "gpt-6.2-sol",
                       "turn_id": "01a247ec", "trigger": trigger, "compact_summary": summary})


class CodexCompactMarkerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        self.marker = self.home / ".config/herdr-app/ai_env/compacted/term-1"

    def tearDown(self):
        self.tmp.cleanup()

    def run_hook(self, group, stdin, terminal="term-1"):
        env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": str(self.home)}
        if terminal:
            env["HC_TERMINAL_ID"] = terminal
        for hook in group["hooks"]:
            done = subprocess.run(["sh", "-c", hook["command"]], input=stdin, text=True, env=env,
                                  capture_output=True, timeout=10)
            self.assertEqual(done.returncode, 0, done.stderr)  # a non-zero exit would show as a hook failure in Codex

    def test_manual_compact_writes_the_marker(self):
        self.run_hook(POST_COMPACT, payload("manual"))
        self.assertTrue(self.marker.read_text().strip().isdigit())

    def test_auto_compact_writes_the_marker_too(self):
        """The difference from Claude Code, on the owner's word: Codex compacts at the start of a turn, where the agent
        is `working` and no marker covers it, so an auto-compact is worth marking; the cache really is small then."""
        self.run_hook(POST_COMPACT, payload("auto"))
        self.assertTrue(self.marker.is_file())

    def test_the_group_filters_nothing(self):
        self.assertNotIn("matcher", POST_COMPACT, "a matcher would drop one trigger, and the marker would stop quietly")

    def test_without_a_herdr_terminal_nothing_is_written(self):
        self.run_hook(POST_COMPACT, payload("manual"), terminal=None)
        self.assertFalse((self.home / ".config").exists())

    def test_session_start_writes_the_marker(self):
        self.run_hook(SESSION_START, json.dumps({"hook_event_name": "SessionStart", "source": "clear"}))
        self.assertTrue(self.marker.is_file())

    def test_the_sync_tool_owns_these_commands(self):
        """MARKERS recognises them, or deploy would leave the old ones in place next to the new and Codex would run both."""
        for group in HOOKS.values():
            for handler in group[0]["hooks"]:
                self.assertTrue(hs.ours(handler), handler["command"])


if __name__ == "__main__":
    unittest.main()
