"""Tests of the repo-root install.sh (ade/herdr/docs/remote.md, "Install"). Run: python3 -m unittest tests.install_test
(from ade/herdr).

install.sh is copied into a temp repo whose sync tools are stubs logging their arguments; PATH holds only stub
binaries and the real python3 / bash, HOME is a temp folder: nothing real is read or written."""
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
INSTALL = REPO_ROOT / "install.sh"
BASH = shutil.which("bash")

# One stub for every python tool: logs "<tool> <args> [HERDR_APP_HOME]" and prints / exits as STUB_OUT_<tool> /
# STUB_RC_<tool> say (<tool> = the file name without .py; for herdr_sync, a per-command variant STUB_*_<tool>_<command>).
PY_STUB = '''import os, sys
from pathlib import Path
tool = Path(sys.argv[0]).stem
command = sys.argv[1] if len(sys.argv) > 1 else ""
with open(os.environ["STUB_LOG"], "a") as log:
    log.write(" ".join([tool, *sys.argv[1:]]) + (f" @{os.environ['HERDR_APP_HOME']}" if "HERDR_APP_HOME" in os.environ else "") + "\\n")
def pick(kind, default):
    return os.environ.get(f"STUB_{kind}_{tool}_{command}", os.environ.get(f"STUB_{kind}_{tool}", default))
home = os.environ.get("HERDR_APP_HOME", "")
print(os.environ.get(f"STUB_OUT_{tool}_{command}_{Path(home).name}", pick("OUT", "")).replace("\\\\n", "\\n"))
sys.exit(int(os.environ.get(f"STUB_RC_{tool}_{command}_{Path(home).name}", pick("RC", "0"))))
'''
TMUX_STUB = '''#!/usr/bin/env bash
echo "install-tmux $*" >> "$STUB_LOG"
echo "${STUB_OUT_tmux:-herdr-tmux: up to date}"
exit "${STUB_RC_tmux:-0}"
'''
# install-tools.sh: logs "install-tools <args>"; --check prints STUB_OUT_tools_check / exits STUB_RC_tools_check, an
# install prints STUB_OUT_tools / exits STUB_RC_tools and creates the executables named in STUB_TOOLS_MAKE in ~/.local/bin.
TOOLS_STUB = '''#!/usr/bin/env bash
echo "install-tools $*" >> "$STUB_LOG"
if [ "$1" = --check ]; then
  printf '%b\\n' "${STUB_OUT_tools_check:-id tier installed\\nlazygit panels 0.67.0\\nnothing missing}"
  exit "${STUB_RC_tools_check:-0}"
fi
for tool in ${STUB_TOOLS_MAKE:-}; do
  mkdir -p "$HOME/.local/bin" && printf '#!/bin/sh\\nexit 0\\n' > "$HOME/.local/bin/$tool" && chmod +x "$HOME/.local/bin/$tool"
done
echo "${STUB_OUT_tools:-dry run (nothing is written):}"
echo "  present       lazygit 0.67.0"
exit "${STUB_RC_tools:-0}"
'''
OLD_PYTHON = '''#!/usr/bin/env bash
[ "$1" = --version ] && { echo "Python 3.9.0"; exit 0; }
exit 1
'''
SYNC_CLEAN = "  in sync   x\\napp home: h\\neverything in sync"
SYNC_STALE = "  differs   mods/a/main.js\\napp home: h\\n1 file(s) differ"


