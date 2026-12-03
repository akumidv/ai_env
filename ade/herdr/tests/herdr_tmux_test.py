"""Tests of remote/herdr-tmux (grouping and viewer plan on recorded `hc` JSON) and remote/install-tmux.sh
(temp HOME, HERDR_TMUX_BIN and a fake PATH). Run: python3 -m unittest tests.herdr_tmux_test -v (from ade/herdr).

Nothing touches the live setup: the hc runner is a fake, the tmux check runs on its own socket folder,
and the installer writes only under a temp folder."""
import importlib.machinery
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
REMOTE = HERE / "remote"
sys.dont_write_bytecode = True
_loader = importlib.machinery.SourceFileLoader("herdr_tmux", str(REMOTE / "herdr-tmux"))
_spec = importlib.util.spec_from_loader("herdr_tmux", _loader)
ht = importlib.util.module_from_spec(_spec)
sys.modules["herdr_tmux"] = ht  # dataclasses look their module up here
_loader.exec_module(ht)

SPACE = "sp6ee8e74592914bccf94f5de8a0824862"
OTHER = "sp1196acdd694074ef0000000000000000"

# `hc ls --json` and `hc get <t> --json` as recorded on hostshield, plus a split tab, a second space,
# a hand-started terminal and a finished one.
LS = {"hidden_finished": 1, "terminals": [
    {"address": "t1", "agent": "qwen-code", "cwd": "/root", "state": "live", "status": "done", "where": "hs-workpase / 1"},
    {"address": "t4", "agent": "qwen-code", "cwd": "/root/workspace", "state": "live", "status": "working",
     "where": "hs-workpase / 2"},
    {"address": "t5", "agent": "bash", "cwd": "/root/workspace", "state": "live", "where": "hs-workpase / 10"},
    {"address": "t6", "agent": "bash", "cwd": "/root/workspace", "name": "ps-6ee8e74592914bcc-1", "state": "live"},
    {"address": "t7", "agent": "claude", "cwd": "/srv/app", "state": "live", "status": "blocked", "where": "my.app / review"},
    {"address": "t8", "agent": "bash", "cwd": "/srv/app", "state": "live", "where": "my.app / build"},
    {"address": "t9", "agent": "bash", "cwd": "/srv/app", "state": "live", "where": "my.app / build"},
    {"address": "t10", "agent": "bash", "cwd": "/tmp", "state": "live"},
    {"address": "t11", "agent": "bash", "cwd": "/tmp", "state": "finished", "where": "gone / 1"},
]}


def detail(address, labels, created_ms, cwd="/root/workspace", status=None):
    return {"address": address, "cols": 200, "rows": 120, "created_ms": created_ms, "cwd": cwd, "labels": labels,
            "status": status, "title": "x", "state": "live"}


GET = {
    "t1": detail("t1", {"herdr.seen": "5", "herdr.space": SPACE, "herdr.tab": "tb5158", "where": "hs-workpase / 1"},
                 1000, "/root", {"app": "qwen-code", "state": "done"}),
    "t4": detail("t4", {"herdr.space": SPACE, "herdr.tab": "tb2", "where": "hs-workpase / 2"}, 3000),
    "t5": detail("t5", {"herdr.space": SPACE, "herdr.tab": "tb10", "where": "hs-workpase / 10"}, 2000),
    "t6": detail("t6", {"herdr.panel-shell": f"hostshield/{SPACE}"}, 4000),
    "t7": detail("t7", {"herdr.space": OTHER, "herdr.tab": "tbR", "where": "my.app / review"}, 9000, "/srv/app"),
    "t8": detail("t8", {"herdr.space": OTHER, "herdr.tab": "tbB", "where": "my.app / build"}, 5000, "/srv/app"),
    "t9": detail("t9", {"herdr.space": OTHER, "herdr.tab": "tbB", "where": "my.app / build"}, 6000, "/srv/app"),
    "t10": detail("t10", {}, 100, "/tmp"),
}


