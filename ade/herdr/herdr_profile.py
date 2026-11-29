#!/usr/bin/env python3
"""Open a Herdr window for a profile: its own app home, theme and keys, same layout and mods everywhere.

  python3 herdr_profile.py list                                 profiles, their homes, whether a window answers
  python3 herdr_profile.py status [PROFILE]                     what is set up for a profile (all when omitted)
  python3 herdr_profile.py new NAME --color #rrggbb [--label XX] [--theme T] [--main] [--dry-run]
                                                                create a profile: its home, marks and (non-main) first-start seed
  python3 herdr_profile.py launch PROFILE [--dry-run] [-- ARGS] deploy into the home, then start the window (ARGS go to the app)

The profiles are the folders on disk, nothing else. The main one is the main Herdr home `~/.config/herdr-app`; every
other one is `<ROOT>/profiles/<name>`, where ROOT = `~/.config/herdr-app/ai_env` holds all state of this component (profiles.json,
compacted/, exports/, backups/, icons/, launch logs), so a machine moves by archiving one folder. A folder is a profile when it
holds `profile.color`; its name is the folder name (the main one's is in `profile.name`), its icon text is `profile.label`
(default: first two letters of the name). Renaming a profile is renaming its folder.

Design: docs/profiles.md. `new` writes the marks and, for a non-main profile, seeds the home once: mods and layout from the repo,
`shared.json` {"layout": "my-main"}, keys.json and settings.json taken from the main home (+ `--theme`), marker `.seeded`.
`launch` is idempotent; in order:
  1. a non-main profile: `herdr_sync.py deploy` into its home (and the seed, when the home was never seeded);
  2. `<home>/profile.name` = the profile name (the mods read it);
  3. `<ROOT>/profiles.json` is created when missing and never changed afterwards;
  4. the profile's keys are merged into `<home>/keys.json` (section `layout:my-main`, backup first; a missing file is left alone);
  5. the window is started detached unless one already answers for this home.

Start command: $HERDR_LAUNCHER (shell-split; ARGS are appended) if set, else $HERDR_APP_BIN, else `herdr-app` from PATH.
The child gets HERDR_APP_HOME=<home> and HERDR_PROFILE=<profile>.
`--dry-run` prints every step and the command and changes nothing on disk.
"""
import argparse
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Optional, Sequence

import herdr_sync

REPO = Path(__file__).resolve().parent
LAYOUT = "my-main"
MAIN_HOME_NAME = "herdr-app"  # Herdr's own app home folder; the main profile always uses it, and its id
APP_ID_PREFIX = "herdr-app-"  # the window id of the other profiles: a taskbar groups by it
PROFILES_DIR = "profiles"  # under ROOT: the homes of the non-main profiles
COLOR_PATTERN = re.compile(r"#[0-9a-fA-F]{6}")
NAME_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]*")
KEYS_SECTION = f"layout:{LAYOUT}"
SEEDED = ".seeded"
PROFILE_NAME = "profile.name"
PROFILE_COLOR = "profile.color"
PROFILE_LABEL = "profile.label"
STATUS_TIMEOUT = 15  # seconds `herdr-app status` may take before the window counts as not running


@dataclass(frozen=True)
class Profile:
    name: str
    label: str  # the icon text
    color: str  # "#rrggbb": the icon tile and the window tint
    is_main: bool  # the main profile keeps Herdr's own home and id, so an existing `herdr-app.desktop` still matches it

    @property
    def app_id(self) -> str:
        """HERDR_APP_ID: a taskbar or dock groups windows by it."""
        return MAIN_HOME_NAME if self.is_main else APP_ID_PREFIX + self.name


# Herdr's default bindings that count every space; a profiled window rebinds them to the space-tree commands.
KEY_DEFAULTS = {
    **{f"alt-{n}": (f"space.select:{n}", f"space-tree.select-{n}") for n in range(1, 10)},
    "ctrl-shift-pagedown": ("space.next", "space-tree.next"),
    "ctrl-shift-pageup": ("space.prev", "space-tree.prev"),
}


class ProfileError(RuntimeError):
    """A condition that stops the tool (the message says what to do)."""


