"""Find Node.js, install the pinned engine once, and run it.

The engine lives in a private per-version folder instead of going through ``npx``. That avoids
broken npx caches, works offline after the first run, and on Windows keeps your arguments away
from ``npx.cmd``, which would pass them through cmd.exe.
"""

from __future__ import annotations

import hashlib
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import List, Optional, Sequence, Tuple

from ._version import __version__

NPM_PACKAGE = "toolright"
MIN_NODE = (22, 12)
_MIN_NODE_TEXT = ".".join(map(str, MIN_NODE))

ENV_CLI = "TOOLRIGHT_CLI"  # path to a cli.js to run instead of installing (development, air-gapped machines)
ENV_SPEC = "TOOLRIGHT_NPM_SPEC"  # what to npm install instead of the pinned version, e.g. a local .tgz
ENV_CACHE = "TOOLRIGHT_CACHE_DIR"


class ToolrightError(Exception):
    """Base class for everything this package raises."""


class EngineError(ToolrightError):
    """The Toolright engine could not be started."""

    exit_code = 1


class NodeNotFoundError(EngineError):
    exit_code = 127


class IncompatibleNodeError(EngineError):
    exit_code = 126


class InstallError(EngineError):
    pass


def _log(message: str) -> None:
    sys.stderr.write(f"toolright: {message}\n")


def _install_hint() -> str:
    if sys.platform == "win32":
        how = "winget install OpenJS.NodeJS.LTS"
    elif sys.platform == "darwin":
        how = "brew install node"
    else:
        how = "https://nodejs.org/en/download (distribution packages are often too old)"
    return f"Install it from https://nodejs.org or with: {how}\nThen open a new terminal and try again."


def parse_node_version(text: str) -> Optional[Tuple[int, int]]:
    m = re.match(r"\s*v?(\d+)\.(\d+)", text)
    return (int(m.group(1)), int(m.group(2))) if m else None


