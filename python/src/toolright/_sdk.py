"""The importable API. It runs the engine and reads its JSON report; no scoring happens in Python."""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple, Union

from ._engine import ToolrightError, engine_command

PathLike = Union[str, "os.PathLike[str]"]
Json = Dict[str, Any]
SCHEMA_VERSION = 1
_HEADER_ENV = "TOOLRIGHT_HEADER_"


class EvaluationError(ToolrightError):
    """The engine ran but reported an error (bad file, missing API key, unreachable model...)."""


class IncompleteRunError(EvaluationError):
    """The run stopped early or too many API calls failed. ``report`` holds what was measured."""

    def __init__(self, message: str, report: "EvalReport") -> None:
        super().__init__(message)
        self.report = report


def _pct(x: float) -> str:
    return f"{x * 100:.0f}%"


@dataclass(frozen=True)
class ModelMetrics:
    """Scores for one model. Counts are calls, i.e. prompts x repeats."""

    model: str
    accuracy: float
    #: 95% Wilson interval for accuracy
    ci: Tuple[float, float]
    n: int
    correct: int
    #: a tool was needed and the wrong one was called
    incorrect_calls: int
    #: a tool was needed and none was called
    missed_calls: int
    #: no tool was needed and one was called
    unnecessary_calls: int
    #: scored calls that needed no tool
    negatives: int
    #: API failures, not counted in accuracy
    errors: int
    complete: bool
    mean_latency_ms: Optional[float]
    p95_latency_ms: Optional[float]
    input_tokens: Optional[int]
    output_tokens: Optional[int]
    #: None unless you passed ``prices``
    cost_usd: Optional[float]

    @classmethod
    def _from_json(cls, d: Json) -> "ModelMetrics":
        latency = d.get("latencyMs") or {}
        tokens = d.get("tokens") or {}
        return cls(
            model=d["model"], accuracy=d["accuracy"], ci=(d["ci"][0], d["ci"][1]), n=d["n"], correct=d["correct"],
            incorrect_calls=d["incorrectCalls"], missed_calls=d["missedCalls"], unnecessary_calls=d["unnecessaryCalls"],
            negatives=d["negatives"], errors=d["errors"], complete=d["complete"],
            mean_latency_ms=latency.get("mean"), p95_latency_ms=latency.get("p95"),
            input_tokens=tokens.get("input"), output_tokens=tokens.get("output"), cost_usd=d.get("costUsd"),
        )


@dataclass(frozen=True)
class Failure:
    """One wrong answer. ``None`` means "no tool"."""

    model: str
    prompt: str
    expected: Optional[str]
    picked: Optional[str]


