#!/usr/bin/env python3
"""Tests for herdr_profile.py: python3 tests/herdr_profile_test.py

Every run uses a temp HOME and a fake `herdr-app` shell script (HERDR_APP_BIN, also first on PATH so that
herdr_sync.py's `check` step finds a stub): `status` exits 1 until the fake window has started, the fake window
writes its environment and arguments into the app home. herdr_sync.py runs for real against the temp home.
The real GUI and the live homes are never touched. The profiles are folders in the temp HOME with neutral names.
"""
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import herdr_profile as hp  # noqa: E402

TOOL = HERE.parent / "herdr_profile.py"
FAKE_APP = """#!/bin/sh
case "$1" in
  status) [ -e "$HERDR_APP_HOME/.fake-running" ]; exit $? ;;
  check) exit 0 ;;
esac
env > "$HERDR_APP_HOME/.fake-window.env"
echo "$@" > "$HERDR_APP_HOME/.fake-window.args"
touch "$HERDR_APP_HOME/.fake-running"
"""
DEFAULT_KEYS = {"global": {**{f"alt-{n}": f"space.select:{n}" for n in range(1, 10)}, "alt-h": "pane.go:left",
                           "ctrl-shift-pagedown": "space.next", "ctrl-shift-pageup": "space.prev"},
                "terminal": {"ctrl-shift-c": "terminal.copy"}}
MARKS = ("profile.name", "profile.color", "profile.label")


class ProfileCase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="herdr-profile-test-"))
        self.addCleanup(lambda: __import__("shutil").rmtree(self.tmp, ignore_errors=True))
        self.home = self.tmp / "home"
        self.main = self.home / ".config/herdr-app"
        self.state = self.main / "ai_env"
        self.backups = self.state / "backups"
        self.main.mkdir(parents=True)
        (self.main / "profile.name").write_text("main\n")
        (self.main / "profile.color").write_text("#3b6fd4\n")
        (self.main / "profile.label").write_text("MN\n")
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        self.fake = self.bin / "herdr-app"
        self.fake.write_text(FAKE_APP)
        self.fake.chmod(0o755)
        self.env = {"HOME": str(self.home), "PATH": f"{self.bin}{os.pathsep}{os.defpath}", "HERDR_APP_BIN": str(self.fake)}

    def home_of(self, profile: str) -> Path:
        return self.main if profile == "main" else self.state / "profiles" / profile

    def config(self, **env):
        """The Config read through Config.from_env() with the test environment."""
        saved = dict(os.environ)
        os.environ.clear()
        os.environ.update({**self.env, **env})
        try:
            return hp.Config.from_env()
        finally:
            os.environ.clear()
            os.environ.update(saved)

    def run_tool(self, *args, **env):
        full = {**self.env, **env}
        return subprocess.run([sys.executable, str(TOOL), *args], capture_output=True, text=True, env=full, timeout=120)

    def new(self, name, *args, **env):
        res = self.run_tool("new", name, "--color", "#2f9e6b", *args, **env)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        return res

    def make_profiles(self):
        """work-a (label WA, theme moss) and work-b (default label, theme ink) next to main."""
        self.new("work-a", "--label", "WA", "--theme", "moss")
        res = self.run_tool("new", "work-b", "--color", "#7a5ad6", "--theme", "ink")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

    def launch(self, profile, *args, **env):
        res = self.run_tool("launch", profile, *args, **env)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        return res

    def wait_for(self, path: Path):
        for _ in range(100):
            if path.exists():
                return
            time.sleep(0.05)
        self.fail(f"{path} never appeared")

    def close_window(self, home: Path):
        """The detached fake window may not have run yet: wait for it, then pretend it was closed."""
        self.wait_for(home / ".fake-running")
        (home / ".fake-running").unlink()

    def snapshot(self):
        return sorted((p.relative_to(self.tmp).as_posix(), p.stat().st_mtime_ns if p.is_file() else 0) for p in self.tmp.rglob("*"))

    def write_main(self, name, data):
        (self.main / name).write_text(json.dumps(data, indent=2) + "\n")

    def read(self, path: Path):
        return json.loads(path.read_text())


