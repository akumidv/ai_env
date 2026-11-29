#!/usr/bin/env python3
"""Agent sessions that come back after herdr-core restarts (a crash, a reboot, the window closed with the core).

herdr-core keeps a terminal (`keep`) across its own restart, but gives it a fresh shell: the agent that ran there is gone.
This tool, run by the agents list mod (agent-list/main.js) of each profile window, keeps a snapshot of what ran where and
puts it back. Design: ade/herdr/docs/left-panel.md "Resume after a restart". Standard library only.

  sessions.py snapshot --home <appHome>           every few seconds: which agent runs in which terminal of this profile
  sessions.py restore  --home <appHome> [--dry-run] [--wait S]
                                                   on window start: resume the agents whose terminal got a new shell

The session list and its actions (design: ade/herdr/docs/sessions.md "Backend"); JSON on stdout, a failure exits 1 with its
message on stderr:

  sessions.py list      [--home H] [--app A]… [--cwd DIR] [--config-dir C]   {"sessions": [Session]}, newest first
  sessions.py rename    --app A (--terminal T | --id I [--config-dir C]) --name N   {"ok": true, "name": <kept>}
  sessions.py archive   --app A --id I [--config-dir C]                        {"ok": true}
  sessions.py unarchive --app A --id I [--config-dir C]                        {"ok": true}
  sessions.py delete    --app A --id I [--config-dir C] --confirmed           {"ok": true, "trash": <folder> | null}
  sessions.py prune     [--app A]… [--cwd DIR] [--days 90] [--confirmed]      the candidates, or what was deleted

Snapshot: ~/.config/herdr-app/ai_env/sessions/<profile>.json = {"profile", "at", "terminals": {<address>: entry}}, an entry
= {app, argv, cwd, pid, shell_pid, session, config_dir, env, where, space, name}. A terminal belongs to the profile that owns its
space (profiles.json, as space-tree decides); a home without profile.name owns every space. `name` is the session's manual name.

Restore resumes an entry when its terminal is live, runs a shell now, and that shell is another process than the one the
agent ran under (the core restarted it). The same shell = the owner quit the agent, nothing to do. The command is
`cd <cwd> && [<its env>] bash -ic 'exec "$0" "$@"' <agent> <its flags> <resume args>` (AGENTS below; session-choosing flags
dropped; no session = a fresh start), any other agent its own argv (fresh); the bash wrapper (PROJECT_ENV) loads the project's
.env through ~/.bashrc. Session ids:
  claude-code  the SessionStart hook's record ai_env/sessions/claude/<terminal>.json (README "Resume after a restart"),
               else Claude's own <config dir>/sessions/<pid>.json
  codex        newest rollout ${CODEX_HOME:-~/.codex}/sessions/YYYY/MM/DD/rollout-*.jsonl for the cwd
  qwen         newest ${QWEN_HOME:-~/.qwen}/projects/*/chats/<id>.jsonl for the cwd
  pi           newest <session dir>/*/<time>_<id>.jsonl for the cwd (--session-dir, $PI_CODING_AGENT_SESSION_DIR,
               else ${PI_CODING_AGENT_DIR:-~/.pi/agent}/sessions)
  opencode     newest top-level row of `session` in ${OPENCODE_DB:-${XDG_DATA_HOME:-~/.local/share}/opencode/opencode.db}
  mcode        newest top-level row of `local_runtime_sessions` in
               ${MINIMAX_DATA_DIR:-${MAVIS_DATA_DIR:-~/.minimax}}/v2/sqlite/runtime-state.sqlite
Each only counts what was written since the agent's process started (nothing yet = nothing to resume).
"""
import argparse
import json
import os
import re
import secrets
import select
import shlex
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import unicodedata
import urllib.error
import urllib.request
import uuid
from base64 import b64encode
from dataclasses import asdict, dataclass, field
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

SHELLS = {"bash", "zsh", "sh", "dash", "fish", "ksh", "tcsh", "csh", "nu", "elvish", "xonsh"}
RUNTIMES = {"node", "bun", "deno", "python", "python3"}  # an agent run as `<runtime> [opts] <script> <flags>`


class Agent:
    """How an agent is recognised, which of its environment matters and how it is resumed."""

    def __init__(self, command, names, env=(), drop_value=(), drop=(), resume=None, keep_flags=True, keep_program=True):
        self.command = command  # the program name in the resume line
        self.names = set(names)  # process or path names that identify it
        self.env = tuple(env)  # variables of its process carried into the resume line
        self.drop_value = set(drop_value)  # flags (with a value) that choose a session or a mode: dropped
        self.drop = set(drop)  # flags (no value) dropped likewise
        self.resume = resume  # session id -> the arguments that open it
        self.keep_flags = keep_flags
        self.keep_program = keep_program  # a path to its own program is kept (another install)


AGENTS = {
    "claude-code": Agent("claude", {"claude"}, env=("CLAUDE_CONFIG_DIR",),
                         drop_value={"--resume", "-r", "--session-id", "--from-pr"},
                         drop={"--continue", "-c", "--fork-session", "--print", "-p"},
                         resume=lambda s: ["--resume", s]),
    "codex": Agent("codex", {"codex"}, env=("CODEX_HOME",), keep_flags=False, keep_program=False,
                   resume=lambda s: ["resume", s]),
    "qwen": Agent("qwen", {"qwen", "qwen-code"}, env=("QWEN_HOME",),
                  drop_value={"--resume", "-r", "--session-id", "--prompt", "-p", "--prompt-interactive", "-i"},
                  drop={"--continue", "-c", "--fork-session"},
                  resume=lambda s: ["--resume", s]),
    "pi": Agent("pi", {"pi", "pi-coding-agent"}, env=("PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR"),
                drop_value={"--session", "--session-id", "--fork", "--export"},
                drop={"--continue", "-c", "--resume", "-r", "--no-session"},
                resume=lambda s: ["--session", s]),
    "opencode": Agent("opencode", {"opencode"}, env=("OPENCODE_DB", "XDG_DATA_HOME"),
                      drop_value={"--session", "-s", "--prompt"}, drop={"--continue", "-c", "--fork"},
                      resume=lambda s: ["--session", s]),
    "mcode": Agent("mcode", {"mcode"}, env=("MINIMAX_DATA_DIR", "MAVIS_DATA_DIR"),
                   drop_value={"--session"}, drop={"--continue", "-c"},
                   resume=lambda s: ["--session", s]),
}
# What the agents themselves report (status.app) when it differs from the key above.
APP_ALIASES = {"claude": "claude-code", "qwen-code": "qwen", "pi-coding-agent": "pi"}
CLOCK_SLACK = 2.0  # seconds: a hook record written this long before the process start still counts


def state_root() -> Path:
    return Path(os.environ.get("HERDR_PROFILE_STATE_DIR") or Path.home() / ".config" / "herdr-app" / "ai_env")


def hc_bin() -> str:
    return os.environ.get("HC_BIN", "hc")


def hc_json(*args):
    """`hc <args> --json` parsed, or None when the core does not answer."""
    try:
        res = subprocess.run([hc_bin(), *args, "--json"], capture_output=True, text=True, timeout=15)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if res.returncode != 0:
        return None
    try:
        return json.loads(res.stdout)
    except ValueError:
        return None


def read_json(path: Path):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return None


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{os.getpid()}.tmp")  # two writers at once do not share a temp file
    tmp.write_text(json.dumps(data, indent=1, ensure_ascii=False) + "\n")
    os.replace(tmp, path)


# ---- profile

def profile_name(home: Path):
    """The window's profile (`<home>/profile.name`, else a non-main profile's folder name when it has profile.color), or None."""
    try:
        name = (home / "profile.name").read_text().strip()
        if name:
            return name
    except OSError:
        pass
    return home.name if (home / "profile.color").exists() else None


def owner_of(profiles, space):
    spaces = profiles.get("spaces") if isinstance(profiles, dict) else None
    spaces = spaces if isinstance(spaces, dict) else {}
    if space in spaces:
        return spaces[space]
    return profiles.get("default") if isinstance(profiles, dict) else None


def terminal_space(info):
    labels = info.get("labels") or {}
    return labels.get("herdr.space") or labels.get("herdr.panel-shell")


def owns(profile, profiles, space) -> bool:
    if profile is None:  # a window without a profile shows every space
        return True
    return space is not None and owner_of(profiles, space) == profile


def snapshot_file(root: Path, home: Path) -> Path:
    return root / "sessions" / f"{profile_name(home) or home.name}.json"


# ---- processes

def proc_start(pid):
    """Epoch seconds the process started, or None."""
    try:
        stat = Path(f"/proc/{pid}/stat").read_text()
        ticks = int(stat[stat.rindex(")") + 2:].split()[19])
        for line in Path("/proc/stat").read_text().splitlines():
            if line.startswith("btime "):
                return int(line.split()[1]) + ticks / os.sysconf("SC_CLK_TCK")
    except (OSError, ValueError, IndexError):
        pass
    return None


def proc_env(pid, name):
    try:
        for item in Path(f"/proc/{pid}/environ").read_bytes().split(b"\0"):
            key, _, value = item.partition(b"=")
            if key.decode(errors="replace") == name:
                return value.decode(errors="replace")
    except OSError:
        pass
    return None


# ---- session ids

