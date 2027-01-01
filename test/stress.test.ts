import { describe, expect, it } from "vitest";
import { insertDistractors, irrelevantTools } from "../src/eval/distractors.js";
import { replyVariant, samplePrompts, stress, stressCalls, SUITES, worstDrop } from "../src/eval/stress.js";
import { Budget } from "../src/eval/run.js";
import type { TestPrompt } from "../src/gen/prompts.js";
import type { ToolInfo } from "../src/mcp/connect.js";
import type { PickOptions, Provider } from "../src/providers/types.js";
import { stressReport } from "../src/report/index.js";

const tool = (name: string, description = name): ToolInfo => ({ name, description, inputSchema: {} });
const tools = ["alpha", "beta", "gamma", "delta"].map((n) => tool(n));
const prompts: TestPrompt[] = tools.flatMap((t) => [0, 1].map((i) => ({ id: `${t.name}#${i}`, text: `please do ${t.name} job ${i}`, expected: t.name, kind: "direct" as const, split: "test" as const })));
const opts = { suites: SUITES, distractorLevels: [2, 5], concurrency: 2, seed: 1 };
const provider = (pick: (tools: ToolInfo[], text: string, o?: PickOptions) => string | null): Provider => ({
  id: "fake", local: true, pick: async (t, p, o) => ({ tool: pick(t, p, o) }), complete: async () => "",
});
/** Understands every template: the last "do X job" that isn't cancelled. */
const perfect = provider((_t, text) => (text.includes("Please do not do that") ? null : [...text.matchAll(/do (\w+) job/g)].at(-1)![1]!));

describe("stress", () => {
  it("a perfect model keeps 100% everywhere and never flips", async () => {
    const budget = new Budget();
    const r = await stress(perfect, tools, prompts, { ...opts, budget });
    expect(r.reply!.map((v) => v.name)).toEqual(["negation", "cancellation", "ambiguity", "contradiction"]);
    for (const v of [...r.reply!, ...r.order!.positions, ...r.distractors!]) expect(v.summary.accuracy, v.name).toBe(1);
    expect(r.order!.flipRate).toBe(0);
    expect(r.failures).toEqual([]);
    expect(budget.calls).toBe(stressCalls(prompts, SUITES, [2, 5])); // the cost preview is exact
  });

  it("catches a model that always takes the first tool", async () => {
    const r = await stress(provider((t) => t[0]!.name), tools, prompts, { ...opts, suites: ["order"] });
    expect(r.order!.positions.map((p) => p.summary.accuracy)).toEqual([1, 0, 0]);
    expect(r.order!.flipRate).toBe(1);
    expect(r.order!.repeatFlipRate).toBe(0);
    expect(r.reply).toBeUndefined();
  });

  it("catches a model that acts on the first request it reads, or ignores a cancellation", async () => {
    const r = await stress(provider((_t, text) => text.match(/do (\w+) job/)![1]!), tools, prompts, { ...opts, suites: ["reply"] });
    const by = Object.fromEntries(r.reply!.map((v) => [v.name, v]));
    expect(by.contradiction!.delta).toBe(-1);
    expect(by.negation!.delta).toBe(-1);
    expect(by.ambiguity!.delta).toBe(0);
    expect(by.cancellation!.summary.accuracy).toBe(0);
    expect(by.cancellation!.delta).toBeNull(); // a different right answer has no comparable baseline
    expect(worstDrop(r)!.drop).toBe(1);
    expect(stressReport([r], prompts.length)).toContain("-100.0 pts");
  });

  it("counts picks of irrelevant tools", async () => {
    const real = new Set(tools.map((t) => t.name));
    const r = await stress(provider((t, text) => t.find((x) => !real.has(x.name))?.name ?? text.match(/do (\w+) job/)![1]!), tools, prompts, { ...opts, suites: ["distractors"] });
    expect(r.distractors!.map((d) => [d.added, d.distractorPicks])).toEqual([[2, 8], [5, 8]]);
  });

  it("sends the same neutral instructions to the baseline and every variant", async () => {
    const seen = new Set<string | undefined>();
    await stress(provider((_t, _p, o) => (seen.add(o?.policy), null)), tools, prompts, opts);
    expect([...seen]).toEqual(["auto"]);
  });

  it("never uses a decoy that is also an acceptable answer", async () => {
    const two = prompts.filter((p) => ["alpha", "beta"].includes(p.expected)).map((p) => ({ ...p, acceptable: ["alpha", "beta"] }));
    const r = await stress(perfect, tools, two, { ...opts, suites: ["reply"] });
    expect(r.reply!.map((v) => v.name)).toEqual(["cancellation", "ambiguity"]);
  });

  it("cancellation drops acceptable alternatives: the only right answer is no tool", () => {
    const v = replyVariant("cancellation", { ...prompts[0]!, acceptable: ["beta"] }, "");
    expect(v.expected).toBe("__none__");
    expect(v.acceptable).toBeUndefined();
  });

  it("samples evenly and deterministically", () => {
    const s = samplePrompts(prompts, 4, 3);
    expect(new Set(s.map((p) => p.expected)).size).toBe(4);
    expect(samplePrompts(prompts, 4, 3)).toEqual(s);
  });
});

describe("distractors", () => {
  it("leaves out tools related to yours", () => {
    const names = irrelevantTools([tool("weather_now", "Current weather"), tool("find_flight", "Find a flight")]).map((t) => t.name);
    expect(names).not.toContain("get_weather_forecast");
    expect(names).not.toContain("book_flight");
    expect(names.length).toBeGreaterThan(15);
  });

  it("keeps the real tools in their original relative order", () => {
    const out = insertDistractors(tools, irrelevantTools(tools).slice(0, 6), 9);
    expect(out).toHaveLength(10);
    expect(out.filter((t) => tools.includes(t))).toEqual(tools);
  });
});
