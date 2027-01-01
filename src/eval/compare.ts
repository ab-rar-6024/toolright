import type { TestPrompt } from "../gen/prompts.js";
import { readJson } from "../io.js";
import { dict } from "../util.js";
import { modelMetrics, pairedCompare, type ModelMetrics, type Paired } from "./metrics.js";
import { perTool, type EvalResult, type Item } from "./run.js";

/** The parts of eval.json a comparison needs. Files written by 0.0.x have no `run` or `summary`. */
export interface LoadedEval {
  results: EvalResult[];
  prompts: TestPrompt[];
  run?: { policy?: string; seed?: number; repeats?: number };
}

export async function loadEval(path: string): Promise<LoadedEval> {
  const d = (await readJson(path)) as any;
  const ok = d && Array.isArray(d.results) && Array.isArray(d.prompts)
    && d.results.every((r: any) => typeof r?.model === "string" && Array.isArray(r.items));
  if (!ok) throw new Error(`${path} is not a Toolright eval.json (expected "results" and "prompts").`);
  return d as LoadedEval;
}

export interface ToolChange {
  tool: string;
  before: number;
  after: number;
  n: number;
}

export interface ModelComparison {
  model: string;
  before: ModelMetrics;
  after: ModelMetrics;
  paired: Paired;
  /** accuracy drop, positive when things got worse */
  drop: number;
  regressed: boolean;
  tools: ToolChange[];
  newFailures: Array<{ text: string; expected: string; before: string | null; after: string | null }>;
}

export interface Comparison {
  models: ModelComparison[];
  maxDrop: number;
  /** prompts present in both runs with the same text and answer */
  prompts: number;
  warnings: string[];
  regressed: boolean;
}

const key = (p: TestPrompt) => JSON.stringify([p.text, p.expected, [...(p.acceptable ?? [])].sort()]);

/**
 * Compare two eval runs on the prompts they share. Only shared prompts count: otherwise adding
 * hard prompts in a pull request would look like a regression.
 */
export function compareEvals(base: LoadedEval, cur: LoadedEval, maxDrop: number): Comparison {
  const warnings: string[] = [];
  const baseKeys = new Map(base.prompts.map((p) => [p.id, key(p)]));
  const shared = new Map(cur.prompts.filter((p) => baseKeys.get(p.id) === key(p)).map((p) => [p.id, p]));
  if (shared.size === 0) throw new Error("The two runs share no prompts, so they cannot be compared. Use the same --prompts file for both.");
  const skipped = Math.max(base.prompts.length, cur.prompts.length) - shared.size;
  if (skipped > 0) warnings.push(`${skipped} prompt(s) are not in both runs and were left out of the comparison.`);
  for (const k of ["policy", "seed", "repeats"] as const) {
    const [a, b] = [base.run?.[k], cur.run?.[k]];
    if (a !== undefined && b !== undefined && a !== b) warnings.push(`The runs used a different ${k} (${a} vs ${b}), which can change results on its own.`);
  }

  const models: ModelComparison[] = [];
  for (const after of cur.results) {
    const before = base.results.find((r) => r.model === after.model);
    if (!before) {
      warnings.push(`${after.model} is not in the baseline, so it was not compared.`);
      continue;
    }
    const a: Item[] = before.items.filter((i) => shared.has(i.promptId));
    const b: Item[] = after.items.filter((i) => shared.has(i.promptId));
    // Carry `complete` so a truncated run is not mistaken for a full one.
    const ma = modelMetrics({ ...before, items: a });
    const mb = modelMetrics({ ...after, items: b });
    if (ma.n === 0 || mb.n === 0) throw new Error(`${after.model} has no scored answers on the shared prompts, so it cannot be compared.`);
    if (!ma.complete || !mb.complete) warnings.push(`${after.model}: one of the runs is incomplete.`);
    const paired = pairedCompare(a, b);
    const ta = perTool(a);
    const tb = perTool(b);
    const firstBefore = dict(a.filter((i) => !i.error).reverse().map((i) => [i.promptId, i] as const));
    const firstWrong = dict(b.filter((i) => !i.error && !i.correct).reverse().map((i) => [i.promptId, i] as const));
    const drop = ma.accuracy - mb.accuracy;
    models.push({
      model: after.model,
      before: ma,
      after: mb,
      paired,
      drop,
      regressed: drop > maxDrop + 1e-9,
      tools: Object.keys(ta)
        .filter((t) => tb[t] && Math.abs(ta[t]!.accuracy - tb[t]!.accuracy) > 1e-9)
        .map((t) => ({ tool: t, before: ta[t]!.accuracy, after: tb[t]!.accuracy, n: tb[t]!.n }))
        .sort((x, y) => x.after - x.before - (y.after - y.before)),
      newFailures: paired.worse.map((id) => ({
        text: shared.get(id)!.text,
        expected: shared.get(id)!.expected,
        before: firstBefore[id]?.picked ?? null,
        after: firstWrong[id]?.picked ?? null,
      })),
    });
  }
  for (const r of base.results) {
    if (!cur.results.some((c) => c.model === r.model)) warnings.push(`${r.model} is in the baseline but missing from the current run.`);
  }
  if (models.length === 0) throw new Error("The two runs have no model in common, so there is nothing to compare.");
  return { models, maxDrop, prompts: shared.size, warnings, regressed: models.some((m) => m.regressed) };
}

