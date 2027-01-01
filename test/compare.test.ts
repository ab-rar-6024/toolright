import { spawn, spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compareEvals, type LoadedEval } from "../src/eval/compare.js";
import { datasetHash, modelMetrics, parsePrice, signTest } from "../src/eval/metrics.js";
import { defaultPolicy, evaluate, type Item } from "../src/eval/run.js";
import { loadPrompts, type TestPrompt } from "../src/gen/prompts.js";
import { openaiProvider } from "../src/providers/openai.js";
import { AUTO_SYSTEM, PICK_SYSTEM } from "../src/providers/types.js";
import { compareReport, evalReport, generateHtmlReport } from "../src/report/index.js";

const P = (id: string, expected: string, extra: Partial<TestPrompt> = {}): TestPrompt => ({ id, text: `text of ${id}`, expected, kind: "direct", split: "test", ...extra });
const I = (promptId: string, expected: string, picked: string | null, extra: Partial<Item> = {}): Item => ({
  promptId, expected, picked, correct: expected === "__none__" ? picked === null : picked === expected, repeat: 0, ...extra,
});

describe("metrics", () => {
  it("separates incorrect, missed and unnecessary calls, and leaves API errors out", () => {
    const m = modelMetrics({ model: "m", items: [
      I("1", "a", "a", { latencyMs: 100, usage: { input: 1000, output: 10 } }),
      I("2", "a", "b", { latencyMs: 300, usage: { input: 1000, output: 10 } }),
      I("3", "a", null), I("4", "__none__", "a"), I("5", "__none__", null),
      I("6", "a", null, { error: "HTTP 500", correct: false }),
    ] }, new Map([["m", { input: 1, output: 100 }]]));
    expect(m).toMatchObject({ n: 5, correct: 2, errors: 1, incorrectCalls: 1, missedCalls: 1, unnecessaryCalls: 1, negatives: 2 });
    expect(m.latencyMs).toEqual({ mean: 200, p50: 100, p95: 300 });
    expect(m.costUsd).toBeCloseTo((2000 * 1 + 20 * 100) / 1e6);
  });

  it("reports unknown cost as null, never as free", () => {
    expect(modelMetrics({ model: "m", items: [I("1", "a", "a")] }, new Map([["m", { input: 1, output: 1 }]])).costUsd).toBeNull();
  });

  it("parses prices for model ids containing : and /", () => {
    expect(parsePrice("groq:openai/gpt-oss-120b=0.15,0.6")).toEqual(["groq:openai/gpt-oss-120b", { input: 0.15, output: 0.6 }]);
    for (const bad of ["x", "x=1", "x=1,", "x=-1,2", "=1,2"]) expect(() => parsePrice(bad), bad).toThrow(/--price/);
  });

  it("sign test matches hand-computed values", () => {
    expect(signTest(0, 0)).toBe(1);
    expect(signTest(0, 5)).toBeCloseTo(0.0625);
    expect(signTest(1, 9)).toBeCloseTo(0.021484375);
    expect(signTest(5, 5)).toBe(1);
    expect(signTest(900, 1100)).toBeLessThan(0.001);
  });

  it("dataset hash ignores order but not content", () => {
    const a = P("1", "a"), b = P("2", "b");
    expect(datasetHash([a, b])).toBe(datasetHash([b, a]));
    expect(datasetHash([a, b])).not.toBe(datasetHash([a, { ...b, text: "changed" }]));
  });
});

