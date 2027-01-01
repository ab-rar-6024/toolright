# Developer trial

Toolright v0.1.0 should not be announced until at least three developers who did not build it have completed this. It takes about 30 minutes on your own MCP server. Please don't ask the maintainers for help before step 5: where you get stuck is the result.

1. Get the code. v0.1.0 is not on npm or PyPI yet, so installing from there gives you the old version. You need Node.js 22.12+.
   ```bash
   git clone https://github.com/ab-rar-6024/toolright
   cd toolright
   npm install
   npm run build
   node dist/cli.js lint --tools fixtures/company-tools.json
   ```
   Wherever the docs say `toolright`, run `node dist/cli.js`.
2. Run `toolright lint` on a server you know well.
3. Write 10 or more prompts, including two that need no tool (`"expected": "none"`), and run `toolright eval` with a local Ollama model.
4. Make one tool description worse, evaluate again into another folder, and run `toolright compare`.
5. Open an issue titled "Trial" with:
   - OS, Node and Python versions
   - Minutes until the first useful result
   - Any error you hit, pasted in full
   - Was each lint finding right, wrong, or not useful?
   - Did `compare` notice the worse description?
   - Would you add this to your CI? If not, why not?

| # | Developer | Issue | Platform | Completed |
|---|---|---|---|---|
| 1 | | | | |
| 2 | | | | |
| 3 | | | | |

## Simulated checks (do not count as independent trials)

Run by an AI assistant for the maintainer on 2027-01-01, on one Windows 11 machine, using fresh installs of the built packages. They find bugs; they say nothing about whether other developers find Toolright clear or useful.

| Role | What was done | Result |
|---|---|---|
| Python developer | pip install, a small notes server, 10 prompts, `ollama:qwen2.5:1.5b`, then all descriptions made vague | 100% accuracy fell to 80% and `compare` reported the regression. About a minute of run time |
| Node developer | npm install, the official filesystem server, `list`, `lint`, `eval`, `stress`, `compare` with the offline heuristic | All worked. `lint` flagged the two near-identical directory tools |
| First-time user making mistakes | UTF-16 file, missing files, broken server command, model not downloaded, missing `ollama:` prefix, typos | All exited 1. Four messages were unhelpful or wrong to fail, and were fixed |