class EvalReport:
    def __init__(self, raw: Json, html: str = "") -> None:
        if raw.get("schemaVersion") != SCHEMA_VERSION:
            raise EvaluationError(f"Unsupported report format {raw.get('schemaVersion')!r}; this package reads version {SCHEMA_VERSION}.")
        #: the engine's full JSON report, the same document as eval.json
        self.raw = raw
        self.html = html
        self.models: List[ModelMetrics] = [ModelMetrics._from_json(m) for m in raw["summary"]]

    @classmethod
    def load(cls, path: PathLike) -> "EvalReport":
        """Read an eval.json written by ``save`` or by ``toolright eval``."""
        return cls(json.loads(Path(path).read_text(encoding="utf-8-sig")))

    def save(self, path: PathLike) -> None:
        """Write the JSON report, usable with ``toolright compare``."""
        Path(path).write_text(json.dumps(self.raw, indent=2, ensure_ascii=False), encoding="utf-8")

    def save_html(self, path: PathLike) -> None:
        """Write the HTML dashboard."""
        if not self.html:
            raise ToolrightError("This report was loaded from JSON, which does not include the HTML dashboard.")
        Path(path).write_text(self.html, encoding="utf-8")

    def __getitem__(self, model: str) -> ModelMetrics:
        for m in self.models:
            if m.model == model:
                return m
        raise KeyError(model)

    @property
    def accuracy(self) -> float:
        """Accuracy of the only model. With several, use ``report["provider:model"].accuracy``."""
        if len(self.models) != 1:
            raise ToolrightError(f"This report covers {len(self.models)} models; choose one, e.g. report[{self.models[0].model!r}].accuracy.")
        return self.models[0].accuracy

    @property
    def failures(self) -> List[Failure]:
        text = {p["id"]: p["text"] for p in self.raw["prompts"]}
        return [
            Failure(r["model"], text.get(i["promptId"], i["promptId"]), None if i["expected"] == "__none__" else i["expected"], i["picked"])
            for r in self.raw["results"] for i in r["items"] if not i["correct"] and not i.get("error")
        ]

    def compare(
        self, baseline: "EvalReport", max_drop: float = 0.05, *, min_coverage: float = 0.5,
        allow_incomplete: bool = False, allow_mismatch: bool = False,
    ) -> "Comparison":
        """Compare with an earlier report. ``regressed`` is true if any model lost more than ``max_drop``.

        Raises EvaluationError when there can be no fair verdict: a run is incomplete, the seed,
        repeats or instructions differ, or less than ``min_coverage`` of the baseline's prompts remain. The ``allow_`` options compare anyway and add a warning.
        """
        extra = ["--allow-incomplete"] * allow_incomplete + ["--allow-mismatch"] * allow_mismatch
        with tempfile.TemporaryDirectory(prefix="toolright-") as tmp:
            old, new = Path(tmp, "baseline.json"), Path(tmp, "current.json")
            baseline.save(old)
            self.save(new)
            out = _run(["compare", str(old), str(new), "--max-drop", str(max_drop), "--min-coverage", str(min_coverage), "--no-fail", "--json", *extra], None, False)
        return Comparison(json.loads(out))

    def __str__(self) -> str:
        head = ["Model", "Accuracy", "95% CI", "Incorrect", "Missed", "Unnecessary", "Errors", "Latency", "Tokens", "Cost"]
        rows = [[
            m.model + ("" if m.complete else " (incomplete)"), f"{_pct(m.accuracy)} ({m.correct}/{m.n})", f"{_pct(m.ci[0])}-{_pct(m.ci[1])}",
            str(m.incorrect_calls), str(m.missed_calls), f"{m.unnecessary_calls}/{m.negatives}" if m.negatives else "not tested", str(m.errors),
            "n/a" if m.mean_latency_ms is None else f"{m.mean_latency_ms:.0f} ms",
            "n/a" if m.input_tokens is None else f"{m.input_tokens + (m.output_tokens or 0):,}",
            "n/a" if m.cost_usd is None else f"${m.cost_usd:.4f}",
        ] for m in self.models]
        return _table(head, rows)

    def summary(self) -> None:
        """Print a table of results. Use ``str(report)`` for the text itself."""
        print(self)


class StressReport:
    def __init__(self, raw: Json) -> None:
        #: the engine's full JSON report, the same document as stress.json
        self.raw = raw

    def __str__(self) -> str:
        rows: List[List[str]] = []
        for r in self.raw["results"]:
            base = r["baseline"]
            rows.append([r["model"], "baseline", f"{_pct(base['accuracy'])} ({base['correct']}/{base['n']})", ""])
            order = r.get("order") or {}
            groups = [("", r.get("reply") or []), ("expected tool ", order.get("positions") or []), ("", r.get("distractors") or [])]
            for prefix, variants in groups:
                for v in variants:
                    s = v["summary"]
                    change = "n/a" if v["delta"] is None else f"{v['delta'] * 100:+.1f} pts"
                    rows.append([r["model"], prefix + v["name"], f"{_pct(s['accuracy'])} ({s['correct']}/{s['n']})", change])
        return _table(["Model", "Test", "Accuracy", "Change"], rows)

    def summary(self) -> None:
        """Print a table of results."""
        print(self)


