#!/usr/bin/env python3
"""Tests for mods/agent-list/sessions.py: python3 -m unittest tests/herdr_sessions_test.py -v

Every test uses a temp state root (HERDR_PROFILE_STATE_DIR), a temp profile home and a fake `hc` script (HC_BIN) that
answers `ls --json`, `get <t> --json` and `send <t> <text>` from a JSON fixture (FAKE_HC_STATE) and logs the calls.
The real `hc` (the user's live terminals) is never called. The /proc readers (proc_env, proc_start, claude_session,
codex_session) are replaced on the module object where a test needs deterministic values.
"""
import contextlib
import importlib.util
import io
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import unittest
from datetime import date, datetime, timezone
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
MODULE_PATH = HERE.parent / "mods" / "agent-list" / "sessions.py"
_spec = importlib.util.spec_from_file_location("agent_list_sessions", MODULE_PATH)
sessions = importlib.util.module_from_spec(_spec)
sys.dont_write_bytecode = True  # keep __pycache__ out of the mod folder (it is deployed as is)
_spec.loader.exec_module(sessions)

FAKE_HC = """#!/usr/bin/env python3
import json, os, sys
state = json.load(open(os.environ["FAKE_HC_STATE"]))
args = sys.argv[1:]
with open(os.environ["FAKE_HC_CALLS"], "a") as calls:
    calls.write(json.dumps(args) + "\\n")
if not args:
    sys.exit(2)
if args[0] == "ls":
    if state.get("ls_fail"):
        sys.exit(1)
    print(json.dumps({"terminals": state.get("terminals", [])}))
elif args[0] == "get":
    detail = state.get("details", {}).get(args[1])
    if detail is None:
        sys.exit(1)
    print(json.dumps(detail))
elif args[0] == "send":
    with open(os.environ["FAKE_HC_LOG"], "a") as log:
        log.write(json.dumps({"terminal": args[1], "text": args[2]}) + "\\n")
    if state.get("send_fail"):
        print("send failed", file=sys.stderr)
        sys.exit(1)
else:
    sys.exit(2)
"""


class FakeTime:
    """Stands in for the module's `time`: a monotonic clock that only `sleep` advances."""

    def __init__(self):
        self.now = 1000.0

    def monotonic(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds

    def time(self):
        return __import__("time").time()


def shell_terminal(address, pid, space="spA", cwd="/w/p", where="proj / 1"):
    """(ls entry, `get` detail) of a plain shell terminal."""
    ls = {"address": address, "agent": "bash", "cwd": cwd, "state": "live", "where": where}
    detail = {"address": address, "argv": ["/bin/bash"], "cwd": cwd, "pid": pid, "state": "live",
              "foreground": {"argv": ["/bin/bash"], "cwd": cwd, "name": "bash", "pid": pid},
              "labels": {"herdr.space": space, "where": where}}
    return ls, detail


def agent_terminal(address, app, shell_pid, pid, space="spA", argv=None, cwd="/w/p", where="proj / 1", name=None):
    """(ls entry, `get` detail) of a terminal whose foreground is an agent (or, with no `app`, any program)."""
    argv = argv or [name or app]
    ls = {"address": address, "agent": app, "cwd": cwd, "state": "live", "where": where}
    detail = {"address": address, "argv": ["/bin/bash"], "cwd": cwd, "pid": shell_pid, "state": "live",
              "foreground": {"argv": argv, "cwd": cwd, "name": name or Path(argv[0]).name, "pid": pid},
              "labels": {"herdr.space": space, "where": where}}
    if app:
        detail["status"] = {"app": app, "state": "done"}
    return ls, detail


class SessionsCase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="herdr-sessions-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.root = self.tmp / "state"
        self.home = self.tmp / "home" / "profA"
        self.home.mkdir(parents=True)
        (self.home / "profile.name").write_text("A\n")
        self.root.mkdir()
        self.write_profiles({"spaces": {"spA": "A", "spB": "B"}, "default": "main"})
        self.hc_state = {"terminals": [], "details": {}}
        self.state_file = self.tmp / "fake-hc-state.json"
        self.log_file = self.tmp / "fake-hc-send.log"
        self.calls_file = self.tmp / "fake-hc-calls.log"
        fake = self.tmp / "hc"
        fake.write_text(FAKE_HC)
        fake.chmod(0o755)
        env = mock.patch.dict(os.environ, {"HC_BIN": str(fake), "FAKE_HC_STATE": str(self.state_file),
                                           "FAKE_HC_LOG": str(self.log_file), "FAKE_HC_CALLS": str(self.calls_file),
                                           "HERDR_PROFILE_STATE_DIR": str(self.root),
                                           "HOME": str(self.tmp / "fakehome")})  # never read the real stores
        env.start()
        self.addCleanup(env.stop)
        self.flush()

    # ---- helpers

    def write_profiles(self, data):
        (self.root / "profiles.json").write_text(json.dumps(data))

    def flush(self):
        self.state_file.write_text(json.dumps(self.hc_state))

    def put(self, pair):
        ls, detail = pair
        self.hc_state["terminals"] = [t for t in self.hc_state["terminals"] if t["address"] != ls["address"]] + [ls]
        self.hc_state["details"][ls["address"]] = detail
        self.flush()

    def drop(self, address):
        self.hc_state["terminals"] = [t for t in self.hc_state["terminals"] if t["address"] != address]
        self.hc_state["details"].pop(address, None)
        self.flush()

    def sent(self):
        if not self.log_file.exists():
            return []
        return [json.loads(line) for line in self.log_file.read_text().splitlines()]

    def hc_calls(self):
        if not self.calls_file.exists():
            return []
        return [json.loads(line) for line in self.calls_file.read_text().splitlines()]

    def patch(self, name, value):
        patcher = mock.patch.object(sessions, name, value)
        patcher.start()
        self.addCleanup(patcher.stop)

    def snapshot_path(self):
        return sessions.snapshot_file(self.root, self.home)

    def read_snapshot(self):
        return json.loads(self.snapshot_path().read_text())

    def write_snapshot(self, terminals):
        sessions.write_json(self.snapshot_path(), {"profile": "A", "at": 1, "terminals": terminals})


# ---- resume_command

class ResumeCommandTest(unittest.TestCase):
    def claude(self, argv, **extra):
        return {"app": "claude-code", "argv": argv, "cwd": "/w/p", "session": "abc", **extra}

    def test_claude_with_session_keeps_flags_and_appends_resume(self):
        self.assertEqual(sessions.resume_command(self.claude(["claude", "--model", "opus"])),
                         "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' claude --model opus --resume abc")

    def test_claude_drops_session_and_mode_flags(self):
        cases = {
            "--continue": ["claude", "--continue", "--model", "opus"],
            "-c": ["claude", "-c", "--model", "opus"],
            "--resume X": ["claude", "--resume", "X", "--model", "opus"],
            "-r X": ["claude", "-r", "X", "--model", "opus"],
            "--resume=X": ["claude", "--resume=X", "--model", "opus"],
            "--session-id X": ["claude", "--session-id", "X", "--model", "opus"],
            "--session-id=X": ["claude", "--session-id=X", "--model", "opus"],
            "--from-pr 7": ["claude", "--from-pr", "7", "--model", "opus"],
            "-p": ["claude", "-p", "--model", "opus"],
            "--print": ["claude", "--print", "--model", "opus"],
            "--fork-session": ["claude", "--fork-session", "--model", "opus"],
        }
        for label, argv in cases.items():
            with self.subTest(flag=label):
                self.assertEqual(sessions.resume_command(self.claude(argv)),
                                 "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' claude --model opus --resume abc")

    def test_claude_value_after_dropped_flag_is_not_kept_but_next_flag_is(self):
        argv = ["claude", "--resume", "old-id", "--model", "opus", "-r", "other", "--verbose"]
        self.assertEqual(sessions.resume_command(self.claude(argv)),
                         "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' claude --model opus --verbose --resume abc")

    def test_claude_config_dir_is_prefixed(self):
        entry = self.claude(["claude", "--model", "opus"], config_dir="/c/dir")
        self.assertEqual(sessions.resume_command(entry),
                         "cd /w/p && CLAUDE_CONFIG_DIR=/c/dir bash -ic 'exec \"$0\" \"$@\"' claude --model opus --resume abc")

    def test_claude_config_dir_with_spaces_is_quoted(self):
        entry = self.claude(["claude"], config_dir="/c/my dir")
        self.assertEqual(sessions.resume_command(entry),
                         "cd /w/p && CLAUDE_CONFIG_DIR='/c/my dir' bash -ic 'exec \"$0\" \"$@\"' claude --resume abc")

    def test_cwd_with_spaces_is_quoted(self):
        entry = self.claude(["claude"], cwd="/w/my proj")
        self.assertEqual(sessions.resume_command(entry), "cd '/w/my proj' && bash -ic 'exec \"$0\" \"$@\"' claude --resume abc")

    def test_flag_value_with_spaces_is_quoted(self):
        entry = self.claude(["claude", "--append-system-prompt", "be brief; ok"])
        self.assertEqual(sessions.resume_command(entry),
                         "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' claude --append-system-prompt 'be brief; ok' --resume abc")

    def test_claude_without_session_is_a_plain_start(self):
        entry = self.claude(["claude", "--model", "opus", "--resume", "gone"], session=None)
        self.assertEqual(sessions.resume_command(entry), "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' claude --model opus")

    def test_claude_program_with_a_path_is_kept(self):
        entry = self.claude(["/home/u/.local/bin/claude", "--model", "opus"])
        self.assertEqual(sessions.resume_command(entry), "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' /home/u/.local/bin/claude --model opus --resume abc")

    def test_claude_without_argv_uses_plain_claude(self):
        self.assertEqual(sessions.resume_command(self.claude([])), "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' claude --resume abc")

    def test_no_cwd_means_no_cd(self):
        self.assertEqual(sessions.resume_command(self.claude(["claude"], cwd=None)), "bash -ic 'exec \"$0\" \"$@\"' claude --resume abc")

    def test_codex(self):
        self.assertEqual(sessions.resume_command({"app": "codex", "argv": ["codex", "--x"], "cwd": "/w/p", "session": "s1"}),
                         "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' codex resume s1")
        self.assertEqual(sessions.resume_command({"app": "codex", "argv": ["codex"], "cwd": "/w/p", "session": None}),
                         "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' codex")

    def test_other_app_restarts_its_argv(self):
        entry = {"app": "aider", "argv": ["aider", "--model", "x y"], "cwd": "/w/p", "session": None}
        self.assertEqual(sessions.resume_command(entry), "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' aider --model 'x y'")

    def test_unknown_app_without_argv_has_no_command(self):
        self.assertIsNone(sessions.resume_command({"app": "mystery", "argv": [], "cwd": "/w/p"}))
        self.assertIsNone(sessions.resume_command({"app": "mystery", "cwd": "/w/p"}))

    def test_non_string_argv_items_are_ignored(self):
        entry = {"app": "aider", "argv": ["aider", 5, None, "-v"], "cwd": None}
        self.assertEqual(sessions.resume_command(entry), "bash -ic 'exec \"$0\" \"$@\"' aider -v")


# ---- profile ownership

class OwnershipTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="herdr-sessions-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)

    def test_profile_name_file_wins(self):
        home = self.tmp / "folder"
        home.mkdir()
        (home / "profile.name").write_text("  work \n")
        (home / "profile.color").write_text("#fff")
        self.assertEqual(sessions.profile_name(home), "work")

    def test_profile_name_falls_back_to_folder_with_color(self):
        home = self.tmp / "side"
        home.mkdir()
        (home / "profile.color").write_text("#fff")
        self.assertEqual(sessions.profile_name(home), "side")

    def test_empty_name_file_falls_back_to_folder_with_color(self):
        home = self.tmp / "side"
        home.mkdir()
        (home / "profile.name").write_text("\n")
        (home / "profile.color").write_text("#fff")
        self.assertEqual(sessions.profile_name(home), "side")

    def test_no_marks_means_no_profile(self):
        home = self.tmp / "plain"
        home.mkdir()
        self.assertIsNone(sessions.profile_name(home))
        self.assertIsNone(sessions.profile_name(self.tmp / "missing"))

    def test_owner_of_space_default_and_garbage(self):
        profiles = {"spaces": {"s1": "A"}, "default": "main"}
        self.assertEqual(sessions.owner_of(profiles, "s1"), "A")
        self.assertEqual(sessions.owner_of(profiles, "s2"), "main")
        self.assertIsNone(sessions.owner_of({}, "s1"))
        self.assertIsNone(sessions.owner_of({"spaces": ["x"]}, "s1"))
        self.assertIsNone(sessions.owner_of(None, "s1"))

    def test_owns(self):
        profiles = {"spaces": {"s1": "A", "s2": "B"}, "default": "main"}
        self.assertTrue(sessions.owns("A", profiles, "s1"))
        self.assertFalse(sessions.owns("A", profiles, "s2"))
        self.assertFalse(sessions.owns("A", profiles, "s3"))  # default belongs to main
        self.assertTrue(sessions.owns("main", profiles, "s3"))
        self.assertFalse(sessions.owns("A", profiles, None))  # no space: nobody's

    def test_no_profile_owns_everything(self):
        self.assertTrue(sessions.owns(None, {}, "anything"))
        self.assertTrue(sessions.owns(None, {}, None))

    def test_terminal_space_labels(self):
        self.assertEqual(sessions.terminal_space({"labels": {"herdr.space": "s1"}}), "s1")
        self.assertEqual(sessions.terminal_space({"labels": {"herdr.panel-shell": "s2"}}), "s2")
        self.assertIsNone(sessions.terminal_space({"labels": None}))
        self.assertIsNone(sessions.terminal_space({}))


# ---- snapshot

class SnapshotTest(SessionsCase):
    def setUp(self):
        super().setUp()
        self.env_map = {}
        self.claude_calls = []
        self.patch("proc_env", lambda pid, name: self.env_map.get((pid, name)))
        self.patch("proc_start", lambda pid: 1000.0)
        self.patch("claude_session", self.fake_claude_session)
        self.codex_pool = ["cdx-1", "cdx-2"]
        self.patch("codex_session", self.fake_codex_session)

    def fake_claude_session(self, root, address, pid, config_dir):
        self.claude_calls.append((root, address, pid, config_dir))
        return f"claude-{address}"

    def fake_codex_session(self, pid, cwd, taken=()):
        return next((s for s in self.codex_pool if s not in taken), None)

    def test_records_only_the_profiles_agent_terminals(self):
        self.env_map[(11303, "CLAUDE_CONFIG_DIR")] = "/cfg/a"
        self.put(agent_terminal("t1", "claude-code", 100, 11303, argv=["claude", "--model", "opus"], name="claude"))
        self.put(shell_terminal("t2", 200))
        self.put(agent_terminal("t3", "claude-code", 300, 11400, space="spB", name="claude"))
        self.put(agent_terminal("t4", "codex", 400, 11500, name="codex"))
        self.put(agent_terminal("t5", "claude-code", 500, 11600, space="spZ", name="claude"))  # default owner: main
        res = sessions.snapshot(self.home, self.root)
        self.assertEqual(res["ok"], True)
        self.assertEqual(res["agents"], 2)
        data = self.read_snapshot()
        self.assertEqual(data["profile"], "A")
        self.assertEqual(set(data["terminals"]), {"t1", "t4"})
        self.assertEqual(data["terminals"]["t1"], {
            "app": "claude-code", "argv": ["claude", "--model", "opus"], "cwd": "/w/p", "pid": 11303, "shell_pid": 100,
            "session": "claude-t1", "config_dir": "/cfg/a", "env": {"CLAUDE_CONFIG_DIR": "/cfg/a"},
            "where": "proj / 1", "space": "spA", "name": None})
        self.assertEqual(res["names"], {"t1": None, "t4": None})
        self.assertEqual(res["ids"], {"t1": {"app": "claude-code", "id": "claude-t1"}, "t4": {"app": "codex", "id": "cdx-1"}})
        self.assertEqual(data["terminals"]["t4"]["session"], "cdx-1")
        self.assertEqual(data["terminals"]["t4"]["config_dir"], None)
        self.assertEqual(self.claude_calls, [(self.root, "t1", 11303, Path("/cfg/a"))])

    def test_shell_terminals_are_not_even_fetched(self):
        self.put(shell_terminal("t2", 200))
        self.put(agent_terminal("t1", "claude-code", 100, 11303, name="claude"))
        sessions.snapshot(self.home, self.root)
        self.assertIn(["get", "t1", "--json"], self.hc_calls())
        self.assertNotIn(["get", "t2", "--json"], self.hc_calls())

    def test_not_live_and_nested_addresses_are_skipped(self):
        ls, detail = agent_terminal("t1", "claude-code", 100, 11303, name="claude")
        self.put((dict(ls, state="dead"), detail))
        self.put(agent_terminal("m/t9", "claude-code", 900, 11999, name="claude"))
        sessions.snapshot(self.home, self.root)
        self.assertEqual(self.read_snapshot()["terminals"], {})

    def test_unowned_space_falls_to_the_default_owner(self):
        self.write_profiles({"spaces": {}, "default": "A"})
        self.put(agent_terminal("t1", "claude-code", 100, 11303, space="spZ", name="claude"))
        sessions.snapshot(self.home, self.root)
        self.assertEqual(set(self.read_snapshot()["terminals"]), {"t1"})

    def test_home_without_profile_owns_every_space(self):
        plain = self.tmp / "plainhome"
        plain.mkdir()
        self.put(agent_terminal("t1", "claude-code", 100, 11303, space="spA", name="claude"))
        self.put(agent_terminal("t3", "claude-code", 300, 11400, space="spB", name="claude"))
        res = sessions.snapshot(plain, self.root)
        self.assertEqual(res["file"], str(self.root / "sessions" / "plainhome.json"))
        data = json.loads(Path(res["file"]).read_text())
        self.assertIsNone(data["profile"])
        self.assertEqual(set(data["terminals"]), {"t1", "t3"})

    def test_profile_from_folder_with_color(self):
        side = self.tmp / "home" / "side"
        side.mkdir()
        (side / "profile.color").write_text("#abc")
        self.write_profiles({"spaces": {"spA": "side"}})
        self.put(agent_terminal("t1", "claude-code", 100, 11303, name="claude"))
        res = sessions.snapshot(side, self.root)
        self.assertEqual(res["file"], str(self.root / "sessions" / "side.json"))
        self.assertEqual(set(json.loads(Path(res["file"]).read_text())["terminals"]), {"t1"})

    def test_two_codex_terminals_get_different_sessions(self):
        self.put(agent_terminal("t4", "codex", 400, 11500, name="codex"))
        self.put(agent_terminal("t5", "codex", 500, 11501, name="codex"))
        sessions.snapshot(self.home, self.root)
        terminals = self.read_snapshot()["terminals"]
        self.assertEqual({terminals["t4"]["session"], terminals["t5"]["session"]}, {"cdx-1", "cdx-2"})

    def test_codex_without_rollout_has_no_session_and_takes_nothing(self):
        self.codex_pool = []
        self.put(agent_terminal("t4", "codex", 400, 11500, name="codex"))
        res = sessions.snapshot(self.home, self.root)
        self.assertIsNone(self.read_snapshot()["terminals"]["t4"]["session"])
        self.assertEqual(res["ids"], {})  # no known session: no id to copy

    def test_agent_that_is_a_shell_by_name_is_not_recorded(self):
        # status says an app, but the foreground process is the shell itself
        ls, detail = agent_terminal("t1", "claude-code", 100, 11303, name="bash")
        self.put((ls, detail))
        sessions.snapshot(self.home, self.root)
        self.assertEqual(self.read_snapshot()["terminals"], {})

    def test_unchanged_terminals_do_not_rewrite_the_file(self):
        self.put(agent_terminal("t1", "claude-code", 100, 11303, name="claude"))
        sessions.snapshot(self.home, self.root)
        data = self.read_snapshot()
        data["at"] = 1
        sessions.write_json(self.snapshot_path(), data)
        sessions.snapshot(self.home, self.root)
        self.assertEqual(self.read_snapshot()["at"], 1)

    def test_core_not_answering(self):
        self.hc_state["ls_fail"] = True
        self.flush()
        res = sessions.snapshot(self.home, self.root)
        self.assertEqual(res["ok"], False)
        self.assertFalse(self.snapshot_path().exists())

    def test_missing_hc_binary_is_not_an_answer(self):
        with mock.patch.dict(os.environ, {"HC_BIN": str(self.tmp / "no-such-hc")}):
            self.assertFalse(sessions.snapshot(self.home, self.root)["ok"])

    def test_terminal_gone_from_ls_is_dropped(self):
        self.write_snapshot({"t1": {"app": "claude-code", "shell_pid": 100}})
        sessions.snapshot(self.home, self.root)
        self.assertEqual(self.read_snapshot()["terminals"], {})

    def test_failing_get_keeps_the_old_entry(self):
        old = {"app": "claude-code", "argv": ["claude"], "cwd": "/w/p", "pid": 1, "shell_pid": 100, "session": "s"}
        self.write_snapshot({"t1": old})
        ls, _ = shell_terminal("t1", 200)
        self.hc_state["terminals"] = [ls]  # listed, but `get` has no answer for it
        self.flush()
        sessions.snapshot(self.home, self.root)
        self.assertEqual(self.read_snapshot()["terminals"], {"t1": old})

    # ---- carry-forward

    def old_entry(self, shell_pid):
        return {"app": "claude-code", "argv": ["claude"], "cwd": "/w/p", "pid": 11303, "shell_pid": shell_pid,
                "session": "s-old", "config_dir": None, "where": "proj / 1", "space": "spA"}

    def test_old_entry_is_kept_when_the_terminal_got_a_new_shell(self):
        old = self.old_entry(100)
        self.write_snapshot({"t1": old})
        self.put(shell_terminal("t1", 200))  # new shell pid: the core restarted the terminal
        sessions.snapshot(self.home, self.root)
        self.assertEqual(self.read_snapshot()["terminals"], {"t1": old})

    def test_old_entry_is_dropped_when_the_shell_is_the_same(self):
        self.write_snapshot({"t1": self.old_entry(100)})
        self.put(shell_terminal("t1", 100))  # same shell: the owner quit the agent
        sessions.snapshot(self.home, self.root)
        self.assertEqual(self.read_snapshot()["terminals"], {})

    def test_old_entry_is_replaced_when_an_agent_runs_again(self):
        self.write_snapshot({"t1": self.old_entry(100)})
        self.put(agent_terminal("t1", "claude-code", 200, 12000, name="claude"))
        sessions.snapshot(self.home, self.root)
        entry = self.read_snapshot()["terminals"]["t1"]
        self.assertEqual((entry["shell_pid"], entry["pid"], entry["session"]), (200, 12000, "claude-t1"))

    def test_old_entry_of_another_profiles_space_is_not_carried(self):
        self.write_snapshot({"t1": self.old_entry(100)})
        self.put(shell_terminal("t1", 200, space="spB"))
        sessions.snapshot(self.home, self.root)
        self.assertEqual(self.read_snapshot()["terminals"], {})

    def test_old_entry_is_kept_when_another_program_runs_in_a_new_shell_less_terminal(self):
        # a terminal with no foreground info at all counts as a shell
        old = self.old_entry(100)
        self.write_snapshot({"t1": old})
        ls, detail = shell_terminal("t1", 200)
        detail["foreground"] = {}
        self.put((ls, detail))
        sessions.snapshot(self.home, self.root)
        self.assertEqual(self.read_snapshot()["terminals"], {"t1": old})

    def test_main_prints_json_and_exits_zero(self):
        self.put(agent_terminal("t1", "claude-code", 100, 11303, name="claude"))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = sessions.main(["snapshot", "--home", str(self.home)])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out.getvalue())["agents"], 1)

    def test_main_exits_one_when_the_core_is_silent(self):
        self.hc_state["ls_fail"] = True
        self.flush()
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = sessions.main(["snapshot", "--home", str(self.home)])
        self.assertEqual(code, 1)