class FakeMachine:
    """A runner that answers hc from the fixtures and records tmux calls; `sessions` is tmux's state."""

    def __init__(self, sessions=(), active=None, clients=None, ls=LS):
        self.sessions = set(sessions)
        self.active = active
        self.clients = clients or {}  # session → names of the clients attached to it
        self.ls = ls
        self.calls = []

    def __call__(self, argv):
        self.calls.append(list(argv))
        if argv[0] == "hc" and argv[1] == "ls":
            return ht.RunResult(0, json.dumps(self.ls))
        if argv[0] == "hc" and argv[1] == "get":
            record = GET.get(argv[2])
            return ht.RunResult(0, json.dumps(record)) if record else ht.RunResult(1, "", "no such terminal")
        if argv[:2] == ["tmux", "list-sessions"]:
            return ht.RunResult(0, "\n".join(sorted(self.sessions)))
        if argv[:2] == ["tmux", "display-message"]:
            return ht.RunResult(0, self.active or "")
        if argv[:2] == ["tmux", "list-clients"]:
            return ht.RunResult(0, "\n".join(self.clients.get(argv[argv.index("-t") + 1].lstrip("="), [])))
        if argv[:2] == ["tmux", "new-session"]:
            self.sessions.add(argv[argv.index("-s") + 1])
        if argv[:2] == ["tmux", "list-windows"]:
            return ht.RunResult(0, "@1\n@2\n@3\n@4\n@5\n@6\n")
        return ht.RunResult(0, "")


def spaces():
    machine = ht.Machine(run=FakeMachine(), hc="hc", environment={})
    return ht.group_spaces(machine.live_terminals())


class ParseTest(unittest.TestCase):
    def test_bare_list_and_object_are_both_read(self):
        self.assertEqual(ht.parse_terminal_list(json.dumps(LS["terminals"])), LS["terminals"])
        self.assertEqual(ht.parse_terminal_list(json.dumps(LS)), LS["terminals"])

    def test_status_word_from_ls_and_get(self):
        self.assertEqual(ht.status_word("working"), "working")
        self.assertEqual(ht.status_word({"app": "qwen-code", "state": "done"}), "done")
        self.assertIsNone(ht.status_word(None))

    def test_split_where(self):
        self.assertEqual(ht.split_where("hs-workpase / 1"), ("hs-workpase", "1"))
        self.assertEqual(ht.split_where("a / b / c"), ("a", "b / c"))
        self.assertEqual(ht.split_where("lonely"), ("lonely", None))
        self.assertEqual(ht.split_where(None), (None, None))

    def test_only_live_terminals_are_read(self):
        fake = FakeMachine()
        ht.Machine(run=fake, hc="hc", environment={}).live_terminals()
        asked = [call[2] for call in fake.calls if call[1] == "get"]
        self.assertNotIn("t11", asked)
        self.assertIn("t10", asked)


class GroupTest(unittest.TestCase):
    def test_spaces_by_label_ordered_by_name_hand_started_left_out(self):
        result = spaces()
        self.assertEqual([space.name for space in result], ["hs-workpase", "my.app"])
        self.assertEqual([space.space_id for space in result], [SPACE, OTHER])

    def test_numeric_tabs_sort_by_number(self):
        hs = spaces()[0]
        self.assertEqual([tab.name for tab in hs.tabs], ["1", "2", "10"])

    def test_named_tabs_sort_by_creation(self):
        app = spaces()[1]
        self.assertEqual([tab.name for tab in app.tabs], ["build", "review"])
        self.assertEqual([t.address for t in app.tabs[0].terminals], ["t8", "t9"])

    def test_dock_shell_joined_by_space_id(self):
        hs, app = spaces()
        self.assertEqual(hs.dock.address, "t6")
        self.assertIsNone(app.dock)

    def test_space_without_where_falls_back_to_short_id_and_tab_to_address(self):
        terminal = ht.Terminal("t3", {"herdr.space": SPACE, "herdr.tab": "tbX"}, None, "/w", 1)
        (space,) = ht.group_spaces([terminal])
        self.assertEqual(space.name, SPACE[:8])
        self.assertEqual(space.tabs[0].name, "t3")

    def test_dock_only_space_is_not_listed(self):
        dock = ht.Terminal("t6", {"herdr.panel-shell": f"hostshield/{SPACE}"}, None, "/w", 1)
        self.assertEqual(ht.group_spaces([dock]), [])

    def test_folder_is_cwd_of_first_tab_terminal(self):
        self.assertEqual(spaces()[0].folder, "/root")