class UnknownProfile(ProfileError):
    """The requested profile has no folder (exit status 2)."""


@dataclass(frozen=True)
class Config:
    """Everything the tool reads from the environment, resolved once at the entry point."""
    home: Path        # the user's home; the main home derives from it
    state_dir: Path   # ROOT: profiles/, profiles.json, backups/, the launch logs and the generated icons
    profiles: tuple   # the Profile entries found on disk, main first
    stamp: str
    launcher: Optional[str]
    app_bin: Optional[str]  # explicit herdr-app path ($HERDR_APP_BIN)

    @classmethod
    def from_env(cls) -> "Config":
        """Reads the environment and the profile folders; raises ProfileError when a profile's marks are invalid."""
        home = Path.home()
        state_dir = herdr_sync.state_root(home)
        return cls(home=home, state_dir=state_dir, profiles=discover_profiles(home / ".config" / MAIN_HOME_NAME, state_dir / PROFILES_DIR),
                   stamp=time.strftime("%Y%m%d-%H%M%S"),
                   launcher=os.environ.get("HERDR_LAUNCHER") or None, app_bin=os.environ.get("HERDR_APP_BIN") or None)

    def app_home(self, profile: Profile) -> Path:
        return self.main_home if profile.is_main else self.state_dir / PROFILES_DIR / profile.name

    @property
    def main_home(self) -> Path:
        return self.home / ".config" / MAIN_HOME_NAME

    @property
    def backups(self) -> Path:
        return self.state_dir / "backups"

    @property
    def icons_dir(self) -> Path:
        return self.state_dir / "icons"

    @property
    def main(self) -> Profile:
        for profile in self.profiles:
            if profile.is_main:
                return profile
        raise ProfileError(f"no main profile: name it with `herdr_profile.py new NAME --main --color #rrggbb` (marks {self.main_home})")

    def find(self, name: str) -> Profile:
        for profile in self.profiles:
            if profile.name == name:
                return profile
        raise UnknownProfile(f"unknown profile {name!r}; known: {', '.join(p.name for p in self.profiles) or 'none'}; "
                             f"create one with `herdr_profile.py new NAME --color #rrggbb`")


# ---- the profiles on disk

def read_mark(home: Path, filename: str) -> Optional[str]:
    """The text of `<home>/<filename>`, stripped; None when the file is absent or empty."""
    path = home / filename
    return (path.read_text().strip() or None) if path.is_file() else None


def read_profile(home: Path, is_main: bool) -> Optional[Profile]:
    """The profile marked in `home` (None when it has no `profile.color`); raises ProfileError naming the bad mark."""
    color = read_mark(home, PROFILE_COLOR)
    if color is None:
        return None
    if not COLOR_PATTERN.fullmatch(color):
        raise ProfileError(f"{home / PROFILE_COLOR}: must look like #rrggbb, got {color!r}")
    name = read_mark(home, PROFILE_NAME) if is_main else home.name
    if name is None:
        raise ProfileError(f"{home / PROFILE_NAME} is missing: it holds the main profile's name")
    return Profile(name=name, label=read_mark(home, PROFILE_LABEL) or name[:2].upper(), color=color.lower(), is_main=is_main)


def discover_profiles(main_home: Path, profiles_dir: Path) -> tuple:
    """Every marked home: the main one first, then the folders of `profiles_dir` by name."""
    others = sorted(path for path in profiles_dir.glob("*") if path.is_dir())
    profiles = tuple(profile for profile in (read_profile(main_home, True), *(read_profile(home, False) for home in others)) if profile)
    names = [profile.name for profile in profiles]
    for name in names:
        if names.count(name) > 1:
            raise ProfileError(f"two profile homes are named {name!r}: fix `{PROFILE_NAME}` of the main home or rename a folder")
    return profiles


# ---- the app binary and the start command

def app_binary(config: Config) -> Optional[str]:
    return config.app_bin or shutil.which("herdr-app")