# ---- restore

class RestoreTest(SessionsCase):
    def setUp(self):
        super().setUp()
        self.patch("claude_transcript", lambda entry: True)
        self.entry = {"app": "claude-code", "argv": ["claude", "--model", "opus"], "cwd": "/w/p", "pid": 11303,
                      "shell_pid": 100, "session": "sid-1", "config_dir": None, "where": "da / 1", "space": "spA"}
        self.write_snapshot({"t2d": dict(self.entry)})

    def restore(self, **kwargs):
        kwargs.setdefault("wait", 0.0)
        kwargs.setdefault("poll", 0.0)
        return sessions.restore(self.home, self.root, **kwargs)

    def whys(self, report):
        return [(s["terminal"], s["why"]) for s in report["skipped"]]

    def test_new_shell_gets_the_resume_command_and_the_snapshot_is_updated(self):
        self.put(shell_terminal("t2d", 200))
        report = self.restore()
        command = "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' claude --model opus --resume sid-1"
        self.assertEqual(self.sent(), [{"terminal": "t2d", "text": command}])
        self.assertEqual(report["skipped"], [])
        self.assertEqual(len(report["resumed"]), 1)
        item = report["resumed"][0]
        self.assertEqual((item["terminal"], item["app"], item["session"], item["command"]),
                         ("t2d", "claude-code", "sid-1", command))
        self.assertNotIn("error", item)
        entry = self.read_snapshot()["terminals"]["t2d"]
        self.assertEqual(entry["shell_pid"], 200)
        self.assertIn("resumed_at", entry)
        self.assertEqual({**entry, "shell_pid": 100, "resumed_at": None}, {**self.entry, "resumed_at": None})
        self.assertTrue((self.root / "sessions" / "claims" / "t2d-200").exists())

    def test_the_resumed_entry_is_not_resumed_again_by_a_later_restore(self):
        self.put(shell_terminal("t2d", 200))
        self.restore()
        report = self.restore()
        self.assertEqual(self.whys(report), [("t2d", "quit by the owner")])
        self.assertEqual(len(self.sent()), 1)

    def test_same_shell_means_the_owner_quit_the_agent(self):
        self.put(shell_terminal("t2d", 100))
        report = self.restore()
        self.assertEqual(self.whys(report), [("t2d", "quit by the owner")])
        self.assertEqual(report["resumed"], [])
        self.assertEqual(self.sent(), [])

    def test_agent_still_running_in_the_same_shell(self):
        self.put(agent_terminal("t2d", "claude-code", 100, 11303, name="claude"))
        report = self.restore()
        self.assertEqual(self.whys(report), [("t2d", "still running")])
        self.assertEqual(self.sent(), [])

    def test_another_program_in_a_new_shell(self):
        self.put(agent_terminal("t2d", None, 200, 7777, argv=["vim", "x.txt"], name="vim"))
        report = self.restore()
        self.assertEqual(self.whys(report), [("t2d", "something else runs there")])
        self.assertEqual(self.sent(), [])

    def test_dry_run_sends_nothing_and_changes_nothing(self):
        self.put(shell_terminal("t2d", 200))
        before = self.snapshot_path().read_text()
        report = self.restore(dry_run=True)
        self.assertEqual(len(report["resumed"]), 1)
        self.assertEqual(report["resumed"][0]["command"], "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' claude --model opus --resume sid-1")
        self.assertEqual(self.sent(), [])
        self.assertFalse(self.log_file.exists())
        self.assertEqual(self.snapshot_path().read_text(), before)
        self.assertFalse((self.root / "sessions" / "claims" / "t2d-200").exists())
        # a real restore after the dry run still works
        self.assertEqual(len(self.restore()["resumed"]), 1)

    def test_second_window_is_refused_by_the_claim(self):
        self.put(shell_terminal("t2d", 200))
        before = self.snapshot_path().read_text()
        self.assertEqual(len(self.restore()["resumed"]), 1)
        self.snapshot_path().write_text(before)  # the second window read the snapshot before the first rewrote it
        report = self.restore()
        self.assertEqual(self.whys(report), [("t2d", "another window resumed it")])
        self.assertEqual(report["resumed"], [])
        self.assertEqual(len(self.sent()), 1)

    def test_a_new_shell_pid_is_claimed_separately(self):
        self.put(shell_terminal("t2d", 200))
        before = self.snapshot_path().read_text()
        self.restore()
        self.snapshot_path().write_text(before)
        self.put(shell_terminal("t2d", 300))  # restarted again
        self.assertEqual(len(self.restore()["resumed"]), 1)
        self.assertEqual(len(self.sent()), 2)

    def test_old_claims_are_cleaned_up(self):
        claims = self.root / "sessions" / "claims"
        claims.mkdir(parents=True)
        stale, fresh = claims / "old-1", claims / "new-1"
        stale.write_text("")
        fresh.write_text("")
        week_ago = __import__("time").time() - 8 * 86400
        os.utime(stale, (week_ago, week_ago))
        self.put(shell_terminal("t2d", 200))
        self.restore()
        self.assertFalse(stale.exists())
        self.assertTrue(fresh.exists())

    def test_terminal_missing_from_ls_is_skipped_after_ten_seconds(self):
        clock = FakeTime()
        self.patch("time", clock)
        report = self.restore(wait=60.0, poll=2.0)
        self.assertEqual(self.whys(report), [("t2d", "no such terminal")])
        self.assertGreater(clock.now, 1010.0)
        self.assertLess(clock.now, 1020.0)
        self.assertEqual(self.sent(), [])

    def test_terminal_missing_only_briefly_is_still_resumed(self):
        clock = FakeTime()
        self.patch("time", clock)
        real_sleep = clock.sleep

        def sleep(seconds):
            real_sleep(seconds)
            if clock.now >= 1004.0:  # the terminal shows up after a few polls
                self.put(shell_terminal("t2d", 200))

        clock.sleep = sleep
        report = self.restore(wait=60.0, poll=2.0)
        self.assertEqual(report["skipped"], [])
        self.assertEqual(len(report["resumed"]), 1)
        self.assertEqual(len(self.sent()), 1)

    def test_missing_terminal_before_the_threshold_gives_up_on_the_deadline(self):
        clock = FakeTime()
        self.patch("time", clock)
        report = self.restore(wait=4.0, poll=2.0)
        self.assertEqual(self.whys(report), [("t2d", "the core or the shell did not come up in time")])

    def test_shell_not_up_yet_gives_up_on_the_deadline(self):
        ls, detail = shell_terminal("t2d", 200)
        detail["state"] = "starting"
        self.put((ls, detail))
        report = self.restore()
        self.assertEqual(self.whys(report), [("t2d", "the core or the shell did not come up in time")])
        self.assertEqual(self.sent(), [])

    def test_core_not_answering_gives_up_on_the_deadline(self):
        self.hc_state["ls_fail"] = True
        self.flush()
        report = self.restore()
        self.assertEqual(self.whys(report), [("t2d", "the core or the shell did not come up in time")])

    def test_no_transcript_starts_the_claude_fresh(self):
        self.patch("claude_transcript", lambda entry: False)
        self.put(shell_terminal("t2d", 200))
        report = self.restore()
        self.assertEqual(self.sent(), [{"terminal": "t2d", "text": "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' claude --model opus"}])
        self.assertIsNone(report["resumed"][0]["session"])

    def test_claude_without_a_known_session_is_not_checked_and_starts_fresh(self):
        self.write_snapshot({"t2d": {**self.entry, "session": None}})
        self.patch("claude_transcript", mock.Mock(side_effect=AssertionError("must not be asked")))
        self.put(shell_terminal("t2d", 200))
        self.restore()
        self.assertEqual(self.sent(), [{"terminal": "t2d", "text": "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' claude --model opus"}])

    def test_codex_entry_is_resumed_without_a_transcript_check(self):
        self.patch("claude_transcript", mock.Mock(side_effect=AssertionError("claude only")))
        self.write_snapshot({"t2d": {"app": "codex", "argv": ["codex"], "cwd": "/w/p", "pid": 5, "shell_pid": 100,
                                     "session": "cdx-9", "where": "x"}})
        self.put(shell_terminal("t2d", 200))
        self.restore()
        self.assertEqual(self.sent(), [{"terminal": "t2d", "text": "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' codex resume cdx-9"}])

    def test_entry_without_a_command_is_skipped(self):
        self.write_snapshot({"t2d": {"app": "mystery", "argv": [], "cwd": "/w/p", "shell_pid": 100, "where": "x"}})
        self.put(shell_terminal("t2d", 200))
        report = self.restore()
        self.assertEqual(self.whys(report), [("t2d", "no command")])
        self.assertEqual(self.sent(), [])

    def test_failed_send_is_reported_on_the_item(self):
        self.hc_state["send_fail"] = True
        self.put(shell_terminal("t2d", 200))
        report = self.restore()
        self.assertEqual(report["resumed"][0]["error"], "send failed")

    def test_several_terminals_are_handled_independently(self):
        entries = {"t2d": dict(self.entry), "t3": {**self.entry, "shell_pid": 300, "where": "b"},
                   "t4": {**self.entry, "shell_pid": 400, "where": "c"}}
        self.write_snapshot(entries)
        self.put(shell_terminal("t2d", 201))   # restarted: resumed
        self.put(shell_terminal("t3", 300))    # same shell: quit by the owner
        self.put(agent_terminal("t4", "claude-code", 400, 11303, name="claude"))  # still running
        report = self.restore()
        self.assertEqual([r["terminal"] for r in report["resumed"]], ["t2d"])
        self.assertEqual(sorted(self.whys(report)), [("t3", "quit by the owner"), ("t4", "still running")])
        data = self.read_snapshot()["terminals"]
        self.assertEqual((data["t2d"]["shell_pid"], data["t3"]["shell_pid"]), (201, 300))

    def test_empty_or_missing_snapshot_does_nothing(self):
        self.snapshot_path().unlink()
        report = self.restore()
        self.assertEqual((report["resumed"], report["skipped"]), ([], []))
        self.assertFalse(self.snapshot_path().exists())

    def test_main_restore_dry_run(self):
        self.put(shell_terminal("t2d", 200))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = sessions.main(["restore", "--home", str(self.home), "--dry-run", "--wait", "0"])
        self.assertEqual(code, 0)
        self.assertEqual(len(json.loads(out.getvalue())["resumed"]), 1)
        self.assertEqual(self.sent(), [])