def claude_session(root: Path, address, pid, config_dir: Path):
    """The session a Claude process in terminal `address` runs: the SessionStart hook's record when it is from this
    process (written after it started), else Claude's own sessions/<pid>.json."""
    started = proc_start(pid)
    record = root / "sessions" / "claude" / f"{address}.json"
    data = read_json(record)
    if isinstance(data, dict) and data.get("session_id"):
        try:
            fresh = started is None or record.stat().st_mtime >= started - CLOCK_SLACK
        except OSError:
            fresh = False
        if fresh:
            return data["session_id"]
    own = read_json(config_dir / "sessions" / f"{pid}.json")
    if isinstance(own, dict) and own.get("pid") == pid and own.get("sessionId"):
        return own["sessionId"]
    return None


def claude_transcript(entry) -> bool:
    """Whether Claude wrote the session's transcript (`claude --resume` fails without one)."""
    config = Path(entry.get("config_dir") or Path.home() / ".claude")
    return any((config / "projects").glob(f"*/{entry['session']}.jsonl"))


def newest_session(files, started, header, cwd, taken):
    """The id of the newest file written since `started` whose header (its first JSON line, read by `header` into
    (cwd, id) or None) is for `cwd` and not taken."""
    best = None
    for f in files:
        try:
            mtime = f.stat().st_mtime
            if mtime < started - CLOCK_SLACK:
                continue
            with f.open() as fh:
                found = header(json.loads(fh.readline()), f)
        except (OSError, ValueError):
            continue
        if not found or found[0] != cwd or not found[1] or found[1] in taken:
            continue
        if best is None or mtime > best[0]:
            best = (mtime, found[1])
    return best[1] if best else None


def codex_header(meta, _path):
    payload = meta.get("payload") if isinstance(meta, dict) else None
    if not isinstance(payload, dict):
        return None
    source = payload.get("source")
    if isinstance(source, dict) and "subagent" in source:
        return None
    return payload.get("cwd"), payload.get("id")


def codex_session(pid, cwd, taken=()):
    """The newest interactive Codex rollout for `cwd` written since the process started (Codex writes it on the first
    message; none = nothing to resume)."""
    started = proc_start(pid)
    if started is None:
        return None
    base = Path(proc_env(pid, "CODEX_HOME") or Path.home() / ".codex") / "sessions"
    day, today, files = date.fromtimestamp(started) - timedelta(days=1), date.today(), []
    while day <= today:
        folder = base / f"{day:%Y}" / f"{day:%m}" / f"{day:%d}"
        day += timedelta(days=1)
        files += list(folder.glob("rollout-*.jsonl"))
    return newest_session(files, started, codex_header, cwd, taken)


def qwen_header(line, path):
    if not isinstance(line, dict):
        return None
    return line.get("cwd"), line.get("sessionId") or path.stem


def qwen_session(pid, cwd, taken=()):
    """The newest Qwen Code chat for `cwd` written since the process started."""
    started = proc_start(pid)
    if started is None:
        return None
    base = Path(proc_env(pid, "QWEN_HOME") or Path.home() / ".qwen")
    return newest_session(list(base.glob("projects/*/chats/*.jsonl")), started, qwen_header, cwd, taken)


def pi_header(line, _path):
    if not isinstance(line, dict) or line.get("type") != "session":
        return None
    return line.get("cwd"), line.get("id")


def flag_value(argv, name):
    """The value of `name` in argv (`name value` or `name=value`), or None."""
    for i, arg in enumerate(argv):
        if arg == name and i + 1 < len(argv):
            return argv[i + 1]
        if arg.startswith(name + "="):
            return arg.split("=", 1)[1]
    return None


def pi_session(pid, cwd, argv, taken=()):
    """The newest pi session for `cwd` written since the process started."""
    started = proc_start(pid)
    if started is None:
        return None
    folder = flag_value(argv, "--session-dir") or proc_env(pid, "PI_CODING_AGENT_SESSION_DIR")
    if not folder:
        folder = Path(proc_env(pid, "PI_CODING_AGENT_DIR") or Path.home() / ".pi" / "agent") / "sessions"
    folder = Path(folder)
    if not folder.is_absolute():
        folder = Path(cwd or ".") / folder
    return newest_session(list(folder.glob("*/*.jsonl")), started, pi_header, cwd, taken)


def opencode_session(pid, cwd, taken=()):
    """The newest top-level opencode session for `cwd` updated since the process started (its SQLite store)."""
    started = proc_start(pid)
    if started is None:
        return None
    db = proc_env(pid, "OPENCODE_DB")
    if not db:
        data = proc_env(pid, "XDG_DATA_HOME") or Path.home() / ".local" / "share"
        db = Path(data) / "opencode" / "opencode.db"
    if not Path(db).is_file():
        return None
    try:
        with sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=2) as conn:
            rows = conn.execute("SELECT id FROM session WHERE directory = ? AND parent_id IS NULL AND time_updated >= ?"
                                " ORDER BY time_updated DESC", (cwd, int((started - CLOCK_SLACK) * 1000))).fetchall()
    except sqlite3.Error:
        return None
    return next((row[0] for row in rows if row[0] not in taken), None)


def mcode_session(pid, cwd, taken=()):
    """The newest top-level MiniMax Code session for `cwd` updated since the process started (its SQLite store)."""
    started = proc_start(pid)
    if started is None:
        return None
    db = mcode_db({name: proc_env(pid, name) for name in ("MINIMAX_DATA_DIR", "MAVIS_DATA_DIR")})
    if not db.is_file():
        return None
    try:
        with sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=2) as conn:
            rows = conn.execute("SELECT session_id FROM local_runtime_sessions WHERE workspace_dir = ?"
                                " AND parent_session_id IS NULL AND updated_at_ms >= ? ORDER BY updated_at_ms DESC",
                                (cwd, int((started - CLOCK_SLACK) * 1000))).fetchall()
    except sqlite3.Error:
        return None
    return next((row[0] for row in rows if row[0] not in taken), None)


# Runtime options that take the next argument as their value (`node --require x script.js`).
RUNTIME_VALUE_OPTIONS = {"-r", "--require", "--import", "--loader", "--experimental-loader", "--env-file", "--conditions",
                         "-C", "--input-type", "--title"}


def script_index(argv):
    """For `<runtime> [opts] <script> ...` the index of the script, else None (not a runtime, or no script)."""
    if not argv or Path(argv[0]).name not in RUNTIMES:
        return None
    i = 1
    while i < len(argv):
        arg = argv[i]
        if not arg.startswith("-"):
            return i
        i += 2 if arg in RUNTIME_VALUE_OPTIONS else 1
    return None


def program_names(argv):
    """The names a command line goes by: its program; for `node <script>` the script's name and, inside node_modules,
    its package (`@qwen-code/qwen-code/cli-entry.js` -> qwen-code). Not other folders of the path: a project folder
    called `pi` is not the pi agent."""
    if not argv:
        return set()
    names = {Path(argv[0]).name}
    index = script_index(argv)
    if index is not None:
        script = Path(argv[index])
        names |= {script.name, script.stem}
        parts = script.parts
        for i, part in enumerate(parts[:-1]):
            if part == "node_modules" and i + 1 < len(parts) - 1:
                package = parts[i + 1]
                if package.startswith("@") and i + 2 < len(parts) - 1:
                    package = parts[i + 2]
                names.add(package)
    return names


def flags_of(argv):
    """The arguments after the program (after the script for `node <script>`)."""
    if not argv:
        return []
    if Path(argv[0]).name in RUNTIMES:
        index = script_index(argv)
        return argv[index + 1:] if index is not None else []
    return argv[1:]


def app_of(status, argv):
    """The agent's key: what it reports (status.app), else what its command line says; None for no agent."""
    app = status.get("app") if isinstance(status, dict) else None
    if app:
        return APP_ALIASES.get(app, app)
    names = program_names(argv)
    return next((key for key, agent in AGENTS.items() if agent.names & names), None)


# ---- snapshot

def entry_for(root: Path, address, info, detail, taken):
    """The snapshot entry for an agent terminal, or None when no agent runs there."""
    fg = detail.get("foreground") or {}
    if not fg.get("pid") or fg.get("pid") == detail.get("pid") or Path(fg.get("name") or "").name in SHELLS:
        return None
    argv = [a for a in fg.get("argv") or [] if isinstance(a, str)]
    app = app_of(detail.get("status") or {}, argv)
    if not app:
        return None
    pid, cwd = fg["pid"], fg.get("cwd") or detail.get("cwd")
    agent = AGENTS.get(app)
    env = {}
    for name in agent.env if agent else ():
        value = proc_env(pid, name)
        if value:
            env[name] = value
    entry = {"app": app, "argv": argv, "cwd": cwd, "pid": pid, "shell_pid": detail.get("pid"),
             "session": None, "config_dir": None, "env": env,
             "where": info.get("where") or (detail.get("labels") or {}).get("where"), "space": terminal_space(detail)}
    if app == "claude-code":
        config = env.get("CLAUDE_CONFIG_DIR")
        entry["config_dir"] = config
        entry["session"] = claude_session(root, address, pid, Path(config) if config else Path.home() / ".claude")
    elif app == "codex":
        entry["session"] = codex_session(pid, cwd, taken)
    elif app == "qwen":
        entry["session"] = qwen_session(pid, cwd, taken)
    elif app == "pi":
        entry["session"] = pi_session(pid, cwd, argv, taken)
    elif app == "opencode":
        entry["session"] = opencode_session(pid, cwd, taken)
    elif app == "mcode":
        entry["session"] = mcode_session(pid, cwd, taken)
    if entry["session"]:
        taken.add(entry["session"])
    entry["name"] = session_name(entry)
    return entry


