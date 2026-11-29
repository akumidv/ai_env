"""Tests of the compact marker commands in claude-hooks.json, run as Claude Code runs them: `sh -c <command>` with the hook's
JSON on stdin. Run: python3 -m unittest tests/claude_hooks_test.py (from ade/herdr).

Every run uses a temp HOME; the real ~/.config/herdr-app is never touched."""
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

HOOKS = json.loads((Path(__file__).resolve().parent.parent / "claude-hooks.json").read_text())["hooks"]
POST_COMPACT = HOOKS["PostCompact"][0]["hooks"][0]["command"]
SESSION_START = next(g for g in HOOKS["SessionStart"] if g.get("matcher") == "startup|clear")["hooks"][0]["command"]


def payload(trigger, summary="Summary of the compacted conversation..."):
    """The PostCompact stdin as Claude Code documents it (https://code.claude.com/docs/en/hooks, "PostCompact input")."""
    return json.dumps({"session_id": "abc123", "transcript_path": "/x/y.jsonl", "cwd": "/w", "hook_event_name": "PostCompact",
                       "trigger": trigger, "compact_summary": summary})


class CompactMarkerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        self.marker = self.home / ".config/herdr-app/ai_env/compacted/term-1"

    def tearDown(self):
        self.tmp.cleanup()

    def run_hook(self, command, stdin, terminal="term-1"):
        env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": str(self.home)}
        if terminal:
            env["HC_TERMINAL_ID"] = terminal
        done = subprocess.run(["sh", "-c", command], input=stdin, text=True, env=env, capture_output=True, timeout=10)
        self.assertEqual(done.returncode, 0, done.stderr)

    def test_manual_compact_writes_the_marker(self):
        self.run_hook(POST_COMPACT, payload("manual"))
        self.assertTrue(self.marker.read_text().strip().isdigit())

    def test_pretty_printed_manual_compact_writes_the_marker(self):
        self.run_hook(POST_COMPACT, json.dumps(json.loads(payload("manual")), indent=2))
        self.assertTrue(self.marker.is_file())

    def test_auto_compact_writes_nothing(self):
        self.run_hook(POST_COMPACT, payload("auto"))
        self.assertFalse(self.marker.exists())

    def test_auto_compact_whose_summary_quotes_a_manual_trigger_writes_nothing(self):
        self.run_hook(POST_COMPACT, payload("auto", summary='the hook reads "trigger": "manual" from stdin'))
        self.assertFalse(self.marker.exists())

    def test_without_a_herdr_terminal_nothing_is_written(self):
        self.run_hook(POST_COMPACT, payload("manual"), terminal=None)
        self.assertFalse((self.home / ".config").exists())

    def test_session_start_still_writes_the_marker(self):
        self.run_hook(SESSION_START, json.dumps({"hook_event_name": "SessionStart", "source": "clear"}))
        self.assertTrue(self.marker.is_file())


if __name__ == "__main__":
    unittest.main()
