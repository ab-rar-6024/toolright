# Developer trial

Toolright should not be widely announced until at least three developers who did not build it have completed this. It takes about 30 minutes on your own MCP server. Please don't ask the maintainers for help before step 5: where you get stuck is the result.

1. Install with `pip install toolright` or `npm install -g toolright`. You need Node.js 22.12+ either way. Check that `toolright --version` prints 0.1.2 or later.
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

A second AI-assisted trial of the published v0.1.0 was sent to the maintainer by its author: Debian 13, Node 24, `ollama:qwen2.5:1.5b`, a custom four-tool attendance server, 25 completed evaluations. These are its reported figures; the bugs were reproduced separately before being fixed.

- Found that `compare` passed an unfinished run, and that the call plan was one short. Both are fixed.
- Found `lint` over-warning about opposite actions such as clock in / clock out. Fixed.
- **Withdrawn:** an eight-seed comparison of good and vague descriptions, quoted here earlier as 233/240 and 234/240. The author later found that both sides had used the same descriptions, so it says nothing about description quality.

The same author retested v0.1.1, also AI-assisted, and confirmed those fixes. It led to these changes: results are no longer overwritten silently, `compare` refuses the same file twice and low prompt overlap, its messages are clearer, it accepts folders, and `toolright demo` exists. In that retest the original descriptions scored 28/30 and a vague clock-in description 29/30, too close to tell apart.