def is_shell(detail) -> bool:
    fg = detail.get("foreground") or {}
    return not fg or fg.get("pid") == detail.get("pid") or Path(fg.get("name") or "").name in SHELLS


def snapshot(home: Path, root: Path) -> dict:
    listing = hc_json("ls")
    if not isinstance(listing, dict):
        return {"ok": False, "error": "herdr-core does not answer"}
    profile = profile_name(home)
    profiles = read_json(root / "profiles.json") or {}
    path = snapshot_file(root, home)
    old = (read_json(path) or {}).get("terminals") or {}
    terminals, taken = {}, set()
    for info in listing.get("terminals") or []:
        address = info.get("address")
        if not address or "/" in address or info.get("state") != "live":
            continue
        # `hc ls` names the program (`agent`) but not the labels: ask for details only where something other than a
        # shell runs, or where the snapshot already has an entry.
        if Path(info.get("agent") or "").name in SHELLS and address not in old:
            continue
        detail = hc_json("get", address)
        if not isinstance(detail, dict):
            if address in old:  # keep what we knew rather than lose it on a hiccup
                terminals[address] = old[address]
            continue
        if not owns(profile, profiles, terminal_space(detail)):
            continue
        entry = entry_for(root, address, info, detail, taken)
        if entry:
            terminals[address] = entry
        elif address in old and is_shell(detail) and detail.get("pid") != old[address].get("shell_pid"):
            # A new shell, the agent not back yet (restore ran, or will on the next window start): keep it.
            terminals[address] = old[address]
    data = {"profile": profile, "at": int(time.time()), "terminals": terminals}
    if terminals != old or not path.exists():
        write_json(path, data)
    names = {address: entry.get("name") for address, entry in terminals.items()}
    # The session ids, for the tab bar's copy button (shared `session.ids`, docs/sessions.md): only terminals whose session is known.
    ids = {address: {"app": entry.get("app"), "id": entry["session"]} for address, entry in terminals.items() if entry.get("session")}
    return {"ok": True, "file": str(path), "agents": len(terminals), "names": names, "ids": ids}


# ---- restore

# The agent starts through an interactive bash, so ~/.bashrc runs in the agent's folder (its project_env_load block reads
# the project's .env, README "Project .env") and `exec` then puts the agent in bash's place. Same as add-menu/menu.js.
PROJECT_ENV = ["bash", "-ic", 'exec "$0" "$@"']


def resume_command(entry):
    """The shell line that brings the entry's agent back in its folder."""
    cwd = entry.get("cwd")
    argv = [a for a in entry.get("argv") or [] if isinstance(a, str)]
    app, session = entry.get("app"), entry.get("session")
    agent = AGENTS.get(app)
    if agent:
        flags, skip = [], False
        for arg in flags_of(argv) if agent.keep_flags else []:
            if skip:
                skip = False
                continue
            name = arg.split("=", 1)[0]
            if name in agent.drop_value:
                skip = "=" not in arg
                continue
            if name in agent.drop:
                continue
            flags.append(arg)
        # A path to the agent's own program stays (another install); a runtime (`node`) gives way to the command.
        own_path = agent.keep_program and argv and "/" in argv[0] and Path(argv[0]).name in agent.names
        program = argv[0] if own_path else agent.command
        line = [program, *flags] + (agent.resume(session) if session else [])
        env = dict(entry.get("env") or {})
        if entry.get("config_dir"):
            env.setdefault("CLAUDE_CONFIG_DIR", entry["config_dir"])
        prefix = "".join(f"{name}={shlex.quote(value)} " for name, value in sorted(env.items()))
        command = prefix + shlex.join(PROJECT_ENV + line)
    elif argv:
        command = shlex.join(PROJECT_ENV + argv)
    else:
        return None
    return f"cd {shlex.quote(cwd)} && {command}" if cwd else command