class SeedingTest(ProfileCase):
    def test_new_seeds_the_home_from_main_and_starts_nothing(self):
        self.write_main("keys.json", DEFAULT_KEYS)
        self.write_main("settings.json", {"zoom": 1.25, "theme": "dusk"})
        self.new("work-a", "--label", "WA", "--theme", "moss")
        home = self.home_of("work-a")
        self.assertEqual(self.read(home / "shared.json"), {"layout": "my-main"})
        self.assertEqual(self.read(home / "settings.json"), {"zoom": 1.25, "theme": "moss"})
        self.assertTrue((home / ".seeded").exists())
        self.assertTrue((home / "mods/space-tree/main.js").is_file())  # deployed from the repo
        self.assertTrue((home / "layouts/my-main.json").is_file())
        self.assertEqual((home / "profile.name").read_text(), "work-a\n")
        self.assertEqual((home / "profile.color").read_text(), "#2f9e6b\n")
        self.assertEqual((home / "profile.label").read_text(), "WA\n")
        self.assertIn("alt-1", self.read(home / "keys.json")["global"])
        self.assertFalse((home / ".fake-running").exists())

    def test_launch_after_new_does_not_recopy(self):
        self.write_main("keys.json", DEFAULT_KEYS)
        self.write_main("settings.json", {"zoom": 1.0})
        self.new("work-b", "--theme", "ink")
        home = self.home_of("work-b")
        self.assertEqual(self.read(home / "settings.json"), {"zoom": 1.0, "theme": "ink"})
        (home / "settings.json").write_text('{"theme": "mine"}\n')
        shared = {"layout": "my-main", "space.groups": {}}
        (home / "shared.json").write_text(json.dumps(shared))
        self.write_main("settings.json", {"zoom": 2.0})
        res = self.launch("work-b")
        self.assertIn("started pid", res.stdout)
        self.assertEqual(self.read(home / "settings.json"), {"theme": "mine"})
        self.assertEqual(self.read(home / "shared.json"), shared)

    def test_new_without_main_files_or_theme(self):
        self.new("work-b")
        home = self.home_of("work-b")
        self.assertEqual(self.read(home / "settings.json"), {})
        self.assertFalse((home / "keys.json").exists())

    def test_launch_names_the_window_after_a_renamed_folder(self):
        self.new("work-a")
        self.home_of("work-a").rename(self.home_of("work-c"))
        self.assertEqual([p.name for p in self.config().profiles], ["main", "work-c"])
        self.launch("work-c")
        self.assertEqual((self.home_of("work-c") / "profile.name").read_text(), "work-c\n")

    def test_main_profile_is_not_seeded(self):
        self.write_main("settings.json", {"theme": "dusk"})
        self.launch("main")
        self.assertEqual(self.read(self.main / "settings.json"), {"theme": "dusk"})
        self.assertFalse((self.main / ".seeded").exists())
        self.assertFalse((self.main / "mods").exists())
        self.assertEqual((self.main / "profile.name").read_text(), "main\n")
        self.assertFalse((self.state / "profiles/main").exists())

    def test_main_home_env_override_is_ignored(self):
        other = self.tmp / "elsewhere"
        other.mkdir()
        self.launch("main", HERDR_APP_HOME=str(other))
        self.assertEqual(os.listdir(other), [])
        self.assertTrue((self.main / "profile.name").exists())


class ProfilesFileTest(ProfileCase):
    def test_created_once_and_never_overwritten(self):
        self.launch("main")
        target = self.state / "profiles.json"
        self.assertEqual(self.read(target), {"default": "main", "spaces": {}})
        self.assertEqual(target.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.state.stat().st_mode & 0o777, 0o700)
        target.write_text('{"default": "main", "spaces": {"sp1": "work-b"}}\n')
        self.close_window(self.main)
        self.launch("main")
        self.assertEqual(self.read(target), {"default": "main", "spaces": {"sp1": "work-b"}})

    def test_state_dir_override(self):
        self.launch("main", HERDR_PROFILE_STATE_DIR=str(self.tmp / "st"))
        self.assertTrue((self.tmp / "st/profiles.json").is_file())
        self.assertTrue((self.tmp / "st/launch-main.log").is_file())


