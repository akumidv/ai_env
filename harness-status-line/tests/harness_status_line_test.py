#!/usr/bin/env python3
"""Tests for the sync tool harness_status_line.py: python3 tests/harness_status_line_test.py

A temp folder (honours TMPDIR) as the fake home through HSL_HOME; the tool runs as a subprocess against the repo's own
fragments, so nothing in the real home is read or written. Covers --existing-only (a server: a harness / profile whose
home folder does not exist is skipped, the tool's own `shared` folder never is) and that the default still creates them.
"""
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

TOOL = Path(__file__).resolve().parent.parent / "harness_status_line.py"


class ExistingOnlyTest(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(prefix="hsl-sync-test-")
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        (self.home / ".claude").mkdir()               # the only harness this "server" has

    def run_tool(self, *args: str) -> str:
        env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CONFIG_DIR"}
        res = subprocess.run([sys.executable, "-I", str(TOOL), *args], env={**env, "HSL_HOME": str(self.home)},
                             capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        return res.stdout

    def test_deploy_skips_missing_homes_and_creates_nothing_there(self):
        out = self.run_tool("deploy", "--existing-only")
        for name, home in (("claude-personal", ".claude-personal"), ("codex", ".codex"),
                           ("codex-personal", ".codex-personal"), ("qwen", ".qwen"), ("mcode", ".minimax")):
            self.assertIn(f"[{name}] skipped (no {self.home / home})", out)
            self.assertFalse((self.home / home).exists(), home)
        self.assertTrue((self.home / ".claude/settings.json").is_file())
        self.assertTrue((self.home / ".claude/statusline-command.sh").is_file())
        # shared is the tool's own folder, not a harness home: deployed even though it did not exist
        self.assertTrue((self.home / ".local/share/harness-status-line/statusline-analyze.py").is_file())

    def test_dry_run_with_existing_only_writes_nothing(self):
        out = self.run_tool("deploy", "--existing-only", "--dry-run")
        self.assertIn("[codex-personal] skipped", out)
        self.assertIn("would change settings.json", out)
        self.assertEqual(sorted(p.name for p in self.home.iterdir()), [".claude"])

    def test_status_does_not_list_missing_homes(self):
        self.run_tool("deploy", "--existing-only")
        out = self.run_tool("status", "--existing-only")
        self.assertIn("[codex] skipped (no", out)
        self.assertNotIn("only in repo", out)
        self.assertNotIn("DIFFERS", out)
        self.assertIn("[claude]\n", out)

    def test_extract_with_existing_only_skips_missing_homes(self):
        out = self.run_tool("extract", "--existing-only", "--dry-run", "--only", "codex")
        self.assertIn("[codex] skipped (no", out)
        self.assertIn("[codex-personal] skipped (no", out)

    def test_default_still_creates_missing_homes(self):
        out = self.run_tool("deploy", "--only", "codex-personal")
        self.assertIn("changed   config.toml", out)
        self.assertTrue((self.home / ".codex-personal/config.toml").is_file())
        out = self.run_tool("status", "--only", "qwen")
        self.assertIn("only in repo", out)


if __name__ == "__main__":
    unittest.main()