def claim(root: Path, address, shell_pid) -> bool:
    """One sender per restarted shell, even when two windows restore at once."""
    folder = root / "sessions" / "claims"
    folder.mkdir(parents=True, exist_ok=True)
    now = time.time()
    for old in folder.glob("*"):
        try:
            if now - old.stat().st_mtime > 7 * 86400:
                old.unlink()
        except OSError:
            pass
    try:
        os.close(os.open(folder / f"{address}-{shell_pid}", os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
        return True
    except FileExistsError:
        return False


def restore(home: Path, root: Path, dry_run=False, wait=60.0, poll=2.0) -> dict:
    path = snapshot_file(root, home)
    data = read_json(path) or {}
    entries = data.get("terminals") or {}
    report = {"file": str(path), "resumed": [], "skipped": []}
    pending = dict(entries)
    deadline = time.monotonic() + wait
    missing_since = {}
    while pending:
        listing = hc_json("ls")
        live = {t.get("address"): t for t in (listing or {}).get("terminals") or []} if isinstance(listing, dict) else None
        for address, entry in list(pending.items()):
            if live is None:
                break
            if address not in live:
                # Gone for good (tab closed) once the core has answered for a while without it.
                missing_since.setdefault(address, time.monotonic())
                if time.monotonic() - missing_since[address] > 10:
                    report["skipped"].append({"terminal": address, "where": entry.get("where"), "why": "no such terminal"})
                    pending.pop(address)
                continue
            detail = hc_json("get", address)
            if not isinstance(detail, dict) or detail.get("state") != "live" or not detail.get("pid"):
                continue  # the shell is not up yet
            if detail["pid"] == entry.get("shell_pid"):
                why = "still running" if not is_shell(detail) else "quit by the owner"
                report["skipped"].append({"terminal": address, "where": entry.get("where"), "why": why})
                pending.pop(address)
                continue
            if not is_shell(detail):
                report["skipped"].append({"terminal": address, "where": entry.get("where"), "why": "something else runs there"})
                pending.pop(address)
                continue
            run_entry = entry
            if entry.get("app") == "claude-code" and entry.get("session") and not claude_transcript(entry):
                run_entry = {**entry, "session": None}  # never got a message: nothing to resume, start it fresh
            command = resume_command(run_entry)
            pending.pop(address)
            if not command:
                report["skipped"].append({"terminal": address, "where": entry.get("where"), "why": "no command"})
                continue
            item = {"terminal": address, "where": entry.get("where"), "app": entry.get("app"),
                    "session": run_entry.get("session"), "command": command}
            if dry_run:
                report["resumed"].append(item)
                continue
            if not claim(root, address, detail["pid"]):
                report["skipped"].append({"terminal": address, "where": entry.get("where"), "why": "another window resumed it"})
                continue
            res = subprocess.run([hc_bin(), "send", address, command], capture_output=True, text=True, timeout=15)
            if res.returncode != 0:
                item["error"] = (res.stderr or res.stdout).strip()
            report["resumed"].append(item)
            entries[address] = {**entry, "shell_pid": detail["pid"], "resumed_at": int(time.time())}
        if not pending or time.monotonic() >= deadline:
            break
        time.sleep(poll)
    for address, entry in pending.items():
        report["skipped"].append({"terminal": address, "where": entry.get("where"), "why": "the core or the shell did not come up in time"})
    if report["resumed"] and not dry_run:
        write_json(path, {**data, "terminals": entries})
    return report


# ---- the session list and its actions (docs/sessions.md "Per-harness facts", "Backend")

APPS = ("claude-code", "codex", "qwen", "pi", "opencode", "mcode")
# Live rename: the command pasted into the agent's prompt, and whether it is sent only while the agent is idle.
LIVE_RENAME = {"claude-code": ("/rename", False), "codex": ("/rename", True), "qwen": ("/rename", True),
               "pi": ("/name", False), "mcode": ("/rename", True)}
CLOSED_RENAME = {"claude-code", "codex", "qwen", "pi"}  # where a closed session can be renamed in its own store
NATIVE_ARCHIVE = {"codex", "claude-code", "qwen", "opencode"}  # the harness keeps an archived state of its own
NATIVE_DELETE = {"codex", "opencode"}
NO_DELETE = {"mcode"}  # no CLI, and its store is SQLite: not offered
NAME_LIMIT = {"qwen": 80}  # characters; Qwen refuses a longer name
TITLE_CHARS = 120
HEAD_BYTES = TAIL_BYTES = 65536  # what Claude itself reads of a transcript for its session list
SEND_TIMEOUT = 15  # seconds `hc send` may wait for a person's draft
IDLE_STATES = {"idle", "done"}  # `done` = finished while nobody looked: as idle as `idle`
TOOL_TIMEOUT = 60
CLAUDE_HIDDEN_ENTRYPOINTS = {"sdk-cli", "sdk-ts", "sdk-py"}  # `claude -p` and SDK runs: Claude's own picker hides them
CLAUDE_HIDDEN_KINDS = {"daemon", "daemon-worker"}
CODEX_SOURCES = {"cli", "vscode"}  # interactive sessions, as Codex's resume picker shows them (not `codex exec`)
QWEN_SIDECARS = (".worktree.json", ".pr.json", ".goal.json", ".ledger.jsonl", ".title.json", ".branch.json",
                 ".artifacts.json")  # what Qwen's moveArchiveSidecars moves with a chat
QWEN_MANAGED_MARKERS = ('"subtype":"managed_session_header_v1"', '"subtype":"session_execution_engine"')
OPENCODE_DEFAULT_TITLE = re.compile(r"^(New session|Child session) - \d{4}-")
SESSION_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
INDEX_VERSION = 2  # 2: `empty` is kept apart from `hidden`, Claude's archive time
PRUNE_DAYS = 90
EMPTY_TITLE = "(empty)"


class SessionError(Exception):
    """A session command that cannot be done; main() prints the message to stderr and exits 1."""


@dataclass
class Found:
    """A session as its harness's store holds it."""
    app: str
    id: str
    cwd: str | None = None
    name: str | None = None  # the manual name
    auto: str | None = None  # the harness's own title
    prompt: str | None = None  # the first prompt
    updated: float = 0.0
    config_dir: str | None = None  # Claude's config dir
    archived: bool | None = None  # the harness's own archive flag, else None
    archived_at: float | None = None  # when the harness archived it, when known
    empty: bool = False  # no prompt was ever sent


@dataclass
class Session:
    """One item of `list` (the JSON contract of docs/sessions.md)."""
    app: str
    id: str
    title: str
    name: str | None
    cwd: str | None
    updated: float
    config_dir: str | None
    archived: bool
    archive: str
    open: str | None
    can: dict = field(default_factory=dict)
    resume: str | None = None
    empty: bool = False


# ---- where the stores are (each overridable by the harness's own variable)

def env_path(env, name, default: Path) -> Path:
    value = (env or {}).get(name)
    return Path(value).expanduser() if value else default


def claude_config_dirs() -> list:
    home = Path.home()
    dirs = [home / ".claude", *sorted(p for p in home.glob(".claude-*") if p.is_dir())]
    return [d for d in dirs if (d / "projects").is_dir()]


def codex_home(env=None) -> Path:
    return env_path(env if env is not None else os.environ, "CODEX_HOME", Path.home() / ".codex")


def codex_db(env=None) -> Path:
    """The newest `state_<n>.sqlite` of Codex's home."""
    found = []
    for path in codex_home(env).glob("state_*.sqlite"):
        number = path.stem.partition("_")[2]
        if number.isdigit():
            found.append((int(number), path))
    return max(found)[1] if found else codex_home(env) / "state_5.sqlite"


def qwen_home(env=None) -> Path:
    return env_path(env if env is not None else os.environ, "QWEN_HOME", Path.home() / ".qwen")


def pi_sessions_dir(env=None) -> Path:
    env = env if env is not None else os.environ
    agent_dir = env_path(env, "PI_CODING_AGENT_DIR", Path.home() / ".pi" / "agent")
    return env_path(env, "PI_CODING_AGENT_SESSION_DIR", agent_dir / "sessions")


def opencode_db(env=None) -> Path:
    env = env if env is not None else os.environ
    data = env_path(env, "XDG_DATA_HOME", Path.home() / ".local" / "share")
    return env_path(env, "OPENCODE_DB", data / "opencode" / "opencode.db")


def mcode_db(env=None) -> Path:
    env = env if env is not None else os.environ
    data = env_path(env, "MAVIS_DATA_DIR", Path.home() / ".minimax")
    return env_path(env, "MINIMAX_DATA_DIR", data) / "v2" / "sqlite" / "runtime-state.sqlite"


def tool_bin(app) -> str:
    """The program of a harness, `<APP>_BIN` overriding it (tests)."""
    program = {"claude-code": "claude", "codex": "codex", "opencode": "opencode"}[app]
    return os.environ.get(f"{program.upper()}_BIN", program)


def read_only(db: Path):
    return sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=2)


# ---- reading session files

def clean_text(text):
    """A stored name trimmed, or None when it is not a string or empty."""
    if not isinstance(text, str):
        return None
    return text.strip() or None


def one_line(text, limit=TITLE_CHARS):
    """`text` on one line, at most `limit` characters, or None when empty."""
    if not isinstance(text, str):
        return None
    line = " ".join(text.split())
    if not line:
        return None
    return line if len(line) <= limit else line[:limit - 1].rstrip() + "…"


def head_and_tail(path: Path, size: int):
    """The records of the first and the last HEAD_BYTES of a JSONL file (all of it when it is small)."""
    with path.open("rb") as fh:
        head = fh.read(HEAD_BYTES)
        if size <= HEAD_BYTES:
            records = json_records(head, cut_start=False, cut_end=False)
            return records, records
        fh.seek(max(HEAD_BYTES, size - TAIL_BYTES))
        tail = fh.read()
    return json_records(head, cut_start=False, cut_end=True), json_records(tail, cut_start=True, cut_end=False)


def json_records(data: bytes, cut_start: bool, cut_end: bool) -> list:
    """The JSON objects of the lines in `data`; a line cut by the window's edge is left out."""
    lines = data.split(b"\n")
    if cut_start:
        lines = lines[1:]
    if cut_end:
        lines = lines[:-1]
    records = []
    for line in lines:
        if not line.strip():
            continue
        try:
            record = json.loads(line)
        except ValueError:
            continue
        if isinstance(record, dict):
            records.append(record)
    return records


def last_line_with(path: Path, marker: bytes):
    """The JSON object of the last line of `path` that contains `marker`, or None."""
    data = path.read_bytes()
    at = data.rfind(marker)
    while at >= 0:
        start = data.rfind(b"\n", 0, at) + 1
        end = data.find(b"\n", at)
        try:
            record = json.loads(data[start:end if end >= 0 else len(data)])
            if isinstance(record, dict):
                return record
        except ValueError:
            pass
        at = data.rfind(marker, 0, start)
    return None


def text_of(content):
    """The text of a message's content: a string, or the text blocks of a list."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(b.get("text") for b in content if isinstance(b, dict) and isinstance(b.get("text"), str))
    return None


def file_key(*paths):
    """What says a file changed: size and mtime of each path (missing = -1)."""
    key = []
    for path in paths:
        try:
            st = path.stat()
            key += [st.st_size, st.st_mtime_ns]
        except OSError:
            key += [-1, -1]
    return key


def claude_info(path: Path) -> dict:
    """What a Claude transcript says of its session (as Claude's own session list reads it: the head and the tail)."""
    head, tail = head_and_tail(path, path.stat().st_size)
    entrypoint = next((r["entrypoint"] for r in head if isinstance(r.get("entrypoint"), str)), None)
    if entrypoint is None:
        entrypoint = next((r["entrypoint"] for r in reversed(tail) if isinstance(r.get("entrypoint"), str)), None)
    first = next((r for r in head if "parentUuid" in r), {})
    hidden = entrypoint in CLAUDE_HIDDEN_ENTRYPOINTS or first.get("sessionKind") in CLAUDE_HIDDEN_KINDS
    cwd = next((r["cwd"] for r in head if isinstance(r.get("cwd"), str)), None)
    prompt = None
    for r in head:
        if r.get("type") != "user" or r.get("isMeta") or r.get("isSidechain"):
            continue
        text = text_of((r.get("message") or {}).get("content"))
        if text and text.strip() and not text.lstrip().startswith("<"):  # not a command or its output
            prompt = one_line(text)
            break
    name = None
    titled = [r for r in tail if r.get("type") == "custom-title" and isinstance(r.get("customTitle"), str)]
    if titled:
        name = titled[-1]["customTitle"].strip() or None  # an empty title clears the name
    else:
        sidecar = read_json(path.parent / path.stem / "custom-title.json")
        if isinstance(sidecar, dict) and isinstance(sidecar.get("customTitle"), str):
            name = sidecar["customTitle"].strip() or None
    auto = next((r["aiTitle"] for r in reversed(tail) if r.get("type") == "ai-title" and isinstance(r.get("aiTitle"), str)), None)
    has_user = any(r.get("type") == "user" for r in head) or bool(name or auto)
    return {"id": path.stem, "cwd": cwd, "name": name, "auto": auto, "prompt": prompt,
            "hidden": hidden, "empty": not has_user, "archived_at": claude_archived(path, head, tail)}


def claude_archive_path(transcript: Path) -> Path:
    return transcript.parent / transcript.stem / "archived.json"


def parse_time(text):
    """Epoch seconds of an ISO time, or None."""
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp()
    except (AttributeError, ValueError):
        return None


def claude_archived(path: Path, head, tail):
    """When Claude's own archive (`<id>/archived.json` {archived, at, by}) archived the session, or None when it is not
    archived; a prompt typed after `at` unarchives it, as Claude reads it."""
    data = read_json(claude_archive_path(path))
    if not isinstance(data, dict) or data.get("archived") is not True:
        return None
    at = parse_time(data.get("at"))
    if at is None:
        return None
    for r in [*head, *tail]:
        if r.get("type") != "user" or r.get("isMeta"):
            continue
        text = text_of((r.get("message") or {}).get("content"))
        when = parse_time(r.get("timestamp"))
        if text and not text.lstrip().startswith("<") and when is not None and when > at:
            return None
    return at


def qwen_info(path: Path) -> dict:
    """What a Qwen Code chat says of its session (getSessionTitle: the last custom_title record, else the sidecar)."""
    head, _tail = head_and_tail(path, path.stat().st_size)
    first = head[0] if head else {}
    prompt = None
    for r in head:
        if r.get("type") == "user":
            parts = (r.get("message") or {}).get("parts")
            text = text_of(parts) if isinstance(parts, list) else None
            if text and text.strip():
                prompt = one_line(text)
                break
    name = auto = None
    record = last_line_with(path, b'"subtype":"custom_title"')
    payload = (record or {}).get("systemPayload") or {}
    title = payload.get("customTitle") if isinstance(payload.get("customTitle"), str) else None
    if title and title.strip():
        if payload.get("titleSource") == "auto":
            auto = title.strip()
        else:
            name = title.strip()
    else:
        sidecar = read_json(path.with_name(f"{path.stem}.title.json"))
        if isinstance(sidecar, dict) and sidecar.get("version") == 1 and isinstance(sidecar.get("displayName"), str):
            shown = sidecar["displayName"].strip() or None
            source = sidecar.get("source")
            if source == "manual":
                name = shown
            elif source == "auto":
                auto = shown
            elif source == "prompt" and not prompt:
                prompt = one_line(shown)
    has_user = any(r.get("type") == "user" for r in head) or bool(name or auto)
    return {"id": first.get("sessionId") or path.stem, "cwd": first.get("cwd"), "name": name, "auto": auto,
            "prompt": prompt, "hidden": False, "empty": not has_user}


def pi_info(path: Path) -> dict:
    """What a pi session file says of its session: the header, the last session_info name, the first prompt."""
    header, name, prompt, has_user = None, None, None, False
    with path.open("rb") as fh:
        for raw in fh:
            if header is None:
                try:
                    header = json.loads(raw)
                except ValueError:
                    break
                if not isinstance(header, dict) or header.get("type") != "session":
                    header = None
                    break
                continue
            if b'"session_info"' in raw or (prompt is None and b'"user"' in raw):
                try:
                    record = json.loads(raw)
                except ValueError:
                    continue
                if not isinstance(record, dict):
                    continue
                if record.get("type") == "session_info":
                    name = clean_text(record.get("name"))
                elif prompt is None and record.get("type") == "message":
                    message = record.get("message") or {}
                    if message.get("role") == "user":
                        has_user = True
                        prompt = one_line(text_of(message.get("content")))
    if header is None:
        return {"hidden": True}
    return {"id": header.get("id"), "cwd": header.get("cwd"), "name": name, "auto": None, "prompt": prompt,
            "hidden": not header.get("id"), "empty": not (has_user or name)}


class FileIndex:
    """The size+mtime cache of what session files say (`ai_env/sessions/index.json`)."""

    def __init__(self, path: Path):
        self.path = path
        data = read_json(path)
        ok = isinstance(data, dict) and data.get("version") == INDEX_VERSION and isinstance(data.get("files"), dict)
        self.old = data["files"] if ok else {}
        self.files = {}

    def info(self, path: Path, reader, *extra: Path):
        key = file_key(path, *extra)
        cached = self.old.get(str(path))
        if isinstance(cached, dict) and cached.get("key") == key:
            info = cached.get("info")
        else:
            try:
                info = reader(path)
            except OSError:
                return None
        self.files[str(path)] = {"key": key, "info": info}
        return info

    def save(self, seen_all: bool):
        """Writes the cache when it changed; `seen_all` = every store was read, so entries not seen are gone."""
        files = self.files if seen_all else {**self.old, **self.files}
        if files != self.old:
            write_json(self.path, {"version": INDEX_VERSION, "files": files})


def found_from(app, info, path: Path, **extra) -> Found | None:
    if not isinstance(info, dict) or info.get("hidden") or not info.get("id"):
        return None
    try:
        updated = path.stat().st_mtime
    except OSError:
        return None
    return Found(app, info["id"], info.get("cwd"), info.get("name"), info.get("auto"), info.get("prompt"), updated,
                 empty=bool(info.get("empty")), **extra)


def claude_found(index: FileIndex) -> list:
    out = []
    for config in claude_config_dirs():
        for path in (config / "projects").glob("*/*.jsonl"):
            info = index.info(path, claude_info, path.parent / path.stem / "custom-title.json", claude_archive_path(path))
            at = (info or {}).get("archived_at")
            item = found_from("claude-code", info, path, config_dir=str(config), archived=at is not None, archived_at=at)
            if item:
                out.append(item)
    return out


def qwen_chats(env=None) -> list:
    """Every Qwen chat, active (`chats/`) and archived (`chats/archive/`)."""
    paths = [*qwen_home(env).glob("projects/*/chats/*.jsonl"), *qwen_home(env).glob("projects/*/chats/archive/*.jsonl")]
    return [p for p in paths if "." not in p.stem]


def qwen_archived_at(path: Path):
    """When an archived chat was archived: the time Qwen wrote its archive generation (`<chats>/<id>.jsonl.archive-generation`)."""
    try:
        return (path.parent.parent / f"{path.name}.archive-generation").stat().st_mtime
    except OSError:
        return None


def qwen_found(index: FileIndex) -> list:
    out = []
    for path in qwen_chats():
        archived = path.parent.name == "archive"
        item = found_from("qwen", index.info(path, qwen_info, path.with_name(f"{path.stem}.title.json")), path,
                          archived=archived, archived_at=qwen_archived_at(path) if archived else None)
        if item:
            out.append(item)
    return out


def pi_found(index: FileIndex) -> list:
    out = []
    for path in pi_sessions_dir().glob("*/*.jsonl"):
        item = found_from("pi", index.info(path, pi_info), path)
        if item:
            out.append(item)
    return out


def codex_found() -> list:
    db = codex_db()
    if not db.is_file():
        return []
    with read_only(db) as conn:
        rows = conn.execute("SELECT id, cwd, name, title, first_user_message, updated_at, archived, source, thread_source,"
                            " archived_at FROM threads").fetchall()
    out = []
    for sid, cwd, name, title, first, updated, archived, source, thread_source, archived_at in rows:
        if source not in CODEX_SOURCES or thread_source not in (None, "user"):
            continue
        prompt = one_line(first)
        auto = one_line(title)
        out.append(Found("codex", sid, cwd or None, (name or "").strip() or None,
                         auto if auto != prompt else None, prompt, float(updated or 0), archived=bool(archived),
                         archived_at=float(archived_at) if archived_at else None, empty=not (prompt or auto or name)))
    return out


def opencode_found() -> list:
    db = opencode_db()
    if not db.is_file():
        return []
    with read_only(db) as conn:
        rows = conn.execute("SELECT id, directory, title, time_updated, time_archived,"
                            " NOT EXISTS (SELECT 1 FROM message WHERE message.session_id = session.id)"
                            " FROM session WHERE parent_id IS NULL").fetchall()
    out = []
    for sid, cwd, title, updated, archived, empty in rows:
        default = bool(OPENCODE_DEFAULT_TITLE.match(title or ""))  # "New session - <time>": shown, but not as its title
        out.append(Found("opencode", sid, cwd or None, None, None if default else one_line(title),
                         one_line(title) if default else None, (updated or 0) / 1000, archived=bool(archived),
                         archived_at=archived / 1000 if archived else None, empty=bool(empty)))
    return out


def mcode_rows(where="", params=(), env=None):
    db = mcode_db(env)
    if not db.is_file():
        return []
    with read_only(db) as conn:
        return conn.execute("SELECT session_id, workspace_dir, title, updated_at_ms, extra_data_json FROM local_runtime_sessions"
                            " WHERE parent_session_id IS NULL AND session_kind = 'conversation' AND visibility = 'visible'"
                            + where, params).fetchall()


def mcode_name(title, extra_json):
    """MiniMax keeps one title; it is a name when its `titleSource` is `manual` (also a title given at creation)."""
    try:
        extra = json.loads(extra_json or "{}")
    except ValueError:
        extra = {}
    source = extra.get("titleSource") if isinstance(extra, dict) else None
    return clean_text(title) if source == "manual" else None


def mcode_found() -> list:
    out = []
    for sid, cwd, title, updated, extra in mcode_rows():
        name = mcode_name(title, extra)
        out.append(Found("mcode", sid, cwd or None, name, None if name else one_line(title), None, (updated or 0) / 1000,
                         empty=not clean_text(title)))
    return out


# ---- what Herdr knows: open sessions, our archive

def open_sessions(root: Path) -> dict:
    """{(app, session id): terminal address} from every profile's snapshot."""
    out = {}
    for path in sorted((root / "sessions").glob("*.json")):
        if path.name in ("index.json", "archive.json"):
            continue
        data = read_json(path)
        terminals = data.get("terminals") if isinstance(data, dict) else None
        for address, entry in (terminals or {}).items():
            if isinstance(entry, dict) and entry.get("session") and entry.get("app"):
                out.setdefault((entry["app"], entry["session"]), address)
    return out


def archive_file(root: Path) -> Path:
    return root / "sessions" / "archive.json"


def our_archive(root: Path) -> dict:
    data = read_json(archive_file(root))
    return data if isinstance(data, dict) else {}


def same_dir(a, b) -> bool:
    if not a or not b:
        return False
    return os.path.normpath(os.path.expanduser(a)) == os.path.normpath(os.path.expanduser(b))


def resume_line(found: Found):
    config = found.config_dir
    if config and same_dir(config, str(Path.home() / ".claude")):
        config = None
    return resume_command({"app": found.app, "argv": [], "cwd": found.cwd, "session": found.id, "config_dir": config,
                           "env": {}})


def session_of(found: Found, opened: dict, archive: dict) -> Session:
    is_open = opened.get((found.app, found.id))
    native = found.app in NATIVE_ARCHIVE
    # Entries in our archive.json written before a harness's own archive was used still count.
    archived = bool(found.archived) or found.id in (archive.get(found.app) or {})
    title = found.name or (EMPTY_TITLE if found.empty else found.auto or found.prompt or found.id[:8])
    can = {"rename": found.app in LIVE_RENAME if is_open else found.app in CLOSED_RENAME,
           "delete": not is_open and found.app not in NO_DELETE}
    return Session(found.app, found.id, one_line(title) or found.id[:8], found.name, found.cwd, found.updated,
                   found.config_dir, archived, "native" if native else "ours", is_open, can, resume_line(found), found.empty)


def collect(root: Path, apps=APPS, cwd=None, config_dir=None) -> list:
    """[(Found, Session)] of every session of `apps`, newest first (`cwd` keeps one folder's, `config_dir` one Claude
    config dir's)."""
    index = FileIndex(root / "sessions" / "index.json")
    readers = {"claude-code": lambda: claude_found(index), "qwen": lambda: qwen_found(index), "pi": lambda: pi_found(index),
               "codex": codex_found, "opencode": opencode_found, "mcode": mcode_found}
    found = []
    for app in apps:
        try:
            found += readers[app]()
        except (OSError, sqlite3.Error) as e:
            print(f"sessions: {app}'s store could not be read: {e}", file=sys.stderr)
    index.save(seen_all=set(apps) >= {"claude-code", "qwen", "pi"})
    if cwd:
        found = [f for f in found if same_dir(f.cwd, cwd)]
    if config_dir:
        found = [f for f in found if f.app != "claude-code" or same_dir(f.config_dir, config_dir)]
    opened, archive = open_sessions(root), our_archive(root)
    pairs = [(f, session_of(f, opened, archive)) for f in found]
    pairs.sort(key=lambda pair: pair[1].updated, reverse=True)
    return pairs


def list_sessions(root: Path, apps=APPS, cwd=None, config_dir=None) -> list:
    """Every session of `apps` as Session items, newest first."""
    return [session for _found, session in collect(root, apps, cwd, config_dir)]


# ---- prune

def prune_candidates(root: Path, apps=APPS, cwd=None, days=PRUNE_DAYS, now=None) -> list:
    """[(Session, reason)] of the sessions prune would delete: not open, and empty ("empty") or archived with no activity
    for `days` days ("archived-old"; the archive time when known, else the last update)."""
    now = time.time() if now is None else now
    ours = our_archive(root)
    out = []
    for found, session in collect(root, apps, cwd):
        if session.open:
            continue
        if session.empty:
            out.append((session, "empty"))
        elif session.archived:
            at = found.archived_at
            if at is None and isinstance((ours.get(found.app) or {}).get(found.id), (int, float)):
                at = float(ours[found.app][found.id])
            if now - (at if at is not None else session.updated) > days * 86400:
                out.append((session, "archived-old"))
    return out


def prune(root: Path, apps=APPS, cwd=None, days=PRUNE_DAYS, confirmed=False) -> dict:
    """Without `confirmed`: the candidates and counts, nothing changed. With it: each deletable candidate goes through
    `delete` (the harness's own delete, else our trash)."""
    candidates = prune_candidates(root, apps, cwd, days)
    if not confirmed:
        counts = {"empty": 0, "archived-old": 0, "skipped": 0}
        items = []
        for session, reason in candidates:
            can_delete = bool(session.can.get("delete"))
            counts[reason if can_delete else "skipped"] += 1
            items.append({"app": session.app, "id": session.id, "title": session.title, "reason": reason,
                          "updated": session.updated, "cwd": session.cwd, "config_dir": session.config_dir, "can_delete": can_delete})
        return {"candidates": items, "counts": counts}
    deleted, skipped, failed = 0, 0, []
    for session, _reason in candidates:
        if not session.can.get("delete"):
            skipped += 1
            continue
        try:
            delete(root, session.app, session.id, session.config_dir, confirmed=True)
            deleted += 1
        except (SessionError, OSError) as e:
            failed.append({"app": session.app, "id": session.id, "error": str(e)})
    return {"deleted": deleted, "skipped": skipped, "failed": failed}


# ---- one session by id

def check_id(session_id) -> str:
    if not isinstance(session_id, str) or not SESSION_ID.match(session_id):
        raise SessionError(f"not a session id: {session_id!r}")
    return session_id


def claude_transcript_path(session_id, config_dir=None) -> tuple:
    """(transcript, config dir) of a Claude session."""
    dirs = [Path(config_dir).expanduser()] if config_dir else claude_config_dirs()
    for config in dirs:
        for path in (config / "projects").glob(f"*/{session_id}.jsonl"):
            return path, config
    raise SessionError(f"no Claude Code session {session_id}" + (f" in {config_dir}" if config_dir else ""))


def qwen_chat_path(session_id, env=None) -> Path:
    """The chat of a Qwen session, active or archived."""
    for pattern in (f"projects/*/chats/{session_id}.jsonl", f"projects/*/chats/archive/{session_id}.jsonl"):
        for path in qwen_home(env).glob(pattern):
            return path
    raise SessionError(f"no Qwen Code session {session_id}")


def pi_session_path(session_id, env=None) -> Path:
    for path in pi_sessions_dir(env).glob(f"*/*_{session_id}.jsonl"):
        return path
    raise SessionError(f"no pi session {session_id}")


def session_name(entry):
    """The manual name of a snapshot entry's session, or None (no session, no name, or a store that cannot be read)."""
    app, sid, env = entry.get("app"), entry.get("session"), entry.get("env") or {}
    if not sid or not SESSION_ID.match(str(sid)):
        return None
    try:
        if app == "claude-code":
            return claude_info(claude_transcript_path(sid, entry.get("config_dir"))[0]).get("name")
        if app == "qwen":
            return qwen_info(qwen_chat_path(sid, env)).get("name")
        if app == "pi":
            return pi_info(pi_session_path(sid, env)).get("name")
        if app == "codex":
            db = codex_db(env)
            if db.is_file():
                with read_only(db) as conn:
                    row = conn.execute("SELECT name FROM threads WHERE id = ?", (sid,)).fetchone()
                return clean_text(row[0]) if row else None
        if app == "mcode":
            row = next(iter(mcode_rows(" AND session_id = ?", (sid,), env)), None)
            return mcode_name(row[2], row[4]) if row else None
    except (SessionError, OSError, sqlite3.Error, ValueError):
        pass
    return None


def refuse_open(root: Path, app, session_id, doing):
    address = open_sessions(root).get((app, session_id))
    if address:
        raise SessionError(f"the session is open in terminal {address}: close it before you {doing} it")


def run_tool(argv, cwd=None, env=None, timeout=TOOL_TIMEOUT) -> str:
    """Runs a harness's command; its error text (or its exit code) becomes a SessionError."""
    try:
        res = subprocess.run(argv, capture_output=True, text=True, timeout=timeout, cwd=cwd, env=env,
                             stdin=subprocess.DEVNULL)
    except FileNotFoundError:
        raise SessionError(f"{argv[0]} is not installed") from None
    except subprocess.TimeoutExpired:
        raise SessionError(f"{Path(argv[0]).name} did not finish in {timeout} s") from None
    if res.returncode != 0:
        lines = [l for l in (res.stderr or res.stdout or "").splitlines() if l.strip() and "PATH aliases" not in l]
        raise SessionError(lines[-1].strip() if lines else f"{Path(argv[0]).name} exited with {res.returncode}")
    return res.stdout


# ---- rename

def clean_name(app, name) -> str:
    """The name without control characters, trimmed; refused when empty or longer than the harness keeps."""
    text = "".join(ch for ch in str(name) if unicodedata.category(ch) != "Cc").strip()
    if not text:
        raise SessionError("the name is empty")
    limit = NAME_LIMIT.get(app)
    if limit and len(text) > limit:
        raise SessionError(f"{app} keeps names of up to {limit} characters, this one has {len(text)}")
    return text


def rename_live(terminal, app, name) -> dict:
    """Types the agent's own rename command into its terminal (never with --force: a question on screen is not answered)."""
    if app not in LIVE_RENAME:
        raise SessionError(f"{app} cannot be renamed while it runs")
    command, idle_only = LIVE_RENAME[app]
    if idle_only:
        # `hc send --if idle` would refuse `done` (finished, not looked at yet), the usual state right after a turn.
        detail = hc_json("get", terminal)
        if not isinstance(detail, dict):
            raise SessionError(f"terminal {terminal} does not answer")
        state = (detail.get("status") or {}).get("state")
        if state not in IDLE_STATES:
            raise SessionError(f"the agent is busy ({state or 'no status'}): rename it when it is idle")
    argv = [hc_bin(), "send", terminal, f"{command} {name}"]
    try:
        res = subprocess.run(argv, capture_output=True, text=True, timeout=SEND_TIMEOUT, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        raise SessionError("a draft is in the prompt") from None
    except FileNotFoundError:
        raise SessionError(f"{argv[0]} is not installed") from None
    if res.returncode != 0:
        reason = (res.stderr or res.stdout or "").strip() or f"hc send exited with {res.returncode}"
        raise SessionError(reason.splitlines()[-1])
    return {"ok": True, "name": name}


def claude_env(config: Path) -> dict:
    """The environment of a `claude -p` run that renames: not a child of this terminal or of another Claude session."""
    env = {k: v for k, v in os.environ.items()
           if k not in ("HC_TERMINAL_ID", "CLAUDECODE", "CLAUDE_PID") and not k.startswith("CLAUDE_CODE_")}
    env["CLAUDE_CONFIG_DIR"] = str(config)
    return env


def rename_claude(session_id, name, config_dir=None) -> str:
    """`claude -p --bare --resume <id> "/rename <name>"`: Claude runs its own command locally (no model turn, no hooks)."""
    path, config = claude_transcript_path(session_id, config_dir)
    cwd = claude_info(path).get("cwd")
    run_tool([tool_bin("claude-code"), "-p", "--bare", "--resume", session_id, f"/rename {name}"],
             cwd=cwd if cwd and Path(cwd).is_dir() else str(Path.home()), env=claude_env(config))
    return claude_info(path).get("name") or name


def iso_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def append_line(path: Path, record: dict) -> None:
    data = json.dumps(record, ensure_ascii=False, separators=(",", ":"))
    with path.open("rb+") as fh:
        fh.seek(0, os.SEEK_END)
        if fh.tell():
            fh.seek(-1, os.SEEK_END)
            if fh.read(1) != b"\n":
                data = "\n" + data
        fh.write((data + "\n").encode())


def rename_qwen(session_id, name) -> str:
    """What Qwen's renameSession writes: a `custom_title` system record (manual) and the `<id>.title.json` sidecar."""
    path = qwen_chat_path(session_id)
    head, tail = head_and_tail(path, path.stat().st_size)
    if not head:
        raise SessionError(f"the Qwen Code session {session_id} has no records")
    raw_head = path.open("rb").read(HEAD_BYTES).decode(errors="replace")
    if any(marker in raw_head for marker in QWEN_MANAGED_MARKERS):
        raise SessionError("this Qwen Code session is managed by a daemon: rename it in Qwen Code")
    conversation = [r for r in tail if r.get("uuid") and (r.get("type") != "system" or not r.get("subtype"))]
    record = {"uuid": str(uuid.uuid4()), "parentUuid": conversation[-1]["uuid"] if conversation else None,
              "sessionId": session_id, "timestamp": iso_now(), "type": "system", "subtype": "custom_title",
              "cwd": head[0].get("cwd"), "version": head[0].get("version"),
              "systemPayload": {"customTitle": name, "titleSource": "manual"}}
    append_line(path, record)
    sidecar = path.with_name(f"{session_id}.title.json")
    tmp = sidecar.with_name(f"{sidecar.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps({"version": 1, "displayName": name, "source": "manual", "updatedAt": iso_now()},
                              indent=2, ensure_ascii=False) + "\n")
    os.chmod(tmp, 0o600)
    os.replace(tmp, sidecar)
    return name


def rename_pi(session_id, name) -> str:
    """Appends a `session_info` entry (pi's docs/session-format.md) as a child of the session's last entry."""
    path = pi_session_path(session_id)
    ids, last = set(), None
    with path.open("rb") as fh:
        for raw in fh:
            try:
                record = json.loads(raw)
            except ValueError:
                continue
            if isinstance(record, dict) and record.get("type") != "session" and record.get("id"):
                ids.add(record["id"])
                last = record["id"]
    entry_id = secrets.token_hex(4)
    while entry_id in ids:
        entry_id = secrets.token_hex(4)
    append_line(path, {"type": "session_info", "id": entry_id, "parentId": last, "timestamp": iso_now(), "name": name})
    return name


def rename_codex(session_id, name) -> str:
    """Codex's app-server `thread/name/set` (JSON-RPC over stdio; no login needed)."""
    try:
        proc = subprocess.Popen([tool_bin("codex"), "app-server"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL)
    except FileNotFoundError:
        raise SessionError("codex is not installed") from None
    try:
        messages = ({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                     "params": {"clientInfo": {"name": "ai-env-sessions", "version": "1"}}},
                    {"jsonrpc": "2.0", "method": "initialized"},
                    {"jsonrpc": "2.0", "id": 2, "method": "thread/name/set", "params": {"threadId": session_id, "name": name}})
        proc.stdin.write(b"".join(json.dumps(m).encode() + b"\n" for m in messages))
        proc.stdin.flush()
        answer = rpc_answer(proc.stdout.fileno(), 2, time.monotonic() + TOOL_TIMEOUT)
        if answer.get("error"):
            error = answer["error"]
            raise SessionError(f"codex: {error.get('message') if isinstance(error, dict) else error}")
        return name
    finally:
        try:
            proc.stdin.close()
            proc.wait(5)
        except (OSError, subprocess.TimeoutExpired):
            proc.kill()
            proc.wait()


def rpc_answer(fd, request_id, deadline) -> dict:
    """The JSON-RPC answer to `request_id` read from `fd`."""
    def answer(line):
        try:
            data = json.loads(line)
        except ValueError:
            return None
        return data if isinstance(data, dict) and data.get("id") == request_id else None
    return first_line(fd, answer, deadline, "codex app-server")


def first_line(fd, match, deadline, who):
    """The first `match(line)` that is not None among the lines a program writes to `fd` (raw reads: a buffered reader
    would hide lines from select)."""
    pending = b""
    while time.monotonic() < deadline:
        ready, _, _ = select.select([fd], [], [], 1)
        if not ready:
            continue
        chunk = os.read(fd, 65536)
        if not chunk:
            raise SessionError(f"{who} ended without an answer")
        pending += chunk
        *lines, pending = pending.split(b"\n")
        for line in lines:
            found = match(line)
            if found is not None:
                return found
    raise SessionError(f"{who} did not answer in {TOOL_TIMEOUT} s")


def rename(root: Path, app, name, terminal=None, session_id=None, config_dir=None) -> dict:
    name = clean_name(app, name)
    if terminal:
        return rename_live(terminal, app, name)
    session_id = check_id(session_id)
    if app not in CLOSED_RENAME:
        raise SessionError(f"{app} keeps its names where they cannot be changed safely: rename it while it runs")
    address = open_sessions(root).get((app, session_id))
    if address:
        raise SessionError(f"the session is open in terminal {address}: rename it there (--terminal {address})")
    writers = {"claude-code": lambda: rename_claude(session_id, name, config_dir), "qwen": lambda: rename_qwen(session_id, name),
               "pi": lambda: rename_pi(session_id, name), "codex": lambda: rename_codex(session_id, name)}
    return {"ok": True, "name": writers[app]()}


# ---- archive, delete

def set_archived(root: Path, app, session_id, archived: bool, config_dir=None) -> dict:
    """Archives or unarchives with the harness's own archive where it has one, else in our archive.json. An entry our
    archive.json holds for a harness that has its own (written before it was used) is dropped: archive moves it to the
    harness, unarchive clears both."""
    session_id = check_id(session_id)
    if app in NATIVE_ARCHIVE:
        if archived or native_archived(app, session_id, config_dir) is not False:
            native_archive(app, session_id, archived, config_dir)
        drop_ours(root, app, session_id)
        return {"ok": True}
    data = our_archive(root)
    if archived:
        data.setdefault(app, {})[session_id] = int(time.time())
        write_json(archive_file(root), data)
    else:
        drop_ours(root, app, session_id)
    return {"ok": True}


def drop_ours(root: Path, app, session_id) -> None:
    data = our_archive(root)
    if session_id in (data.get(app) or {}):
        data[app].pop(session_id)
        if not data[app]:
            data.pop(app)
        write_json(archive_file(root), data)


def native_archived(app, session_id, config_dir=None):
    """Whether the harness's own archive holds the session (None = cannot tell: the archive call decides)."""
    try:
        if app == "claude-code":
            path, _config = claude_transcript_path(session_id, config_dir)
            return claude_info(path).get("archived_at") is not None
        if app == "qwen":
            return qwen_chat_path(session_id).parent.name == "archive"
        if app == "opencode":
            with read_only(opencode_db()) as conn:
                row = conn.execute("SELECT time_archived FROM session WHERE id = ?", (session_id,)).fetchone()
            return bool(row[0]) if row else None
    except (SessionError, OSError, sqlite3.Error):
        return None
    return None


def native_archive(app, session_id, archived: bool, config_dir=None) -> None:
    if app == "codex":
        run_tool([tool_bin("codex"), "archive" if archived else "unarchive", session_id])
    elif app == "claude-code":
        claude_set_archived(session_id, archived, config_dir)
    elif app == "qwen":
        qwen_set_archived(session_id, archived)
    elif app == "opencode":
        opencode_update(session_id, {"time": {"archived": int(time.time() * 1000) if archived else 0}})


def claude_set_archived(session_id, archived: bool, config_dir=None) -> None:
    """Writes `<project>/<id>/archived.json` as Claude's own archive does: {archived, at, by: "cli"}, 0600 in a 0700 folder."""
    path, _config = claude_transcript_path(session_id, config_dir)
    target = claude_archive_path(path)
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    tmp = target.with_name(f"{target.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps({"archived": archived, "at": iso_now(), "by": "cli"}, separators=(",", ":")))
    os.chmod(tmp, 0o600)
    os.replace(tmp, target)


def qwen_set_archived(session_id, archived: bool) -> None:
    """What Qwen's archiveSessions / unarchiveSessions do for a closed chat: under its lock
    (`<id>.jsonl.archive-generation.lock`), a new archive generation, then the chat and its sidecars move between
    `chats/` and `chats/archive/`."""
    path = qwen_chat_path(session_id)
    chats = path.parent.parent if path.parent.name == "archive" else path.parent
    active, stored = chats / f"{session_id}.jsonl", chats / "archive" / f"{session_id}.jsonl"
    if active.exists() and stored.exists():
        raise SessionError(f"Qwen Code holds session {session_id} both active and archived: resolve it in Qwen Code")
    if (stored if archived else active).exists():
        return  # already there
    head = path.open("rb").read(HEAD_BYTES).decode(errors="replace")
    if any(marker in head for marker in QWEN_MANAGED_MARKERS):
        raise SessionError("this Qwen Code session is managed by a daemon: archive it in Qwen Code")
    source, target = (chats, chats / "archive") if archived else (chats / "archive", chats)
    lock = Path(f"{active}.archive-generation.lock")
    try:
        lock.mkdir()
    except FileExistsError:
        raise SessionError("Qwen Code is changing this session now: try again") from None
    try:
        generation = Path(f"{active}.archive-generation")
        generation.write_text(str(uuid.uuid4()))
        os.chmod(generation, 0o600)
        target.mkdir(exist_ok=True)
        os.rename(source / f"{session_id}.jsonl", target / f"{session_id}.jsonl")
        for suffix in QWEN_SIDECARS:
            moving = source / f"{session_id}{suffix}"
            if moving.exists() and not (target / moving.name).exists():
                os.rename(moving, target / moving.name)
    finally:
        lock.rmdir()


def opencode_update(session_id, payload: dict) -> None:
    """opencode's own `session.update` (PATCH /session/<id>) through a short-lived `opencode serve` on 127.0.0.1."""
    username = os.environ.get("OPENCODE_SERVER_USERNAME") or "opencode"
    password = os.environ.get("OPENCODE_SERVER_PASSWORD") or secrets.token_urlsafe(24)
    env = {**os.environ, "OPENCODE_SERVER_PASSWORD": password, "OPENCODE_DISABLE_MODELS_FETCH": "1"}
    folder = Path(tempfile.mkdtemp(prefix="ai-env-opencode-"))  # an empty project for the server
    try:
        proc = subprocess.Popen([tool_bin("opencode"), "serve", "--pure", "--hostname", "127.0.0.1", "--port", "0"],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, env=env,
                                cwd=folder)
    except FileNotFoundError:
        shutil.rmtree(folder, ignore_errors=True)
        raise SessionError("opencode is not installed") from None
    try:
        def listening(line):
            found = re.search(rb"listening on (http://127\.0\.0\.1:\d+)", line)
            return found.group(1).decode() if found else None
        url = first_line(proc.stdout.fileno(), listening, time.monotonic() + TOOL_TIMEOUT, "opencode serve")
        token = b64encode(f"{username}:{password}".encode()).decode()
        request = urllib.request.Request(f"{url}/session/{session_id}", data=json.dumps(payload).encode(), method="PATCH",
                                         headers={"content-type": "application/json", "authorization": f"Basic {token}"})
        try:
            with urllib.request.urlopen(request, timeout=TOOL_TIMEOUT):
                pass
        except urllib.error.HTTPError as e:
            raise SessionError(f"opencode: {e.code} {e.read()[:200].decode(errors='replace')}") from None
        except (urllib.error.URLError, OSError) as e:
            raise SessionError(f"opencode serve did not take the request: {e}") from None
    finally:
        proc.terminate()
        try:
            proc.wait(5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        shutil.rmtree(folder, ignore_errors=True)


def session_files(app, session_id, config_dir=None) -> list:
    """The files and folders of a session that delete moves to our trash."""
    if app == "claude-code":
        path, _config = claude_transcript_path(session_id, config_dir)
        folder = path.parent / session_id
        return [path] + ([folder] if folder.is_dir() else [])
    if app == "qwen":
        path = qwen_chat_path(session_id)
        return sorted(p for p in path.parent.glob(f"{session_id}.*") if p.name.split(".", 1)[0] == session_id)
    if app == "pi":
        return [pi_session_path(session_id)]
    raise SessionError(f"{app} sessions cannot be deleted from here")


def delete(root: Path, app, session_id, config_dir=None, confirmed=False) -> dict:
    """Deletes a closed session: the harness's own command, else its files go to `ai_env/sessions/trash/<app>/<id>/`."""
    if not confirmed:
        raise SessionError("delete needs --confirmed")
    session_id = check_id(session_id)
    if app in NO_DELETE:
        raise SessionError(f"{app} sessions cannot be deleted from here")
    refuse_open(root, app, session_id, "delete")
    trash = None
    if app == "codex":
        run_tool([tool_bin("codex"), "delete", "--force", session_id])
    elif app == "opencode":
        run_tool([tool_bin("opencode"), "session", "delete", session_id])
    else:
        files = session_files(app, session_id, config_dir)
        trash = root / "sessions" / "trash" / app / session_id
        if trash.exists():
            trash = trash.with_name(f"{session_id}-{int(time.time())}")
        trash.mkdir(parents=True)
        moved = {}
        for path in files:
            shutil.move(str(path), str(trash / path.name))
            moved[path.name] = str(path)
        write_json(trash / "where.json", {"app": app, "id": session_id, "deleted": int(time.time()), "from": moved})
    drop_ours(root, app, session_id)
    return {"ok": True, "trash": str(trash) if trash else None}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="command", required=True)
    for name in ("snapshot", "restore"):
        p = sub.add_parser(name)
        p.add_argument("--home", required=True, help="the window's app home (appHome())")
        if name == "restore":
            p.add_argument("--dry-run", action="store_true")
            p.add_argument("--wait", type=float, default=60.0, help="seconds to wait for the core and the shells")
    p = sub.add_parser("list")
    p.add_argument("--home", help="the window's app home (accepted for symmetry; the state root is the main home's)")
    p.add_argument("--app", action="append", choices=APPS, help="only this agent's sessions (repeatable)")
    p.add_argument("--cwd", help="only the sessions whose folder is this one")
    p.add_argument("--config-dir", help="only this Claude config dir's Claude sessions")
    p = sub.add_parser("prune")
    p.add_argument("--home")
    p.add_argument("--app", action="append", choices=APPS, help="only this agent's sessions (repeatable)")
    p.add_argument("--cwd", help="only the sessions whose folder is this one")
    p.add_argument("--days", type=float, default=PRUNE_DAYS, help="archived sessions idle this long go (default 90)")
    p.add_argument("--confirmed", action="store_true", help="delete; without it only the candidates are printed")
    p = sub.add_parser("rename")
    p.add_argument("--home")
    p.add_argument("--app", required=True, choices=APPS)
    target = p.add_mutually_exclusive_group(required=True)
    target.add_argument("--terminal", help="the terminal of an open session: renamed live")
    target.add_argument("--id", help="a closed session")
    p.add_argument("--config-dir")
    p.add_argument("--name", required=True)
    for name in ("archive", "unarchive", "delete"):
        p = sub.add_parser(name)
        p.add_argument("--home")
        p.add_argument("--app", required=True, choices=APPS)
        p.add_argument("--id", required=True)
        p.add_argument("--config-dir", help="Claude's config dir of the session (else every one is searched)")
        if name == "delete":
            p.add_argument("--confirmed", action="store_true", help="given only by the confirmation's OK")
    args = ap.parse_args(argv)
    root = state_root()
    try:
        if args.command == "snapshot":
            out = snapshot(Path(args.home).expanduser(), root)
        elif args.command == "restore":
            out = restore(Path(args.home).expanduser(), root, args.dry_run, args.wait)
        elif args.command == "list":
            sessions = list_sessions(root, tuple(args.app or APPS), args.cwd, args.config_dir)
            out = {"sessions": [asdict(s) for s in sessions]}
        elif args.command == "prune":
            out = prune(root, tuple(args.app or APPS), args.cwd, args.days, args.confirmed)
        elif args.command == "rename":
            out = rename(root, args.app, args.name, args.terminal, args.id, args.config_dir)
        elif args.command in ("archive", "unarchive"):
            out = set_archived(root, args.app, args.id, args.command == "archive", args.config_dir)
        else:
            out = delete(root, args.app, args.id, args.config_dir, args.confirmed)
    except SessionError as e:
        print(f"sessions: {e}", file=sys.stderr)
        return 1
    print(json.dumps(out, ensure_ascii=False))
    return 0 if out.get("ok", True) else 1

if __name__ == "__main__":
    sys.exit(main())