class KeysTest(ProfileCase):
    def test_merge_only_default_bindings(self):
        data = json.loads(json.dumps(DEFAULT_KEYS))
        data["global"]["alt-3"] = "tab.new"           # user rebound: must stay out
        data["global"]["ctrl-shift-pageup"] = "x.y"  # same
        self.write_main("keys.json", data)
        self.launch("main")
        keys = self.read(self.main / "keys.json")
        section = keys["layout:my-main"]
        expected = {f"alt-{n}": f"space-tree.select-{n}" for n in range(1, 10) if n != 3}
        expected["ctrl-shift-pagedown"] = "space-tree.next"
        self.assertEqual(section, expected)
        self.assertEqual(keys["global"], data["global"])
        self.assertEqual(keys["terminal"], data["terminal"])
        self.assertEqual(list(keys)[:2], ["global", "terminal"])
        self.assertTrue((self.main / "keys.json").read_text().startswith('{\n  "global": {\n    "alt-1"'))  # indent 2

    def test_backup_made_with_original_content(self):
        self.write_main("keys.json", DEFAULT_KEYS)
        before = (self.main / "keys.json").read_text()
        self.launch("main")
        backups = list(self.backups.glob("*/keys-main.json"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_text(), before)

    def test_idempotent_and_keeps_existing_section_entries(self):
        data = json.loads(json.dumps(DEFAULT_KEYS))
        data["layout:my-main"] = {"alt-1": "mine.cmd", "ctrl-shift-pageup": "space-tree.prev"}
        self.write_main("keys.json", data)
        self.launch("main")
        first = (self.main / "keys.json").read_text()
        section = self.read(self.main / "keys.json")["layout:my-main"]
        self.assertEqual(section["alt-1"], "mine.cmd")
        self.assertEqual(section["alt-2"], "space-tree.select-2")
        self.close_window(self.main)
        self.launch("main")
        self.assertEqual((self.main / "keys.json").read_text(), first)
        self.assertEqual(len(list(self.backups.glob("*/keys-main.json"))), 1)

    def test_missing_keys_file_is_not_created(self):
        self.launch("main")
        self.assertFalse((self.main / "keys.json").exists())

    def test_invalid_keys_file_fails_untouched(self):
        (self.main / "keys.json").write_text("{not json")
        res = self.run_tool("launch", "main")
        self.assertEqual(res.returncode, 1)
        self.assertIn("keys.json", res.stderr)
        self.assertEqual((self.main / "keys.json").read_text(), "{not json")

    def test_section_override_beats_global_is_documented_semantics(self):
        self.assertEqual(hp.keys_additions({"global": {"alt-1": "space.select:1"}}), {"alt-1": "space-tree.select-1"})
        self.assertEqual(hp.keys_additions({"global": {"alt-1": "space.select:2"}}), {})
        self.assertEqual(hp.keys_additions({}), {})


class StartTest(ProfileCase):
    def test_window_started_with_env_and_args(self):
        self.make_profiles()
        self.launch("work-b", "--", "--backend", "x11")
        home = self.home_of("work-b")
        self.wait_for(home / ".fake-running")
        env = dict(line.split("=", 1) for line in (home / ".fake-window.env").read_text().splitlines() if "=" in line)
        self.assertEqual(env["HERDR_APP_HOME"], str(home))
        self.assertEqual(env["HERDR_PROFILE"], "work-b")
        self.assertEqual(env["HERDR_APP_ID"], "herdr-app-work-b", "own application id: windows of a profile group apart")
        self.assertEqual((home / ".fake-window.args").read_text().split(), ["--backend", "x11"])

    def test_deploy_reaches_every_profile_home(self):
        self.new("work-b")
        res = self.run_tool("deploy")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("work-b: deployed", res.stdout)
        self.assertIn("main: deployed", res.stdout)
        self.assertNotIn("work-a", res.stdout)

    def test_desktop_entries_and_icons_are_staged(self):
        self.make_profiles()
        out = self.tmp / "desk"
        res = self.run_tool("desktop", "--out", str(out), "--exec", "/w/herdr-launch-{profile}.sh")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        profiles = self.config().profiles
        self.assertEqual(len(profiles), 3)
        for profile in profiles:
            entry = (out / "share/applications" / f"{profile.app_id}.desktop").read_text()
            self.assertIn(f"StartupWMClass={profile.app_id}", entry)
            self.assertIn(f"Icon={profile.app_id}", entry)
            self.assertIn(f"Exec=/w/herdr-launch-{profile.name}.sh", entry)
            for size in hp.ICON_SIZES:
                png = out / "share/icons/hicolor" / f"{size}x{size}/apps/{profile.app_id}.png"
                self.assertEqual(png.read_bytes()[:4], b"\x89PNG")
        self.assertEqual(len({p.app_id for p in profiles}), len(profiles), "one application id per profile")

    def test_desktop_draws_icons_into_the_state_dir_on_demand(self):
        self.make_profiles()
        icons = self.state / "icons"
        self.assertFalse(icons.exists())
        self.assertEqual(self.run_tool("desktop", "--out", str(self.tmp / "desk")).returncode, 0)
        names = sorted(p.name for p in icons.iterdir())
        self.assertEqual(names, sorted(f"{n}-{size}.png" for n in ("main", "work-a", "work-b") for size in hp.ICON_SIZES))
        first = {p.name: p.stat().st_mtime_ns for p in icons.iterdir()}
        self.assertEqual(self.run_tool("desktop", "--out", str(self.tmp / "desk")).returncode, 0)
        self.assertEqual({p.name: p.stat().st_mtime_ns for p in icons.iterdir()}, first, "up to date icons are not redrawn")
        self.assertEqual([p for p in HERE.parent.joinpath("icons").iterdir() if p.suffix == ".png"], [], "nothing lands in the repo")

    def test_icons_follow_a_changed_mark_and_a_state_dir_override(self):
        other = self.tmp / "st"
        self.new("work-a", "--label", "WA", HERDR_PROFILE_STATE_DIR=str(other))
        self.assertEqual(self.run_tool("desktop", "--out", str(self.tmp / "desk"), HERDR_PROFILE_STATE_DIR=str(other)).returncode, 0)
        icon = other / "icons/work-a-256.png"
        self.assertTrue(icon.is_file())
        before = icon.read_bytes()
        (other / "profiles/work-a/profile.label").write_text("XY\n")
        os.utime(icon, (1, 1))  # older than the mark
        self.assertEqual(self.run_tool("desktop", "--out", str(self.tmp / "desk"), HERDR_PROFILE_STATE_DIR=str(other)).returncode, 0)
        self.assertNotEqual(icon.read_bytes(), before, "a newer mark redraws the icons")

    def test_already_running_is_skipped(self):
        self.new("work-b")
        home = self.home_of("work-b")
        (home / ".fake-running").touch()
        res = self.launch("work-b")
        self.assertIn("already running", res.stdout)
        self.assertFalse((home / ".fake-window.env").exists())
        self.assertEqual((home / "profile.name").read_text(), "work-b\n")  # the other steps still ran

    def test_launcher_wins_over_binary(self):
        wrapper = self.bin / "wrap.sh"
        wrapper.write_text('#!/bin/sh\necho "wrapped $@" > "$HERDR_APP_HOME/.wrapped"\n')
        wrapper.chmod(0o755)
        self.launch("main", "--", "extra", HERDR_LAUNCHER=f"{wrapper} herdr")
        self.wait_for(self.main / ".wrapped")
        self.assertEqual((self.main / ".wrapped").read_text().strip(), "wrapped herdr extra")
        self.assertFalse((self.main / ".fake-window.env").exists())

    def test_binary_from_path_when_no_explicit_one(self):
        env = {k: v for k, v in self.env.items() if k != "HERDR_APP_BIN"}
        self.env = env
        self.launch("main")
        self.wait_for(self.main / ".fake-running")

    def test_no_way_to_start_is_an_error(self):
        env = {"HOME": str(self.home), "PATH": os.defpath}
        res = subprocess.run([sys.executable, str(TOOL), "launch", "main"], capture_output=True, text=True, env=env)
        self.assertEqual(res.returncode, 1)
        self.assertIn("HERDR_LAUNCHER", res.stderr)
        self.assertFalse((self.main / ".fake-running").exists())

    def test_no_platform_specific_code(self):
        source = TOOL.read_text().lower()
        for word in ("wsl", "/proc/version", "launch.sh"):
            self.assertNotIn(word, source)


class DryRunAndCommandsTest(ProfileCase):
    def test_dry_run_changes_nothing(self):
        self.write_main("keys.json", DEFAULT_KEYS)
        self.write_main("settings.json", {"zoom": 1.0})
        before = self.snapshot()
        res = self.run_tool("new", "work-a", "--color", "#2f9e6b", "--dry-run")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn("would: deploy", res.stdout)
        res = self.launch("main", "--dry-run", "--", "--x")
        self.assertIn("would: start", res.stdout)
        self.assertIn("--x", res.stdout)
        self.assertEqual(self.snapshot(), before)
        self.assertFalse(self.home_of("work-a").exists())
        self.assertFalse(self.state.exists())

    def test_dry_run_on_seeded_home_changes_nothing(self):
        self.write_main("keys.json", DEFAULT_KEYS)
        self.new("work-b")
        self.launch("work-b")
        self.close_window(self.home_of("work-b"))
        before = self.snapshot()
        res = self.launch("work-b", "--dry-run")
        self.assertIn("would: start", res.stdout)
        self.assertEqual(self.snapshot(), before)

    def test_unknown_profile_names_the_known_ones_and_how_to_create(self):
        self.make_profiles()
        res = self.run_tool("launch", "nope")
        self.assertEqual(res.returncode, 2)
        for name in ("main", "work-a", "work-b"):
            self.assertIn(name, res.stderr)
        self.assertIn("'nope'", res.stderr)
        self.assertIn("new NAME", res.stderr)
        self.assertFalse((self.state / "profiles.json").exists())
        self.assertFalse(self.home_of("nope").exists())

    def test_list_and_status(self):
        self.make_profiles()
        (self.main / ".fake-running").touch()
        res = self.run_tool("list")
        self.assertEqual(res.returncode, 0, res.stderr)
        lines = {line.split()[0]: line for line in res.stdout.splitlines()[1:]}
        self.assertEqual(set(lines), {"main", "work-a", "work-b"})
        self.assertTrue(lines["main"].rstrip().endswith("yes"))
        self.assertTrue(lines["work-b"].rstrip().endswith("no"))
        res = self.run_tool("status", "main")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn("window running: yes", res.stdout)
        self.assertIn("color: #3b6fd4 (label MN", res.stdout)
        self.assertEqual(self.run_tool("status", "nope").returncode, 2)

    def test_no_profiles_at_all_lists_nothing(self):
        for mark in MARKS:
            (self.main / mark).unlink()
        res = self.run_tool("list")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(len(res.stdout.splitlines()), 1, "only the header")


class ProfilesOnDiskTest(ProfileCase):
    def test_main_comes_first_with_the_app_home_and_the_rest_by_folder(self):
        self.make_profiles()
        main, work_a, work_b = self.config().profiles
        self.assertEqual((main.name, main.app_id, main.is_main), ("main", "herdr-app", True))
        self.assertEqual(self.config().app_home(main), self.main)
        self.assertEqual(self.config().app_home(work_a), self.main / "ai_env/profiles/work-a")
        self.assertEqual((work_a.name, work_a.app_id, work_a.label, work_a.color), ("work-a", "herdr-app-work-a", "WA", "#2f9e6b"))
        self.assertEqual((work_b.label, work_b.color, work_b.is_main), ("WO", "#7a5ad6", False), "label defaults to two upper-case letters")

    def test_a_folder_without_a_colour_mark_is_not_a_profile(self):
        (self.state / "profiles/backup").mkdir(parents=True)
        (self.state / "profiles/notes").write_text("a file, not a home")
        self.assertEqual([p.name for p in self.config().profiles], ["main"])

    def test_a_marked_folder_outside_the_profiles_dir_is_not_a_profile(self):
        old = self.home / ".config/herdr-app-old"
        old.mkdir()
        (old / "profile.color").write_text("#2f9e6b\n")
        self.assertEqual([p.name for p in self.config().profiles], ["main"])

    def test_label_mark_is_optional(self):
        (self.main / "profile.label").unlink()
        self.assertEqual(self.config().main.label, "MA")

    def test_invalid_marks_name_the_file(self):
        (self.main / "profile.color").write_text("blue\n")
        res = self.run_tool("list")
        self.assertEqual(res.returncode, 1)
        self.assertIn(str(self.main / "profile.color"), res.stderr)
        self.assertIn("'blue'", res.stderr)

    def test_main_home_without_a_name_is_an_error(self):
        (self.main / "profile.name").unlink()
        res = self.run_tool("list")
        self.assertEqual(res.returncode, 1)
        self.assertIn("profile.name", res.stderr)

    def test_two_homes_with_one_name_are_an_error(self):
        self.new("work-a")
        (self.main / "profile.name").write_text("work-a\n")
        res = self.run_tool("list")
        self.assertEqual(res.returncode, 1)
        self.assertIn("'work-a'", res.stderr)

    def test_without_a_main_profile_launch_says_how_to_name_it(self):
        for mark in MARKS:
            (self.main / mark).unlink()
        self.new("work-a")
        res = self.run_tool("launch", "work-a")
        self.assertEqual(res.returncode, 1)
        self.assertIn("no main profile", res.stderr)
        self.assertIn("--main", res.stderr)


class NewTest(ProfileCase):
    def test_main_marks_the_existing_home_without_seeding(self):
        for mark in MARKS:
            (self.main / mark).unlink()
        res = self.run_tool("new", "solo", "--main", "--color", "#ABCDEF")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual((self.main / "profile.name").read_text(), "solo\n")
        self.assertEqual((self.main / "profile.color").read_text(), "#abcdef\n")
        self.assertEqual((self.main / "profile.label").read_text(), "SO\n")
        self.assertFalse((self.main / ".seeded").exists())
        self.assertFalse((self.main / "mods").exists())
        self.assertTrue(self.config().main.is_main)
        self.launch("solo")
        self.assertEqual(self.read(self.state / "profiles.json")["default"], "solo")

    def test_refused_names_and_values_leave_the_disk_alone(self):
        self.new("work-a")
        before = self.snapshot()
        cases = {
            "name with a slash": (["../x"], "'../x'"),
            "name with a space": (["my profile"], "'my profile'"),
            "name starting with an underscore": (["_x"], "'_x'"),
            "bad colour": (["fresh", "--color", "blue"], "'blue'"),
            "short colour": (["fresh", "--color", "#123"], "'#123'"),
            "taken name": (["work-a"], "exists already"),
            "second main": (["fresh", "--main"], "main profile 'main' exists already"),
            "theme on main": (["fresh", "--main", "--theme", "ink"], "--theme"),
        }
        for label, (args, fragment) in cases.items():
            with self.subTest(label):
                full = ["new", args[0], *(["--color", "#123456"] if "--color" not in args else []), *args[1:]]
                res = self.run_tool(*full)
                self.assertEqual(res.returncode, 1, res.stdout)
                self.assertIn(fragment, res.stderr)
        self.assertEqual(self.snapshot(), before)


if __name__ == "__main__":
    unittest.main()
