"""Tests of the repo-root install-tools.sh and tools.json (ade/herdr/docs/remote.md, "Tools").
Run: python3 -m unittest tests.install_tools_test (from ade/herdr).

The real tools.json is used; every release asset it names is faked from local files (file:// download and API
bases), with its checksum file or GitHub digest; the tools on PATH are stub scripts printing a version; HOME and
TMPDIR are temp folders. No network, nothing real under ~/.local or ~/.config is read or written."""
import gzip
import hashlib
import io
import json
import os
import shutil
import stat
import subprocess
import tarfile
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPT = REPO_ROOT / "install-tools.sh"
TOOLS = {t["id"]: t for t in json.loads((REPO_ROOT / "tools.json").read_text())["tools"]}
BASH = shutil.which("bash")
GIT = shutil.which("git")


def version_line(name: str, version: str) -> str:
    """What the stub of NAME prints for its version, in the shape the real tool prints it."""
    return {"lazygit": f"commit=abc, build date=x, version={version}, os=linux",
            "tmux": f"tmux {version}", "nvim": f"NVIM v{version}\nBuild type: Release",
            "git": f"git version {version}", "python3": f"Python {version}", "jq": f"jq-{version}"}.get(name, f"{name} {version}")


def stub(name: str, version: str, log: Path | None = None) -> str:
    logging = f'echo "{name} $*" >> "{log}"\n' if log else ""
    return f'#!/bin/sh\n{logging}case "$1" in -V|--version) printf "%s\\n" "{version_line(name, version)}";; esac\nexit 0\n'


def executable(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


def tar_gz(members: dict[str, str]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for name, text in members.items():
            data = text.encode()
            info = tarfile.TarInfo(name)
            info.size, info.mode = len(data), 0o755
            tar.addfile(info, io.BytesIO(data))
    return buf.getvalue()


class ToolsCase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.home, self.sysbin, self.dl, self.api = (self.root / n for n in ("home", "sysbin", "dl", "api"))
        self.tmpdir, self.log = self.root / "tmp", self.root / "log"
        for folder in (self.home, self.sysbin, self.dl, self.api, self.tmpdir):
            folder.mkdir()
        self.bin, self.opt = self.home / ".local/bin", self.home / ".local/opt"
        for name, version in (("hc", "0.1.23"), ("git", "2.53.0"), ("python3", "3.12.1"), ("jq", "1.8.1")):
            executable(self.sysbin / name, stub(name, version))
        self.starter = self.make_starter()
        self.env = {"HOME": str(self.home), "PATH": os.environ["PATH"], "TMPDIR": str(self.tmpdir),
                    "TOOLS_PATH": f"{self.sysbin}:{self.bin}", "TOOLS_ARCH": "x86_64",
                    "TOOLS_DOWNLOAD_BASE": self.dl.as_uri(), "TOOLS_API_BASE": self.api.as_uri(),
                    "TOOLS_PYPI_BASE": (self.root / "pypi").as_uri(), "TOOLS_LAZYVIM_STARTER": str(self.starter),
                    "NVIM_LOG": str(self.log), "PYTHONDONTWRITEBYTECODE": "1"}
        self.publish_all()

    # ---- fake releases

    def make_starter(self) -> Path:
        starter = self.root / "starter"
        (starter / "lua/config").mkdir(parents=True)
        (starter / "lua/config/lazy.lua").write_text("-- LazyVim\n")
        (starter / "init.lua").write_text('require("config.lazy")\n')
        git = [GIT, "-C", str(starter), "-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main"]
        for args in (["init", "-q"], ["add", "."], ["commit", "-qm", "starter"]):
            subprocess.run([*git, *args], check=True, capture_output=True, env={"PATH": os.environ["PATH"], "HOME": str(self.root)})
        return starter

    def publish_all(self, arch: str = "x86_64"):
        for tool in TOOLS.values():
            for part in tool.get("parts", []):
                self.publish(part, arch)

    def publish(self, part: dict, arch: str, corrupt: bool = False):
        """Put PART's asset, its checksum file (or GitHub release JSON with the digest) under the fake bases."""
        version, repo = part["version"], part["repo"]
        tag = part["tag"].replace("{version}", version)
        asset = part["asset"][arch].replace("{version}", version)
        bins = {member: stub(name, version, self.log if name == "nvim" else None) for name, member in part["bins"].items()}
        if part["layout"] == "tar-bin":
            data = tar_gz(bins)
        elif part["layout"] == "tar-folder":
            top = asset.removesuffix(".tar.gz")
            data = tar_gz({f"{top}/{m}": text for m, text in bins.items()} | {f"{top}/LICENSE": "x"})
        else:
            data = gzip.compress(next(iter(bins.values())).encode())
        folder = self.dl / repo / "releases/download" / tag
        folder.mkdir(parents=True, exist_ok=True)
        (folder / asset).write_bytes(data)
        sha = hashlib.sha256(b"other" if corrupt else data).hexdigest()
        checksum = part["checksum"]
        if "file" in checksum:
            name = checksum["file"].replace("{version}", version).replace("{asset}", asset)
            (folder / name).write_text(f"{'0' * 64}  other.tar.gz\n{sha}  {asset}\n")
        else:
            release = self.api / "repos" / repo / "releases/tags" / tag
            release.parent.mkdir(parents=True, exist_ok=True)
            release.write_text(json.dumps({"tag_name": tag, "assets": [{"name": asset, "digest": f"sha256:{sha}"}]}))

    def corrupt(self, part_name: str):
        part = next(p for t in TOOLS.values() for p in t.get("parts", []) if p["name"] == part_name)
        self.publish(part, "x86_64", corrupt=True)

    def latest(self, repo: str, tag: str):
        path = self.api / "repos" / repo / "releases/latest"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"tag_name": tag}))

    def on_path(self, name: str, version: str):
        executable(self.sysbin / name, stub(name, version))

    def run_tools(self, *args, **env):
        return subprocess.run([BASH, str(SCRIPT), *args], env={**self.env, **env}, capture_output=True, text=True, cwd=self.root)

    def version_of(self, path: Path) -> str:
        return subprocess.run([str(path), "--version"], capture_output=True, text=True).stdout.strip()