class Comparison:
    def __init__(self, raw: Json) -> None:
        self.raw = raw
        self.regressed: bool = raw["regressed"]
        self.warnings: List[str] = raw["warnings"]

    def __str__(self) -> str:
        rows = [[
            m["model"], _pct(m["before"]["accuracy"]), _pct(m["after"]["accuracy"]),
            f"{len(m['paired']['better'])} better, {len(m['paired']['worse'])} worse", "REGRESSED" if m["regressed"] else "ok",
        ] for m in self.raw["models"]]
        return _table(["Model", "Previous", "Current", "Prompts", "Result"], rows)

    def summary(self) -> None:
        """Print the comparison."""
        print(self)


def _table(head: List[str], rows: List[List[str]]) -> str:
    widths = [max(len(r[i]) for r in [head, *rows]) for i in range(len(head))]
    lines = ["  ".join(c.ljust(w) for c, w in zip(r, widths)).rstrip() for r in [head, ["-" * w for w in widths], *rows]]
    return "\n".join(lines)


def _run(args: List[str], timeout: Optional[float], verbose: bool, env: Optional[Mapping[str, str]] = None) -> str:
    """Run the engine and return stdout, or raise EvaluationError with its message."""
    try:
        done = subprocess.run(
            engine_command(args), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=None if verbose else subprocess.PIPE, timeout=timeout, env={**os.environ, **(env or {})},
        )
    except subprocess.TimeoutExpired as exc:
        raise EvaluationError(f"Toolright did not finish within {timeout} seconds.") from exc
    if done.returncode != 0:
        detail = (done.stderr or b"").decode("utf-8", "replace").strip() or f"engine exited with code {done.returncode} (see its output above)"
        if "Re-run with --yes" in detail:
            detail = "This model is a paid cloud API. Pass allow_paid=True to spend API calls on it."
        raise EvaluationError(detail)
    return done.stdout.decode("utf-8", "replace")