describe("compareEvals", () => {
  const ids = Array.from({ length: 10 }, (_, i) => `p${i}`);
  const run = (wrong: number, extra: Partial<LoadedEval> = {}): LoadedEval => ({
    prompts: ids.map((id) => P(id, "a")),
    results: [{ model: "m", items: ids.map((id, i) => I(id, "a", i < wrong ? "b" : "a")) }],
    ...extra,
  });

  it("flags a drop beyond the limit and lists what broke", () => {
    const c = compareEvals(run(0), run(3), 0.05);
    expect(c.regressed).toBe(true);
    expect(c.models[0]!.newFailures).toHaveLength(3);
    const md = compareReport(c);
    expect(md).toContain("| Tool accuracy | 100% (10/10) | 70% (7/10) |");
    expect(md).toContain("could still be chance"); // 0 vs 3 discordant prompts: p = 0.25
  });

  it("does not flag an improvement or a drop exactly at the limit", () => {
    expect(compareEvals(run(3), run(0), 0).regressed).toBe(false);
    expect(compareEvals(run(0), run(1), 0.1).regressed).toBe(false);
  });

  it("ignores prompts added or reworded since the baseline", () => {
    const cur = run(0);
    cur.prompts.push(P("new", "a"));
    cur.results[0]!.items.push(I("new", "a", "b"));
    cur.prompts[0] = { ...cur.prompts[0]!, text: "reworded" };
    const c = compareEvals(run(0), cur, 0);
    expect(c.prompts).toBe(9);
    expect(c.regressed).toBe(false);
    expect(c.warnings.join()).toMatch(/left out/);
  });

  it("refuses comparisons that would be meaningless", () => {
    expect(() => compareEvals(run(0), { prompts: [P("z", "a")], results: [] }, 0)).toThrow(/share no prompts/);
    expect(() => compareEvals(run(0), { ...run(0), results: [{ model: "other", items: [] }] }, 0)).toThrow(/no model in common/);
    expect(() => compareEvals(run(0), { ...run(0), results: [{ model: "m", items: ids.map((id) => I(id, "a", null, { error: "x", correct: false })) }] }, 0)).toThrow(/no scored answers/);
  });

  it("escapes hostile names so they can't inject into a PR comment", () => {
    const evil = "x`|<img src=q>\n@everyone [l](http://e)";
    const mk = (picked: string): LoadedEval => ({ prompts: [P("1", evil)], results: [{ model: "m", items: [I("1", evil, picked)] }] });
    const md = compareReport(compareEvals(mk(evil), mk("b"), 0));
    expect(md).not.toContain("<img");
    expect(md).not.toContain("@everyone");
    expect(md).not.toMatch(/[^\\]\[l\]/);
  });
});

describe("datasets", () => {
  const tools = ["a", "b"].map((name) => ({ name, description: name, inputSchema: {} }));
  const file = async (v: unknown) => { const f = join(await mkdtemp(join(tmpdir(), "tr-")), "p.json"); await writeFile(f, typeof v === "string" ? v : JSON.stringify(v)); return f; };

  it("accepts alternative answers and rejects unknown ones", async () => {
    const [p] = await loadPrompts(await file([{ text: "hello", expected: "a", acceptable: ["b", "none"] }]), tools);
    const picks = ["a", "b", null, "c"];
    const r = await Promise.all(picks.map((tool) => evaluate({ id: "x", local: true, pick: async () => ({ tool }), complete: async () => "" }, tools, [p!], { repeats: 1, concurrency: 1, seed: 1 })));
    expect(r.map((x) => x.items[0]!.correct)).toEqual([true, true, true, false]);
    await expect(loadPrompts(await file([{ text: "x", expected: "a", acceptable: ["zzz"] }]), tools)).rejects.toThrow(/unknown tool "zzz"/);
  });

  it("can skip prompts for tools that don't exist yet", async () => {
    const f = await file([{ text: "x", expected: "a" }, { text: "y", expected: "new_tool" }]);
    expect(await loadPrompts(f, tools, 1, { skipUnknownTools: true })).toHaveLength(1);
  });

  it("gives duplicate ids distinct identities", async () => {
    const ps = await loadPrompts(await file([{ id: "1", text: "x", expected: "a" }, { id: "1", text: "y", expected: "b" }]), tools);
    expect(new Set(ps.map((p) => p.id)).size).toBe(2);
  });

  it("reads the UTF-16 files that Windows PowerShell's > writes", async () => {
    const f = join(await mkdtemp(join(tmpdir(), "tr-")), "p.json");
    await writeFile(f, Buffer.from("\uFEFF" + JSON.stringify([{ text: "Bücher 本", expected: "a" }]), "utf16le"));
    expect((await loadPrompts(f, tools))[0]!.text).toBe("Bücher 本");
  });

  it("names the file in every read error", async () => {
    await expect(loadPrompts("no/such.json", tools)).rejects.toThrow(/File not found: no\/such\.json/);
    await expect(loadPrompts(await file("{oops"), tools)).rejects.toThrow(/p\.json is not valid JSON/);
  });
});

describe("negative prompts", () => {
  it("let the model decline; otherwise it is told to always call a tool", async () => {
    const systems: string[] = [];
    const s = createServer((req, res) => {
      let b = "";
      req.on("data", (c) => (b += c)).on("end", () => {
        systems.push(JSON.parse(b).messages[0].content);
        res.end(JSON.stringify({ choices: [{ message: { content: "hi" } }], usage: { prompt_tokens: 7, completion_tokens: 2 } }));
      });
    });
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    const p = openaiProvider({ id: "x", baseUrl: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, model: "m" });
    const tools = [{ name: "a", description: "a", inputSchema: {} }];
    const o = { repeats: 1, concurrency: 1, seed: 1 };
    await evaluate(p, tools, [P("1", "a")], o);
    const r = await evaluate(p, tools, [P("1", "a"), P("2", "__none__")], o);
    expect(systems).toEqual([PICK_SYSTEM, AUTO_SYSTEM, AUTO_SYSTEM]);
    expect(r.items[0]!.usage).toEqual({ input: 7, output: 2 });
    expect(r.items[0]!.latencyMs).toBeGreaterThan(0);
    expect(defaultPolicy([P("1", "a", { acceptable: ["__none__"] })])).toBe("auto");
  });
});