def start_command(config: Config, extra: Sequence[str]) -> list:
    """The argv that opens the window: the launcher if set, else the app binary; `extra` is appended."""
    if config.launcher:
        return shlex.split(config.launcher) + list(extra)
    binary = app_binary(config)
    if not binary:
        raise ProfileError("no way to start Herdr: set HERDR_LAUNCHER or HERDR_APP_BIN, or put `herdr-app` on PATH")
    return [binary] + list(extra)


def child_env(config: Config, profile: Profile) -> dict:
    return {**os.environ, "HERDR_APP_HOME": str(config.app_home(profile)), "HERDR_PROFILE": profile.name, "HERDR_APP_ID": profile.app_id}


def window_running(config: Config, profile: Profile) -> bool:
    """True when `herdr-app status` answers (exit 0) for this profile's home."""
    binary = app_binary(config)
    if not binary:
        return False
    try:
        res = subprocess.run([binary, "status"], env=child_env(config, profile), capture_output=True, timeout=STATUS_TIMEOUT)
    except (OSError, subprocess.TimeoutExpired):
        return False
    return res.returncode == 0


# ---- small file helpers

def read_json_object(path: Path) -> dict:
    """The JSON object in `path`; raises ProfileError when it is not valid JSON or not an object."""
    try:
        data = json.loads(path.read_text())
    except ValueError as err:
        raise ProfileError(f"{path} is not valid JSON ({err}); fix or remove it") from err
    if not isinstance(data, dict):
        raise ProfileError(f"{path} holds {type(data).__name__}, not a JSON object")
    return data


def json_text(data: dict) -> str:
    return json.dumps(data, indent=2, ensure_ascii=False) + "\n"


def say(dry_run: bool, text: str) -> None:
    print(f"{'would: ' if dry_run else ''}{text}")


# ---- creating a profile

def seed_settings(config: Config, theme: Optional[str]) -> dict:
    """The first-start settings: the main home's settings.json (or {}) plus the theme."""
    main_settings = config.main_home / "settings.json"
    try:
        settings = read_json_object(main_settings) if main_settings.is_file() else {}
    except ProfileError:
        settings = {}
    if theme:
        settings["theme"] = theme
    return settings


def seed_home(config: Config, profile: Profile, theme: Optional[str], dry_run: bool) -> None:
    """Make a non-main home ready (mods, layout, shared.json); once (`.seeded`) copy keys and settings from the main home."""
    home = config.app_home(profile)
    say(dry_run, f"mkdir -p {home}")
    say(dry_run, f"deploy mods and layout into {home} (herdr_sync.py deploy)")
    if not dry_run:
        home.mkdir(parents=True, exist_ok=True)
        res = subprocess.run([sys.executable, str(REPO / "herdr_sync.py"), "deploy"], capture_output=True, text=True,
                             env={**os.environ, "HERDR_APP_HOME": str(home)})
        if res.returncode != 0:
            raise ProfileError(f"herdr_sync.py deploy failed for {home} (exit {res.returncode}):\n{res.stdout}{res.stderr}")
    shared = home / "shared.json"
    if not shared.exists():
        say(dry_run, f"write {shared} with layout {LAYOUT}")
        if not dry_run:
            shared.write_text(json_text({"layout": LAYOUT}))
    if (home / SEEDED).exists():
        return
    main_keys = config.main_home / "keys.json"
    if main_keys.is_file():
        say(dry_run, f"first start: copy {main_keys} -> {home / 'keys.json'}")
        if not dry_run:
            shutil.copy2(main_keys, home / "keys.json")
    say(dry_run, f"first start: write {home / 'settings.json'} (main settings, theme {theme or 'unchanged'})")
    if not dry_run:
        (home / "settings.json").write_text(json_text(seed_settings(config, theme)))
        (home / SEEDED).touch()


def write_marks(config: Config, profile: Profile, filenames: Sequence[str], dry_run: bool) -> None:
    """Write the named mark files (`profile.name`, `profile.color`, `profile.label`), one line each; the mods read them."""
    values = {PROFILE_NAME: profile.name, PROFILE_COLOR: profile.color, PROFILE_LABEL: profile.label}
    for filename in filenames:
        target = config.app_home(profile) / filename
        say(dry_run, f"write {target}: {values[filename]}")
        if not dry_run:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(values[filename] + "\n")