def executable(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


class InstallCase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.repo, self.bin, self.home = self.root / "repo", self.root / "bin", self.root / "home"
        self.log = self.root / "log"
        self.home.mkdir()
        self.repo.mkdir()
        shutil.copy2(INSTALL, self.repo / "install.sh")
        for tool in ("harness-status-line/harness_status_line.py", "ade/herdr/herdr_sync.py", "ade/herdr/herdr_profile.py"):
            executable(self.repo / tool, PY_STUB)
        executable(self.repo / "ade/herdr/remote/install-tmux.sh", TMUX_STUB)
        executable(self.repo / "install-tools.sh", TOOLS_STUB)
        (self.repo / "tools.json").write_text('{"tools": []}')
        self.bin.mkdir()
        (self.bin / "python3").symlink_to(sys.executable)
        (self.bin / "bash").symlink_to(BASH)
        (self.bin / "sed").symlink_to(shutil.which("sed"))
        for tool in ("jq", "awk", "tmux", "hc", "herdr-app", "lazygit", "fresh"):
            executable(self.bin / tool, "#!/bin/sh\nexit 0\n")
        self.env = {"HOME": str(self.home), "PATH": str(self.bin), "STUB_LOG": str(self.log), "PYTHONDONTWRITEBYTECODE": "1",
                    "STUB_OUT_herdr_sync_status": SYNC_CLEAN,
                    "STUB_OUT_herdr_profile_status": "main (main)\\n  home: /p/main\\n  seeded: no\\nwork\\n  home: /p/work"}

    def drop(self, *tools):
        for tool in tools:
            (self.bin / tool).unlink()

    def install(self, *args, **env):
        res = subprocess.run([BASH, str(self.repo / "install.sh"), *args], env={**self.env, **env},
                             capture_output=True, text=True, cwd=self.root)
        self.calls = self.log.read_text().splitlines() if self.log.exists() else []
        return res


class RoleTest(InstallCase):
    def test_herdr_app_on_path_is_a_workstation(self):
        res = self.install()
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(res.stdout.splitlines()[0], "role: workstation (detected: herdr-app on PATH)")

    def test_no_herdr_app_is_a_server(self):
        self.drop("herdr-app")
        res = self.install()
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(res.stdout.splitlines()[0], "role: server (detected: no herdr-app on PATH)")

    def test_given_role_wins(self):
        res = self.install("server")
        self.assertEqual(res.stdout.splitlines()[0], "role: server (given)")
        self.assertIn("herdr_sync deploy --agent-only", self.calls)
        self.assertIn("harness_status_line deploy --existing-only", self.calls)

    def test_bad_usage(self):
        self.assertEqual(self.install("laptop").returncode, 64)
        self.assertEqual(self.install("--dry-run", "--check").returncode, 64)
        self.assertEqual(self.calls, [])


class DependencyTest(InstallCase):
    def test_missing_tool_is_listed_with_what_needs_it_and_nothing_runs(self):
        self.drop("jq")
        res = self.install()
        self.assertEqual(res.returncode, 2)
        self.assertIn("jq (needed by the status lines)", res.stdout)
        self.assertEqual(self.calls, [])

    def test_server_needs_tmux_and_hc(self):
        self.drop("herdr-app", "tmux", "hc")
        res = self.install()
        self.assertEqual(res.returncode, 2)
        self.assertIn("tmux (needed by", res.stdout)
        self.assertIn("hc (needed by", res.stdout)

    def test_workstation_needs_herdr_app_but_not_tmux(self):
        self.drop("tmux", "hc")
        self.assertEqual(self.install().returncode, 0)
        self.drop("herdr-app")
        res = self.install("workstation")
        self.assertEqual(res.returncode, 2)
        self.assertIn("herdr-app (needed by", res.stdout)

    def test_old_python(self):
        executable(self.root / "old" / "python3", OLD_PYTHON)
        res = self.install(AI_ENV_PYTHON=str(self.root / "old" / "python3"))
        self.assertEqual(res.returncode, 2)
        self.assertIn("python3 >= 3.11", res.stdout)
        self.assertIn("found Python 3.9.0", res.stdout)

    def test_optional_tools_are_notes_only(self):
        self.drop("lazygit", "fresh")
        res = self.install("server")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("note: lazygit not found", res.stdout)
        self.assertIn("note: fresh not found", res.stdout)


class StepsTest(InstallCase):
    def test_workstation_order(self):
        res = self.install("workstation")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(self.calls, ["harness_status_line deploy", "herdr_sync deploy", "herdr_profile deploy",
                                      "install-tools --check"])

    def test_workstation_with_tmux(self):
        self.install("workstation", "--with-tmux")
        self.assertEqual(self.calls[-2:], ["install-tmux ", "install-tools --check"])

    def test_server_order(self):
        res = self.install("server")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(self.calls, ["harness_status_line deploy --existing-only", "herdr_sync deploy --agent-only", "install-tmux ",
                                      "install-tools --check"])

    def test_dry_run_is_passed_down(self):
        res = self.install("server", "--dry-run", STUB_OUT_harness_status_line="[claude]  a -> b\\n  unchanged x\\n  would change y")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(self.calls, ["harness_status_line deploy --existing-only --dry-run", "herdr_sync deploy --agent-only --dry-run",
                                      "install-tmux --dry-run", "install-tools --check"])
        self.assertIn("would change y", res.stdout)
        self.assertNotIn("unchanged x", res.stdout)
        res = self.install("workstation", "--dry-run")
        self.assertIn("herdr_profile deploy --dry-run", self.calls)
        self.assertIn("harness_status_line deploy --dry-run", self.calls)  # a workstation deploys every harness home

    def test_failed_step_stops_with_its_output_and_code(self):
        res = self.install("workstation", STUB_RC_herdr_sync="3", STUB_OUT_herdr_sync="boom")
        self.assertEqual(res.returncode, 3)
        self.assertIn("FAILED", res.stdout)
        self.assertIn("boom", res.stdout)
        self.assertNotIn("herdr_profile deploy", self.calls)



class CheckTest(InstallCase):
    def test_all_in_sync(self):
        res = self.install("workstation", "--check")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertTrue(res.stdout.rstrip().endswith("everything in sync"))
        self.assertEqual(self.calls, ["harness_status_line status", "herdr_sync status", "herdr_profile status",
                                      "herdr_sync status @/p/main", "herdr_sync status @/p/work", "install-tools --check"])

    def test_server_check_runs_status_commands(self):
        res = self.install("server", "--check")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(self.calls, ["harness_status_line status --existing-only", "herdr_sync status --agent-only",
                                      "install-tmux --check", "install-tools --check"])

    def test_one_stale_tool_makes_it_1_and_the_rest_still_runs(self):
        res = self.install("server", "--check", STUB_OUT_herdr_sync_status=SYNC_STALE, STUB_RC_herdr_sync_status="1")
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        self.assertIn("differs   mods/a/main.js", res.stdout)
        self.assertEqual(self.calls[-2:], ["install-tmux --check", "install-tools --check"])

    def test_status_lines_differ(self):
        res = self.install("server", "--check", STUB_OUT_harness_status_line="[claude]\\n  x.sh   DIFFERS (extract ...)")
        self.assertEqual(res.returncode, 1)
        self.assertIn("[claude]", res.stdout)

    def test_status_lines_only_in_repo_is_out_of_date(self):
        res = self.install("server", "--check", STUB_OUT_harness_status_line="[qwen]\\n  x.sh   only in repo (not in live)")
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        self.assertIn("out of date  status lines", res.stdout)

    def test_status_lines_only_in_live_is_a_note_not_out_of_date(self):
        out = ("[claude]\\n  statusline-command.sh        in sync\\n[codex]\\n  config.fragment.toml         only in live (run extract)"
               "\\n[mcode]\\n  config.fragment.yaml         only in live (run extract)")
        res = self.install("server", "--check", STUB_OUT_harness_status_line=out)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("in sync      status lines", res.stdout)
        self.assertIn("  note         status lines: only in live, not managed by the repo: "
                      "[codex] config.fragment.toml, [mcode] config.fragment.yaml\n", res.stdout)
        self.assertTrue(res.stdout.rstrip().endswith("everything in sync"))

    def test_only_in_live_does_not_hide_a_real_difference(self):
        out = "[codex]\\n  config.fragment.toml   only in live (run extract)\\n[claude]\\n  x.sh   DIFFERS (extract ...)"
        res = self.install("server", "--check", STUB_OUT_harness_status_line=out)
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        self.assertIn("x.sh   DIFFERS", res.stdout)
        self.assertNotIn("config.fragment.toml   only in live", res.stdout)
        self.assertIn("note         status lines: only in live, not managed by the repo: [codex] config.fragment.toml", res.stdout)

    def test_one_profile_home_stale(self):
        res = self.install("workstation", "--check", STUB_OUT_herdr_sync_status_work=SYNC_STALE, STUB_RC_herdr_sync_status_work="1")
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        self.assertIn("out of date  Herdr profiles", res.stdout)

    def test_tmux_out_of_date(self):
        res = self.install("server", "--check", STUB_RC_tmux="1", STUB_OUT_tmux="herdr-tmux: out of date (x)")
        self.assertEqual(res.returncode, 1)
        self.assertIn("herdr-tmux: out of date", res.stdout)

    def test_unexpected_status_is_a_failure(self):
        res = self.install("server", "--check", STUB_RC_herdr_sync_status="1", STUB_OUT_herdr_sync_status="Traceback")
        self.assertEqual(res.returncode, 1)
        self.assertIn("FAILED", res.stdout)
        self.assertNotIn("install-tmux --check", self.calls)


class ToolsTest(InstallCase):
    def test_tools_check_table_is_shown_on_both_roles(self):
        for role in ("workstation", "server"):
            res = self.install(role)
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn("  ok           tools (install-tools.sh --check)\n      id tier installed\n      lazygit panels 0.67.0",
                          res.stdout)
            self.assertNotIn("install-tools ", self.calls)  # nothing installed without --tools

    def test_a_missing_tool_is_a_note_not_a_failure(self):
        for mode in ((), ("--check",)):
            res = self.install("server", *mode, STUB_RC_tools_check="1", STUB_OUT_tools_check="missing: fresh")
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn("note         tools (install-tools.sh --check): some are missing (install: ./install.sh --tools)",
                          res.stdout)
            self.assertIn("      missing: fresh", res.stdout)
        self.assertTrue(res.stdout.rstrip().endswith("everything in sync"))

    def test_a_broken_tools_check_is_a_note(self):
        res = self.install("server", "--check", STUB_RC_tools_check="64", STUB_OUT_tools_check="tools list not found")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("tools (install-tools.sh --check): failed (exit 64)", res.stdout)

    def test_no_install_tools_script_is_a_note(self):
        (self.repo / "install-tools.sh").unlink()
        res = self.install("server")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("install-tools.sh not found, not checked", res.stdout)

    def test_tools_installs_first_then_checks(self):
        res = self.install("workstation", "--tools")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(self.calls[0], "install-tools ")
        self.assertEqual(self.calls[-1], "install-tools --check")
        self.assertIn("tools (install-tools.sh):\n    present       lazygit 0.67.0", res.stdout)

    def test_tools_dry_run(self):
        res = self.install("server", "--tools", "--dry-run")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(self.calls[0], "install-tools --dry-run")
        self.assertIn("tools (dry run, install-tools.sh):\n    present", res.stdout)

    def test_tmux_installed_by_tools_passes_the_dependency_check(self):
        self.drop("herdr-app", "tmux")
        for tool in ("mkdir", "chmod"):  # the stub writes the "installed" tmux with them
            (self.bin / tool).symlink_to(shutil.which(tool))
        self.assertEqual(self.install().returncode, 2)  # without --tools: today's dependency behaviour
        res = self.install("--tools", STUB_TOOLS_MAKE="tmux")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("dependencies: ok", res.stdout)

    def test_a_failed_tool_install_stops_the_run(self):
        res = self.install("server", "--tools", STUB_RC_tools="1", STUB_OUT_tools="  FAILED        lazygit: sha256 mismatch")
        self.assertEqual(res.returncode, 1)
        self.assertIn("FAILED       tools (install-tools.sh, exit 1)", res.stdout)
        self.assertIn("sha256 mismatch", res.stdout)
        self.assertEqual(self.calls, ["install-tools "])

    def test_tools_and_check_exclude_each_other(self):
        self.assertEqual(self.install("--check", "--tools").returncode, 64)
        self.assertEqual(self.calls, [])


# A fake herdr-core CLI: `machine ls --json` prints $FAKE_MACHINES; `exec [-i] [--timeout N] --on M -- argv...` logs
# "exec <M> [-i]" to $STUB_LOG and runs argv here with HOME=$FAKE_REMOTES/<M> (its cwd, TMPDIR=<home>/tmp), stdin only
# with -i, plus the KEY=VALUE words of $FAKE_ENV_<M>.
FAKE_HC = '''#!/usr/bin/env python3
import os, subprocess, sys
args = sys.argv[1:]
if args[:2] == ["machine", "ls"]:
    print(os.environ["FAKE_MACHINES"])
    sys.exit(0)
assert args[0] == "exec", args
args, argv = args[1:args.index("--")], args[args.index("--") + 1:]
machine = args[args.index("--on") + 1]
stdin = "-i" in args
with open(os.environ["STUB_LOG"], "a") as log:
    log.write(f"exec {machine}" + (" -i" if stdin else "") + "\\n")
home = os.path.join(os.environ["FAKE_REMOTES"], machine)
os.makedirs(os.path.join(home, "tmp"), exist_ok=True)
env = {**os.environ, "HOME": home, "TMPDIR": os.path.join(home, "tmp")}
env.update(w.split("=", 1) for w in os.environ.get("FAKE_ENV_" + machine, "").split())
sys.exit(subprocess.run(argv, cwd=home, env=env, stdin=None if stdin else subprocess.DEVNULL).returncode)
'''
MACHINES = ('{"machines":[{"name":"a","state":"connected","temporary":false},'
            '{"name":"b","state":"connected","temporary":false},{"name":"t","state":"connected","temporary":true}]}')


class ServersTest(InstallCase):
    """install.sh --servers with a fake hc; the "remote" homes are folders under FAKE_REMOTES, the remote install.sh
    runs the same stub tools (shipped in the pack), so the stub log shows what ran there."""

    def setUp(self):
        super().setUp()
        executable(self.bin / "hc", FAKE_HC)
        self.remotes = self.root / "remotes"
        self.env.update(PATH=f"{self.bin}:/usr/bin:/bin", FAKE_REMOTES=str(self.remotes), FAKE_MACHINES=MACHINES)
        files = {".gitignore": "__pycache__/\n.env\n", "harness-status-line/.gitignore": "**/history\n",
                 "harness-status-line/shared/hsl-lib.sh": "x", "harness-status-line/claude/settings.fragment.json": "{}",
                 "harness-status-line/tests/a_test.py": "x", "harness-status-line/docs/a.md": "x",
                 "harness-status-line/shared/history": "raw", "harness-status-line/.env": "SECRET=1",
                 "harness-status-line/__pycache__/x.pyc": "x", ".env": "SECRET=1", "ade/herdr/.env": "SECRET=1",
                 "ade/herdr/claude-hooks.json": "{}", "ade/herdr/qwen-hooks.json": "{}", "ade/herdr/bashrc.sh": "x",
                 "ade/herdr/keys.json": "{}", "ade/herdr/mods/m/main.js": "x", "ade/herdr/tests/x_test.py": "x",
                 "ade/herdr/remote/herdr-tmux": "x", "_aitna/memory/README.md": "x",
                 # not ignored, yet never shipped: the NEVER_SHIPPED guard
                 "ade/herdr/remote/prod.env": "SECRET=1", "ade/herdr/remote/tests/t.py": "x"}
        for name, text in files.items():
            (self.repo / name).parent.mkdir(parents=True, exist_ok=True)
            (self.repo / name).write_text(text)
        self.git("init", "-q")
        self.git("add", "install.sh", "harness-status-line", "ade/herdr/herdr_sync.py", "ade/herdr/remote")
        # the rest stays untracked: shipped when not ignored (claude-hooks.json, ...), never when ignored (.env, history)

    def git(self, *args):
        subprocess.run(["git", "-C", str(self.repo), *args], check=True, capture_output=True)

    def installed(self, machine):
        root = self.remotes / machine / ".local/share/ai_env/repo"
        return sorted(p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file())

    def test_pack_holds_only_the_server_parts(self):
        res = self.install("workstation", "--servers", "a")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(self.installed("a"), [
            "ade/herdr/bashrc.sh", "ade/herdr/claude-hooks.json", "ade/herdr/herdr_sync.py", "ade/herdr/qwen-hooks.json",
            "ade/herdr/remote/herdr-tmux", "ade/herdr/remote/install-tmux.sh", "harness-status-line/.gitignore",
            "harness-status-line/claude/settings.fragment.json", "harness-status-line/harness_status_line.py",
            "harness-status-line/shared/hsl-lib.sh", "install-tools.sh", "install.sh", "tools.json"])
        self.assertTrue(os.access(self.remotes / "a/.local/share/ai_env/repo/install.sh", os.X_OK))

    def test_install_runs_install_sh_server_there_under_a_header(self):
        res = self.install("workstation", "--servers", "a")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("== a\n  unpacked into ~/.local/share/ai_env/repo\n  role: server (given)", res.stdout)
        self.assertEqual(self.calls, ["exec a -i", "exec a", "harness_status_line deploy --existing-only",
                                      "herdr_sync deploy --agent-only", "install-tmux ", "install-tools --check"])

    def test_all_skips_temporary_machines(self):
        res = self.install("workstation", "--servers", "all")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual([c for c in self.calls if c.startswith("exec")], ["exec a -i", "exec a", "exec b -i", "exec b"])
        self.assertNotIn("== t", res.stdout)

    def test_a_disconnected_machine_is_skipped_and_the_others_still_run(self):
        machines = MACHINES.replace('"a","state":"connected"', '"a","state":"needs_login"')
        res = self.install("workstation", "--servers", "all", FAKE_MACHINES=machines)
        self.assertEqual(res.returncode, 3, res.stdout + res.stderr)
        self.assertIn("== a\n  not connected (state: needs_login): skipped", res.stdout)
        self.assertNotIn("exec a -i", self.calls)
        self.assertIn("install.sh", self.installed("b"))

    def test_unknown_machine_is_bad_usage_but_does_not_block(self):
        res = self.install("workstation", "--servers", "zz", "b")
        self.assertEqual(res.returncode, 64, res.stdout + res.stderr)
        self.assertIn("== zz\n  unknown machine (hc machine ls: a b t): skipped", res.stdout)
        self.assertIn("exec b -i", self.calls)

    def test_reinstall_drops_removed_files_and_leaves_no_temp_folders(self):
        self.install("workstation", "--servers", "a")
        (self.repo / "ade/herdr/qwen-hooks.json").unlink()
        res = self.install("workstation", "--servers", "a")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertNotIn("ade/herdr/qwen-hooks.json", self.installed("a"))
        self.assertEqual(sorted(p.name for p in (self.remotes / "a/.local/share/ai_env").iterdir()), ["repo"])

    def test_check_runs_from_a_temp_folder_and_leaves_the_installed_copy_alone(self):
        self.install("workstation", "--servers", "a")
        before = self.installed("a")
        (self.repo / "ade/herdr/bashrc.sh").write_text("changed")
        (self.repo / "harness-status-line/shared/new.sh").write_text("new")
        for mode, command in (("--check", "status"), ("--dry-run", "deploy")):
            self.log.unlink()
            res = self.install("workstation", mode, "--servers", "a")
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertEqual(self.calls[:2], ["exec a -i", f"harness_status_line {command} --existing-only{' --dry-run' * (mode == '--dry-run')}"])
            self.assertEqual(self.installed("a"), before)
            self.assertEqual((self.remotes / "a/.local/share/ai_env/repo/ade/herdr/bashrc.sh").read_text(), "x")
            self.assertEqual(list((self.remotes / "a/tmp").iterdir()), [])

    def test_exit_code_is_the_worst_over_machines(self):
        res = self.install("workstation", "--check", "--servers", "all", FAKE_ENV_b="STUB_RC_tmux=1")
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        self.assertIn("== b", res.stdout)
        res = self.install("workstation", "--servers", "all", FAKE_ENV_a="STUB_RC_herdr_sync=5 STUB_OUT_herdr_sync=boom")
        self.assertEqual(res.returncode, 5, res.stdout + res.stderr)
        self.assertIn("    boom", res.stdout.split("== b")[0])
        self.assertIn("harness_status_line deploy --existing-only", self.calls[self.calls.index("exec b"):])

    def test_tools_is_passed_to_the_servers(self):
        res = self.install("workstation", "--servers", "a", "--tools")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(self.calls[:3], ["exec a -i", "exec a", "install-tools "])
        self.log.unlink()
        res = self.install("workstation", "--dry-run", "--tools", "--servers", "a")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(self.calls[:2], ["exec a -i", "install-tools --dry-run"])

    def test_servers_needs_a_workstation(self):
        res = self.install("server", "--servers", "a")
        self.assertEqual(res.returncode, 64)
        self.assertIn("--servers runs on a workstation", res.stderr)
        self.assertEqual(self.calls, [])

    def test_all_and_names_exclude_each_other(self):
        self.assertEqual(self.install("workstation", "--servers", "all", "a").returncode, 64)
        self.assertEqual(self.install("workstation", "--servers").returncode, 64)


if __name__ == "__main__":
    unittest.main()