class CheckTest(ToolsCase):
    def test_table_and_missing_panels_tools_make_it_1(self):
        self.on_path("tmux", "3.8")
        res = self.run_tools("--check", TOOLS_OFFLINE="1")
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        lines = res.stdout.splitlines()
        self.assertEqual(lines[0].split(), ["id", "tier", "installed", "pinned", "what", "for"])
        self.assertEqual(lines[1].split()[:4], ["hc", "required", "0.1.23", "-"])
        self.assertEqual(lines[5].split()[:4], ["tmux", "required", "3.8", "3.8"])
        self.assertEqual(lines[6].split()[:4], ["lazygit", "panels", "-", "0.67.0"])
        self.assertIn("missing: lazygit fresh revdiff lazyvim (install: ./install-tools.sh lazygit fresh revdiff lazyvim)", res.stdout)
        self.assertNotIn("tmuxp (", res.stdout)  # optional: missing is fine

    def test_everything_present_is_0_and_older_is_a_note(self):
        for name, version in (("tmux", "3.6"), ("lazygit", "0.57.0"), ("fresh", "0.5.10"), ("revdiff", "1.15.0"), ("nvim", "0.12.7")):
            self.on_path(name, version)
        (self.home / ".config/nvim/lua/config").mkdir(parents=True)
        (self.home / ".config/nvim/lua/config/lazy.lua").write_text("")
        res = self.run_tools("--check", TOOLS_OFFLINE="1")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("note: tmux 3.6", res.stdout)
        self.assertIn("is older than the pin 3.8: ./install-tools.sh --upgrade tmux replaces it", res.stdout)
        self.assertIn("note: lazygit 0.57.0", res.stdout)
        self.assertNotIn("note: fresh", res.stdout)
        self.assertTrue(res.stdout.rstrip().endswith("nothing missing"))

    def test_missing_required_check_only_tool(self):
        (self.sysbin / "jq").unlink()
        res = self.run_tools("--check", TOOLS_OFFLINE="1")
        self.assertEqual(res.returncode, 1)
        self.assertIn("missing: jq (not installed by this script: install them yourself)", res.stdout)

    def test_lazyvim_needs_a_config_folder_and_leaves_an_own_one(self):
        self.on_path("nvim", "0.12.7")
        res = self.run_tools("--check", "lazyvim", TOOLS_OFFLINE="1")
        self.assertEqual(res.returncode, 1, res.stdout)
        self.assertIn("lazyvim: nvim 0.12.7 found", res.stdout)
        (self.home / ".config/nvim").mkdir(parents=True)
        res = self.run_tools("--check", "lazyvim", TOOLS_OFFLINE="1")
        self.assertEqual(res.returncode, 0, res.stdout)
        self.assertIn("the owner's own config, not LazyVim (left alone)", res.stdout)

    def test_newer_release_is_a_note(self):
        for tool in TOOLS.values():
            for part in tool.get("parts", [])[:1]:
                self.latest(part["repo"], "v" + part["version"])
        self.latest("jesseduffield/lazygit", "v0.68.1")
        (self.root / "pypi/pypi/tmuxp").mkdir(parents=True)
        (self.root / "pypi/pypi/tmuxp/json").write_text(json.dumps({"info": {"version": "1.90.0"}}))
        res = self.run_tools("--check")
        self.assertIn("note: lazygit: a newer release exists: 0.68.1 (pinned 0.67.0", res.stdout)
        self.assertIn("note: tmuxp: a newer release exists: 1.90.0", res.stdout)
        self.assertNotIn("note: fresh:", res.stdout)

    def test_offline_is_silent(self):
        res = self.run_tools("--check")  # no "latest" files: the first call fails, the rest is skipped
        self.assertNotIn("newer", res.stdout)
        self.assertEqual(res.stderr, "")

    def test_bad_usage(self):
        self.assertEqual(self.run_tools("--check", "--dry-run").returncode, 64)
        self.assertEqual(self.run_tools("nope").returncode, 64)
        res = self.run_tools("hc")
        self.assertEqual(res.returncode, 64)
        self.assertIn("hc is not installed by this script", res.stderr)


