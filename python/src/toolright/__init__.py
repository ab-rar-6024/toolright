"""Toolright: does your agent pick the right tool?

The ``toolright`` command and this Python API both drive the same engine, the npm package
``toolright`` of the SAME version, so results are identical whichever way you run it.

    from toolright import Evaluator

    report = Evaluator("tools.json").evaluate(model="ollama:qwen2.5:3b", dataset="prompts.json")
    report.summary()

Requirements: Node.js 22.12+ on your PATH.
"""

from ._version import __version__
from ._engine import EngineError, IncompatibleNodeError, InstallError, NodeNotFoundError, main
from ._sdk import (
    Comparison,
    EvalReport,
    EvaluationError,
    Evaluator,
    Failure,
    IncompleteRunError,
    ModelMetrics,
    StressReport,
    ToolrightError,
)

__all__ = [
    "Comparison",
    "EngineError",
    "EvalReport",
    "EvaluationError",
    "Evaluator",
    "Failure",
    "IncompatibleNodeError",
    "IncompleteRunError",
    "InstallError",
    "ModelMetrics",
    "NodeNotFoundError",
    "StressReport",
    "ToolrightError",
    "__version__",
    "main",
]