class ListTest(unittest.TestCase):
    def test_list_lines(self):
        lines = ht.list_lines(spaces(), {"herdr-hs-workpase"})
        self.assertEqual(lines, [
            " 1 * hs-workpase  3 tabs  1 working 1 done",
            " 2   my.app       2 tabs  1 blocked",
        ])

    def test_status_summary_order(self):
        terminals = [ht.Terminal(f"t{i}", {"herdr.space": SPACE, "where": f"s / {i}"}, status, "/", i)
                     for i, status in enumerate(["done", "working", "idle", "working", None, "blocked"])]
        (space,) = ht.group_spaces(terminals)
        self.assertEqual(ht.status_summary(space), "2 working 1 blocked 1 done 1 idle")

    def test_empty_list(self):
        self.assertEqual(ht.list_lines([], set()), [])

    def test_find_space(self):
        result = spaces()
        self.assertEqual(ht.find_space(result, "2").name, "my.app")
        self.assertEqual(ht.find_space(result, "HS-WORKPASE").space_id, SPACE)
        self.assertEqual(ht.find_space(result, "sp6ee8").space_id, SPACE)
        with self.assertRaises(ht.UsageError):
            ht.find_space(result, "sp")
        with self.assertRaises(ht.UsageError):
            ht.find_space(result, "nope")
        with self.assertRaises(ht.UsageError):
            ht.find_space(result, "3")