class InstallTest(ToolsCase):
    def setUp(self):
        super().setUp()
        (self.sysbin / "git").unlink()
        (self.sysbin / "git").symlink_to(GIT)  # the LazyVim starter is cloned with the real git (from a local repo)
        self.on_path("tmux", "3.6")

    def assert_tmp_clean(self):
        self.assertEqual(list(self.tmpdir.iterdir()), [])

    def test_installs_every_missing_panels_tool(self):
        res = self.run_tools()
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("present       tmux 3.6", res.stdout)
        self.assertIn("version=0.67.0", self.version_of(self.bin / "lazygit"))
        self.assertEqual(self.version_of(self.bin / "revdiff"), "revdiff 1.15.0")
        self.assertEqual(os.readlink(self.bin / "fresh"), str(self.opt / "fresh-0.5.10/fresh"))
        self.assertEqual(self.version_of(self.bin / "fresh"), "fresh 0.5.10")
        self.assertEqual(os.readlink(self.bin / "nvim"), str(self.opt / "nvim-0.12.7/bin/nvim"))
        self.assertEqual(self.version_of(self.bin / "tree-sitter"), "tree-sitter 0.27.2")
        self.assertFalse((self.bin / "tmux").exists())
        self.assertFalse((self.bin / "tmuxp").exists())
        # LazyVim: the starter without its .git, then the headless plugin sync; no compiler on PATH is a note
        self.assertTrue((self.home / ".config/nvim/lua/config/lazy.lua").is_file())
        self.assertFalse((self.home / ".config/nvim/.git").exists())
        self.assertIn('nvim --headless +Lazy! sync +qa', self.log.read_text())
        self.assertIn("no C compiler", res.stdout)
        self.assertIn("plugins synced", res.stdout)
        self.assert_tmp_clean()
        self.assertEqual(self.run_tools("--check", TOOLS_OFFLINE="1").returncode, 0)

    def test_second_run_changes_nothing(self):
        self.run_tools()
        res = self.run_tools()
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertNotIn("installed", res.stdout)
        for name in ("lazygit", "fresh", "revdiff", "lazyvim"):
            self.assertIn(f"present       {name}", res.stdout)

    def test_checksum_mismatch_stops_that_tool_only(self):
        self.corrupt("lazygit")
        res = self.run_tools("lazygit", "revdiff")
        self.assertEqual(res.returncode, 1, res.stdout)
        self.assertIn("FAILED        lazygit: sha256 mismatch for lazygit_0.67.0_linux_x86_64.tar.gz", res.stdout)
        self.assertIn("failed: lazygit", res.stdout)
        self.assertFalse((self.bin / "lazygit").exists())
        self.assertTrue((self.bin / "revdiff").exists())
        self.assert_tmp_clean()

    def test_digest_mismatch_from_the_github_api(self):
        (self.sysbin / "tmux").unlink()
        self.corrupt("tmux")
        res = self.run_tools("tmux")
        self.assertEqual(res.returncode, 1, res.stdout)
        self.assertIn("sha256 mismatch for tmux-3.8-linux-x86_64.tar.gz", res.stdout)
        self.assertFalse((self.bin / "tmux").exists())

    def test_missing_tmux_is_installed_from_its_digest(self):
        (self.sysbin / "tmux").unlink()
        res = self.run_tools("tmux")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(self.version_of(self.bin / "tmux"), "tmux 3.8")

    def test_existing_nvim_config_is_left_alone(self):
        config = self.home / ".config/nvim"
        config.mkdir(parents=True)
        (config / "init.lua").write_text("mine")
        res = self.run_tools("lazyvim")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("kept          ~/.config/nvim exists (not LazyVim): left alone", res.stdout)
        self.assertEqual(sorted(p.name for p in config.iterdir()), ["init.lua"])
        self.assertTrue((self.bin / "nvim").exists())
        self.assertNotIn("--headless", self.log.read_text() if self.log.exists() else "")  # no sync: not LazyVim

    def test_dry_run_writes_nothing(self):
        res = self.run_tools("--dry-run")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("would install lazygit 0.67.0: file://", res.stdout)
        self.assertIn("sha256 from checksums.txt", res.stdout)
        self.assertIn("~/.local/bin/nvim -> ~/.local/opt/nvim-0.12.7/bin/nvim", res.stdout)
        self.assertIn("would run     git clone", res.stdout)
        self.assertFalse((self.home / ".local").exists())
        self.assertFalse((self.home / ".config").exists())

    def test_arm64_asset_names(self):
        res = self.run_tools("--dry-run", "lazygit", "fresh", "revdiff", "lazyvim", TOOLS_ARCH="arm64")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        for asset in ("lazygit_0.67.0_linux_arm64.tar.gz", "fresh-editor-aarch64-unknown-linux-musl.tar.gz",
                      "revdiff_1.15.0_linux_arm64.tar.gz", "nvim-linux-arm64.tar.gz", "tree-sitter-linux-arm64.gz"):
            self.assertIn(asset, res.stdout)

    def test_older_is_kept_without_upgrade_and_replaced_with_it(self):
        self.on_path("lazygit", "0.57.0")
        res = self.run_tools("lazygit")
        self.assertIn("present       lazygit 0.57.0", res.stdout)
        self.assertFalse((self.bin / "lazygit").exists())
        res = self.run_tools("--upgrade")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("version=0.67.0", self.version_of(self.bin / "lazygit"))
        self.assertIn("tmux 3.6", res.stdout)
        self.assertIn("kept (replaced only when named: --upgrade tmux)", res.stdout)
        self.assertFalse((self.bin / "tmux").exists())
        # the stub lazygit comes first on TOOLS_PATH: the new copy is shadowed
        self.assertIn("sysbin/lazygit comes before ~/.local/bin/lazygit on PATH", res.stdout)
        res = self.run_tools("--upgrade", "tmux")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertTrue((self.bin / "tmux").exists())

    def test_tmuxp_through_uv(self):
        uv_log = self.root / "uv.log"
        executable(self.sysbin / "uv", f'#!/bin/sh\necho "uv $*" >> "{uv_log}"\n')
        res = self.run_tools("tmuxp")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(uv_log.read_text(), "uv tool install tmuxp==1.84.0\n")
        (self.sysbin / "uv").unlink()
        res = self.run_tools("tmuxp")
        self.assertEqual(res.returncode, 1)
        self.assertIn("uv not found", res.stdout)

    def test_bin_not_on_login_path_is_a_note(self):
        res = self.run_tools("revdiff", TOOLS_PATH=str(self.sysbin))
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("~/.local/bin is not on the login PATH", res.stdout)


if __name__ == "__main__":
    unittest.main()