# ---- session ids

class ClaudeSessionTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="herdr-sessions-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.root = self.tmp / "state"
        self.config = self.tmp / "claude-config"
        self.record = self.root / "sessions" / "claude" / "t1.json"
        self.start = 1_000_000.0
        self.started = self.start
        patcher = mock.patch.object(sessions, "proc_start", lambda pid: self.started)
        patcher.start()
        self.addCleanup(patcher.stop)

    def hook(self, session_id="hook-1", mtime=None):
        sessions.write_json(self.record, {"session_id": session_id})
        if mtime is not None:
            os.utime(self.record, (mtime, mtime))

    def own(self, pid=42, session_id="own-1", file_pid=None):
        sessions.write_json(self.config / "sessions" / f"{pid}.json",
                            {"pid": pid if file_pid is None else file_pid, "sessionId": session_id})

    def session(self):
        return sessions.claude_session(self.root, "t1", 42, self.config)

    def test_hook_record_newer_than_the_process_wins(self):
        self.hook(mtime=self.start + 500)
        self.own()
        self.assertEqual(self.session(), "hook-1")

    def test_older_hook_record_falls_back_to_the_claude_own_file(self):
        self.hook(mtime=self.start - 500)
        self.own()
        self.assertEqual(self.session(), "own-1")

    def test_clock_slack(self):
        self.own()
        self.hook(mtime=self.start - 1.0)
        self.assertEqual(self.session(), "hook-1")
        self.hook(mtime=self.start - 3.0)
        self.assertEqual(self.session(), "own-1")

    def test_unknown_start_trusts_the_hook_record(self):
        self.hook(mtime=1.0)
        self.started = None
        self.assertEqual(self.session(), "hook-1")

    def test_hook_record_without_session_id_is_ignored(self):
        sessions.write_json(self.record, {"other": 1})
        self.own()
        self.assertEqual(self.session(), "own-1")

    def test_corrupt_hook_record_is_ignored(self):
        self.record.parent.mkdir(parents=True)
        self.record.write_text("{not json")
        self.own()
        self.assertEqual(self.session(), "own-1")

    def test_own_file_of_another_pid_is_ignored(self):
        self.own(file_pid=43)
        self.assertIsNone(self.session())

    def test_nothing_known(self):
        self.assertIsNone(self.session())

    def test_own_file_without_session_id_is_ignored(self):
        sessions.write_json(self.config / "sessions" / "42.json", {"pid": 42})
        self.assertIsNone(self.session())

    def test_claude_transcript(self):
        config = self.tmp / "cfg"
        (config / "projects" / "-w-p").mkdir(parents=True)
        (config / "projects" / "-w-p" / "sid-1.jsonl").write_text("{}\n")
        self.assertTrue(sessions.claude_transcript({"config_dir": str(config), "session": "sid-1"}))
        self.assertFalse(sessions.claude_transcript({"config_dir": str(config), "session": "sid-2"}))


class CodexSessionTest(unittest.TestCase):
    CWD = "/w/p"

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="herdr-sessions-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.codex_home = self.tmp / "codex"
        self.now = __import__("time").time()
        self.started = self.now - 100
        self.env = {"CODEX_HOME": str(self.codex_home)}
        self.patch("proc_start", lambda pid: self.started)
        self.patch("proc_env", lambda pid, name: self.env.get(name))

    def patch(self, name, value):
        patcher = mock.patch.object(sessions, name, value)
        patcher.start()
        self.addCleanup(patcher.stop)

    def rollout(self, session_id, age, cwd=None, source="cli", first_line=None):
        """A rollout file written `age` seconds ago, in today's folder."""
        today = date.today()
        folder = self.codex_home / "sessions" / f"{today:%Y}" / f"{today:%m}" / f"{today:%d}"
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / f"rollout-2026-01-01T00-00-00-{session_id}.jsonl"
        meta = {"type": "session_meta", "payload": {"id": session_id, "cwd": cwd or self.CWD, "source": source}}
        path.write_text((first_line if first_line is not None else json.dumps(meta)) + "\n" + '{"type":"event"}\n')
        os.utime(path, (self.now - age, self.now - age))
        return path

    def session(self, taken=()):
        return sessions.codex_session(77, self.CWD, taken)

    def test_picks_the_newest_matching_rollout(self):
        self.rollout("older", 50)
        self.rollout("newest", 10)
        self.rollout("middle", 30)
        self.assertEqual(self.session(), "newest")

    def test_skips_subagent_rollout(self):
        self.rollout("main", 50)
        self.rollout("sub", 5, source={"subagent": {"thread_spawn": {"depth": 1}}})
        self.assertEqual(self.session(), "main")

    def test_skips_other_cwd(self):
        self.rollout("mine", 50)
        self.rollout("elsewhere", 5, cwd="/w/other")
        self.assertEqual(self.session(), "mine")

    def test_skips_taken_ids(self):
        self.rollout("a", 50)
        self.rollout("b", 5)
        self.assertEqual(self.session(taken={"b"}), "a")
        self.assertIsNone(self.session(taken={"a", "b"}))

    def test_skips_rollouts_written_before_the_process_started(self):
        self.rollout("before", 500)
        self.assertIsNone(self.session())
        self.rollout("after", 20)
        self.assertEqual(self.session(), "after")

    def test_skips_unreadable_rollouts(self):
        self.rollout("good", 50)
        self.rollout("garbage", 5, first_line="{not json")
        self.rollout("nopayload", 4, first_line=json.dumps({"type": "session_meta"}))
        self.rollout("noid", 3, first_line=json.dumps({"payload": {"cwd": self.CWD}}))
        self.assertEqual(self.session(), "good")

    def test_no_sessions_folder(self):
        self.assertIsNone(self.session())

    def test_unknown_process_start_gives_nothing(self):
        self.rollout("a", 10)
        self.started = None
        self.assertIsNone(self.session())

    def test_codex_home_comes_from_the_process_environment(self):
        self.rollout("a", 10)
        self.env = {}  # no CODEX_HOME: the default ~/.codex is searched, not the temp tree
        with mock.patch.object(Path, "home", return_value=self.tmp / "nohome"):
            self.assertIsNone(self.session())

    def test_missing_cwd_in_payload_does_not_match(self):
        self.rollout("a", 10, first_line=json.dumps({"payload": {"id": "a", "source": "cli"}}))
        self.assertIsNone(self.session())


# ---- agent recognition

class AppOfTest(unittest.TestCase):
    def test_status_app_wins_and_is_aliased(self):
        self.assertEqual(sessions.app_of({"app": "qwen-code"}, ["vim"]), "qwen")
        self.assertEqual(sessions.app_of({"app": "claude"}, []), "claude-code")
        self.assertEqual(sessions.app_of({"app": "pi-coding-agent"}, []), "pi")
        self.assertEqual(sessions.app_of({"app": "claude-code"}, ["node", "/usr/bin/qwen"]), "claude-code")
        self.assertEqual(sessions.app_of({"app": "aider"}, ["aider"]), "aider")  # unknown: kept as is

    def test_argv_decides_without_status(self):
        cases = [
            (["node", "/usr/bin/qwen"], "qwen"),
            (["node", "/usr/lib/node_modules/@qwen-code/qwen-code/cli-entry.js", "--yolo"], "qwen"),
            (["pi"], "pi"),
            (["node", "--no-warnings", "/x/node_modules/@earendil-works/pi-coding-agent/dist/cli.js"], "pi"),
            (["opencode"], "opencode"),
            (["/home/u/.local/bin/claude", "--model", "opus"], "claude-code"),
            (["codex"], "codex"),
            (["vim", "x"], None),
            ([], None),
        ]
        for argv, expected in cases:
            with self.subTest(argv=argv):
                self.assertEqual(sessions.app_of({}, argv), expected)

    def test_status_without_app_falls_back_to_argv(self):
        self.assertEqual(sessions.app_of({"state": "done"}, ["opencode"]), "opencode")
        self.assertEqual(sessions.app_of(None, ["opencode"]), "opencode")

    def test_directory_named_like_an_agent_is_not_an_agent(self):
        # Only the script's own name and its node_modules package count, not other folders of its path.
        self.assertIsNone(sessions.app_of({}, ["node", "/home/pi/project/server.js"]))
        self.assertIsNone(sessions.app_of({}, ["node", "/srv/claude/x.js"]))
        self.assertIsNone(sessions.app_of({}, ["python3", "/home/codex/job.py"]))
        self.assertIsNone(sessions.app_of({}, ["node", "/opt/opencode/app.js"]))

    def test_runtime_option_with_a_value_is_not_the_script(self):
        argv = ["node", "--require", "/x/preload.js", "/usr/bin/qwen", "--yolo"]
        self.assertEqual(sessions.app_of({}, argv), "qwen")
        self.assertEqual(sessions.flags_of(argv), ["--yolo"])


class FlagsOfTest(unittest.TestCase):
    def test_node_script_flags_start_after_the_script(self):
        self.assertEqual(sessions.flags_of(["node", "--inspect", "/usr/bin/qwen", "--yolo", "-m", "x"]),
                         ["--yolo", "-m", "x"])

    def test_plain_program(self):
        self.assertEqual(sessions.flags_of(["pi", "--model", "m"]), ["--model", "m"])

    def test_edges(self):
        self.assertEqual(sessions.flags_of([]), [])
        self.assertEqual(sessions.flags_of(["node"]), [])
        self.assertEqual(sessions.flags_of(["node", "--inspect"]), [])
        self.assertEqual(sessions.flags_of(["/usr/bin/node", "/x/cli.js", "-c"]), ["-c"])