const servers: Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); });

describe("reports", () => {
  it("HTML escapes data from servers, datasets and models", () => {
    const x = `<script>alert(1)</script>`;
    const html = generateHtmlReport(x, { evalResults: [{ model: x, items: [I("1", x, `"><img src=x>`)] }], prompts: [P("1", x, { text: x })] });
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img");
  });

  it("marks a partial run and compares models head to head", () => {
    const md = evalReport([{ model: "m1", items: [I("1", "a", "a")] }, { model: "m2", complete: false, items: [I("1", "a", "b")] }], [P("1", "a")], 1);
    expect(md).toContain("m2 (incomplete run)");
    expect(md).toContain("| m1 | m2 | 1 prompts | 0 prompts | 1.000 |");
  });
});

describe("exit codes", { timeout: 60_000 }, () => {
  const cli = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], { encoding: "utf8" });
  const ev = (dir: string, ...extra: string[]) => cli("eval", "--tools", "fixtures/confusing-tools.json", "-m", "heuristic", "--prompts", "fixtures/prompts.json", "--repeats", "1", "-o", dir, ...extra);

  it("eval: 2 for a missed gate, 1 for an unfinished run that still saves its partial report", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tr-"));
    expect(ev(dir, "--min-accuracy", "1").status).toBe(2);
    const r = ev(dir, "--max-calls", "5");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/incomplete/);
    const doc = JSON.parse(await readFile(join(dir, "eval.json"), "utf8"));
    expect(doc.results[0].items).toHaveLength(4); // 5 minus the preflight call
    expect(doc.summary[0].complete).toBe(false);
  });

  it("compare: 0 when equal, 2 on regression, 0 with --no-fail, 1 on bad input", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tr-"));
    expect(ev(dir, "--negatives", "3").status).toBe(0);
    const base = join(dir, "eval.json");
    const doc = JSON.parse(await readFile(base, "utf8"));
    for (const i of doc.results[0].items) Object.assign(i, { picked: "wrong", correct: false });
    const bad = join(dir, "bad.json");
    await writeFile(bad, JSON.stringify(doc));
    expect(cli("compare", base, base).status).toBe(0);
    expect(cli("compare", base, bad).status).toBe(2);
    expect(cli("compare", base, bad, "--no-fail").status).toBe(0);
    expect(cli("compare", base, "fixtures/confusing-tools.json").status).toBe(1);
  });

  it("stress runs offline end to end", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tr-"));
    const r = cli("stress", "--tools", "fixtures/confusing-tools.json", "-m", "heuristic", "--prompts", "fixtures/prompts.json", "--max-prompts", "10", "-o", dir, "--json");
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).results[0].distractors).toHaveLength(2);
    expect(cli("stress", "--tools", "fixtures/confusing-tools.json", "-m", "heuristic", "--prompts", "fixtures/prompts.json", "--suite", "nope").status).toBe(1);
  });

  it("first-run mistakes say what to do next", async () => {
    const tools = ["--tools", "fixtures/confusing-tools.json"];
    expect(cli("lint", "--", "no-such-server-cmd").stderr).toMatch(/did not start[\s\S]*Run that command yourself/);
    expect(cli("eval", ...tools, "-m", "qwen2.5:3b").stderr).toContain("ollama:qwen2.5:3b");
    const s = createServer((_q, res) => { res.writeHead(404); res.end('{"error":"model not found"}'); });
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    // Async spawn: the fake Ollama lives in this process, so a blocking call would deadlock.
    const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", "eval", ...tools, "--prompts", "fixtures/prompts.json", "-m", "ollama:nope"], {
      env: { ...process.env, OLLAMA_HOST: `127.0.0.1:${(s.address() as AddressInfo).port}` },
    });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    expect(await new Promise((r) => child.on("close", r))).toBe(1);
    expect(err).toContain("ollama pull nope");
  });

  it("ingest-logs fails when it extracts nothing", async () => {
    const f = join(await mkdtemp(join(tmpdir(), "tr-")), "e.jsonl");
    await writeFile(f, "{}\n");
    expect(cli("ingest-logs", f).status).toBe(1);
  });
});
