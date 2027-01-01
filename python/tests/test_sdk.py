"""Runs the real engine with the offline heuristic model. Needs `npm run build` first."""
import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from toolright import EvalReport, EvaluationError, Evaluator, IncompleteRunError  # noqa: E402
from toolright._engine import ENV_CLI  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
CLI = ROOT / "dist" / "cli.js"
TOOLS = ROOT / "fixtures" / "confusing-tools.json"
PROMPTS = ROOT / "fixtures" / "prompts.json"


class SdkTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Fail rather than skip: a skipped suite would look green without testing anything.
        if not os.environ.get(ENV_CLI) and not CLI.is_file():
            raise RuntimeError("dist/cli.js is missing. Run `npm run build` first.")
        patch = mock.patch.dict(os.environ, {ENV_CLI: os.environ.get(ENV_CLI, str(CLI))})
        patch.start()
        cls.addClassCleanup(patch.stop)
        cls.evaluator = Evaluator(TOOLS)
        cls.report = cls.evaluator.evaluate(model="heuristic", dataset=PROMPTS, repeats=1, negatives=2)

    def test_report_matches_the_engine(self):
        m = self.report.models[0]
        self.assertEqual(m.n, len(json.loads(PROMPTS.read_text("utf8"))["prompts"]) + 2)
        self.assertEqual(m.negatives, 2)
        self.assertEqual(self.report.accuracy, m.correct / m.n)
        self.assertEqual(len(self.report.failures), m.n - m.correct)
        self.assertEqual(self.report["heuristic"], m)
        self.assertIsNone(m.cost_usd)

    def test_summary_prints(self):
        with contextlib.redirect_stdout(io.StringIO()) as out:
            self.report.summary()
        self.assertIn("heuristic", out.getvalue())

    def test_save_load_and_compare(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.report.save(Path(tmp, "r.json"))
            self.report.save_html(Path(tmp, "r.html"))
            self.assertIn("<!DOCTYPE html>", Path(tmp, "r.html").read_text("utf8"))
            loaded = EvalReport.load(Path(tmp, "r.json"))
        self.assertFalse(self.report.compare(loaded).regressed)
        for item in loaded.raw["results"][0]["items"]:
            item["correct"] = False
        self.assertTrue(loaded.compare(self.report).regressed)

    def test_accepts_python_objects_including_unicode(self):
        tools = [{"name": "suche", "description": "Sucht Bücher."}, {"name": "löschen", "description": "Löscht 本."}]
        report = Evaluator(tools).evaluate("heuristic", [{"text": "Bücher 本", "expected": "suche"}], repeats=1)
        self.assertEqual(report.models[0].n, 1)

    def test_server_command(self):
        evaluator = Evaluator(server=["node", "--import", "tsx", str(ROOT / "fixtures" / "confusing-server.ts")])
        cwd = os.getcwd()
        os.chdir(str(ROOT))  # so node can resolve tsx
        try:
            self.assertEqual(evaluator.lint()["tools"], 5)
        finally:
            os.chdir(cwd)

    def test_partial_run_raises_but_keeps_the_report(self):
        with self.assertRaises(IncompleteRunError) as ctx:
            self.evaluator.evaluate("heuristic", PROMPTS, repeats=1, max_calls=4)
        self.assertEqual(ctx.exception.report.models[0].n, 3)

    def test_partial_reports_cannot_pass_a_comparison(self):
        with self.assertRaises(IncompleteRunError) as ctx:
            self.evaluator.evaluate("heuristic", PROMPTS, repeats=1, negatives=2, max_calls=4)
        partial = ctx.exception.report
        with self.assertRaisesRegex(EvaluationError, "incomplete"):
            partial.compare(self.report)
        self.assertTrue(partial.compare(self.report, allow_incomplete=True).warnings)

    def test_errors_carry_the_engine_message(self):
        with self.assertRaisesRegex(EvaluationError, "unknown tool"):
            self.evaluator.evaluate("heuristic", [{"text": "x", "expected": "nope"}])
        with self.assertRaises(FileNotFoundError):
            self.evaluator.evaluate("heuristic", "missing.json")
        with mock.patch.dict(os.environ, {"GROQ_API_KEY": "k"}), self.assertRaisesRegex(EvaluationError, "allow_paid=True"):
            self.evaluator.evaluate("groq:x", PROMPTS)

    def test_stress(self):
        report = self.evaluator.stress("heuristic", PROMPTS, suites=["order"], max_prompts=5)
        self.assertIn("expected tool last", str(report))

    def test_constructor_validation(self):
        with self.assertRaises(ValueError):
            Evaluator()
        with self.assertRaises(ValueError):
            Evaluator(TOOLS, url="http://x")
        with self.assertRaises(TypeError):
            Evaluator(server="python server.py")

    def test_header_values_stay_off_the_command_line(self):
        e = Evaluator(url="https://example.test/mcp", headers={"Authorization": "Bearer s3cret"})
        self.assertNotIn("s3cret", " ".join(e._source("")))
        self.assertIn("Bearer s3cret", e._env().values())


if __name__ == "__main__":
    unittest.main()