def create_profile(config: Config, name: str, color: str, label: Optional[str], theme: Optional[str], is_main: bool,
                   dry_run: bool = False) -> int:
    """`new`: write the marks of a profile and, unless it is the main one, seed its home; raises ProfileError on a bad or taken name."""
    if not NAME_PATTERN.fullmatch(name):
        raise ProfileError(f"profile name {name!r}: letters, digits, '-' and '_' only, starting with a letter or digit")
    if not COLOR_PATTERN.fullmatch(color):
        raise ProfileError(f"--color must look like #rrggbb, got {color!r}")
    if is_main and theme:
        raise ProfileError("--theme goes with a non-main profile: the main home keeps its own settings")
    if is_main and any(p.is_main for p in config.profiles):
        raise ProfileError(f"the main profile {config.main.name!r} exists already ({config.main_home})")
    if any(p.name == name for p in config.profiles):
        raise ProfileError(f"profile {name!r} exists already")
    profile = Profile(name=name, label=label or name[:2].upper(), color=color.lower(), is_main=is_main)
    write_marks(config, profile, (PROFILE_NAME, PROFILE_COLOR, PROFILE_LABEL), dry_run)
    if not is_main:
        seed_home(config, profile, theme, dry_run)
    say(dry_run, f"profile {name!r} created; open it with `herdr_profile.py launch {name}`")
    return 0


# ---- the launch steps

def ensure_profiles_file(config: Config, dry_run: bool) -> None:
    """Step 3: create profiles.json (dir 0700, file 0600) when missing; an existing file is never touched."""
    target = config.state_dir / "profiles.json"
    if target.exists():
        print(f"{target} exists, left as it is")
        return
    say(dry_run, f"create {target}")
    if dry_run:
        return
    config.state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as out:
        out.write(json_text({"default": config.main.name, "spaces": {}}))


def keys_additions(keys: dict) -> dict:
    """Bindings to add to the layout section: those whose `global` value is still Herdr's default and that the section lacks."""
    global_keys = keys.get("global") if isinstance(keys.get("global"), dict) else {}
    section = keys.get(KEYS_SECTION) if isinstance(keys.get(KEYS_SECTION), dict) else {}
    return {key: new for key, (default, new) in KEY_DEFAULTS.items() if global_keys.get(key) == default and key not in section}


def merge_keys(config: Config, profile: Profile, dry_run: bool) -> None:
    """Step 4: add the space-tree bindings to <home>/keys.json (backup first); nothing to do when absent or up to date."""
    keys_file = config.app_home(profile) / "keys.json"
    if not keys_file.is_file():
        print(f"{keys_file} is missing, keys left alone")
        return
    keys = read_json_object(keys_file)
    additions = keys_additions(keys)
    if not additions:
        print(f"{keys_file}: section {KEYS_SECTION} already up to date")
        return
    say(dry_run, f"add {len(additions)} binding(s) to section {KEYS_SECTION} of {keys_file}: {', '.join(sorted(additions))}")
    if dry_run:
        return
    backup = config.backups / config.stamp / f"keys-{profile.name}.json"
    backup.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(keys_file, backup)
    section = keys.get(KEYS_SECTION) if isinstance(keys.get(KEYS_SECTION), dict) else {}
    keys[KEYS_SECTION] = {**section, **additions}
    keys_file.write_text(json_text(keys))
    print(f"keys.json backed up to {backup}")


def start_window(config: Config, profile: Profile, extra: Sequence[str], dry_run: bool) -> None:
    """Step 5: start the window detached unless one already answers for this home."""
    if window_running(config, profile):
        print(f"already running ({config.app_home(profile)})")
        return
    argv = start_command(config, extra)
    log = config.state_dir / f"launch-{profile.name}.log"
    say(dry_run, f"start (HERDR_APP_HOME={config.app_home(profile)} HERDR_PROFILE={profile.name}): {shlex.join(argv)} > {log}")
    if dry_run:
        return
    config.state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    with open(log, "ab") as out:
        process = subprocess.Popen(argv, env=child_env(config, profile), stdin=subprocess.DEVNULL, stdout=out, stderr=out,
                                   start_new_session=True)
    print(f"started pid {process.pid}, log {log}")