def find_node() -> str:
    """Path to a compatible ``node``, or an error that says what to do."""
    node = shutil.which("node")
    if node is None:
        raise NodeNotFoundError(f"Node.js {_MIN_NODE_TEXT}+ is required and `node` was not found on your PATH.\n{_install_hint()}")
    try:
        out = subprocess.run([node, "--version"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise NodeNotFoundError(f"Found Node.js at {node} but could not run it: {exc}\n{_install_hint()}") from exc
    text = out.stdout.decode("utf-8", "replace").strip()
    version = parse_node_version(text)
    if out.returncode != 0 or version is None:
        raise NodeNotFoundError(f"`{node} --version` did not report a version (exit {out.returncode}).\n{_install_hint()}")
    if version < MIN_NODE:
        raise IncompatibleNodeError(f"Node.js {_MIN_NODE_TEXT}+ is required, but {node} is {text}.\n{_install_hint()}")
    return node


def cache_root() -> Path:
    override = os.environ.get(ENV_CACHE)
    if override:
        return Path(override)
    if sys.platform == "win32":
        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    elif sys.platform == "darwin":
        base = str(Path.home() / "Library" / "Caches")
    else:
        base = os.environ.get("XDG_CACHE_HOME") or str(Path.home() / ".cache")
    return Path(base) / "toolright"


def _npm_command(node: str) -> List[str]:
    # Official Node builds ship npm's own script next to node (Windows) or under ../lib (elsewhere).
    # Running it with node avoids npm.cmd and a PATH where npm belongs to another Node version.
    here = Path(os.path.realpath(node)).parent
    for candidate in (here / "node_modules", here.parent / "lib" / "node_modules"):
        script = candidate / "npm" / "bin" / "npm-cli.js"
        if script.is_file():
            return [node, str(script)]
    npm = shutil.which("npm")
    if npm is None:
        raise NodeNotFoundError(f"Node.js was found at {node}, but `npm` was not. Some Linux distributions package it separately (e.g. apt install npm).")
    return [npm]


_NETWORK = re.compile(r"ENOTFOUND|ETIMEDOUT|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ENETUNREACH|ERR_SOCKET_TIMEOUT|network request|CERT_|certificate", re.I)
_MISSING = re.compile(r"\bE404\b|\bETARGET\b|No matching version", re.I)


def _explain_install_failure(spec: str, output: str, target: Path) -> str:
    tail = "\n".join(output.strip().splitlines()[-8:])
    if _MISSING.search(output):
        why = f"npm has no package matching {spec}. Your registry or mirror may be behind: check `npm view {spec} version`."
    elif _NETWORK.search(output):
        why = "npm could not reach its registry. Check your connection, proxy (`npm config get proxy`) and registry (`npm config get registry`)."
    elif re.search(r"\bE(ACCES|PERM|ROFS)\b", output):
        why = f"npm was not allowed to write files. Set {ENV_CACHE} to a folder you can write to."
    elif re.search(r"\bENOSPC\b", output):
        why = "The disk is full."
    else:
        why = "npm failed, and a second try with a fresh npm cache failed too."
    return (
        f"Could not install the Toolright engine ({spec}) into {target}.\n{why}\n"
        f"You can also install it yourself (npm install -g {NPM_PACKAGE}@{__version__}) and point {ENV_CLI} at its dist/cli.js.\n\nnpm said:\n{tail}"
    )


def _cli_in(folder: Path) -> Path:
    return folder / "node_modules" / NPM_PACKAGE / "dist" / "cli.js"


def ensure_engine(node: str) -> Path:
    """Path to the engine's cli.js, installing the pinned version on first use."""
    explicit = os.environ.get(ENV_CLI)
    if explicit:
        path = Path(explicit)
        if not path.is_file():
            raise InstallError(f"{ENV_CLI} is set to {explicit}, which is not a file.")
        return path

    custom = os.environ.get(ENV_SPEC)
    spec = custom or f"{NPM_PACKAGE}@{__version__}"
    folder = __version__ if not custom else f"{__version__}-{hashlib.sha256(custom.encode()).hexdigest()[:10]}"
    target = cache_root() / "engine" / folder
    if _cli_in(target).is_file():
        return _cli_in(target)

    npm = _npm_command(node)
    _log(f"installing the engine ({spec}), first run only...")
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        # Install beside the target and rename, so an interrupted install never looks complete.
        staging = Path(tempfile.mkdtemp(prefix=f".{folder}-", dir=str(target.parent)))
    except OSError as exc:
        raise InstallError(f"Cannot write to {target.parent}: {exc}\nSet {ENV_CACHE} to a folder you can write to.") from exc
    try:
        (staging / "package.json").write_text('{"private": true}\n', encoding="utf-8")
        command = [*npm, "install", "--prefix", str(staging), "--ignore-scripts", "--omit=dev", "--no-audit", "--no-fund", "--loglevel=error", spec]
        output = ""
        for attempt in range(2):
            # A corrupted npm cache is the usual cause of odd failures, so the retry uses an empty one.
            extra = ["--cache", str(staging / ".npm-cache")] if attempt else []
            try:
                done = subprocess.run([*command, *extra], cwd=str(staging), stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            except OSError as exc:
                raise InstallError(f"Could not start npm ({npm[0]}): {exc}") from exc
            output = done.stdout.decode("utf-8", "replace")
            if done.returncode == 0 and _cli_in(staging).is_file():
                break
            if attempt or _MISSING.search(output) or _NETWORK.search(output):
                raise InstallError(_explain_install_failure(spec, output, target))
            _log("npm failed; trying once more with a fresh npm cache...")
        shutil.rmtree(str(staging / ".npm-cache"), ignore_errors=True)
        try:
            os.rename(str(staging), str(target))
        except OSError as exc:
            # Another process may have finished the same install first. That copy is just as good.
            if not _cli_in(target).is_file():
                raise InstallError(f"Could not move the engine to {target}: {exc}\nDelete that folder and try again.") from exc
    finally:
        shutil.rmtree(str(staging), ignore_errors=True)
    return _cli_in(target)


def engine_command(args: Sequence[str]) -> List[str]:
    """The exact command to run. Always a list, never a shell string."""
    node = find_node()
    return [node, str(ensure_engine(node)), *args]


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    try:
        return subprocess.call(engine_command(args))
    except EngineError as exc:
        _log(str(exc))
        return exc.exit_code
    except KeyboardInterrupt:
        return 130
    except OSError as exc:
        _log(f"could not start the engine: {exc}")
        return 1
