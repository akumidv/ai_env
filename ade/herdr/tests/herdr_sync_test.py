"""Tests of herdr_sync.py's merged files: programs.json (repo + the owner's programs.local.json), the Claude hooks
merged into settings.json, the key bindings merged into keys.json and the .env block in ~/.bashrc. Run: python3 tests/herdr_sync_test.py (from ade/herdr).

Every run uses a temp HOME, app home, state dir and Claude config dirs; the real ones are never touched."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))
sys.dont_write_bytecode = True
import herdr_sync as hs  # noqa: E402

FOREIGN = {"type": "command", "command": "echo foreign"}
OLD = {"type": "command", "command": 'd="${XDG_STATE_HOME:-$HOME/.local/state}/ai_env/herdr/compacted"; date > "$d/x"'}
NEW = {"type": "command", "command": 'd="$HOME/.config/herdr-app/ai_env/compacted"; date > "$d/x"'}
LABEL = {"type": "command", "command": 'hc label "$HC_TERMINAL_ID" "ai_env.claude=$v"'}


class MergeTest(unittest.TestCase):
    def test_replaces_own_hooks_keeps_foreign_ones_and_other_keys(self):
        settings = {"model": "x", "hooks": {
            "SessionStart": [{"hooks": [FOREIGN]}, {"matcher": "startup|clear", "hooks": [OLD]}],
            "PostCompact": [{"hooks": [OLD, FOREIGN]}],
            "Stop": [{"hooks": [FOREIGN]}]}}
        fragment = {"hooks": {"SessionStart": [{"matcher": "startup|clear", "hooks": [NEW]}, {"hooks": [LABEL]}],
                              "PostCompact": [{"hooks": [NEW]}]}}
        out = hs.merged_settings(settings, fragment)
        self.assertEqual(out["model"], "x")
        self.assertEqual(out["hooks"]["SessionStart"],
                         [{"hooks": [FOREIGN]}, {"matcher": "startup|clear", "hooks": [NEW]}, {"hooks": [LABEL]}])
        self.assertEqual(out["hooks"]["PostCompact"], [{"hooks": [FOREIGN]}, {"hooks": [NEW]}])
        self.assertEqual(out["hooks"]["Stop"], [{"hooks": [FOREIGN]}])
        self.assertEqual(hs.merged_settings(out, fragment), out, "a second merge changes nothing")

    def test_own_hooks_is_the_fragment_back(self):
        fragment = {"hooks": {"SessionStart": [{"matcher": "startup|clear", "hooks": [NEW]}, {"hooks": [LABEL]}]}}
        merged = hs.merged_settings({"hooks": {"SessionStart": [{"hooks": [FOREIGN]}]}}, fragment)
        self.assertEqual(hs.own_hooks(merged), fragment)


class SyncCase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.home, self.app, self.repo = self.root / "home", self.root / "app", self.root / "repo"
        self.state = self.root / "state"
        for d in (self.home, self.app, self.repo / "mods", self.repo / "layouts", self.state):
            d.mkdir(parents=True)
        self.claude = [self.home / ".claude", self.home / ".claude-second"]
        for d in self.claude:
            d.mkdir()
            (d / "settings.json").write_text(json.dumps({"hooks": {"SessionStart": [{"hooks": [FOREIGN]}, {"hooks": [OLD]}]}}))
        (self.repo / "claude-hooks.json").write_text(json.dumps({"hooks": {"SessionStart": [{"hooks": [NEW]}]}}))
        (self.repo / "programs.json").write_text(json.dumps({"programs": {"qwen": {"name": "Qwen Code", "run": ["qwen"]}}}))
        (self.state / "programs.local.json").write_text(json.dumps({"programs": {"second-account": {"name": "Second account"}}}))

    def sync(self, command, *extra):
        return self.sync_env({}, command, *extra)

    def sync_env(self, extra_env, command, *extra):
        env = {**os.environ, "HOME": str(self.home), "HERDR_APP_HOME": str(self.app), "HERDR_PROFILE_STATE_DIR": str(self.state),
               "HERDR_CLAUDE_DIRS": ":".join(map(str, self.claude)), "HERDR_QWEN_DIRS": "", "PATH": os.defpath,
               "PYTHONDONTWRITEBYTECODE": "1", **extra_env}
        return subprocess.run([sys.executable, str(HERE / "herdr_sync.py"), command, "--repo", str(self.repo), *extra],
                              env=env, capture_output=True, text=True)

    def test_deploy_merges_programs_and_hooks_then_status_is_clean(self):
        self.assertEqual(self.sync("status").returncode, 1)
        res = self.sync("deploy")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        programs = json.loads((self.app / "programs.json").read_text())
        self.assertEqual(set(programs["programs"]), {"qwen", "second-account"})
        for d in self.claude:
            hooks = json.loads((d / "settings.json").read_text())["hooks"]["SessionStart"]
            self.assertEqual(hooks, [{"hooks": [FOREIGN]}, {"hooks": [NEW]}])
        self.assertTrue(any((self.state / "backups").rglob("settings.json")), "settings.json backed up before the change")
        self.assertEqual(self.sync("status").returncode, 0, self.sync("status").stdout)

    def test_extract_keeps_personal_programs_out_of_the_repo(self):
        self.sync("deploy")
        live = json.loads((self.app / "programs.json").read_text())
        live["programs"]["opencode"] = {"name": "OC"}
        (self.app / "programs.json").write_text(json.dumps(live))
        self.sync("extract")
        repo = json.loads((self.repo / "programs.json").read_text())
        self.assertEqual(set(repo["programs"]), {"qwen", "opencode"})


class LayoutTest(SyncCase):
    """Run-time layout nodes (the dock's tabs, the companion slots) are compared as placeholders and kept on deploy."""

    def layout(self, companion, main_mod="pane-header"):
        return {"id": "root", "type": "row", "children": [
            {"id": "main-split", "type": "column", "gap": 8, "children": [
                {"id": "main-row", "type": "row", "children": [
                    {"id": "main", "type": "block", "content": {"tab": "active", "pane": {"header": {"content": {"mod": main_mod}}}}},
                    {"id": "companion-right", "size": {"weight": 3}, **companion}]},
                {"id": "companion-down", "type": "stack", "children": [], "hidden": True}]},
            {"id": "panel-shell-term", "type": "stack", "children": []}]}

    def test_companion_slot_is_run_time_state(self):
        placeholder = {"type": "stack", "children": [], "hidden": True}
        live_part = {"type": "stack", "active": "companion-right-view",
                     "children": [{"id": "companion-right-view", "type": "block", "content": {"terminal": "t7"}, "radius": 10}]}
        (self.repo / "layouts" / "my-main.json").write_text(hs.layout_text(self.layout(placeholder)))
        live = self.app / "layouts" / "my-main.json"
        live.parent.mkdir(parents=True)
        live.write_text(hs.layout_text(self.layout(live_part, main_mod="pane")))
        self.assertEqual(self.sync("status").returncode, 1, "the header mod differs")
        res = self.sync("deploy")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        tree = json.loads(live.read_text())
        slot = next(n for n in hs.walk(tree) if n.get("id") == "companion-right")
        self.assertEqual(slot, {"id": "companion-right", "size": {"weight": 3}, **live_part}, "the live companion is kept")
        main = next(n for n in hs.walk(tree) if n.get("id") == "main")
        self.assertEqual(main["content"]["pane"]["header"]["content"]["mod"], "pane-header", "the repo's part is deployed")
        status = self.sync("status")
        self.assertEqual(status.returncode, 0, status.stdout)
        # an edit in place is extracted with the hidden placeholder, never the live companion
        tree["children"][1]["min"] = 80
        live.write_text(hs.layout_text(tree))
        self.sync("extract")
        repo = json.loads((self.repo / "layouts" / "my-main.json").read_text())
        slot = next(n for n in hs.walk(repo) if n.get("id") == "companion-right")
        self.assertEqual(slot, {"id": "companion-right", "size": {"weight": 3}, **placeholder})
        self.assertEqual(repo["children"][1], {"id": "panel-shell-term", "min": 80, **hs.PLACEHOLDER})


class KeysTest(SyncCase):
    """keys.json: the fragment's missing bindings are added, the owner's other bindings are kept and reported."""

    FRAGMENT = {"terminal": {"ctrl-f": "terminal.search"},
                "mod:file-panel": {"ctrl-shift-f": "file-panel.find-in-files", "ctrl-f": "file-panel.find"}}

    def setUp(self):
        super().setUp()
        (self.repo / "keys.json").write_text(json.dumps(self.FRAGMENT))
        self.keys = self.app / "keys.json"
        self.write_live({"global": {"ctrl-shift-t": "tab.new"}})  # Herdr writes its defaults on first start

    def write_live(self, keys):
        self.keys.write_text(json.dumps(keys, indent=2))

    def write_fragment(self, keys):
        (self.repo / "keys.json").write_text(json.dumps(keys))

    def test_missing_key_is_added_foreign_keys_untouched_and_backed_up(self):
        live = {"global": {"ctrl-shift-t": "tab.new"},
                "terminal": {"ctrl-shift-c": "terminal.copy", "ctrl-left": "send:\u001bb"},
                "layout:my-main": {"alt-up": "space.prev"}}
        self.write_live(live)
        self.assertEqual(self.sync("status").returncode, 1, "fragment keys are missing")
        res = self.sync("deploy")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        out = json.loads(self.keys.read_text())
        self.assertEqual(list(out), ["global", "terminal", "layout:my-main", "mod:file-panel"], "sections keep their order")
        self.assertEqual(out["global"], live["global"])
        self.assertEqual(out["layout:my-main"], live["layout:my-main"])
        self.assertEqual(list(out["terminal"].items()), [*live["terminal"].items(), ("ctrl-f", "terminal.search")])
        self.assertEqual(out["mod:file-panel"], self.FRAGMENT["mod:file-panel"])
        backups = list((self.state / "backups").rglob("keys.json"))
        self.assertTrue(backups, "keys.json backed up before the change")
        self.assertEqual(json.loads(backups[0].read_text()), live, "the backup is the file before the change")
        status = self.sync("status")
        self.assertEqual(status.returncode, 0, status.stdout)

    def test_same_key_needs_no_change(self):
        self.write_live({"global": {}, **self.FRAGMENT})
        before = self.keys.read_text()
        res = self.sync("deploy")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(self.keys.read_text(), before, "an up-to-date file is not rewritten")
        self.assertFalse(list((self.state / "backups").rglob("keys.json")), "nothing to back up")
        self.assertNotIn("keys.json", res.stdout)

    def test_conflicting_key_is_kept_and_reported(self):
        self.write_live({"terminal": {"ctrl-f": "send:\u0006"}})
        res = self.sync("deploy")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        out = json.loads(self.keys.read_text())
        self.assertEqual(out["terminal"], {"ctrl-f": "send:\u0006"}, "the owner's binding is kept")
        self.assertEqual(out["mod:file-panel"], self.FRAGMENT["mod:file-panel"], "the other keys are still added")
        self.assertIn("[terminal] ctrl-f kept as the owner's", res.stdout)
        self.assertIn("terminal.search", res.stdout)
        status = self.sync("status")
        self.assertEqual(status.returncode, 0, "a kept owner's binding counts as in sync:\n" + status.stdout)
        self.assertIn("kept (owner's binding): [terminal] ctrl-f", status.stdout)

    def test_herdr_default_is_replaced(self):
        """terminal ctrl-shift-f still bound to Herdr's default terminal.search counts as missing and is replaced."""
        self.write_fragment({"terminal": {"ctrl-f": "terminal.search", "ctrl-shift-f": "panel-tabs.find-in-terminals"}})
        live = {"terminal": {"ctrl-shift-c": "terminal.copy", "ctrl-shift-f": "terminal.search", "ctrl-v": "terminal.paste_image"}}
        self.write_live(live)
        status = self.sync("status")
        self.assertEqual(status.returncode, 1, "the default counts as missing:\n" + status.stdout)
        self.assertIn("missing: [terminal] ctrl-shift-f -> panel-tabs.find-in-terminals", status.stdout)
        res = self.sync("deploy")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        out = json.loads(self.keys.read_text())
        self.assertEqual(list(out["terminal"].items()), [("ctrl-shift-c", "terminal.copy"), ("ctrl-shift-f", "panel-tabs.find-in-terminals"),
                                                        ("ctrl-v", "terminal.paste_image"), ("ctrl-f", "terminal.search")],
                         "the default is replaced in its place, the rest kept")
        self.assertNotIn("kept as the owner's", res.stdout)
        self.assertEqual(self.sync("status").returncode, 0)

    def test_custom_value_of_a_replaceable_key_is_kept(self):
        """Any other value of terminal ctrl-shift-f is the owner's: kept and reported."""
        self.write_fragment({"terminal": {"ctrl-shift-f": "panel-tabs.find-in-terminals"}})
        self.write_live({"terminal": {"ctrl-shift-f": "send:\u0006"}})
        res = self.sync("deploy")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(json.loads(self.keys.read_text())["terminal"], {"ctrl-shift-f": "send:\u0006"})
        self.assertIn("[terminal] ctrl-shift-f kept as the owner's", res.stdout)
        status = self.sync("status")
        self.assertEqual(status.returncode, 0, status.stdout)
        self.assertIn("kept (owner's binding): [terminal] ctrl-shift-f", status.stdout)

    def test_replaceable_default_only_in_its_section(self):
        """The exception is per (section, key): the same default elsewhere is still the owner's."""
        self.assertEqual(hs.keys_diff({"global": {"ctrl-shift-f": "terminal.search"}},
                                      {"global": {"ctrl-shift-f": "panel-tabs.find-in-all-terminals"}}),
                         ([], [("global", "ctrl-shift-f", "terminal.search", "panel-tabs.find-in-all-terminals")]))

    def test_status_lists_missing_keys(self):
        self.write_live({"terminal": {}})
        status = self.sync("status")
        self.assertEqual(status.returncode, 1)
        self.assertIn("missing: [terminal] ctrl-f -> terminal.search", status.stdout)
        self.assertIn("missing: [mod:file-panel] ctrl-shift-f -> file-panel.find-in-files", status.stdout)

    def test_dry_run_changes_nothing(self):
        self.write_live({"terminal": {}})
        before = self.keys.read_text()
        res = self.sync("deploy", "--dry-run")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("add [terminal] ctrl-f", res.stdout)
        self.assertEqual(self.keys.read_text(), before)

    def test_missing_live_file_is_left_alone(self):
        self.keys.unlink()
        res = self.sync("deploy")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertFalse(self.keys.exists(), "no keys.json is created: Herdr writes its defaults on first start")
        self.assertIn("keys left alone", res.stdout)

    def test_extract_never_touches_the_fragment(self):
        self.write_live({"terminal": {"ctrl-f": "send:\u0006", "ctrl-shift-c": "terminal.copy"}})
        self.sync("extract")
        self.assertEqual(json.loads((self.repo / "keys.json").read_text()), self.FRAGMENT)


class BashrcTest(SyncCase):
    """bashrc.sh: the marked block in ~/.bashrc is replaced or appended; the rest of the file stays."""

    BLOCK = "# >>> project .env (x) >>>\nproject_env_load() { :; }\nproject_env_load\n# <<< project .env <<<\n"

    def setUp(self):
        super().setUp()
        (self.repo / "bashrc.sh").write_text(self.BLOCK)
        self.bashrc = self.home / ".bashrc"

    def test_appended_once_and_rest_kept(self):
        self.bashrc.write_text("export A=1\nalias ll='ls -l'")
        self.assertEqual(self.sync("deploy").returncode, 0)
        self.assertEqual(self.bashrc.read_text(), "export A=1\nalias ll='ls -l'\n\n" + self.BLOCK)
        self.assertTrue(any((self.state / "backups").rglob(".bashrc")), "~/.bashrc backed up before the change")
        self.sync("deploy")
        self.assertEqual(self.bashrc.read_text().count("# >>> project .env"), 1, "a second deploy changes nothing")
        self.assertEqual(self.sync("status").returncode, 0)

    def test_old_block_replaced_in_place(self):
        self.bashrc.write_text("A\n# >>> project .env old >>>\nold\n# <<< project .env <<<\nB\n")
        self.assertIn("differs", self.sync("status").stdout)
        self.sync("deploy")
        self.assertEqual(self.bashrc.read_text(), "A\n" + self.BLOCK + "B\n")

    def test_missing_bashrc_is_created(self):
        self.sync("deploy")
        self.assertEqual(self.bashrc.read_text(), self.BLOCK)

    def test_dry_run_changes_nothing(self):
        self.bashrc.write_text("A\n")
        self.sync("deploy", "--dry-run")
        self.assertEqual(self.bashrc.read_text(), "A\n")

    def test_extract_brings_back_only_the_block(self):
        self.bashrc.write_text("A\n# >>> project .env x >>>\nedited\n# <<< project .env <<<\nB\n")
        self.sync("extract")
        self.assertEqual((self.repo / "bashrc.sh").read_text(), "# >>> project .env x >>>\nedited\n# <<< project .env <<<\n")

    def test_unclosed_block_stops_deploy(self):
        self.bashrc.write_text("# >>> project .env x >>>\nno end\n")
        res = self.sync("deploy")
        self.assertNotEqual(res.returncode, 0)
        self.assertEqual(self.bashrc.read_text(), "# >>> project .env x >>>\nno end\n")



class AgentOnlyTest(SyncCase):
    """--agent-only: only the hooks and the ~/.bashrc block, on a machine with no Herdr app home and no herdr-app."""

    BLOCK = BashrcTest.BLOCK

    def setUp(self):
        super().setUp()
        (self.repo / "bashrc.sh").write_text(self.BLOCK)
        (self.repo / "mods" / "m").mkdir()
        (self.repo / "mods" / "m" / "main.js").write_text("x\n")

    def no_app_home(self):
        """A server: no Herdr app home at all (the inherited SyncCase tests keep theirs)."""
        self.app.rmdir()

    def test_without_the_flag_a_missing_app_home_stops(self):
        self.no_app_home()
        res = self.sync("status")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("no Herdr app home", res.stderr)

    def test_deploy_writes_only_agent_side_parts_then_status_is_clean(self):
        self.no_app_home()
        res = self.sync("status", "--agent-only")
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        self.assertNotIn("mods/", res.stdout)
        self.assertIn("agent-side parts only", res.stdout)
        res = self.sync("deploy", "--agent-only")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertFalse(self.app.exists(), "no app home is created")
        self.assertEqual((self.home / ".bashrc").read_text(), self.BLOCK)
        for d in self.claude:
            hooks = json.loads((d / "settings.json").read_text())["hooks"]["SessionStart"]
            self.assertEqual(hooks, [{"hooks": [FOREIGN]}, {"hooks": [NEW]}])
        res = self.sync("status", "--agent-only")
        self.assertEqual(res.returncode, 0, res.stdout)
        self.assertIn("everything in sync", res.stdout)

    def test_qwen_hooks_are_agent_side(self):
        self.no_app_home()
        qwen = self.home / ".qwen"
        qwen.mkdir()
        (qwen / "settings.json").write_text(json.dumps({"model": "q"}))
        (self.repo / "qwen-hooks.json").write_text(json.dumps({"hooks": {"PostCompact": [{"hooks": [NEW]}]}}))
        env = {"HERDR_QWEN_DIRS": str(qwen)}
        res = self.sync_env(env, "deploy", "--agent-only")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(json.loads((qwen / "settings.json").read_text()), {"model": "q", "hooks": {"PostCompact": [{"hooks": [NEW]}]}})

    def test_dry_run_changes_nothing(self):
        self.no_app_home()
        before = [(d / "settings.json").read_text() for d in self.claude]
        res = self.sync("deploy", "--agent-only", "--dry-run")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("bashrc.sh", res.stdout)
        self.assertFalse((self.home / ".bashrc").exists())
        self.assertEqual([(d / "settings.json").read_text() for d in self.claude], before)

    def test_extract_brings_back_only_agent_side_parts(self):
        self.no_app_home()
        (self.home / ".bashrc").write_text("# >>> project .env x >>>\nedited\n# <<< project .env <<<\n")
        res = self.sync("extract", "--agent-only")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual((self.repo / "bashrc.sh").read_text(), "# >>> project .env x >>>\nedited\n# <<< project .env <<<\n")
        self.assertEqual((self.repo / "mods" / "m" / "main.js").read_text(), "x\n")


class CodexHooksTest(SyncCase):
    """codex-hooks.json into each Codex home's own hooks.json (Codex keeps its hooks in a file of its own, unlike Claude
    and Qwen, whose hooks sit inside settings.json). Another tool's hooks stay where they are; a home without the file —
    a second account nobody has hooked — gets it written."""

    FOREIGN_FILE = {"hooks": {"SessionStart": [{"hooks": [FOREIGN]}], "PreToolUse": [{"hooks": [FOREIGN]}]}}

    def setUp(self):
        super().setUp()
        self.codex = [self.home / ".codex", self.home / ".codex-personal"]
        for d in self.codex:
            d.mkdir()
        (self.codex[0] / "hooks.json").write_text(json.dumps(self.FOREIGN_FILE))
        (self.repo / "codex-hooks.json").write_text(json.dumps(
            {"hooks": {"SessionStart": [{"matcher": "startup|clear", "hooks": [NEW]}], "PostCompact": [{"hooks": [NEW]}]}}))

    def test_deploy_merges_where_the_file_exists_and_creates_it_where_it_does_not(self):
        res = self.sync("deploy")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        merged = json.loads((self.codex[0] / "hooks.json").read_text())
        self.assertEqual(merged["hooks"]["SessionStart"], [{"hooks": [FOREIGN]}, {"matcher": "startup|clear", "hooks": [NEW]}],
                         "the other tool's group keeps its place, ours is appended, so its hook indexes do not move")
        self.assertEqual(merged["hooks"]["PreToolUse"], [{"hooks": [FOREIGN]}])
        self.assertEqual(json.loads((self.codex[1] / "hooks.json").read_text())["hooks"]["PostCompact"], [{"hooks": [NEW]}])
        self.assertEqual(self.sync("status").returncode, 0, self.sync("status").stdout)
        self.assertTrue(any((self.state / "backups").rglob("hooks.json")), "hooks.json backed up before the change")

    def test_deploy_changes_nothing_the_second_time(self):
        self.sync("deploy")
        before = [(d / "hooks.json").read_text() for d in self.codex]
        self.assertEqual(self.sync("deploy").returncode, 0)
        self.assertEqual([(d / "hooks.json").read_text() for d in self.codex], before)

    def test_extract_keeps_the_other_tool_out_of_the_fragment(self):
        self.sync("deploy")
        live = json.loads((self.codex[0] / "hooks.json").read_text())
        live["hooks"]["SessionStart"][0]["hooks"].append({"type": "command", "command": "echo newer foreign"})
        (self.codex[0] / "hooks.json").write_text(json.dumps(live))
        self.sync("extract")
        fragment = json.loads((self.repo / "codex-hooks.json").read_text())
        self.assertEqual([h for g in fragment["hooks"]["SessionStart"] for h in g["hooks"]], [NEW])
        self.assertNotIn("newer foreign", json.dumps(fragment))

    def test_a_machine_without_codex_gets_nothing(self):
        for d in self.codex:
            shutil.rmtree(d)
        self.assertEqual(self.sync("deploy").returncode, 0)
        self.assertFalse(any(d.exists() for d in self.codex), "no Codex home is created by this component")
        self.assertNotIn("codex-hooks.json", self.sync("status").stdout)

    def test_the_environment_list_overrides_the_homes(self):
        other = self.home / "codex-from-env"      # not named `.codex*`: only the override can bring it in
        other.mkdir()
        self.assertEqual(self.sync_env({"HERDR_CODEX_DIRS": str(other)}, "deploy").returncode, 0)
        self.assertTrue((other / "hooks.json").is_file())
        self.assertEqual(json.loads((self.codex[0] / "hooks.json").read_text()), self.FOREIGN_FILE)

    def test_codex_hooks_are_agent_side(self):
        """A server with no Herdr app still marks its Codex compacts (install.sh server, docs/remote.md)."""
        out = self.sync("status", "--agent-only").stdout
        self.assertIn("codex-hooks.json", out)
        self.assertNotIn("mods/", out)


if __name__ == "__main__":
    unittest.main()