class ViewerTest(unittest.TestCase):
    TOOLS = {"lazygit": "/usr/bin/lazygit", "fresh": "/usr/bin/fresh", "revdiff": "/usr/bin/revdiff"}

    def test_sanitized_session_names(self):
        hs, app = spaces()
        self.assertEqual(ht.session_name(hs), "herdr-hs-workpase")
        self.assertEqual(ht.session_name(app), "herdr-my_app")
        odd = ht.Space(SPACE, "a: b.c/d", ())
        self.assertEqual(ht.session_name(odd), "herdr-a_b_c_d")
        self.assertEqual(ht.session_name(ht.Space(SPACE, "...", ())), "herdr-" + SPACE[:8])

    def test_windows_tabs_bash_then_tools(self):
        windows = ht.viewer_windows(spaces()[0], "/bin/hc", self.TOOLS)
        self.assertEqual([w.name for w in windows], ["1", "2", "10", "bash", "changes", "files", "review"])
        self.assertEqual(windows[0].command, "/bin/hc attach t1")
        self.assertEqual(windows[3].command, "/bin/hc attach t6")
        self.assertEqual((windows[4].command, windows[4].cwd), ("/usr/bin/lazygit", "/root"))
        self.assertEqual((windows[5].command, windows[5].cwd), ("/usr/bin/fresh", "/root"))
        self.assertEqual((windows[6].command, windows[6].cwd), ("/usr/bin/revdiff", "/root"))

    def test_split_tab_gets_numbered_windows(self):
        windows = ht.viewer_windows(spaces()[1], "hc", self.TOOLS, bare=True)
        self.assertEqual([w.name for w in windows], ["build", "build.2", "review"])
        self.assertEqual([w.command for w in windows], ["hc attach t8", "hc attach t9", "hc attach t7"])

    def test_bare_and_missing_tool(self):
        self.assertEqual([w.name for w in ht.viewer_windows(spaces()[0], "hc", self.TOOLS, bare=True)],
                         ["1", "2", "10", "bash"])
        self.assertEqual([w.name for w in ht.viewer_windows(spaces()[0], "hc", {"fresh": "/f"})][-2:],
                         ["bash", "files"])
        self.assertEqual([w.name for w in ht.viewer_windows(spaces()[0], "hc", {"revdiff": "/r"})][-2:],
                         ["bash", "review"])

    def test_available_tools_only_those_on_path(self):
        found = {"lazygit": "/usr/bin/lazygit", "revdiff": "/home/u/.local/bin/revdiff"}
        self.assertEqual(ht.available_tools(found.get), found)
        self.assertEqual(ht.available_tools(lambda _tool: None), {})
        self.assertEqual(list(ht.available_tools(lambda tool: "/bin/" + tool)), ["lazygit", "fresh", "revdiff"])

    def test_plan_commands(self):
        windows = ht.viewer_windows(spaces()[1], "hc", {}, bare=True)
        plan = ht.viewer_plan("herdr-my_app", windows)
        self.assertEqual(plan.commands, (
            ("tmux", "new-session", "-d", "-s", "herdr-my_app", "-n", "build", "-c", "/srv/app", "hc attach t8"),
            ("tmux", "new-window", "-t", "=herdr-my_app:", "-n", "build.2", "-c", "/srv/app", "hc attach t9"),
            ("tmux", "new-window", "-t", "=herdr-my_app:", "-n", "review", "-c", "/srv/app", "hc attach t7"),
        ))
        self.assertEqual(plan.select_position, 0)

    def test_plan_keeps_active_window_when_it_still_exists(self):
        windows = ht.viewer_windows(spaces()[0], "hc", self.TOOLS)
        self.assertEqual(ht.viewer_plan("s", windows, "bash").select_position, 3)
        self.assertEqual(ht.viewer_plan("s", windows, "gone").select_position, 0)

    def test_swap_is_one_tmux_call(self):
        self.assertEqual(ht.swap_commands("s", "s-rebuild"),
                         ("tmux", "kill-session", "-t", "=s", ";", "rename-session", "-t", "=s-rebuild", "s"))
        self.assertEqual(ht.swap_commands("s", "s-rebuild", ["/dev/pts/1", "/dev/pts/2"])[:13],
                         ("tmux", "switch-client", "-c", "/dev/pts/1", "-t", "=s-rebuild", ";",
                          "switch-client", "-c", "/dev/pts/2", "-t", "=s-rebuild", ";", "kill-session")[:13])

    def test_open_new_viewer(self):
        fake = FakeMachine()
        machine = ht.Machine(run=fake, hc="hc", environment={})
        session = ht.open_viewer(spaces()[0], machine, {}, bare=False)
        self.assertEqual(session, "herdr-hs-workpase")
        tmux = [call[1] for call in fake.calls if call[0] == "tmux"]
        self.assertNotIn("kill-session", tmux)
        self.assertEqual(fake.calls[-1], ["tmux", "select-window", "-t", "@1"])

    def test_rebuild_kills_only_that_viewer_and_keeps_active_window(self):
        fake = FakeMachine(sessions={"herdr-hs-workpase", "herdr-my_app", "work"}, active="2")
        machine = ht.Machine(run=fake, hc="hc", environment={})
        ht.open_viewer(spaces()[0], machine, {}, bare=False)
        new = [call for call in fake.calls if call[:2] == ["tmux", "new-session"]]
        self.assertEqual(new[0][new[0].index("-s") + 1], "herdr-hs-workpase-rebuild")
        self.assertIn(["tmux", "select-window", "-t", "@2"], fake.calls)
        self.assertEqual(fake.calls[-1], list(ht.swap_commands("herdr-hs-workpase", "herdr-hs-workpase-rebuild")))
        killed = [call[call.index("-t") + 1] for call in fake.calls if "kill-session" in call]
        self.assertEqual(killed, ["=herdr-hs-workpase"])

    def test_rebuild_switches_every_attached_client_without_tmux_env(self):
        clients = {"herdr-hs-workpase": ["/dev/pts/3", "/dev/pts/7"], "work": ["/dev/pts/9"]}
        fake = FakeMachine(sessions={"herdr-hs-workpase", "work"}, active="bash", clients=clients)
        machine = ht.Machine(run=fake, hc="hc", environment={})
        ht.open_viewer(spaces()[0], machine, {}, bare=True)
        self.assertEqual(fake.calls[-1], list(ht.swap_commands(
            "herdr-hs-workpase", "herdr-hs-workpase-rebuild", ["/dev/pts/3", "/dev/pts/7"])))

    def test_caller_in_space(self):
        space = spaces()[0]
        self.assertTrue(ht.caller_in_space(space, {"HC_TERMINAL_ID": "t6"}))  # the dock shell
        self.assertTrue(ht.caller_in_space(space, {"HC_TERMINAL_ID": "t4"}))
        self.assertFalse(ht.caller_in_space(space, {"HC_TERMINAL_ID": "t7"}))
        self.assertFalse(ht.caller_in_space(space, {}))

    def test_enter_command(self):
        self.assertEqual(ht.enter_command("s", False), ["tmux", "attach-session", "-t", "=s"])
        self.assertEqual(ht.enter_command("s", True), ["tmux", "switch-client", "-t", "=s"])