def launch(config: Config, profile: Profile, extra: Sequence[str] = (), dry_run: bool = False) -> int:
    if not profile.is_main:
        seed_home(config, profile, None, dry_run)
    write_marks(config, profile, (PROFILE_NAME,), dry_run)
    ensure_profiles_file(config, dry_run)
    merge_keys(config, profile, dry_run)
    start_window(config, profile, extra, dry_run)
    return 0


# ---- deploy

def deploy_all(config: Config, dry_run: bool = False) -> int:
    """Run herdr_sync.py deploy for every profile home (each home keeps its own copy of the mods)."""
    failed = 0
    for profile in config.profiles:
        home = config.app_home(profile)
        args = [sys.executable, str(REPO / "herdr_sync.py"), "deploy", *(["--dry-run"] if dry_run else [])]
        res = subprocess.run(args, capture_output=True, text=True, env={**os.environ, "HERDR_APP_HOME": str(home)})
        print(f"{profile.name}: {'deployed' if res.returncode == 0 else 'FAILED'} ({home})")
        if res.returncode != 0:
            failed += 1
            print(res.stdout + res.stderr, file=sys.stderr)
    return 1 if failed else 0


# ---- desktop entries (taskbar icon and name per profile)

ICON_SIZES = (48, 256)
MAKE_ICONS = REPO / "icons" / "make_icons.py"


def icon_path(config: Config, profile: Profile, size: int) -> Path:
    return config.icons_dir / f"{profile.name}-{size}.png"


def marks_time(config: Config) -> float:
    """The newest change of any profile's colour or label mark."""
    marks = [config.app_home(p) / name for p in config.profiles for name in (PROFILE_COLOR, PROFILE_LABEL)]
    return max((mark.stat().st_mtime for mark in marks if mark.exists()), default=0.0)


def ensure_icons(config: Config) -> None:
    """Draw the icons into the state dir (never the repo) when one is missing or older than the profiles' marks."""
    marks_changed = marks_time(config)
    current = all(icon_path(config, p, size).is_file() and icon_path(config, p, size).stat().st_mtime >= marks_changed
                  for p in config.profiles for size in ICON_SIZES)
    if current:
        return
    res = subprocess.run([sys.executable, str(MAKE_ICONS)], capture_output=True, text=True,
                         env={**os.environ, "HERDR_PROFILE_STATE_DIR": str(config.state_dir)})
    if res.returncode != 0:
        raise ProfileError(f"drawing the icons failed (exit {res.returncode}; icons/make_icons.py needs Pillow):\n{res.stdout}{res.stderr}")


def desktop_text(profile: Profile, exec_line: str) -> str:
    return (
        "[Desktop Entry]\nType=Application\n"
        f"Name=Herdr · {profile.name}\nComment=Herdr window of the {profile.name} profile\n"
        f"Exec={exec_line}\nIcon={profile.app_id}\nTerminal=false\nCategories=Development;\n"
        f"StartupWMClass={profile.app_id}\n"
    )


def write_desktop(config: Config, out: Path, exec_template: Optional[str]) -> int:
    """Write `<out>/share/applications/<app id>.desktop` and the icons under `<out>/share/icons/hicolor/` for every
    profile (drawing the icons first when needed); installing them is left to the caller (a system folder needs root)."""
    ensure_icons(config)
    for profile in config.profiles:
        exec_line = (exec_template.format(profile=profile.name) if exec_template
                     else f"{shlex.quote(sys.executable)} {shlex.quote(str(REPO / 'herdr_profile.py'))} launch {profile.name}")
        entry = out / "share" / "applications" / f"{profile.app_id}.desktop"
        entry.parent.mkdir(parents=True, exist_ok=True)
        entry.write_text(desktop_text(profile, exec_line))
        for size in ICON_SIZES:
            target = out / "share" / "icons" / "hicolor" / f"{size}x{size}" / "apps" / f"{profile.app_id}.png"
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(icon_path(config, profile, size), target)
    print(f"written to {out}/share (a .desktop and icons per profile). Install:")
    print(f"  Linux, own user (no root):   cp -r {out}/share/. ~/.local/share/")
    print(f"  system-wide (when the desktop reads icons only there; needs root rights):  cp -r {out}/share/. /usr/share/")
    return 0