class AgentResumeCommandTest(unittest.TestCase):
    def test_qwen_from_node_argv(self):
        argv = ["node", "/usr/lib/node_modules/@qwen-code/qwen-code/cli-entry.js", "--yolo", "-c", "--continue",
                "-r", "X", "--session-id", "Y", "-p", "hello", "--prompt-interactive", "hi", "-i", "z",
                "--fork-session", "-m", "x"]
        entry = {"app": "qwen", "argv": argv, "cwd": "/w/p", "session": "q1", "env": {}}
        self.assertEqual(sessions.resume_command(entry), "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' qwen --yolo -m x --resume q1")

    def test_qwen_env_is_prefixed_and_equals_forms_are_dropped(self):
        entry = {"app": "qwen", "argv": ["node", "/usr/bin/qwen", "--resume=X", "--prompt=hi"], "cwd": "/w/p",
                 "session": "q1", "env": {"QWEN_HOME": "/q h"}}
        self.assertEqual(sessions.resume_command(entry), "cd /w/p && QWEN_HOME='/q h' bash -ic 'exec \"$0\" \"$@\"' qwen --resume q1")

    def test_qwen_runtime_path_is_not_kept(self):
        entry = {"app": "qwen", "argv": ["/usr/bin/node", "/usr/bin/qwen", "--yolo"], "cwd": "/w/p", "session": "q1"}
        self.assertEqual(sessions.resume_command(entry), "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' qwen --yolo --resume q1")

    def test_pi(self):
        argv = ["pi", "-c", "-r", "--session", "X", "--session-id", "Y", "--fork", "Z", "--no-session",
                "--export", "out.html", "--session-dir", "D", "--model", "m"]
        entry = {"app": "pi", "argv": argv, "cwd": "/w/p", "session": "p1", "env": {}}
        self.assertEqual(sessions.resume_command(entry), "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' pi --session-dir D --model m --session p1")

    def test_pi_env_prefix_is_sorted(self):
        env = {"PI_CODING_AGENT_SESSION_DIR": "/b", "PI_CODING_AGENT_DIR": "/a x"}
        entry = {"app": "pi", "argv": ["pi"], "cwd": "/w/p", "session": "p1", "env": env}
        self.assertEqual(sessions.resume_command(entry),
                         "cd /w/p && PI_CODING_AGENT_DIR='/a x' PI_CODING_AGENT_SESSION_DIR=/b bash -ic 'exec \"$0\" \"$@\"' pi --session p1")

    def test_pi_from_node_argv(self):
        argv = ["node", "--no-warnings", "/x/node_modules/@earendil-works/pi-coding-agent/dist/cli.js", "--model", "m"]
        entry = {"app": "pi", "argv": argv, "cwd": "/w/p", "session": "p1"}
        self.assertEqual(sessions.resume_command(entry), "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' pi --model m --session p1")

    def test_opencode(self):
        argv = ["opencode", "-s", "X", "--continue", "-c", "--fork", "--prompt", "hi", "--port", "4096"]
        entry = {"app": "opencode", "argv": argv, "cwd": "/w/p", "session": "ses_1", "env": {}}
        self.assertEqual(sessions.resume_command(entry), "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' opencode --port 4096 --session ses_1")

    def test_opencode_env_prefix(self):
        entry = {"app": "opencode", "argv": ["opencode"], "cwd": "/w/p", "session": "ses_1",
                 "env": {"XDG_DATA_HOME": "/xdg", "OPENCODE_DB": "/db/o.db"}}
        self.assertEqual(sessions.resume_command(entry),
                         "cd /w/p && OPENCODE_DB=/db/o.db XDG_DATA_HOME=/xdg bash -ic 'exec \"$0\" \"$@\"' opencode --session ses_1")

    def test_no_session_means_no_resume_arguments(self):
        for app, argv, expected in [
            ("qwen", ["node", "/usr/bin/qwen", "--yolo"], "qwen --yolo"),
            ("pi", ["pi", "--session", "old", "--model", "m"], "pi --model m"),
            ("opencode", ["opencode", "-s", "old"], "opencode"),
            ("codex", ["codex"], "codex"),
            ("claude-code", ["claude", "-r", "old"], "claude"),
        ]:
            with self.subTest(app=app):
                self.assertEqual(sessions.resume_command({"app": app, "argv": argv, "cwd": "/w/p", "session": None}),
                                 f"cd /w/p && bash -ic 'exec \"$0\" \"$@\"' {expected}")

    def test_codex_vendor_binary_path_gives_way_to_the_command(self):
        entry = {"app": "codex", "cwd": "/w/p", "session": "c1", "env": {"CODEX_HOME": "/ch"},
                 "argv": ["/usr/lib/node_modules/@openai/codex/vendor/x86_64/codex/codex", "--yolo"]}
        self.assertEqual(sessions.resume_command(entry), "cd /w/p && CODEX_HOME=/ch bash -ic 'exec \"$0\" \"$@\"' codex resume c1")

    def test_claude_path_is_kept(self):
        entry = {"app": "claude-code", "argv": ["/home/u/.local/bin/claude", "--model", "opus"], "cwd": "/w/p",
                 "session": "abc", "env": {"CLAUDE_CONFIG_DIR": "/c"}}
        self.assertEqual(sessions.resume_command(entry),
                         "cd /w/p && CLAUDE_CONFIG_DIR=/c bash -ic 'exec \"$0\" \"$@\"' /home/u/.local/bin/claude --model opus --resume abc")

    def test_claude_config_dir_is_not_duplicated_by_env_and_legacy_field(self):
        entry = {"app": "claude-code", "argv": ["claude"], "cwd": "/w/p", "session": "abc", "config_dir": "/c",
                 "env": {"CLAUDE_CONFIG_DIR": "/c"}}
        self.assertEqual(sessions.resume_command(entry), "cd /w/p && CLAUDE_CONFIG_DIR=/c bash -ic 'exec \"$0\" \"$@\"' claude --resume abc")

    def test_unknown_app_restarts_its_own_argv_without_env(self):
        entry = {"app": "aider", "argv": ["aider", "-c"], "cwd": "/w/p", "env": {"X": "1"}}
        self.assertEqual(sessions.resume_command(entry), "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' aider -c")


class SnapshotAgentsTest(SessionsCase):
    def setUp(self):
        super().setUp()
        self.env_map = {}
        self.calls = []
        self.pools = {"qwen": ["qw-1", "qw-2"], "opencode": ["oc-1"], "pi": ["pi-1"]}
        self.patch("proc_env", lambda pid, name: self.env_map.get((pid, name)))
        self.patch("proc_start", lambda pid: 1000.0)
        for app in self.pools:
            self.patch(f"{app}_session", self.finder(app))

    def finder(self, app):
        def find(pid, cwd, *rest):
            taken = rest[-1] if rest else ()
            self.calls.append((app, pid, cwd, (*rest[:-1], set(taken))))  # a copy: the caller adds the result to it
            return next((s for s in self.pools[app] if s not in taken), None)
        return find

    def agents(self):
        sessions.snapshot(self.home, self.root)
        return self.read_snapshot()["terminals"]

    def test_opencode_is_detected_from_argv_without_status(self):
        ls, detail = agent_terminal("t1", None, 100, 11000, argv=["opencode"], name="opencode")
        self.put(({**ls, "agent": "opencode"}, detail))
        self.env_map[(11000, "OPENCODE_DB")] = "/db/o.db"
        entry = self.agents()["t1"]
        self.assertEqual((entry["app"], entry["session"], entry["env"]), ("opencode", "oc-1", {"OPENCODE_DB": "/db/o.db"}))
        self.assertEqual(self.calls, [("opencode", 11000, "/w/p", (set(),))])

    def test_qwen_reporting_qwen_code_is_stored_as_qwen(self):
        argv = ["node", "/usr/bin/qwen", "--yolo"]
        self.put(agent_terminal("t1", "qwen-code", 100, 11001, argv=argv, name="node"))
        self.env_map[(11001, "QWEN_HOME")] = "/q"
        entry = self.agents()["t1"]
        self.assertEqual((entry["app"], entry["argv"], entry["session"], entry["env"]),
                         ("qwen", argv, "qw-1", {"QWEN_HOME": "/q"}))

    def test_pi_gets_its_argv_for_the_session_dir(self):
        argv = ["pi", "--session-dir", "sd"]
        self.put(agent_terminal("t1", None, 100, 11002, argv=argv, name="pi"))
        self.env_map[(11002, "PI_CODING_AGENT_DIR")] = "/pidir"
        entry = self.agents()["t1"]
        self.assertEqual((entry["app"], entry["session"], entry["env"]), ("pi", "pi-1", {"PI_CODING_AGENT_DIR": "/pidir"}))
        self.assertEqual(self.calls, [("pi", 11002, "/w/p", (argv, set()))])

    def test_unrecognised_program_without_status_is_not_recorded(self):
        self.put(agent_terminal("t1", None, 100, 11003, argv=["vim", "x"], name="vim"))
        self.assertEqual(self.agents(), {})

    def test_unknown_reported_app_is_recorded_without_session_or_env(self):
        self.put(agent_terminal("t1", "aider", 100, 11004, argv=["aider"], name="aider"))
        entry = self.agents()["t1"]
        self.assertEqual((entry["app"], entry["session"], entry["env"]), ("aider", None, {}))

    def test_taken_sessions_are_shared_between_terminals(self):
        argv = ["node", "/usr/bin/qwen"]
        self.put(agent_terminal("t1", "qwen-code", 100, 11001, argv=argv, name="node"))
        self.put(agent_terminal("t2", "qwen-code", 200, 11002, argv=argv, name="node"))
        terminals = self.agents()
        self.assertEqual({terminals["t1"]["session"], terminals["t2"]["session"]}, {"qw-1", "qw-2"})

    def test_an_empty_env_value_is_not_recorded(self):
        self.put(agent_terminal("t1", None, 100, 11000, argv=["opencode"], name="opencode"))
        self.env_map[(11000, "OPENCODE_DB")] = ""
        self.assertEqual(self.agents()["t1"]["env"], {})


# ---- session finders of the other agents

class FinderCase(unittest.TestCase):
    CWD = "/w/p"

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="herdr-sessions-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.now = __import__("time").time()
        self.started = self.now - 100
        self.env = {}
        self.patch("proc_start", lambda pid: self.started)
        self.patch("proc_env", lambda pid, name: self.env.get(name))
        nohome = mock.patch.object(Path, "home", return_value=self.tmp / "nohome")  # never read the real home
        nohome.start()
        self.addCleanup(nohome.stop)

    def patch(self, name, value):
        patcher = mock.patch.object(sessions, name, value)
        patcher.start()
        self.addCleanup(patcher.stop)

    def write(self, path, first_line, age):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(first_line + "\n" + '{"type":"event"}\n')
        os.utime(path, (self.now - age, self.now - age))
        return path


class QwenSessionTest(FinderCase):
    def setUp(self):
        super().setUp()
        self.qwen = self.tmp / "qwen"
        self.env = {"QWEN_HOME": str(self.qwen)}

    def chat(self, session_id, age, cwd=None, project="proj-a", line=None):
        header = line if line is not None else json.dumps({"sessionId": session_id, "cwd": cwd or self.CWD})
        return self.write(self.qwen / "projects" / project / "chats" / f"{session_id}.jsonl", header, age)

    def session(self, taken=()):
        return sessions.qwen_session(77, self.CWD, taken)

    def test_newest_for_the_cwd_across_projects(self):
        self.chat("old", 60)
        self.chat("new", 10, project="proj-b")
        self.chat("mid", 30)
        self.assertEqual(self.session(), "new")

    def test_skips_other_cwd_older_and_taken(self):
        self.chat("mine", 50)
        self.chat("elsewhere", 5, cwd="/w/other")
        self.chat("before", 500)  # written before the process started
        self.chat("taken", 8)
        self.assertEqual(self.session(taken={"taken"}), "mine")

    def test_older_than_start_alone_gives_none(self):
        self.chat("before", 500)
        self.assertIsNone(self.session())

    def test_session_id_falls_back_to_the_file_stem(self):
        self.chat("stem-id", 10, line=json.dumps({"cwd": self.CWD}))
        self.assertEqual(self.session(), "stem-id")

    def test_unusable_first_lines_are_ignored(self):
        self.chat("good", 50)
        self.chat("list", 5, line="[1, 2]")
        self.chat("garbage", 4, line="{nope")
        self.chat("nocwd", 3, line=json.dumps({"sessionId": "nocwd"}))
        self.assertEqual(self.session(), "good")

    def test_no_folder_unknown_start_and_default_home(self):
        self.assertIsNone(self.session())
        self.chat("a", 10)
        self.started = None
        self.assertIsNone(self.session())
        self.started = self.now - 100
        self.env = {}
        self.assertIsNone(self.session())  # ~/.qwen (patched away), not the temp tree


class PiSessionTest(FinderCase):
    def setUp(self):
        super().setUp()
        self.cwd = str(self.tmp / "proj")
        Path(self.cwd).mkdir()
        self.CWD = self.cwd

    def entry(self, base, session_id, age, cwd=None, header_type="session", folder="--w-p--"):
        header = {"type": header_type, "id": session_id, "cwd": cwd or self.cwd}
        return self.write(Path(base) / folder / f"2026-01-01T00-00-00-000Z_{session_id}.jsonl", json.dumps(header), age)

    def session(self, argv=("pi",), taken=()):
        return sessions.pi_session(77, self.cwd, list(argv), taken)

    def test_resolution_order(self):
        arg_dir, env_dir, agent_dir = self.tmp / "arg", self.tmp / "env", self.tmp / "agent"
        self.entry(arg_dir, "from-arg", 20)
        self.entry(env_dir, "from-env", 20)
        self.entry(agent_dir / "sessions", "from-agent", 20)
        self.env = {"PI_CODING_AGENT_SESSION_DIR": str(env_dir), "PI_CODING_AGENT_DIR": str(agent_dir)}
        self.assertEqual(self.session(["pi", "--session-dir", str(arg_dir)]), "from-arg")
        self.assertEqual(self.session(["pi", f"--session-dir={arg_dir}"]), "from-arg")
        self.assertEqual(self.session(["pi"]), "from-env")
        del self.env["PI_CODING_AGENT_SESSION_DIR"]
        self.assertEqual(self.session(["pi"]), "from-agent")

    def test_relative_session_dir_is_relative_to_the_cwd(self):
        self.entry(Path(self.cwd) / "rel", "from-rel", 20)
        self.assertEqual(self.session(["pi", "--session-dir", "rel"]), "from-rel")
        self.env = {"PI_CODING_AGENT_SESSION_DIR": "rel"}
        self.assertEqual(self.session(["pi"]), "from-rel")

    def test_default_dir_is_under_the_home(self):
        self.entry(self.tmp / "nohome" / ".pi" / "agent" / "sessions", "from-home", 20)
        self.assertEqual(self.session(), "from-home")

    def test_newest_matching_wins_and_filters_apply(self):
        base = self.tmp / "agent"
        self.env = {"PI_CODING_AGENT_DIR": str(base)}
        sess = base / "sessions"
        self.entry(sess, "old", 60)
        self.entry(sess, "new", 10, folder="--other-folder--")
        self.entry(sess, "elsewhere", 2, cwd="/w/other")
        self.entry(sess, "before-start", 700)
        self.assertEqual(self.session(), "new")
        self.assertEqual(self.session(taken={"new"}), "old")
        self.assertIsNone(self.session(taken={"new", "old"}))

    def test_non_session_header_is_ignored(self):
        sess = self.tmp / "agent" / "sessions"
        self.env = {"PI_CODING_AGENT_DIR": str(self.tmp / "agent")}
        self.entry(sess, "good", 50)
        self.entry(sess, "msg", 5, header_type="message")
        self.write(sess / "--x--" / "notype.jsonl", json.dumps({"id": "notype", "cwd": self.cwd}), 4)
        self.write(sess / "--x--" / "list.jsonl", "[1]", 3)
        self.assertEqual(self.session(), "good")

    def test_nothing_there_and_unknown_start(self):
        self.assertIsNone(self.session())
        self.entry(self.tmp / "agent" / "sessions", "a", 10)
        self.env = {"PI_CODING_AGENT_DIR": str(self.tmp / "agent")}
        self.started = None
        self.assertIsNone(self.session())


class OpencodeSessionTest(FinderCase):
    def setUp(self):
        super().setUp()
        self.db = self.tmp / "opencode.db"
        self.env = {"OPENCODE_DB": str(self.db)}

    def make_db(self, path, rows):
        path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(path)
        conn.execute("CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, parent_id TEXT, time_updated INTEGER)")
        for session_id, age, directory, parent in rows:
            conn.execute("INSERT INTO session VALUES (?, ?, ?, ?)",
                         (session_id, directory or self.CWD, parent, int((self.now - age) * 1000)))
        conn.commit()
        conn.close()

    def session(self, taken=()):
        return sessions.opencode_session(77, self.CWD, taken)

    def test_newest_top_level_session_for_the_cwd(self):
        self.make_db(self.db, [("ses_old", 60, None, None), ("ses_new", 10, None, None), ("ses_mid", 30, None, None)])
        self.assertEqual(self.session(), "ses_new")

    def test_filters(self):
        self.make_db(self.db, [("ses_child", 1, None, "ses_parent"), ("ses_other", 2, "/w/other", None),
                               ("ses_before", 700, None, None), ("ses_taken", 3, None, None),
                               ("ses_ok", 40, None, None)])
        self.assertEqual(self.session(taken={"ses_taken"}), "ses_ok")
        self.assertEqual(self.session(taken={"ses_taken", "ses_ok"}), None)

    def test_older_than_start_alone_gives_none(self):
        self.make_db(self.db, [("ses_before", 700, None, None)])
        self.assertIsNone(self.session())

    def test_missing_db(self):
        self.assertIsNone(self.session())

    def test_xdg_data_home_fallback(self):
        xdg = self.tmp / "xdg"
        self.make_db(xdg / "opencode" / "opencode.db", [("ses_x", 10, None, None)])
        self.env = {"XDG_DATA_HOME": str(xdg)}
        self.assertEqual(self.session(), "ses_x")

    def test_default_path_is_under_the_home(self):
        self.make_db(self.tmp / "nohome" / ".local" / "share" / "opencode" / "opencode.db", [("ses_h", 10, None, None)])
        self.env = {}
        self.assertEqual(self.session(), "ses_h")

    def test_opencode_db_wins_over_xdg_data_home(self):
        xdg = self.tmp / "xdg"
        self.make_db(xdg / "opencode" / "opencode.db", [("ses_xdg", 10, None, None)])
        self.make_db(self.db, [("ses_db", 10, None, None)])
        self.env = {"OPENCODE_DB": str(self.db), "XDG_DATA_HOME": str(xdg)}
        self.assertEqual(self.session(), "ses_db")

    def test_unusable_db_gives_none(self):
        self.db.write_text("this is not sqlite")
        self.assertIsNone(self.session())
        empty = self.tmp / "empty.db"
        sqlite3.connect(empty).close()  # no session table
        self.env = {"OPENCODE_DB": str(empty)}
        self.assertIsNone(self.session())

    def test_unknown_start_gives_none(self):
        self.make_db(self.db, [("ses_a", 10, None, None)])
        self.started = None
        self.assertIsNone(self.session())

    def test_the_db_is_opened_read_only(self):
        self.make_db(self.db, [("ses_a", 10, None, None)])
        before = self.db.read_bytes()
        self.session()
        self.assertEqual(self.db.read_bytes(), before)



