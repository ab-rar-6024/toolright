# Demo data

What `toolright demo` shows. The server is synthetic; the model's answers are real.

- `tools-before.json`: the eight terse tools from `fixtures/company-tools.json`.
- `tools-after.json`: the same tools with descriptions written by hand from the behaviour documented in `fixtures/company-server.ts`. They were written once, before any result was seen, and not adjusted afterwards.
- `prompts.json`: the same 40 prompts as `fixtures/company-benchmark.json`.
- `recorded-before.json`, `recorded-after.json`: one run each of `ollama:qwen2.5:3b`, recorded on 2027-01-01. They are kept whatever they show.

To record again after changing the tools or prompts (a test fails until you do):

```bash
toolright eval --tools demo/tools-before.json --prompts demo/prompts.json -m ollama:qwen2.5:3b --repeats 1 -o before
toolright eval --tools demo/tools-after.json --prompts demo/prompts.json -m ollama:qwen2.5:3b --repeats 1 -o after
```

Then copy each `eval.json` over the recorded file.
