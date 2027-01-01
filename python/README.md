# toolright

**Does your agent pick the right tool?** Measure how reliably a model chooses among your MCP tools, from Python or the command line, with local or cloud models.

```bash
pip install toolright
```

**You also need [Node.js](https://nodejs.org) 22.12 or newer.** This package drives the [Toolright](https://github.com/ab-rar-6024/toolright) engine, which is a Node.js program. The first run downloads the matching engine version from npm into a private cache folder; later runs work offline.

## Python

```python
from toolright import Evaluator

evaluator = Evaluator("tools.json")  # from: toolright list --json -- python my_server.py > tools.json

report = evaluator.evaluate(
    model="ollama:qwen2.5:3b",
    dataset="prompts.json",
)
report.summary()
```

`dataset` can also be a list. Use `"none"` for requests that should not trigger any tool:

```python
report = Evaluator(server=["python", "my_server.py"]).evaluate(
    model=["ollama:qwen2.5:3b", "ollama:llama3.2:3b"],
    dataset=[
        {"text": "Find customers named Smith", "expected": "find_customer"},
        {"text": "Thanks, that's all!", "expected": "none"},
    ],
)
print(report["ollama:qwen2.5:3b"].accuracy)
for f in report.failures:
    print(f.prompt, "expected", f.expected, "got", f.picked)
report.save_html("report.html")
```

Use it as a regression test:

```python
from toolright import EvalReport

report.save("current.json")
assert not report.compare(EvalReport.load("baseline.json"), max_drop=0.05).regressed
```

| Call | What it does |
|---|---|
| `Evaluator(tools)` / `(server=[...])` / `(url=..., headers={...})` | Choose the tools to test |
| `.evaluate(model, dataset, ...)` | Score tool choices. Options: `repeats`, `negatives`, `seed`, `prices`, `max_calls`, `timeout`, `verbose` |
| `.stress(model, dataset, ...)` | Tricky wording, tool order, irrelevant tools |
| `.lint()` | Static checks; no model |
| `report.models`, `.failures`, `.raw` | Results as Python objects |
| `report.save()`, `EvalReport.load()`, `report.compare()` | Store results and detect regressions |

Cloud models read their key from the environment (for example `GROQ_API_KEY`) and need `allow_paid=True`, so a script can't spend money by accident. Tools are never executed.

Errors derive from `ToolrightError`. `IncompleteRunError` means the run stopped early or too many API calls failed; its `.report` has what was measured.

## Command line

```bash
toolright lint -- python my_server.py      # no model, no API key
toolright eval -m ollama:qwen2.5:3b --prompts prompts.json --tools tools.json
```

Every command is described in the [main documentation](https://github.com/ab-rar-6024/toolright#readme).

## Troubleshooting

| Problem | Fix |
|---|---|
| `Node.js 22.12+ is required` (exit 127 missing, 126 too old) | Install a current Node.js and open a new terminal |
| `npm could not reach its registry` | Check your proxy: `npm config get proxy`, `npm config get registry` |
| `npm was not allowed to write files` | Set `TOOLRIGHT_CACHE_DIR` to a writable folder |
| No internet access on the target machine | Copy an installed engine over and set `TOOLRIGHT_CLI` to its `dist/cli.js` |

Status: alpha. MIT licensed.