class MainTest(unittest.TestCase):
    def run_main(self, argv, machine):
        import contextlib
        import io
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = ht.main(argv, machine)
        return code, out.getvalue(), err.getvalue()

    def test_ls(self):
        code, out, _ = self.run_main(["ls"], ht.Machine(run=FakeMachine(), hc="hc", environment={}))
        self.assertEqual(code, 0)
        self.assertIn("hs-workpase", out)

    def test_ls_empty_machine(self):
        machine = ht.Machine(run=FakeMachine(ls={"terminals": []}), hc="hc", environment={})
        code, out, _ = self.run_main(["ls"], machine)
        self.assertEqual((code, out.strip()), (0, "no Herdr spaces with live terminals on this machine"))

    def reload(self, environment, tty, sessions=("herdr-my_app",)):
        from unittest import mock
        fake = FakeMachine(sessions=set(sessions), clients={"herdr-my_app": ["/dev/pts/5"]})
        machine = ht.Machine(run=fake, hc="hc", environment=environment, tty=tty)
        with mock.patch.object(ht.os, "execvp") as execvp, mock.patch.object(ht, "available_tools", return_value={}):
            code, out, _ = self.run_main(["my.app"], machine)
        return code, out, fake, execvp

    def test_reload_from_a_viewer_window_switches_clients_and_does_not_attach(self):
        code, out, fake, execvp = self.reload({"HC_TERMINAL_ID": "t8"}, tty=True)
        self.assertEqual((code, out.strip()), (0, "viewer herdr-my_app rebuilt"))
        execvp.assert_not_called()
        self.assertEqual(fake.calls[-1][:6], ["tmux", "switch-client", "-c", "/dev/pts/5", "-t", "=herdr-my_app-rebuild"])

    def test_no_tty_builds_and_does_not_attach(self):
        code, out, _, execvp = self.reload({}, tty=False, sessions=())
        self.assertEqual((code, out.strip()), (0, "viewer herdr-my_app built; open it: tmux attach -t =herdr-my_app"))
        execvp.assert_not_called()

    def test_tty_outside_the_space_attaches(self):
        _, _, _, execvp = self.reload({"HC_TERMINAL_ID": "t1"}, tty=True)
        execvp.assert_called_once_with("tmux", ["tmux", "attach-session", "-t", "=herdr-my_app"])

    def test_bad_new_and_bad_option(self):
        machine = ht.Machine(run=FakeMachine(), hc="hc", environment={})
        self.assertEqual(self.run_main(["new", "nowhere"], machine)[0], 2)
        self.assertEqual(self.run_main(["new"], machine)[0], 2)
        self.assertEqual(self.run_main(["--nope"], machine)[0], 2)
        self.assertEqual(self.run_main(["missing"], machine)[0], 2)


