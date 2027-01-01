# Changelog

## 0.1.2 (2027-01-01)

### Added
- `toolright demo`: a walkthrough in seconds with no server, model or API key. It replays recorded answers from a real model; `-m` runs it live and `--out` saves the example files and an HTML report.
- `compare` accepts the folder written by `eval -o`, and has `--min-coverage`.

### Changed
- `eval`, `stress` and `tune` keep earlier results as `*.previous.*` with a warning instead of overwriting them.
- `compare` refuses to compare a file with itself, and gives no verdict when less than half of the baseline's prompts are in the current run.
- `compare` notes when both runs tested identical tools, or when two reports are identical.
- When there is no verdict, `compare` says so more clearly and shows no scores.

### Corrected
- `docs/TRIAL.md` quoted an experiment that its author has since withdrawn as invalid.

## 0.1.1 (2027-01-01)

### Fixed
- **`compare` could pass an unfinished run.** A run that stopped early, lost over 10% of its API calls, or was missing a model only produced a note and exit code 0. It now gives no verdict and exits 1. `--allow-incomplete` compares anyway, scoring both sides on the prompts they share answers for. If you script `compare` yourself, please update; the GitHub Action already stopped on unfinished runs.
- The planned number of model calls left out test calls, so using it as `--max-calls` always stopped the run one call short. The plan is now exact for `eval` and `stress`, and a limit that is too low is flagged before the run.
- Generating prompts did not count towards `--max-calls`.

### Changed
- `compare` exits 1 when the runs used a different seed, repeats or instructions. `--allow-mismatch` compares anyway.
- Python: `report.compare()` raises `EvaluationError` in those cases, with `allow_incomplete` and `allow_mismatch` to override.
- `lint` reports opposite actions (start/end, create/delete, clock in/clock out) as notes instead of warnings, and only warns about missing usage guidance on tools that have a confusable rival.

## 0.1.0 (2027-01-01)

### Added
- `stress`: reply wording, tool order and distractor tests.
- `compare`: regression detection between two runs.
- Negative testing: `--negatives`, unnecessary-call counts, and instructions that let the model decline.
- Model comparison with a paired sign test; tokens, latency, and cost through `--price`.
- `acceptable` answers, `--min-accuracy`, `--skip-unknown-tools` and `--json` for `eval`.
- Python API: `Evaluator`, `EvalReport`, `StressReport`, `Comparison`.
- GitHub Action `mode: eval`, which compares a pull request with its base branch.
- CI on Windows, Linux and macOS, including an install of the real packages.

### Changed
- **Node.js 22.12+ is required.** Earlier releases claimed 20+, but a dependency already needed 22.12.
- **Datasets with `"expected": "none"` prompts score differently than in 0.0.x.** The model used to be told to always call a tool, which made those prompts unfair.
- The Python launcher installs the engine into its own cache instead of using `npx`, and explains Node.js and npm problems.
- Local models get 10 minutes per request instead of 2, at most 2048 output tokens per tool choice, and one retry.
- HTML reports redesigned, with light and dark modes.
- PyPI is published after npm, and only when the release tag matches the package version.

### Fixed
- `eval` exited 0 when the call budget ran out or most API calls failed. It now exits 1 and still saves partial results.
- `ingest-logs` exited 0 when it extracted nothing.
- GitHub Action: `fail-on` was ignored with `server`, and inputs were pasted into a shell script, allowing command injection.
- Lint reports posted to pull requests escape tool names and descriptions.
- Prompts sharing an id were mixed up in results.
- Updated `cross-spawn` and `hono` in the lockfile for security advisories.
