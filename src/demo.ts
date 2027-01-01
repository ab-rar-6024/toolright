import { fileURLToPath } from "node:url";
import { compareEvals, loadEval, type LoadedEval } from "./eval/compare.js";
import { confusions, evaluate, type Budget } from "./eval/run.js";
import { evalDocument, modelMetrics, type ModelMetrics } from "./eval/metrics.js";
import { loadPrompts, type TestPrompt } from "./gen/prompts.js";
import { lint } from "./lint/index.js";
import { loadTools, type ToolInfo } from "./mcp/connect.js";
import type { Provider } from "./providers/index.js";
import { clip, pct, pval, toolLabel } from "./report/format.js";

const asset = (name: string) => fileURLToPath(new URL(`../demo/${name}`, import.meta.url));

export interface DemoData {
  before: ToolInfo[];
  after: ToolInfo[];
  prompts: TestPrompt[];
}

export async function loadDemo(): Promise<DemoData> {
  const before = await loadTools({ toolsFile: asset("tools-before.json") });
  return { before, after: await loadTools({ toolsFile: asset("tools-after.json") }), prompts: await loadPrompts(asset("prompts.json"), before) };
}

export interface DemoRuns {
  before: LoadedEval;
  after: LoadedEval;
  /** false when the answers were recorded earlier and are being replayed */
  live: boolean;
}

/** Real answers from a real model, recorded with the command in demo/README.md. */
export const recordedRuns = async (): Promise<DemoRuns> => ({
  before: await loadEval(asset("recorded-before.json")),
  after: await loadEval(asset("recorded-after.json")),
  live: false,
});

export async function liveRuns(d: DemoData, provider: Provider, budget: Budget, onProgress: (label: string, done: number, total: number) => void): Promise<DemoRuns> {
  const run = async (label: string, tools: ToolInfo[]) => {
    const result = await evaluate(provider, tools, d.prompts, {
      repeats: 1, seed: 1, concurrency: provider.local ? 1 : 4, budget, onProgress: (n, t) => onProgress(label, n, t),
    });
    return evalDocument([result], d.prompts, tools, { seed: 1, repeats: 1, policy: "auto", modelCalls: result.items.length });
  };
  return { before: await run("before", d.before), after: await run("after", d.after), live: true };
}

const score = (m: ModelMetrics) => `${pct(m.accuracy)} correct (${m.correct} of ${m.n} requests, 95% interval ${pct(m.ci[0])}-${pct(m.ci[1])})`;

/** The whole walkthrough as text. Every number is computed here from the answers, none is written by hand. */
export async function demoText(d: DemoData, runs: DemoRuns): Promise<string> {
  const L: string[] = [];
  const model = runs.before.results[0]!.model;
  const before = modelMetrics(runs.before.results[0]!);
  const find = (tools: ToolInfo[], name: string) => tools.find((t) => t.name === name)!;
  const found = await lint(d.before);
  const pairs = found.pairs.filter((p) => !p.disambiguated && !p.opposites);

  L.push("TOOLRIGHT DEMO: does an agent pick the right tool?", "");
  L.push(`A made-up company server has ${d.before.length} tools in look-alike pairs. Two of them:`, "");
  for (const n of ["remove_member", "deactivate_member"]) L.push(`  ${n}: "${find(d.before, n).description}"`);
  L.push("", "One deletes all of a member's data forever. The other is reversible. Nothing says which.", "");

  L.push("1. LINT: instant, no model", "");
  for (const p of pairs) L.push(`  ${p.a} / ${p.b}: ${Math.round(p.score * 100)}% similar, with nothing to tell them apart`);

  L.push("", `2. EVAL: ${d.prompts.length} requests, including ${before.negatives} that need no tool`, "");
  L.push(runs.live ? `  Just now, ${model} answered:` : `  Recorded earlier from a real run of ${model} (replayed here, so you need no model):`);
  L.push(`  ${score(before)}`);
  const wrong = confusions(runs.before.results[0]!.items).slice(0, 3);
  for (const c of wrong) L.push(`  - needed ${toolLabel(c.expected)}, picked ${toolLabel(c.picked)}: ${c.count}x`);

  L.push("", "3. COMPARE: after rewriting the descriptions to say when to use each tool", "");
  L.push(`  remove_member: "${find(d.after, "remove_member").description}"`, "");
  const c = compareEvals(runs.before, runs.after, 0.05);
  if (c.problems.length || !c.models[0]) {
    L.push("  No verdict:", ...c.problems.map((p) => `  - ${p}`));
  } else {
    const m = c.models[0];
    L.push(`  Before: ${score(m.before)}`, `  After:  ${score(m.after)}`);
    L.push(`  ${m.paired.better.length} requests improved, ${m.paired.worse.length} got worse (p = ${pval(m.paired.p)}).`);
    for (const f of m.newFailures.slice(0, 2)) L.push(`  - now wrong: "${clip(f.text, 90)}" (needed ${toolLabel(f.expected)}, picked ${toolLabel(f.after)})`);
    L.push("", `  ${conclusion(m.drop, m.paired.p, c.regressed)}`);
  }
  L.push("", "TRY IT ON YOUR SERVER", "");
  L.push("  toolright lint -- node your-server.js", "  toolright demo --out my-demo     save these tools, prompts and an HTML report");
  if (!runs.live) L.push("  toolright demo -m ollama:qwen2.5:1.5b     run this for real on your machine");
  return L.join("\n") + "\n";
}

/** Says only what the numbers support, whichever way a live run turns out. */
export function conclusion(drop: number, p: number, regressed: boolean): string {
  const chance = p > 0.05 ? " With this few requests it could still be chance, so add more before relying on it." : "";
  if (Math.abs(drop) < 1e-9) return "No change overall: for this model the rewrite made no measurable difference. Worth knowing before you ship it.";
  if (drop < 0) return `The rewrite scored higher.${chance}`;
  return `The rewrite scored lower${regressed ? ", and compare would fail your build" : ""}. Rewrites can hurt, which is why you measure.${chance}`;
}
