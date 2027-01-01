import io
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import toolright  # noqa: E402
from toolright import _engine  # noqa: E402

CLEAN_ENV = {k: v for k, v in os.environ.items() if not k.startswith("TOOLRIGHT_")}


def completed(code=0, out=b""):
    return subprocess.CompletedProcess([], code, out, b"")


class NodeTests(unittest.TestCase):
    def run_main(self):
        with mock.patch("sys.stderr", new_callable=io.StringIO) as err:
            return toolright.main(["--version"]), err.getvalue()

    def test_missing_node_is_exit_127_with_install_help(self):
        with mock.patch("shutil.which", return_value=None):
            code, err = self.run_main()
        self.assertEqual(code, 127)
        self.assertIn("nodejs.org", err)

    def test_old_node_is_exit_126_and_names_both_versions(self):
        for old in (b"v18.19.0\n", b"v22.11.0\n"):
            with mock.patch("shutil.which", return_value="/x/node"), mock.patch("subprocess.run", return_value=completed(0, old)):
                code, err = self.run_main()
            self.assertEqual(code, 126)
            self.assertIn("22.12+", err)
            self.assertIn(old.decode().strip(), err)

    def test_supported_versions_are_accepted(self):
        for good in (b"v22.12.0", b"v24.1.0", b"v100.0.0-nightly"):
            with mock.patch("shutil.which", return_value="/x/node"), mock.patch("subprocess.run", return_value=completed(0, good)):
                self.assertEqual(_engine.find_node(), "/x/node")

    def test_broken_node_is_reported_not_raised(self):
        with mock.patch("shutil.which", return_value="/x/node"), mock.patch("subprocess.run", side_effect=OSError("bad exe")):
            code, err = self.run_main()
        self.assertEqual(code, 127)
        self.assertIn("bad exe", err)


class InstallTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.cache = Path(tmp.name)
        for p in (
            mock.patch.dict(os.environ, {**CLEAN_ENV, "TOOLRIGHT_CACHE_DIR": tmp.name}, clear=True),
            mock.patch.object(_engine, "_npm_command", return_value=["npm"]),
            mock.patch("sys.stderr", new_callable=io.StringIO),
        ):
            p.start()
            self.addCleanup(p.stop)

    def npm(self, *results):
        """A fake npm giving each (exit code, output) in turn; code 0 also creates the package."""
        queue, calls = list(results), []

        def run(cmd, **kwargs):
            calls.append(cmd)
            code, out = queue.pop(0)
            if code == 0:
                cli = _engine._cli_in(Path(kwargs["cwd"]))
                cli.parent.mkdir(parents=True)
                cli.write_text("//")
            return completed(code, out)

        return mock.patch("subprocess.run", side_effect=run), calls

    def leftovers(self):
        return [p.name for p in (self.cache / "engine").iterdir() if p.name.startswith(".")]

    def test_installs_the_pinned_version_once(self):
        patch, calls = self.npm((0, b""))
        with patch:
            first = _engine.ensure_engine("node")
            self.assertEqual(_engine.ensure_engine("node"), first)
        self.assertTrue(first.is_file())
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][-1], f"toolright@{toolright.__version__}")
        self.assertEqual(self.leftovers(), [])

    def test_corrupt_npm_cache_is_retried_with_a_fresh_one(self):
        patch, calls = self.npm((1, b"npm error code EINTEGRITY"), (0, b""))
        with patch:
            self.assertTrue(_engine.ensure_engine("node").is_file())
        self.assertNotIn("--cache", calls[0])
        self.assertIn("--cache", calls[1])

    def test_failures_are_explained_and_leave_nothing_behind(self):
        cases = [
            ([(1, b"npm error code ENOTFOUND")], "registry"),
            ([(1, b"npm error code ETARGET")], "no package matching"),
            ([(1, b"npm error code EACCES")] * 2, "TOOLRIGHT_CACHE_DIR"),
            ([(1, b"something odd")] * 2, "something odd"),
        ]
        for results, expected in cases:
            patch, calls = self.npm(*results)
            with patch, self.assertRaises(toolright.InstallError) as ctx:
                _engine.ensure_engine("node")
            self.assertIn(expected, str(ctx.exception))
            self.assertEqual(len(calls), len(results))
            self.assertEqual(self.leftovers(), [])

    def test_losing_an_install_race_uses_the_winner(self):
        patch, _ = self.npm((0, b""))

        def rename(_src, dst):
            cli = _engine._cli_in(Path(dst))
            cli.parent.mkdir(parents=True)
            cli.write_text("// winner")
            raise OSError("exists")

        with patch, mock.patch("os.rename", side_effect=rename):
            self.assertEqual(_engine.ensure_engine("node").read_text(), "// winner")

    def test_explicit_cli_path_must_exist(self):
        with mock.patch.dict(os.environ, {"TOOLRIGHT_CLI": "/no/such/cli.js"}), self.assertRaises(toolright.InstallError):
            _engine.ensure_engine("node")


class LauncherTests(unittest.TestCase):
    def setUp(self):
        for p in (mock.patch.object(_engine, "find_node", return_value="node"), mock.patch.object(_engine, "ensure_engine", return_value=Path("cli.js"))):
            p.start()
            self.addCleanup(p.stop)

    def test_version_matches_pyproject(self):
        text = (Path(__file__).parent.parent / "pyproject.toml").read_text(encoding="utf8")
        self.assertIn(f'version = "{toolright.__version__}"', text)

    def test_arguments_and_exit_code_pass_through_untouched(self):
        args = ["lint", "--", "node", "a b.js", "&calc", "$(x)", "%PATH%"]
        with mock.patch("subprocess.call", return_value=2) as call:
            self.assertEqual(toolright.main(args), 2)
        self.assertEqual(call.call_args.args[0], ["node", "cli.js", *args])  # a list, never a shell string
        self.assertNotIn("shell", call.call_args.kwargs)

    def test_ctrl_c_returns_130(self):
        with mock.patch("subprocess.call", side_effect=KeyboardInterrupt):
            self.assertEqual(toolright.main(["eval"]), 130)


if __name__ == "__main__":
    unittest.main()
