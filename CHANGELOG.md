# Changelog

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