class NewFakeMachine(FakeMachine):
    """FakeMachine whose `hc run` starts terminal t99, which `hc ls` / `hc get` then show."""

    def __init__(self, **kwargs):
        super().__init__(ls=json.loads(json.dumps(LS)), **kwargs)
        self.started = None

    def __call__(self, argv):
        if argv[:2] == ["hc", "run"]:
            self.calls.append(list(argv))
            labels = dict(argv[index + 1].split("=", 1) for index, arg in enumerate(argv) if arg == "--label")
            self.started = labels
            self.ls["terminals"].append({"address": "t99", "agent": "bash", "cwd": "/srv/app", "state": "live",
                                         "where": labels["where"]})
            GET["t99"] = detail("t99", labels, 99000, "/srv/app")
            return ht.RunResult(0, json.dumps({"address": "t99", "state": "live", "where": labels["where"]}))
        if argv[:2] == ["hc", "get"] and argv[2] == "t99" and "t99" not in GET:
            return ht.RunResult(1, "", "no such terminal")
        return super().__call__(argv)


class NewTabTest(unittest.TestCase):
    def tearDown(self):
        GET.pop("t99", None)

    def test_tab_id_in_herdrs_format_and_unique(self):
        first, second = ht.new_tab_id(), ht.new_tab_id()
        self.assertRegex(first, r"^tb[0-9a-f]{32}$")
        self.assertNotEqual(first, second)

    def test_command_with_program(self):
        space = spaces()[0]
        command = ht.new_tab_command(space, "hc", "tbX", "/w", ("claude", "--resume"))
        self.assertEqual(command, [
            "hc", "run", "--json", "--bg", "--keep", "--no-parent", "--cwd", "/w",
            "--label", f"herdr.space={SPACE}", "--label", "herdr.tab=tbX", "--label", "where=hs-workpase / 4",
            "--", "/bin/bash", "-ic", '"$@"; exec "$0" -i', "/bin/bash", "claude", "--resume"])

    def test_command_without_program_is_the_machines_shell(self):
        command = ht.new_tab_command(spaces()[1], "hc", "tbX", "/w")
        self.assertNotIn("--", command)
        self.assertEqual(command[-1], "where=my.app / 3")

    def test_parse_new_args(self):
        self.assertEqual(ht.parse_new_args(["my.app"]), ht.NewTabRequest("my.app"))
        self.assertEqual(ht.parse_new_args(["2", "--dir", "~/x", "--bare", "--", "claude", "--help"]),
                         ht.NewTabRequest("2", "~/x", ("claude", "--help"), True))
        self.assertEqual(ht.parse_new_args(["--dir=/w", "s"]).folder, "/w")
        for bad in ([], ["a", "b"], ["s", "--dir"], ["s", "--name", "x"], ["s", "--dir="]):
            with self.assertRaises(ht.UsageError):
                ht.parse_new_args(bad)

    def test_tab_folder(self):
        space = spaces()[0]
        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(ht.tab_folder(space, folder), folder)
        with self.assertRaises(ht.UsageError):
            ht.tab_folder(space, "/no/such/folder/here")
        lost = ht.Space("spX", "x", (ht.Tab("1", (ht.Terminal("t1", {}, None, "", 0),)),))
        with self.assertRaises(ht.UsageError):
            ht.tab_folder(lost, None)

    def test_new_without_a_viewer_starts_and_prints(self):
        fake = NewFakeMachine(sessions={"herdr-other"})
        machine = ht.Machine(run=fake, hc="hc", environment={})
        with tempfile.TemporaryDirectory() as folder:
            code, out, _ = MainTest.run_main(self, ["new", "my.app", "--dir", folder, "--", "sleep", "300"], machine)
        self.assertEqual(code, 0)
        self.assertEqual(fake.started["herdr.space"], OTHER)
        self.assertRegex(fake.started["herdr.tab"], r"^tb[0-9a-f]{32}$")
        self.assertIn("new tab of my.app: t99 (sleep 300)", out)
        self.assertIn("herdr-tmux my.app", out)
        self.assertFalse([call for call in fake.calls if call[:2] in (["tmux", "new-session"], ["tmux", "kill-session"])])

    def test_new_inside_the_viewer_rebuilds_and_selects_the_new_tab(self):
        fake = NewFakeMachine(sessions={"herdr-my_app"}, active="review", clients={"herdr-my_app": ["/dev/pts/5"]})
        machine = ht.Machine(run=fake, hc="hc", environment={"HC_TERMINAL_ID": "t8"})
        import contextlib
        import io
        with contextlib.redirect_stdout(io.StringIO()):
            address = ht.new_tab(ht.NewTabRequest("my.app", bare=True), machine, {})
        self.assertEqual(address, "t99")
        run = next(call for call in fake.calls if call[:2] == ["hc", "run"])
        self.assertEqual(run[run.index("--cwd") + 1], "/srv/app")  # the space's folder
        new = [call for call in fake.calls if call[:2] == ["tmux", "new-window"]]
        self.assertEqual(new[-1][-1], "hc attach t99")
        # windows: build, build.2, review, 3 (the new tab) → the fourth is selected, not the active `review`
        self.assertIn(["tmux", "select-window", "-t", "@4"], fake.calls)
        self.assertEqual(fake.calls[-1][:6], ["tmux", "switch-client", "-c", "/dev/pts/5", "-t", "=herdr-my_app-rebuild"])

    def test_failed_hc_run_is_an_error(self):
        class Failing(FakeMachine):
            def __call__(self, argv):
                if argv[:2] == ["hc", "run"]:
                    return ht.RunResult(1, "", "boom")
                return super().__call__(argv)
        machine = ht.Machine(run=Failing(), hc="hc", environment={})
        code, _, err = MainTest.run_main(self, ["new", "my.app", "--dir", "/tmp"], machine)
        self.assertEqual(code, 1)
        self.assertIn("boom", err)