# ---- list / status

def yes_no(flag: bool) -> str:
    return "yes" if flag else "no"


def list_profiles(config: Config) -> int:
    print(f"{'profile':<18}{'home':<52}{'running'}")
    for profile in config.profiles:
        print(f"{profile.name:<18}{str(config.app_home(profile)):<52}{yes_no(window_running(config, profile))}")
    return 0


def show_status(config: Config, names: Sequence[str]) -> int:
    for profile in [config.find(n) for n in names] if names else config.profiles:
        home = config.app_home(profile)
        keys_file = home / "keys.json"
        keys = ("no keys.json" if not keys_file.is_file()
                else "up to date" if not keys_additions(read_json_object(keys_file)) else "bindings to add")
        print(f"{profile.name}{' (main)' if profile.is_main else ''}\n  home: {home}\n"
              f"  seeded: {yes_no((home / SEEDED).exists())}   profile.name: {read_mark(home, PROFILE_NAME) or '(missing)'}\n"
              f"  color: {profile.color} (label {profile.label})\n  keys section {KEYS_SECTION}: {keys}\n"
              f"  window running: {yes_no(window_running(config, profile))}")
    return 0


def split_extra(argv: Sequence[str]) -> tuple:
    """(arguments for this tool, arguments after `--` for the app)."""
    argv = list(argv)
    return (argv[:argv.index("--")], argv[argv.index("--") + 1:]) if "--" in argv else (argv, [])


def main(argv: Optional[Sequence[str]] = None) -> int:
    own, extra = split_extra(sys.argv[1:] if argv is None else argv)
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = ap.add_subparsers(dest="command", required=True)
    commands.add_parser("list")
    status_parser = commands.add_parser("status")
    status_parser.add_argument("profile", nargs="*")
    new_parser = commands.add_parser("new")
    new_parser.add_argument("name")
    new_parser.add_argument("--color", required=True, help="#rrggbb: the icon tile and the window tint")
    new_parser.add_argument("--label", default=None, help="icon text (default: first two letters of the name)")
    new_parser.add_argument("--theme", default=None, help="Herdr theme for the first start")
    new_parser.add_argument("--main", action="store_true", help="mark the existing main home (~/.config/herdr-app) as this profile")
    new_parser.add_argument("--dry-run", action="store_true")
    launch_parser = commands.add_parser("launch")
    launch_parser.add_argument("profile")
    launch_parser.add_argument("--dry-run", action="store_true")
    desktop_parser = commands.add_parser("desktop")
    desktop_parser.add_argument("--out", default=None, help="staging folder (default: <state dir>/desktop)")
    desktop_parser.add_argument("--exec", dest="exec_template", default=None,
                                help="Exec line template with {profile}, e.g. '/path/herdr-launch-{profile}.sh'")
    deploy_parser = commands.add_parser("deploy")
    deploy_parser.add_argument("--dry-run", action="store_true")
    args = ap.parse_args(own)
    if extra and args.command != "launch":
        ap.error("arguments after `--` are only for launch")
    try:
        config = Config.from_env()
        if args.command == "list":
            return list_profiles(config)
        if args.command == "status":
            return show_status(config, args.profile)
        if args.command == "new":
            return create_profile(config, args.name, args.color, args.label, args.theme, args.main, args.dry_run)
        if args.command == "deploy":
            return deploy_all(config, args.dry_run)
        if args.command == "desktop":
            return write_desktop(config, Path(args.out) if args.out else config.state_dir / "desktop", args.exec_template)
        return launch(config, config.find(args.profile), extra, args.dry_run)
    except ProfileError as err:
        print(f"error: {err}", file=sys.stderr)
        return 2 if isinstance(err, UnknownProfile) else 1


if __name__ == "__main__":
    sys.exit(main())