# ---- the session list and its actions (docs/sessions.md "Backend")

STORE_VARS = ("CODEX_HOME", "QWEN_HOME", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "OPENCODE_DB", "XDG_DATA_HOME",
              "MINIMAX_DATA_DIR", "MAVIS_DATA_DIR", "CLAUDE_BIN", "CODEX_BIN", "OPENCODE_BIN", "CLAUDE_CONFIG_DIR")

# A fake tool: logs its argv, cwd and a few variables, then does what FAKE_TOOL_MODE says.
FAKE_TOOL = """#!/usr/bin/env python3
import json, os, sys
log = os.environ["FAKE_TOOL_LOG"]
with open(log, "a") as fh:
    fh.write(json.dumps({"argv": sys.argv[1:], "cwd": os.getcwd(),
                         "env": {k: os.environ.get(k) for k in ("CLAUDE_CONFIG_DIR", "HC_TERMINAL_ID", "CLAUDE_CODE_SESSION_ID")}}) + "\\n")
mode = os.environ.get("FAKE_TOOL_MODE", "ok")
if mode == "fail":
    print("WARNING: proceeding, even though we could not create PATH aliases", file=sys.stderr)
    print("Error: no such session", file=sys.stderr)
    sys.exit(1)
if mode == "claude-rename":
    # claude -p --bare --resume <id> "/rename <name>": append what Claude appends
    sid, command = sys.argv[4], sys.argv[5]
    import glob
    path = glob.glob(os.path.join(os.environ["CLAUDE_CONFIG_DIR"], "projects", "*", sid + ".jsonl"))[0]
    with open(path, "a") as fh:
        fh.write(json.dumps({"type": "custom-title", "customTitle": command.split(" ", 1)[1], "sessionId": sid}) + "\\n")
if mode == "serve":
    # opencode serve: answer one request, log it, stop
    import http.server
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_PATCH(self):
            body = self.rfile.read(int(self.headers.get("content-length") or 0)).decode()
            with open(log, "a") as fh:
                fh.write(json.dumps({"http": {"method": "PATCH", "path": self.path, "body": json.loads(body),
                                              "auth": self.headers.get("authorization"),
                                              "password": os.environ.get("OPENCODE_SERVER_PASSWORD")}}) + "\\n")
            status = int(os.environ.get("FAKE_HTTP_STATUS", "200"))
            self.send_response(status)
            self.end_headers()
            self.wfile.write(b"{}" if status == 200 else b"Session not found")
        def log_message(self, *args):
            pass
    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    print("Warning: OPENCODE_SERVER_PASSWORD is not set", flush=True)
    print(f"opencode server listening on http://127.0.0.1:{server.server_port}", flush=True)
    server.handle_request()
if mode == "app-server":
    for line in sys.stdin:
        msg = json.loads(line)
        if msg.get("id") == 1:
            print(json.dumps({"id": 1, "result": {"userAgent": "fake"}}), flush=True)
        elif msg.get("id") == 2:
            with open(log, "a") as fh:
                fh.write(json.dumps({"rpc": msg}) + "\\n")
            if os.environ.get("FAKE_RPC_ERROR"):
                print(json.dumps({"id": 2, "error": {"code": -1, "message": "thread not found"}}), flush=True)
            else:
                print(json.dumps({"method": "thread/name/updated", "params": {}}), flush=True)
                print(json.dumps({"id": 2, "result": {}}), flush=True)
"""

# A fake `hc` for live renames: logs argv, answers `get` with FAKE_AGENT_STATE; FAKE_HC_MODE (send) = ok | fail | hang.
FAKE_HC_SEND = """#!/usr/bin/env python3
import json, os, sys, time
with open(os.environ["FAKE_HC_SEND_LOG"], "a") as fh:
    fh.write(json.dumps(sys.argv[1:]) + "\\n")
if sys.argv[1] == "get":  # FAKE_AGENT_STATE: idle | done | working | blocked | gone
    state = os.environ.get("FAKE_AGENT_STATE", "idle")
    if state == "gone":
        sys.exit(1)
    print(json.dumps({"address": sys.argv[2], "state": "live", "status": {"app": "qwen", "state": state}}))
    sys.exit(0)
mode = os.environ.get("FAKE_HC_MODE", "ok")
if mode == "fail":
    print("t1 is working, not idle", file=sys.stderr)
    sys.exit(1)
if mode == "hang":
    time.sleep(30)
"""