class Evaluator:
    """Test how well models choose among one set of tools.

    Give exactly one source of tools:

    * ``tools``: path to a snapshot from ``toolright list --json``, or a list of tool dicts
      (``name``, ``description``, ``inputSchema``)
    * ``server``: command that starts a stdio MCP server, e.g. ``["python", "server.py"]``
    * ``url``: a streamable HTTP MCP endpoint, with optional ``headers``
    """

    def __init__(
        self,
        tools: Union[PathLike, Sequence[Mapping[str, Any]], None] = None,
        *,
        server: Optional[Sequence[str]] = None,
        url: Optional[str] = None,
        headers: Optional[Mapping[str, str]] = None,
    ) -> None:
        if sum(x is not None for x in (tools, server, url)) != 1:
            raise ValueError("Pass exactly one of: tools, server, url.")
        if isinstance(server, str):
            raise TypeError('server must be a list such as ["python", "server.py"], not a string.')
        if headers and url is None:
            raise ValueError("headers only apply to url.")
        self._tools, self._server, self._url, self._headers = tools, server, url, headers

    def evaluate(
        self,
        model: Union[str, Sequence[str]],
        dataset: Union[PathLike, Sequence[Mapping[str, Any]]],
        *,
        repeats: int = 3,
        negatives: int = 0,
        seed: int = 1,
        concurrency: Optional[int] = None,
        max_calls: Optional[int] = None,
        prices: Optional[Mapping[str, Tuple[float, float]]] = None,
        allow_paid: bool = False,
        timeout: Optional[float] = None,
        verbose: bool = False,
    ) -> EvalReport:
        """Ask each model about every prompt and score its tool choices. No tool is ever executed.

        ``dataset`` is a prompts file or a list of ``{"text": ..., "expected": tool name or "none"}``.
        ``prices`` maps a model to (input, output) USD per million tokens.
        Cloud models need ``allow_paid=True``. ``verbose`` shows engine messages on stderr.
        """
        with tempfile.TemporaryDirectory(prefix="toolright-") as tmp:
            args = ["eval", *self._common(tmp, model, dataset, seed, concurrency, max_calls, allow_paid), "--repeats", str(repeats)]
            if negatives:
                args += ["--negatives", str(negatives)]
            for name, (input_price, output_price) in (prices or {}).items():
                args += ["--price", f"{name}={input_price},{output_price}"]
            failure: Optional[EvaluationError] = None
            try:
                _run(args + self._source(tmp), timeout, verbose, self._env())
            except EvaluationError as exc:
                failure = exc
            # The engine saves what it measured even when it then reports the run as unreliable.
            json_file, html_file = Path(tmp, "out", "eval.json"), Path(tmp, "out", "eval.html")
            if not (json_file.is_file() and html_file.is_file()):
                raise failure or EvaluationError("The engine finished without writing a report.")
            report = EvalReport(json.loads(json_file.read_text(encoding="utf-8")), html_file.read_text(encoding="utf-8"))
        if failure:
            raise IncompleteRunError(str(failure), report) from failure
        return report

    def stress(
        self,
        model: Union[str, Sequence[str]],
        dataset: Union[PathLike, Sequence[Mapping[str, Any]]],
        *,
        suites: Sequence[str] = ("reply", "order", "distractors"),
        distractors: Sequence[int] = (5, 15),
        max_prompts: Optional[int] = None,
        seed: int = 1,
        concurrency: Optional[int] = None,
        max_calls: Optional[int] = None,
        allow_paid: bool = False,
        timeout: Optional[float] = None,
        verbose: bool = False,
    ) -> StressReport:
        """Measure how accuracy holds up under tricky wording, reordered tools and irrelevant tools."""
        with tempfile.TemporaryDirectory(prefix="toolright-") as tmp:
            args = ["stress", *self._common(tmp, model, dataset, seed, concurrency, max_calls, allow_paid), "--suite", ",".join(suites)]
            if distractors:
                args += ["--distractors", ",".join(map(str, distractors))]
            if max_prompts is not None:
                args += ["--max-prompts", str(max_prompts)]
            _run(args + self._source(tmp), timeout, verbose, self._env())
            return StressReport(json.loads(Path(tmp, "out", "stress.json").read_text(encoding="utf-8")))

    def lint(self) -> Json:
        """Static checks: confusable pairs, missing guidance, undocumented parameters. Needs no model."""
        with tempfile.TemporaryDirectory(prefix="toolright-") as tmp:
            result: Json = json.loads(_run(["lint", "--json", "--fail-on", "none", *self._source(tmp)], None, False, self._env()))
            return result

    def _env(self) -> Dict[str, str]:
        return {f"{_HEADER_ENV}{i}": v for i, v in enumerate((self._headers or {}).values())}

    def _common(
        self, tmp: str, model: Union[str, Sequence[str]], dataset: Any, seed: int,
        concurrency: Optional[int], max_calls: Optional[int], allow_paid: bool,
    ) -> List[str]:
        models = [model] if isinstance(model, str) else list(model)
        if not models:
            raise ValueError("Pass at least one model, e.g. model='ollama:qwen2.5:3b'.")
        args = ["--prompts", _as_file(dataset, tmp, "prompts.json"), "--out", str(Path(tmp, "out")), f"--seed={seed}"]
        for m in models:
            args += ["--model", m]
        if concurrency is not None:
            args += ["--concurrency", str(concurrency)]
        if max_calls is not None:
            args += ["--max-calls", str(max_calls)]
        if allow_paid:
            args.append("--yes")
        return args

    def _source(self, tmp: str) -> List[str]:
        """Comes last on the command line, because a server command follows ``--``."""
        if self._server is not None:
            return ["--", *self._server]
        if self._url is not None:
            out = ["--url", self._url]
            # Values travel in the environment: other users can read a process's command line.
            for i, k in enumerate(self._headers or {}):
                out += ["--header", f"{k}: ${{{_HEADER_ENV}{i}}}"]
            return out
        return ["--tools", _as_file(self._tools, tmp, "tools.json")]


def _as_file(value: Any, tmp: str, name: str) -> str:
    if isinstance(value, (str, os.PathLike)):
        if not Path(value).is_file():
            raise FileNotFoundError(f"No such file: {os.fspath(value)}")
        return os.fspath(value)
    path = Path(tmp, name)
    path.write_text(json.dumps([dict(x) for x in value], ensure_ascii=False), encoding="utf-8")
    return str(path)