@unittest.skipUnless(shutil.which("tmux"), "tmux not installed")
class RealTmuxTest(unittest.TestCase):
    """Builds a viewer with the real tmux on a private socket folder and a fake hc."""

    def test_build_and_rebuild_on_a_private_server(self):
        with tempfile.TemporaryDirectory() as tmp:
            fake_hc = Path(tmp, "hc")
            fake_hc.write_text("#!/bin/sh\nexec sleep 600\n")
            fake_hc.chmod(0o755)
            env = dict(os.environ, TMUX_TMPDIR=tmp)
            env.pop("TMUX", None)

            def run(argv):
                done = subprocess.run(argv, capture_output=True, text=True, env=env, check=False)
                return ht.RunResult(done.returncode, done.stdout, done.stderr)

            machine = ht.Machine(run=run, hc=str(fake_hc), environment={})
            space = spaces()[1]
            try:
                session = ht.open_viewer(space, machine, {}, bare=True)
                names = lambda: run(["tmux", "list-windows", "-t", f"={session}", "-F", "#{window_name}"]).out.split()
                self.assertEqual(names(), ["build", "build.2", "review"])
                run(["tmux", "select-window", "-t", f"={session}:{{end}}"])
                ht.open_viewer(space, machine, {}, bare=True)
                self.assertEqual(machine.tmux_sessions(), {session})
                self.assertEqual(names(), ["build", "build.2", "review"])
                self.assertEqual(machine.active_window(session), "review")
                # A client attached to the viewer (a phone) follows the rebuild instead of being detached.
                client = subprocess.Popen(["tmux", "-C", "attach-session", "-t", f"={session}"], env=env,
                                          stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                try:
                    for _ in range(50):
                        if machine.clients(session):
                            break
                        time.sleep(0.1)
                    self.assertEqual(len(machine.clients(session)), 1)
                    ht.open_viewer(space, machine, {}, bare=True)
                    time.sleep(0.3)
                    self.assertIsNone(client.poll())
                    self.assertEqual(machine.tmux_sessions(), {session})
                    self.assertEqual(len(machine.clients(session)), 1)
                finally:
                    client.kill()
                    client.wait()
            finally:
                run(["tmux", "kill-server"])


class InstallTest(unittest.TestCase):
    """install-tmux.sh with a temp HOME and HERDR_TMUX_BIN, and a PATH of only the tools it may find."""

    BASE_TOOLS = ("bash", "cmp", "cp", "date", "mkdir", "chmod", "dirname")

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.fake_bin = self.tmp / "fakebin"
        self.fake_bin.mkdir()
        for tool in self.BASE_TOOLS + ("python3",):
            (self.fake_bin / tool).symlink_to(shutil.which(tool))
        for tool in ("tmux", "hc"):
            self.stub(tool)
        self.target_dir = self.tmp / "home" / "bin"
        self.target = self.target_dir / "herdr-tmux"

    def stub(self, tool):
        path = self.fake_bin / tool
        path.write_text("#!/bin/sh\nexit 0\n")
        path.chmod(0o755)

    def install(self, *args, path_extra=""):
        env = {"HOME": str(self.tmp / "home"), "HERDR_TMUX_BIN": str(self.target_dir),
               "PATH": str(self.fake_bin) + path_extra}
        return subprocess.run([shutil.which("bash"), str(REMOTE / "install-tmux.sh"), *args],
                              capture_output=True, text=True, env=env, check=False)

    def test_install_then_idempotent_rerun(self):
        first = self.install()
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertEqual(self.target.read_bytes(), (REMOTE / "herdr-tmux").read_bytes())
        self.assertTrue(os.access(self.target, os.X_OK))
        self.assertIn("installed:", first.stdout)
        self.assertIn("note: lazygit not found", first.stdout)
        self.assertIn("note: revdiff not found", first.stdout)
        self.assertIn("is not on PATH", first.stdout)
        second = self.install(path_extra=":" + str(self.target_dir))
        self.assertEqual(second.returncode, 0)
        self.assertIn("up to date", second.stdout)
        self.assertNotIn("not on PATH", second.stdout)
        self.assertEqual(sorted(p.name for p in self.target_dir.iterdir()), ["herdr-tmux"])

    def test_check_both_ways(self):
        self.assertEqual(self.install("--check").returncode, 1)
        self.install()
        check = self.install("--check")
        self.assertEqual((check.returncode, len(check.stdout.splitlines())), (0, 1))
        self.target.write_text("old\n")
        self.assertEqual(self.install("--check").returncode, 1)

    def test_differing_copy_is_backed_up(self):
        self.target_dir.mkdir(parents=True)
        self.target.write_text("old\n")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        backups = [p for p in self.target_dir.iterdir() if p.name.startswith("herdr-tmux.bak-")]
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_text(), "old\n")

    def test_dry_run_writes_nothing(self):
        result = self.install("--dry-run")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("would: cp", result.stdout)
        self.assertFalse((self.tmp / "home").exists())

    def test_missing_dependency_exits_2(self):
        (self.fake_bin / "hc").unlink()
        (self.fake_bin / "tmux").unlink()
        result = self.install()
        self.assertEqual(result.returncode, 2)
        self.assertIn("tmux hc", result.stderr)
        self.assertFalse(self.target.exists())

    def test_bad_usage_exits_2(self):
        self.assertEqual(self.install("--bogus").returncode, 2)


if __name__ == "__main__":
    unittest.main()