class StoreCase(unittest.TestCase):
    """A fake home with every harness's store under it, a temp state root, fake tools; never the real ones."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="herdr-sessions-store-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.home = self.tmp / "home"
        self.home.mkdir()
        self.root = self.tmp / "state"
        (self.root / "sessions").mkdir(parents=True)
        self.tool_log = self.tmp / "tool.log"
        self.hc_log = self.tmp / "hc.log"
        tool = self.tmp / "tool"
        tool.write_text(FAKE_TOOL)
        tool.chmod(0o755)
        hc = self.tmp / "hc"
        hc.write_text(FAKE_HC_SEND)
        hc.chmod(0o755)
        env = mock.patch.dict(os.environ, {"HOME": str(self.home), "HERDR_PROFILE_STATE_DIR": str(self.root),
                                           "HC_BIN": str(hc), "FAKE_HC_SEND_LOG": str(self.hc_log),
                                           "FAKE_TOOL_LOG": str(self.tool_log), "CLAUDE_BIN": str(tool),
                                           "CODEX_BIN": str(tool), "OPENCODE_BIN": str(tool)})
        env.start()
        self.addCleanup(env.stop)
        for name in STORE_VARS:
            if name not in ("CLAUDE_BIN", "CODEX_BIN", "OPENCODE_BIN"):
                os.environ.pop(name, None)
        self.now = __import__("time").time()

    # ---- store builders

    def touch(self, path, age):
        os.utime(path, (self.now - age, self.now - age))

    def lines(self, path, records, age=100):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("".join(json.dumps(r, separators=(",", ":")) + "\n" for r in records))  # compact, as they write
        self.touch(path, age)
        return path

    def claude(self, sid, cwd="/w/p", prompt="fix the bug", extra=(), config=".claude", entrypoint="cli", age=100,
               project="-w-p"):
        records = [{"type": "permission-mode", "sessionId": sid},
                   {"type": "user", "isMeta": True, "message": {"role": "user", "content": "<local-command-caveat>x"},
                    "cwd": cwd, "entrypoint": entrypoint, "parentUuid": None, "sessionId": sid},
                   {"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": prompt}]},
                    "cwd": cwd, "entrypoint": entrypoint, "parentUuid": "a", "sessionId": sid},
                   {"type": "assistant", "message": {"role": "assistant", "content": "ok"}, "cwd": cwd, "sessionId": sid},
                   *extra]
        return self.lines(self.home / config / "projects" / project / f"{sid}.jsonl", records, age)

    def qwen(self, sid, cwd="/w/p", prompt="write tests", extra=(), age=100, project="-w-p", user=True):
        records = [{"uuid": "u0", "parentUuid": None, "sessionId": sid, "type": "system", "subtype": "session_model",
                    "cwd": cwd, "version": "0.28.7"}]
        if user:
            records += [{"uuid": "u1", "parentUuid": "u0", "sessionId": sid, "type": "user", "cwd": cwd,
                         "message": {"role": "user", "parts": [{"text": prompt}]}},
                        {"uuid": "u2", "parentUuid": "u1", "sessionId": sid, "type": "assistant", "cwd": cwd,
                         "message": {"role": "model", "parts": [{"text": "done"}]}},
                        {"uuid": "u3", "parentUuid": "u2", "sessionId": sid, "type": "system", "subtype": "ui_telemetry",
                         "cwd": cwd}]
        return self.lines(self.home / ".qwen" / "projects" / project / "chats" / f"{sid}.jsonl", [*records, *extra], age)

    def pi(self, sid, cwd="/w/p", prompt="refactor", extra=(), age=100):
        records = [{"type": "session", "version": 3, "id": sid, "timestamp": "2026-11-27T10:00:00.000Z", "cwd": cwd},
                   {"type": "model_change", "id": "a1b2c3d4", "parentId": None},
                   {"type": "message", "id": "b1b2c3d4", "parentId": "a1b2c3d4",
                    "message": {"role": "user", "content": [{"type": "text", "text": prompt}]}},
                   {"type": "message", "id": "c1b2c3d4", "parentId": "b1b2c3d4",
                    "message": {"role": "assistant", "content": [{"type": "text", "text": "ok"}]}},
                   *extra]
        return self.lines(self.home / ".pi" / "agent" / "sessions" / "--w-p--" / f"2026-11-27T10-00-00_{sid}.jsonl",
                          records, age)

    def codex_db(self, rows):
        path = self.home / ".codex" / "state_5.sqlite"
        path.parent.mkdir(parents=True, exist_ok=True)
        with sqlite3.connect(path) as conn:
            conn.execute("CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT, name TEXT, title TEXT, first_user_message TEXT,"
                         " updated_at INTEGER, archived INTEGER, source TEXT, thread_source TEXT, archived_at INTEGER)")
            conn.executemany("INSERT INTO threads VALUES (?,?,?,?,?,?,?,?,?,?)", [(*r, None) if len(r) == 9 else r for r in rows])
        conn.close()
        return path

    def opencode_db(self, rows, empty=()):
        """`rows` = (id, parent, folder, title, updated[, archived]); every session has a message unless in `empty`."""
        path = self.home / ".local" / "share" / "opencode" / "opencode.db"
        path.parent.mkdir(parents=True, exist_ok=True)
        with sqlite3.connect(path) as conn:
            conn.execute("CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT,"
                         " time_updated INTEGER, time_archived INTEGER)")
            conn.executemany("INSERT INTO session VALUES (?,?,?,?,?,?)", [(*r, None) if len(r) == 5 else r for r in rows])
            conn.execute("CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER,"
                         " time_updated INTEGER, data TEXT)")
            conn.executemany("INSERT INTO message VALUES (?,?,1,1,'{}')",
                             [(f"msg_{r[0]}", r[0]) for r in rows if r[0] not in empty])
        conn.close()
        return path

    def mcode_db(self, rows):
        path = self.home / ".minimax" / "v2" / "sqlite" / "runtime-state.sqlite"
        path.parent.mkdir(parents=True, exist_ok=True)
        with sqlite3.connect(path) as conn:
            conn.execute("CREATE TABLE local_runtime_sessions (session_id TEXT PRIMARY KEY, workspace_dir TEXT, title TEXT,"
                         " updated_at_ms INTEGER, extra_data_json TEXT, parent_session_id TEXT, session_kind TEXT,"
                         " visibility TEXT)")
            conn.executemany("INSERT INTO local_runtime_sessions VALUES (?,?,?,?,?,?,?,?)", rows)
        conn.close()
        return path

    def open_in(self, address, app, sid, profile="A"):
        path = self.root / "sessions" / f"{profile}.json"
        data = json.loads(path.read_text()) if path.exists() else {"profile": profile, "terminals": {}}
        data["terminals"][address] = {"app": app, "session": sid}
        path.write_text(json.dumps(data))

    # ---- calls

    def listed(self, **kwargs):
        return {(s.app, s.id): s for s in sessions.list_sessions(self.root, **kwargs)}

    def tool_calls(self):
        if not self.tool_log.exists():
            return []
        return [json.loads(l) for l in self.tool_log.read_text().splitlines()]

    def hc_calls(self):
        if not self.hc_log.exists():
            return []
        return [json.loads(l) for l in self.hc_log.read_text().splitlines()]

    def run_main(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = sessions.main(list(argv))
        return code, out.getvalue(), err.getvalue()


class ListClaudeTest(StoreCase):
    def test_title_name_and_fields(self):
        self.claude("c1", extra=[{"type": "ai-title", "aiTitle": "Bug hunt", "sessionId": "c1"}])
        s = self.listed()[("claude-code", "c1")]
        self.assertEqual((s.title, s.name, s.cwd, s.archived, s.archive, s.open), ("Bug hunt", None, "/w/p", False, "native", None))
        self.assertEqual(s.config_dir, str(self.home / ".claude"))
        self.assertEqual(s.can, {"rename": True, "delete": True})
        self.assertEqual(s.resume, "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' claude --resume c1")
        self.assertAlmostEqual(s.updated, self.now - 100, delta=1)

    def test_last_custom_title_is_the_name_and_an_empty_one_clears_it(self):
        self.claude("c1", extra=[{"type": "custom-title", "customTitle": "old"},
                                 {"type": "custom-title", "customTitle": "  new name "}])
        self.claude("c2", extra=[{"type": "custom-title", "customTitle": "old"}, {"type": "custom-title", "customTitle": ""}])
        listed = self.listed()
        self.assertEqual(listed[("claude-code", "c1")].name, "new name")
        self.assertEqual(listed[("claude-code", "c2")].name, None)
        self.assertEqual(listed[("claude-code", "c2")].title, "fix the bug")

    def test_sidecar_name_when_the_transcript_has_none(self):
        path = self.claude("c1")
        (path.parent / "c1").mkdir()
        (path.parent / "c1" / "custom-title.json").write_text(json.dumps({"customTitle": "from sidecar", "by": "user"}))
        self.assertEqual(self.listed()[("claude-code", "c1")].name, "from sidecar")

    def test_headless_and_daemon_sessions_are_hidden_empty_ones_shown(self):
        self.claude("sdk", entrypoint="sdk-cli")
        self.claude("daemon", extra=[])
        path = self.home / ".claude" / "projects" / "-w-p" / "daemon.jsonl"
        records = [json.loads(l) for l in path.read_text().splitlines()]
        records[1]["sessionKind"] = "daemon"
        self.lines(path, records)
        self.lines(self.home / ".claude" / "projects" / "-w-p" / "empty.jsonl", [{"type": "file-history-snapshot"}])
        self.claude("ok")
        listed = self.listed()
        self.assertEqual(set(listed), {("claude-code", "ok"), ("claude-code", "empty")})
        self.assertEqual((listed[("claude-code", "empty")].empty, listed[("claude-code", "empty")].title), (True, "(empty)"))
        self.assertFalse(listed[("claude-code", "ok")].empty)

    def test_prompt_skips_commands_and_is_one_line(self):
        self.claude("c1", prompt="<command-name>/model</command-name>")
        path = self.home / ".claude" / "projects" / "-w-p" / "c1.jsonl"
        records = [json.loads(l) for l in path.read_text().splitlines()]
        records.append({"type": "user", "message": {"role": "user", "content": "line one\n  line two " + "x" * 200}})
        self.lines(path, records)
        title = self.listed()[("claude-code", "c1")].title
        self.assertTrue(title.startswith("line one line two x"))
        self.assertEqual(len(title), 120)
        self.assertTrue(title.endswith("…"))

    def test_every_config_dir_and_the_config_dir_filter(self):
        self.claude("c1")
        self.claude("c2", config=".claude-personal")
        (self.home / ".claude-empty").mkdir()  # no projects/: not a config dir
        listed = self.listed()
        personal = str(self.home / ".claude-personal")
        self.assertEqual(listed[("claude-code", "c2")].config_dir, personal)
        self.assertEqual(listed[("claude-code", "c2")].resume,
                         f"cd /w/p && CLAUDE_CONFIG_DIR={personal} bash -ic 'exec \"$0\" \"$@\"' claude --resume c2")
        self.pi("p1")
        only = self.listed(config_dir=personal)
        self.assertEqual(set(only), {("claude-code", "c2"), ("pi", "p1")})  # other apps are not filtered

    def test_name_is_read_from_the_tail_of_a_big_transcript(self):
        big = [{"type": "assistant", "message": {"content": "x" * 1000}} for _ in range(150)]
        self.claude("c1", extra=[*big, {"type": "custom-title", "customTitle": "late name"}])
        self.assertEqual(self.listed()[("claude-code", "c1")].name, "late name")


class ListOtherAppsTest(StoreCase):
    def test_qwen(self):
        self.qwen("q1", extra=[{"type": "system", "subtype": "custom_title",
                                "systemPayload": {"customTitle": "Named", "titleSource": "manual"}}])
        self.qwen("q2", extra=[{"type": "system", "subtype": "custom_title",
                                "systemPayload": {"customTitle": "Auto one", "titleSource": "auto"}}])
        path = self.qwen("q3")
        path.with_name("q3.title.json").write_text(json.dumps({"version": 1, "displayName": "Side", "source": "manual"}))
        path = self.qwen("q4")
        path.with_name("q4.title.json").write_text(json.dumps({"version": 1, "displayName": "Pr", "source": "prompt"}))
        self.qwen("q5", user=False)  # never got a prompt
        listed = self.listed(apps=("qwen",))
        self.assertEqual(set(listed), {("qwen", f"q{i}") for i in range(1, 6)})
        self.assertEqual((listed[("qwen", "q5")].empty, listed[("qwen", "q5")].title), (True, "(empty)"))
        self.assertFalse(listed[("qwen", "q1")].empty)
        self.assertEqual((listed[("qwen", "q1")].name, listed[("qwen", "q1")].title), ("Named", "Named"))
        self.assertEqual((listed[("qwen", "q2")].name, listed[("qwen", "q2")].title), (None, "Auto one"))
        self.assertEqual(listed[("qwen", "q3")].name, "Side")
        self.assertEqual((listed[("qwen", "q4")].name, listed[("qwen", "q4")].title), (None, "write tests"))
        self.assertEqual(listed[("qwen", "q1")].resume, "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' qwen --resume q1")
        self.assertEqual(listed[("qwen", "q1")].can, {"rename": True, "delete": True})

    def test_qwen_sidecars_are_not_sessions(self):
        path = self.qwen("q1")
        path.with_name("q1.runtime.jsonl").write_text("{}\n")
        self.assertEqual(set(self.listed(apps=("qwen",))), {("qwen", "q1")})

    def test_pi(self):
        self.pi("p1", extra=[{"type": "session_info", "id": "d1", "parentId": "c1b2c3d4", "name": "first"},
                             {"type": "session_info", "id": "d2", "parentId": "d1", "name": "second"}])
        self.pi("p2")
        self.lines(self.home / ".pi" / "agent" / "sessions" / "--w-p--" / "x_bad.jsonl", [{"type": "message"}])
        listed = self.listed(apps=("pi",))
        self.assertEqual(set(listed), {("pi", "p1"), ("pi", "p2")})
        self.assertEqual(listed[("pi", "p1")].name, "second")
        self.assertEqual((listed[("pi", "p2")].name, listed[("pi", "p2")].title), (None, "refactor"))
        self.assertEqual(listed[("pi", "p2")].resume, "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' pi --session p2")

    def test_pi_session_dir_variable(self):
        os.environ["PI_CODING_AGENT_SESSION_DIR"] = str(self.tmp / "pi-elsewhere")
        self.lines(self.tmp / "pi-elsewhere" / "--w--" / "t_p9.jsonl", [{"type": "session", "id": "p9", "cwd": "/w"}])
        self.assertEqual(set(self.listed(apps=("pi",))), {("pi", "p9")})

    def test_codex(self):
        self.codex_db([("x1", "/w/p", "My thread", "Auto title", "first msg", 500, 0, "cli", "user"),
                       ("x2", "/w/p", None, "Auto", "Auto", 600, 1, "vscode", "user"),
                       ("x3", "/w/p", None, "", "", 700, 0, "cli", "user"),
                       ("ex", "/w/p", None, "t", "t", 800, 0, "exec", "user"),
                       ("sub", "/w/p", None, "t", "t", 900, 0, '{"subagent":{}}', "subagent")])
        listed = self.listed(apps=("codex",))
        self.assertEqual(set(listed), {("codex", "x1"), ("codex", "x2"), ("codex", "x3")})
        x1, x2, x3 = listed[("codex", "x1")], listed[("codex", "x2")], listed[("codex", "x3")]
        self.assertEqual((x1.name, x1.title, x1.archived, x1.archive), ("My thread", "My thread", False, "native"))
        self.assertEqual((x2.name, x2.title, x2.archived), (None, "Auto", True))
        self.assertEqual((x3.title, x3.empty, x1.empty), ("(empty)", True, False))
        self.assertEqual(x1.updated, 500)
        self.assertEqual(x1.resume, "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' codex resume x1")
        self.assertEqual([s.id for s in sessions.list_sessions(self.root, ("codex",))], ["x3", "x2", "x1"])

    def test_codex_home_variable(self):
        db = self.codex_db([("x1", "/w", None, "t", "t", 1, 0, "cli", "user")])
        os.environ["CODEX_HOME"] = str(self.tmp / "codex-elsewhere")
        self.assertEqual(self.listed(apps=("codex",)), {})
        shutil.copytree(db.parent, self.tmp / "codex-elsewhere")
        self.assertEqual(set(self.listed(apps=("codex",))), {("codex", "x1")})

    def test_opencode(self):
        self.opencode_db([("o1", None, "/w/p", "Port the parser", 5000),
                          ("o2", None, "/w/p", "New session - 2026-11-20T10:00:00.000Z", 6000),
                          ("child", "o1", "/w/p", "sub", 7000)])
        listed = self.listed(apps=("opencode",))
        self.assertEqual(set(listed), {("opencode", "o1"), ("opencode", "o2")})
        o1 = listed[("opencode", "o1")]
        self.assertEqual((o1.title, o1.name, o1.updated, o1.can), ("Port the parser", None, 5.0, {"rename": False, "delete": True}))
        self.assertEqual(listed[("opencode", "o2")].title, "New session - 2026-11-20T10:00:00.000Z")
        self.assertEqual(o1.resume, "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' opencode --session o1")

    def test_mcode(self):
        self.mcode_db([("m1", "/w/p", "Named one", 9000, '{"titleSource":"manual"}', None, "conversation", "visible"),
                       ("m2", "/w/p", "Auto one", 8000, '{"titleSource":"auto"}', None, "conversation", "visible"),
                       ("m3", "/w/p", "child", 7000, "{}", "m1", "conversation", "visible"),
                       ("m4", "/w/p", "cron", 7000, "{}", None, "cron", "visible")])
        listed = self.listed(apps=("mcode",))
        self.assertEqual(set(listed), {("mcode", "m1"), ("mcode", "m2")})
        self.assertEqual((listed[("mcode", "m1")].name, listed[("mcode", "m2")].name), ("Named one", None))
        self.assertEqual(listed[("mcode", "m2")].title, "Auto one")
        self.assertEqual(listed[("mcode", "m1")].can, {"rename": False, "delete": False})
        self.assertEqual(listed[("mcode", "m1")].resume, "cd /w/p && bash -ic 'exec \"$0\" \"$@\"' mcode --session m1")

    def test_missing_stores_give_nothing(self):
        self.assertEqual(sessions.list_sessions(self.root), [])

    def test_a_broken_store_is_skipped_with_a_warning(self):
        path = self.home / ".codex" / "state_5.sqlite"
        path.parent.mkdir(parents=True)
        path.write_text("not a database")
        self.pi("p1")
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            listed = self.listed()
        self.assertEqual(set(listed), {("pi", "p1")})
        self.assertIn("codex", err.getvalue())

    def test_stores_are_not_written(self):
        paths = [self.claude("c1"), self.qwen("q1"), self.pi("p1"),
                 self.codex_db([("x1", "/w", None, "t", "t", 1, 0, "cli", "user")]),
                 self.opencode_db([("o1", None, "/w", "t", 1)]),
                 self.mcode_db([("m1", "/w", "t", 1, "{}", None, "conversation", "visible")])]
        before = {p: (p.read_bytes(), p.stat().st_mtime_ns) for p in paths}
        self.listed()
        self.assertEqual({p: (p.read_bytes(), p.stat().st_mtime_ns) for p in paths}, before)


class ListStateTest(StoreCase):
    def test_open_sessions_come_from_every_profiles_snapshot(self):
        self.claude("c1")
        self.opencode_db([("o1", None, "/w/p", "t", 1)])
        self.codex_db([("x1", "/w/p", None, "t", "t", 1, 0, "cli", "user")])
        self.open_in("t1", "claude-code", "c1", profile="A")
        self.open_in("t2", "opencode", "o1", profile="B")
        self.open_in("t3", "codex", "x1", profile="B")
        (self.root / "sessions" / "index.json").write_text(json.dumps({"terminals": {"tx": {"app": "pi", "session": "p"}}}))
        listed = self.listed()
        self.assertEqual(listed[("claude-code", "c1")].open, "t1")
        self.assertEqual(listed[("claude-code", "c1")].can, {"rename": True, "delete": False})
        self.assertEqual(listed[("opencode", "o1")].can, {"rename": False, "delete": False})
        self.assertEqual(listed[("codex", "x1")].can, {"rename": True, "delete": False})

    def test_our_archive(self):
        self.qwen("q1")
        self.qwen("q2")
        (self.root / "sessions" / "archive.json").write_text(json.dumps({"qwen": {"q1": 123}, "pi": {"q2": 1}}))
        listed = self.listed()
        self.assertEqual((listed[("qwen", "q1")].archived, listed[("qwen", "q2")].archived), (True, False))

    def test_filters_and_order(self):
        self.claude("c1", cwd="/w/a", age=300)
        self.claude("c2", cwd="/w/b/", age=200, project="-w-b")
        self.pi("p1", cwd="/w/b", age=100)
        self.assertEqual([s.id for s in sessions.list_sessions(self.root)], ["p1", "c2", "c1"])
        self.assertEqual([s.id for s in sessions.list_sessions(self.root, cwd="/w/b")], ["p1", "c2"])
        self.assertEqual([s.id for s in sessions.list_sessions(self.root, ("claude-code",), cwd="/w/b")], ["c2"])

    def test_cache_reuses_unchanged_files_and_rereads_changed_ones(self):
        self.claude("c1")
        path = self.claude("c2")
        sessions.list_sessions(self.root)
        index = json.loads((self.root / "sessions" / "index.json").read_text())
        self.assertEqual(index["version"], 2)
        self.assertEqual(len(index["files"]), 2)
        calls = []
        real = sessions.claude_info
        with mock.patch.object(sessions, "claude_info", lambda p: calls.append(p.name) or real(p)):
            sessions.list_sessions(self.root)
            self.assertEqual(calls, [])
            with path.open("a") as fh:
                fh.write(json.dumps({"type": "custom-title", "customTitle": "renamed"}) + "\n")
            listed = self.listed()
        self.assertEqual(calls, ["c2.jsonl"])
        self.assertEqual(listed[("claude-code", "c2")].name, "renamed")

    def test_cache_forgets_deleted_files_on_a_full_list(self):
        path = self.claude("c1")
        self.claude("c2")
        sessions.list_sessions(self.root)
        path.unlink()
        sessions.list_sessions(self.root)
        index = json.loads((self.root / "sessions" / "index.json").read_text())
        self.assertEqual([Path(p).name for p in index["files"]], ["c2.jsonl"])

    def test_main_list_prints_the_contract(self):
        self.pi("p1")
        code, out, err = self.run_main("list", "--home", str(self.tmp), "--app", "pi", "--cwd", "/w/p")
        self.assertEqual(code, 0, err)
        item = json.loads(out)["sessions"][0]
        self.assertEqual(set(item), {"app", "id", "title", "name", "cwd", "updated", "config_dir", "archived", "archive",
                                     "open", "can", "resume", "empty"})
        self.assertEqual(set(item["can"]), {"rename", "delete"})


class RenameTest(StoreCase):
    def test_clean_name(self):
        self.assertEqual(sessions.clean_name("pi", "  a\x07b\nc\t "), "abc")
        self.assertEqual(sessions.clean_name("claude-code", "★ marker name"), "★ marker name")
        with self.assertRaisesRegex(sessions.SessionError, "empty"):
            sessions.clean_name("pi", " \x1b ")
        self.assertEqual(sessions.clean_name("qwen", "q" * 80), "q" * 80)
        with self.assertRaisesRegex(sessions.SessionError, "80"):
            sessions.clean_name("qwen", "q" * 81)

    def sends(self):
        return [c for c in self.hc_calls() if c[0] == "send"]

    def test_live_commands(self):
        cases = {"claude-code": "/rename New", "pi": "/name New", "qwen": "/rename New", "codex": "/rename New",
                 "mcode": "/rename New"}
        for app, text in cases.items():
            self.hc_log.unlink(missing_ok=True)
            self.assertEqual(sessions.rename(self.root, app, " New\x00", terminal="t1"), {"ok": True, "name": "New"})
            self.assertEqual(self.sends(), [["send", "t1", text]], app)
            asked = [c for c in self.hc_calls() if c[0] == "get"]
            self.assertEqual(asked, [["get", "t1", "--json"]] if app in ("qwen", "codex", "mcode") else [], app)

    def test_idle_only_apps_take_idle_and_done_and_refuse_busy(self):
        for state in ("idle", "done"):
            os.environ["FAKE_AGENT_STATE"] = state
            sessions.rename(self.root, "qwen", "x", terminal="t1")
        self.assertEqual(len(self.sends()), 2)
        for state in ("working", "blocked"):
            os.environ["FAKE_AGENT_STATE"] = state
            with self.assertRaisesRegex(sessions.SessionError, f"agent is busy \\({state}\\)"):
                sessions.rename(self.root, "codex", "x", terminal="t1")
        os.environ["FAKE_AGENT_STATE"] = "gone"
        with self.assertRaisesRegex(sessions.SessionError, "does not answer"):
            sessions.rename(self.root, "mcode", "x", terminal="t1")
        self.assertEqual(len(self.sends()), 2)
        self.assertFalse(any("--force" in c or "--if" in c for c in self.hc_calls()))

    def test_live_opencode_is_refused_without_typing(self):
        with self.assertRaisesRegex(sessions.SessionError, "while it runs"):
            sessions.rename(self.root, "opencode", "x", terminal="t1")
        self.assertEqual(self.hc_calls(), [])

    def test_live_failure_and_draft_timeout(self):
        os.environ["FAKE_HC_MODE"] = "fail"
        with self.assertRaisesRegex(sessions.SessionError, "not idle"):
            sessions.rename(self.root, "qwen", "x", terminal="t1")
        os.environ["FAKE_HC_MODE"] = "hang"
        with mock.patch.object(sessions, "SEND_TIMEOUT", 0.5):
            with self.assertRaisesRegex(sessions.SessionError, "a draft is in the prompt"):
                sessions.rename(self.root, "claude-code", "x", terminal="t1")

    def test_closed_qwen_writes_what_qwen_reads(self):
        path = self.qwen("q1")
        self.assertEqual(sessions.rename(self.root, "qwen", "My name", session_id="q1"), {"ok": True, "name": "My name"})
        record = json.loads(path.read_text().splitlines()[-1])
        self.assertEqual({k: v for k, v in record.items() if k not in ("uuid", "timestamp")},
                         {"parentUuid": "u2", "sessionId": "q1", "type": "system", "subtype": "custom_title", "cwd": "/w/p",
                          "version": "0.28.7", "systemPayload": {"customTitle": "My name", "titleSource": "manual"}})
        self.assertRegex(record["timestamp"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$")
        self.assertNotIn(" ", path.read_text().splitlines()[-1].replace("My name", ""))  # compact, as JSON.stringify
        sidecar = json.loads(path.with_name("q1.title.json").read_text())
        self.assertEqual({k: v for k, v in sidecar.items() if k != "updatedAt"},
                         {"version": 1, "displayName": "My name", "source": "manual"})
        self.assertEqual(oct(path.with_name("q1.title.json").stat().st_mode & 0o777), "0o600")
        self.assertEqual(self.listed()[("qwen", "q1")].name, "My name")

    def test_closed_qwen_managed_session_is_refused(self):
        path = self.qwen("q1", extra=[])
        text = path.read_text()
        path.write_text('{"type":"system","subtype":"managed_session_header_v1"}\n' + text)
        with self.assertRaisesRegex(sessions.SessionError, "managed"):
            sessions.rename(self.root, "qwen", "x", session_id="q1")
        self.assertEqual(path.read_text(), '{"type":"system","subtype":"managed_session_header_v1"}\n' + text)

    def test_closed_pi_appends_session_info(self):
        path = self.pi("p1")
        sessions.rename(self.root, "pi", "Named", session_id="p1")
        record = json.loads(path.read_text().splitlines()[-1])
        self.assertEqual((record["type"], record["parentId"], record["name"]), ("session_info", "c1b2c3d4", "Named"))
        self.assertRegex(record["id"], r"^[0-9a-f]{8}$")
        self.assertIn("timestamp", record)
        self.assertEqual(self.listed()[("pi", "p1")].name, "Named")

    def test_closed_pi_without_a_trailing_newline(self):
        path = self.pi("p1")
        path.write_text(path.read_text().rstrip("\n"))
        sessions.rename(self.root, "pi", "Named", session_id="p1")
        self.assertEqual(json.loads(path.read_text().splitlines()[-1])["name"], "Named")
        self.assertEqual(len(path.read_text().splitlines()), 5)

    def test_closed_claude_runs_claude_p_bare_with_a_clean_environment(self):
        self.claude("c1", cwd=str(self.tmp), config=".claude-personal")
        os.environ["FAKE_TOOL_MODE"] = "claude-rename"
        os.environ["HC_TERMINAL_ID"] = "t9"
        os.environ["CLAUDE_CODE_SESSION_ID"] = "parent"
        out = sessions.rename(self.root, "claude-code", "Claude name", session_id="c1")
        self.assertEqual(out, {"ok": True, "name": "Claude name"})
        call = self.tool_calls()[0]
        self.assertEqual(call["argv"], ["-p", "--bare", "--resume", "c1", "/rename Claude name"])
        self.assertEqual(call["cwd"], str(self.tmp))
        self.assertEqual(call["env"], {"CLAUDE_CONFIG_DIR": str(self.home / ".claude-personal"), "HC_TERMINAL_ID": None,
                                       "CLAUDE_CODE_SESSION_ID": None})

    def test_closed_claude_in_a_missing_folder_runs_in_the_home(self):
        self.claude("c1", cwd="/no/such/folder")
        os.environ["FAKE_TOOL_MODE"] = "claude-rename"
        sessions.rename(self.root, "claude-code", "n", session_id="c1", config_dir=str(self.home / ".claude"))
        self.assertEqual(self.tool_calls()[0]["cwd"], str(self.home))

    def test_closed_claude_failure(self):
        self.claude("c1")
        os.environ["FAKE_TOOL_MODE"] = "fail"
        with self.assertRaisesRegex(sessions.SessionError, "no such session"):
            sessions.rename(self.root, "claude-code", "n", session_id="c1")
        with self.assertRaisesRegex(sessions.SessionError, "no Claude Code session"):
            sessions.rename(self.root, "claude-code", "n", session_id="c404")

    def test_closed_codex_uses_the_app_server(self):
        os.environ["FAKE_TOOL_MODE"] = "app-server"
        self.assertEqual(sessions.rename(self.root, "codex", "Thread", session_id="x1"), {"ok": True, "name": "Thread"})
        calls = self.tool_calls()
        self.assertEqual(calls[0]["argv"], ["app-server"])
        self.assertEqual(calls[1]["rpc"]["method"], "thread/name/set")
        self.assertEqual(calls[1]["rpc"]["params"], {"threadId": "x1", "name": "Thread"})
        os.environ["FAKE_RPC_ERROR"] = "1"
        with self.assertRaisesRegex(sessions.SessionError, "thread not found"):
            sessions.rename(self.root, "codex", "Thread", session_id="x1")

    def test_closed_refusals(self):
        for app in ("opencode", "mcode"):
            with self.assertRaisesRegex(sessions.SessionError, "rename it while it runs"):
                sessions.rename(self.root, app, "x", session_id="s1")
        self.pi("p1")
        self.open_in("t4", "pi", "p1")
        with self.assertRaisesRegex(sessions.SessionError, "--terminal t4"):
            sessions.rename(self.root, "pi", "x", session_id="p1")
        with self.assertRaisesRegex(sessions.SessionError, "not a session id"):
            sessions.rename(self.root, "pi", "x", session_id="../p1")

    def test_main_rename_error_goes_to_stderr(self):
        code, out, err = self.run_main("rename", "--app", "opencode", "--terminal", "t1", "--name", "x")
        self.assertEqual((code, out), (1, ""))
        self.assertIn("cannot be renamed while it runs", err)


class ArchiveDeleteTest(StoreCase):
    def test_ours(self):
        self.pi("p1")
        self.assertEqual(sessions.set_archived(self.root, "pi", "p1", True), {"ok": True})
        data = json.loads((self.root / "sessions" / "archive.json").read_text())
        self.assertEqual(list(data), ["pi"])
        s = self.listed()[("pi", "p1")]
        self.assertEqual((s.archived, s.archive), (True, "ours"))
        sessions.set_archived(self.root, "pi", "p1", False)
        self.assertEqual(json.loads((self.root / "sessions" / "archive.json").read_text()), {})
        self.assertFalse(self.listed()[("pi", "p1")].archived)
        self.assertEqual(self.tool_calls(), [])

    def test_claude_native(self):
        path = self.claude("c1", config=".claude-personal")
        code, out, err = self.run_main("archive", "--app", "claude-code", "--id", "c1")
        self.assertEqual(code, 0, err)
        sidecar = path.parent / "c1" / "archived.json"
        data = json.loads(sidecar.read_text())
        self.assertEqual((data["archived"], data["by"]), (True, "cli"))
        self.assertRegex(data["at"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$")
        self.assertEqual(oct(sidecar.stat().st_mode & 0o777), "0o600")
        self.assertEqual(oct(sidecar.parent.stat().st_mode & 0o777), "0o700")
        s = self.listed()[("claude-code", "c1")]
        self.assertEqual((s.archived, s.archive), (True, "native"))
        sessions.set_archived(self.root, "claude-code", "c1", False, config_dir=str(self.home / ".claude-personal"))
        self.assertIs(json.loads(sidecar.read_text())["archived"], False)
        self.assertFalse(self.listed()[("claude-code", "c1")].archived)
        self.assertFalse((self.root / "sessions" / "archive.json").exists())

    def test_claude_prompt_after_archiving_unarchives(self):
        path = self.claude("c1")
        (path.parent / "c1").mkdir()
        (path.parent / "c1" / "archived.json").write_text(json.dumps({"archived": True, "at": "2026-11-27T10:00:00.000Z"}))
        self.assertTrue(self.listed()[("claude-code", "c1")].archived)
        with path.open("a") as fh:
            fh.write(json.dumps({"type": "user", "timestamp": "2026-11-27T09:00:00.000Z",
                                 "message": {"content": "older prompt"}}) + "\n")
            fh.write(json.dumps({"type": "user", "timestamp": "2026-11-27T11:00:00.000Z",
                                 "message": {"content": "<command-name>/rename</command-name>"}}) + "\n")
        self.assertTrue(self.listed()[("claude-code", "c1")].archived)
        with path.open("a") as fh:
            fh.write(json.dumps({"type": "user", "timestamp": "2026-11-27T11:00:00.000Z",
                                 "message": {"content": "a new prompt"}}) + "\n")
        self.assertFalse(self.listed()[("claude-code", "c1")].archived)

    def test_old_entries_of_ours_still_count_and_move_to_native(self):
        self.claude("c1")
        self.claude("c2")
        (self.root / "sessions" / "archive.json").write_text(json.dumps({"claude-code": {"c1": 1, "c2": 1}}))
        listed = self.listed()
        self.assertTrue(listed[("claude-code", "c1")].archived and listed[("claude-code", "c2")].archived)
        sessions.set_archived(self.root, "claude-code", "c1", True)  # now in Claude's own archive
        sessions.set_archived(self.root, "claude-code", "c2", False)  # out of both
        self.assertEqual(json.loads((self.root / "sessions" / "archive.json").read_text()), {})
        listed = self.listed()
        self.assertEqual((listed[("claude-code", "c1")].archived, listed[("claude-code", "c2")].archived), (True, False))
        self.assertFalse((self.home / ".claude" / "projects" / "-w-p" / "c2" / "archived.json").exists())

    def test_qwen_native_moves_the_chat_and_its_sidecars(self):
        path = self.qwen("q1")
        chats = path.parent
        for suffix in (".title.json", ".pr.json", ".ledger.jsonl"):
            (chats / f"q1{suffix}").write_text("{}")
        (chats / "q1.runtime.json").write_text("{}")  # not moved by Qwen's archive
        self.qwen("q10")
        sessions.set_archived(self.root, "qwen", "q1", True)
        self.assertEqual(sorted(p.name for p in (chats / "archive").iterdir()),
                         ["q1.jsonl", "q1.ledger.jsonl", "q1.pr.json", "q1.title.json"])
        self.assertEqual(sorted(p.name for p in chats.iterdir()),
                         ["archive", "q1.jsonl.archive-generation", "q1.runtime.json", "q10.jsonl"])
        generation = (chats / "q1.jsonl.archive-generation").read_text()
        self.assertEqual(len(generation), 36)
        listed = self.listed(apps=("qwen",))
        self.assertEqual((listed[("qwen", "q1")].archived, listed[("qwen", "q1")].archive), (True, "native"))
        self.assertFalse(listed[("qwen", "q10")].archived)
        sessions.rename(self.root, "qwen", "archived name", session_id="q1")  # found in archive/
        self.assertEqual(self.listed(apps=("qwen",))[("qwen", "q1")].name, "archived name")
        sessions.set_archived(self.root, "qwen", "q1", True)  # already archived: nothing moves
        sessions.set_archived(self.root, "qwen", "q1", False)
        self.assertEqual(sorted(p.name for p in (chats / "archive").iterdir()), [])
        self.assertTrue((chats / "q1.title.json").exists())
        self.assertNotEqual((chats / "q1.jsonl.archive-generation").read_text(), generation)
        self.assertFalse(self.listed(apps=("qwen",))[("qwen", "q1")].archived)

    def test_qwen_native_refusals(self):
        path = self.qwen("q1")
        lock = path.parent / "q1.jsonl.archive-generation.lock"
        lock.mkdir()
        with self.assertRaisesRegex(sessions.SessionError, "changing this session"):
            sessions.set_archived(self.root, "qwen", "q1", True)
        self.assertTrue(path.exists())
        lock.rmdir()
        (path.parent / "archive").mkdir()
        shutil.copy(path, path.parent / "archive" / "q1.jsonl")
        with self.assertRaisesRegex(sessions.SessionError, "both active and archived"):
            sessions.set_archived(self.root, "qwen", "q1", True)

    def test_opencode_native_through_opencode_serve(self):
        db = self.opencode_db([("o1", None, "/w/p", "t", 1, None), ("o2", None, "/w/p", "t", 1, 1795778484234)])
        os.environ["FAKE_TOOL_MODE"] = "serve"
        before = db.read_bytes()
        self.assertEqual(sessions.set_archived(self.root, "opencode", "o1", True), {"ok": True})
        call = self.tool_calls()
        self.assertEqual(call[0]["argv"], ["serve", "--pure", "--hostname", "127.0.0.1", "--port", "0"])
        request = call[1]["http"]
        self.assertEqual((request["path"], set(request["body"]["time"])), ("/session/o1", {"archived"}))
        self.assertAlmostEqual(request["body"]["time"]["archived"] / 1000, self.now, delta=30)
        import base64
        self.assertEqual(request["auth"], "Basic " + base64.b64encode(f"opencode:{request['password']}".encode()).decode())
        self.assertTrue(request["password"])
        self.assertEqual(db.read_bytes(), before)  # never written by us
        listed = self.listed(apps=("opencode",))
        self.assertEqual((listed[("opencode", "o2")].archived, listed[("opencode", "o2")].archive), (True, "native"))
        self.assertFalse(listed[("opencode", "o1")].archived)
        self.tool_log.unlink()
        sessions.set_archived(self.root, "opencode", "o1", False)  # not archived in the store: no server
        self.assertEqual(self.tool_calls(), [])
        sessions.set_archived(self.root, "opencode", "o2", False)
        self.assertEqual(self.tool_calls()[1]["http"]["body"], {"time": {"archived": 0}})

    def test_opencode_honours_the_server_credentials_and_reports_errors(self):
        self.opencode_db([("o1", None, "/w/p", "t", 1)])
        os.environ.update({"FAKE_TOOL_MODE": "serve", "OPENCODE_SERVER_USERNAME": "me", "OPENCODE_SERVER_PASSWORD": "pw"})
        sessions.set_archived(self.root, "opencode", "o1", True)
        import base64
        self.assertEqual(self.tool_calls()[1]["http"]["auth"], "Basic " + base64.b64encode(b"me:pw").decode())
        os.environ["FAKE_HTTP_STATUS"] = "404"
        with self.assertRaisesRegex(sessions.SessionError, "opencode: 404 Session not found"):
            sessions.set_archived(self.root, "opencode", "o1", True)

    def test_codex_native(self):
        code, out, err = self.run_main("archive", "--app", "codex", "--id", "x1")
        self.assertEqual((code, json.loads(out)), (0, {"ok": True}), err)
        self.run_main("unarchive", "--app", "codex", "--id", "x1")
        self.assertEqual([c["argv"] for c in self.tool_calls()], [["archive", "x1"], ["unarchive", "x1"]])
        self.assertFalse((self.root / "sessions" / "archive.json").exists())
        os.environ["FAKE_TOOL_MODE"] = "fail"
        code, out, err = self.run_main("archive", "--app", "codex", "--id", "x1")
        self.assertEqual(code, 1)
        self.assertIn("no such session", err)
        self.assertNotIn("PATH aliases", err)

    def test_delete_needs_confirmed(self):
        path = self.pi("p1")
        code, out, err = self.run_main("delete", "--app", "pi", "--id", "p1")
        self.assertEqual((code, out), (1, ""))
        self.assertIn("delete needs --confirmed", err)
        self.assertTrue(path.exists())
        with self.assertRaisesRegex(sessions.SessionError, "--confirmed"):
            sessions.delete(self.root, "codex", "x1")
        self.assertEqual(self.tool_calls(), [])

    def test_open_session_is_refused(self):
        path = self.claude("c1")
        self.open_in("t5", "claude-code", "c1", profile="B")
        with self.assertRaisesRegex(sessions.SessionError, "open in terminal t5"):
            sessions.delete(self.root, "claude-code", "c1", confirmed=True)
        self.assertTrue(path.exists())
        self.open_in("t6", "codex", "x1")
        with self.assertRaisesRegex(sessions.SessionError, "open in terminal t6"):
            sessions.delete(self.root, "codex", "x1", confirmed=True)
        self.assertEqual(self.tool_calls(), [])

    def test_claude_goes_to_the_trash_with_its_folder(self):
        path = self.claude("c1")
        other = self.claude("c2")
        (path.parent / "c1" / "subagents").mkdir(parents=True)
        (path.parent / "c1" / "custom-title.json").write_text("{}")
        (self.root / "sessions" / "archive.json").write_text(json.dumps({"claude-code": {"c1": 1}}))
        code, out, err = self.run_main("delete", "--app", "claude-code", "--id", "c1", "--confirmed")
        self.assertEqual(code, 0, err)
        trash = self.root / "sessions" / "trash" / "claude-code" / "c1"
        self.assertEqual(json.loads(out), {"ok": True, "trash": str(trash)})
        self.assertFalse(path.exists())
        self.assertFalse((path.parent / "c1").exists())
        self.assertTrue(other.exists())
        self.assertEqual(sorted(p.name for p in trash.iterdir()), ["c1", "c1.jsonl", "where.json"])
        where = json.loads((trash / "where.json").read_text())
        self.assertEqual(where["from"]["c1.jsonl"], str(path))
        self.assertEqual(json.loads((self.root / "sessions" / "archive.json").read_text()), {})
        self.assertNotIn(("claude-code", "c1"), self.listed())

    def test_archived_qwen_chat_is_deleted_from_the_archive(self):
        self.qwen("q1")
        sessions.set_archived(self.root, "qwen", "q1", True)
        sessions.delete(self.root, "qwen", "q1", confirmed=True)
        self.assertEqual(self.listed(apps=("qwen",)), {})

    def test_qwen_moves_the_chat_and_its_sidecars_only(self):
        path = self.qwen("q1")
        path.with_name("q1.title.json").write_text("{}")
        path.with_name("q1.runtime.json").write_text("{}")
        other = self.qwen("q10")
        sessions.delete(self.root, "qwen", "q1", confirmed=True)
        trash = self.root / "sessions" / "trash" / "qwen" / "q1"
        self.assertEqual(sorted(p.name for p in trash.iterdir()), ["q1.jsonl", "q1.runtime.json", "q1.title.json", "where.json"])
        self.assertTrue(other.exists())

    def test_pi_and_a_second_delete_of_the_same_id(self):
        self.pi("p1")
        sessions.delete(self.root, "pi", "p1", confirmed=True)
        self.pi("p1")
        out = sessions.delete(self.root, "pi", "p1", confirmed=True)
        self.assertNotEqual(out["trash"], str(self.root / "sessions" / "trash" / "pi" / "p1"))
        self.assertEqual(len(list((self.root / "sessions" / "trash" / "pi").iterdir())), 2)

    def test_native_deletes(self):
        self.assertEqual(sessions.delete(self.root, "codex", "x1", confirmed=True), {"ok": True, "trash": None})
        sessions.delete(self.root, "opencode", "ses_1", confirmed=True)
        self.assertEqual([c["argv"] for c in self.tool_calls()], [["delete", "--force", "x1"], ["session", "delete", "ses_1"]])

    def test_refusals(self):
        with self.assertRaisesRegex(sessions.SessionError, "cannot be deleted"):
            sessions.delete(self.root, "mcode", "m1", confirmed=True)
        with self.assertRaisesRegex(sessions.SessionError, "no pi session"):
            sessions.delete(self.root, "pi", "p404", confirmed=True)
        with self.assertRaisesRegex(sessions.SessionError, "not a session id"):
            sessions.delete(self.root, "pi", "*", confirmed=True)


class SnapshotNamesTest(StoreCase):
    def test_session_name_per_app(self):
        self.claude("c1", extra=[{"type": "custom-title", "customTitle": "cn"}], config=".claude-x")
        self.qwen("q1", extra=[{"type": "system", "subtype": "custom_title",
                                "systemPayload": {"customTitle": "qn", "titleSource": "manual"}}])
        self.pi("p1", extra=[{"type": "session_info", "id": "e1", "parentId": None, "name": "pn"}])
        self.codex_db([("x1", "/w", "xn", "t", "t", 1, 0, "cli", "user")])
        self.mcode_db([("m1", "/w", "mn", 1, '{"titleSource":"manual"}', None, "conversation", "visible")])
        cases = [({"app": "claude-code", "session": "c1", "config_dir": str(self.home / ".claude-x")}, "cn"),
                 ({"app": "claude-code", "session": "c1"}, "cn"),
                 ({"app": "qwen", "session": "q1"}, "qn"), ({"app": "pi", "session": "p1"}, "pn"),
                 ({"app": "codex", "session": "x1"}, "xn"), ({"app": "mcode", "session": "m1"}, "mn"),
                 ({"app": "opencode", "session": "o1"}, None), ({"app": "pi", "session": None}, None),
                 ({"app": "pi", "session": "missing"}, None), ({"app": "pi", "session": "../x"}, None)]
        for entry, name in cases:
            self.assertEqual(sessions.session_name(entry), name, entry)

    def test_session_name_follows_the_agents_env(self):
        self.pi("p1", extra=[{"type": "session_info", "id": "e1", "parentId": None, "name": "pn"}])
        shutil.move(str(self.home / ".pi"), str(self.tmp / "pi-home"))
        entry = {"app": "pi", "session": "p1", "env": {"PI_CODING_AGENT_DIR": str(self.tmp / "pi-home" / "agent")}}
        self.assertEqual(sessions.session_name(entry), "pn")

    def test_mcode_session_finder(self):
        self.mcode_db([("old", "/w/p", "t", int((self.now - 500) * 1000), "{}", None, "conversation", "visible"),
                       ("new", "/w/p", "t", int(self.now * 1000), "{}", None, "conversation", "visible"),
                       ("other", "/w/q", "t", int(self.now * 1000), "{}", None, "conversation", "visible")])
        with mock.patch.object(sessions, "proc_start", lambda pid: self.now - 100), \
                mock.patch.object(sessions, "proc_env", lambda pid, name: None):
            self.assertEqual(sessions.mcode_session(1, "/w/p"), "new")
            self.assertIsNone(sessions.mcode_session(1, "/w/p", taken={"new"}))

    def test_mcode_resume_command(self):
        entry = {"app": "mcode", "argv": ["mcode", "--session", "a", "-c", "--mode", "lightweight"], "cwd": "/w",
                 "session": "m1", "env": {"MINIMAX_DATA_DIR": "/d"}}
        self.assertEqual(sessions.resume_command(entry), "cd /w && MINIMAX_DATA_DIR=/d bash -ic 'exec \"$0\" \"$@\"' mcode --mode lightweight --session m1")


class EmptyTest(StoreCase):
    def test_empty_per_app(self):
        path = self.lines(self.home / ".claude" / "projects" / "-w-p" / "c0.jsonl",
                          [{"type": "file-history-snapshot", "cwd": "/w/p"}])
        self.lines(self.home / ".claude" / "projects" / "-w-p" / "cn.jsonl",
                   [{"type": "custom-title", "customTitle": "named, no prompt"}])
        self.pi("p1")
        self.lines(self.home / ".pi" / "agent" / "sessions" / "--w-p--" / "t_p0.jsonl",
                   [{"type": "session", "id": "p0", "cwd": "/w/p"}, {"type": "model_change", "id": "a", "parentId": None}])
        self.opencode_db([("o1", None, "/w/p", "t", 1), ("o0", None, "/w/p", "New session - 2026-11-20T10:00:00.000Z", 2)],
                         empty={"o0"})
        self.mcode_db([("m1", "/w/p", "t", 1, "{}", None, "conversation", "visible"),
                       ("m0", "/w/p", None, 2, "{}", None, "conversation", "visible")])
        listed = self.listed()
        empty = {key for key, s in listed.items() if s.empty}
        self.assertEqual(empty, {("claude-code", "c0"), ("pi", "p0"), ("opencode", "o0"), ("mcode", "m0")})
        self.assertEqual(listed[("claude-code", "cn")].title, "named, no prompt")
        self.assertEqual({listed[k].title for k in empty}, {"(empty)"})
        self.assertTrue(path.exists())


class PruneTest(StoreCase):
    DAY = 86400

    def archive_claude(self, sid, days_ago):
        path = self.home / ".claude" / "projects" / "-w-p" / sid / "archived.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        at = datetime.fromtimestamp(self.now - days_ago * self.DAY, timezone.utc).isoformat().replace("+00:00", "Z")
        path.write_text(json.dumps({"archived": True, "at": at, "by": "cli"}))

    def setup_mix(self):
        self.lines(self.home / ".claude" / "projects" / "-w-p" / "empty1.jsonl", [{"type": "permission-mode", "cwd": "/w/p"}])
        self.claude("old", age=200 * self.DAY)
        self.archive_claude("old", 100)  # archived 100 days ago
        self.claude("recent", age=200 * self.DAY)
        self.archive_claude("recent", 10)  # touched long ago, archived lately: the archive time counts
        self.claude("live", age=300 * self.DAY)  # old but not archived
        self.pi("pold", age=120 * self.DAY)
        (self.root / "sessions" / "archive.json").write_text(json.dumps({"pi": {"pold": self.now - 95 * self.DAY}}))
        self.mcode_db([("m0", "/w/p", None, 2, "{}", None, "conversation", "visible")])

    def test_dry_run_lists_candidates_and_changes_nothing(self):
        self.setup_mix()
        before = sorted(str(p) for p in self.home.rglob("*"))
        code, out, err = self.run_main("prune", "--cwd", "/w/p")
        self.assertEqual(code, 0, err)
        data = json.loads(out)
        got = {(c["app"], c["id"]): (c["reason"], c["can_delete"]) for c in data["candidates"]}
        self.assertEqual(got, {("claude-code", "empty1"): ("empty", True), ("claude-code", "old"): ("archived-old", True),
                               ("pi", "pold"): ("archived-old", True), ("mcode", "m0"): ("empty", False)})
        self.assertEqual(data["counts"], {"empty": 1, "archived-old": 2, "skipped": 1})
        self.assertEqual(set(data["candidates"][0]), {"app", "id", "title", "reason", "updated", "cwd", "config_dir", "can_delete"})
        self.assertEqual(sorted(str(p) for p in self.home.rglob("*")), before)
        self.assertFalse((self.root / "sessions" / "trash").exists())

    def test_days_cutoff(self):
        self.setup_mix()
        ids = lambda days: {s.id for s, r in sessions.prune_candidates(self.root, days=days) if r == "archived-old"}
        self.assertEqual(ids(90), {"old", "pold"})
        self.assertEqual(ids(5), {"old", "pold", "recent"})
        self.assertEqual(ids(99), {"old"})
        self.assertEqual(ids(101), set())
        self.assertEqual(sessions.PRUNE_DAYS, 90)

    def test_archive_time_of_each_harness(self):
        self.codex_db([("x1", "/w", None, "t", "t", 1, 1, "cli", "user", int(self.now - 100 * self.DAY)),
                       ("x2", "/w", None, "t", "t", 1, 1, "cli", "user", int(self.now - 1 * self.DAY))])
        self.opencode_db([("o1", None, "/w", "t", 1, int((self.now - 100 * self.DAY) * 1000)),
                          ("o2", None, "/w", "t", 1, int((self.now - 1 * self.DAY) * 1000))])
        path = self.qwen("q1", age=200 * self.DAY)
        sessions.set_archived(self.root, "qwen", "q1", True)
        os.utime(path.parent / "q1.jsonl.archive-generation", (self.now - 100 * self.DAY,) * 2)
        path = self.qwen("q2", age=200 * self.DAY)
        sessions.set_archived(self.root, "qwen", "q2", True)  # archived now
        old = {(s.app, s.id) for s, r in sessions.prune_candidates(self.root)}
        self.assertEqual(old, {("codex", "x1"), ("opencode", "o1"), ("qwen", "q1")})

    def test_open_sessions_are_never_candidates(self):
        self.setup_mix()
        self.open_in("t1", "claude-code", "empty1")
        self.open_in("t2", "claude-code", "old")
        self.assertEqual({s.id for s, r in sessions.prune_candidates(self.root)}, {"pold", "m0"})

    def test_confirmed_deletes_through_delete(self):
        self.setup_mix()
        self.codex_db([("x1", "/w/p", None, "", "", 1, 0, "cli", "user")])  # empty: codex's own delete
        code, out, err = self.run_main("prune", "--cwd", "/w/p", "--confirmed")
        self.assertEqual(code, 0, err)
        self.assertEqual(json.loads(out), {"deleted": 4, "skipped": 1, "failed": []})
        trash = self.root / "sessions" / "trash"
        self.assertEqual(sorted(p.name for p in (trash / "claude-code").iterdir()), ["empty1", "old"])
        self.assertEqual([p.name for p in (trash / "pi").iterdir()], ["pold"])
        self.assertEqual([c["argv"] for c in self.tool_calls()], [["delete", "--force", "x1"]])
        self.assertEqual(json.loads((self.root / "sessions" / "archive.json").read_text()), {})
        self.assertEqual({s.id for s in sessions.list_sessions(self.root)}, {"recent", "live", "m0", "x1"})

    def test_failures_are_collected(self):
        self.claude("c1", age=200 * self.DAY)
        self.archive_claude("c1", 100)
        self.codex_db([("x1", "/w/p", None, "", "", 1, 0, "cli", "user")])
        os.environ["FAKE_TOOL_MODE"] = "fail"
        out = sessions.prune(self.root, confirmed=True)
        self.assertEqual((out["deleted"], out["skipped"]), (1, 0))
        self.assertEqual(out["failed"], [{"app": "codex", "id": "x1", "error": "Error: no such session"}])

    def test_app_filter(self):
        self.setup_mix()
        self.assertEqual({s.id for s, r in sessions.prune_candidates(self.root, apps=("pi",))}, {"pold"})


if __name__ == "__main__":
    unittest.main()
