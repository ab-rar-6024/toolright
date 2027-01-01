import type { TestPrompt } from "../gen/prompts.js";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { readJson } from "../io.js";
import { dict } from "../util.js";
import { modelMetrics, pairedCompare, type ModelMetrics, type Paired } from "./metrics.js";
import { MAX_ERROR_RATE, perTool, type EvalResult, type Item } from "./run.js";

/** The parts of eval.json a comparison needs. Files written by 0.0.x have no `run` or `summary`. */
export interface LoadedEval {
  results: EvalResult[];
  prompts: TestPrompt[];
  run?: { policy?: string; seed?: number; repeats?: number; toolsHash?: string };
}

/** Accept the folder `eval -o` wrote as well as the file inside it. */
export async function evalPath(path: string): Promise<string> {
  const s = await stat(path).catch(() => undefined);
  return s?.isDirectory() ? join(path, "eval.json") : path;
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
  /** reasons the verdict can't be trusted; empty for a sound comparison */
  problems: string[];
  regressed: boolean;
}

export interface CompareOptions {
  /** compare partial runs anyway, on the prompts both sides scored */
  allowIncomplete?: boolean;
  /** compare runs made with a different seed, repeats or instructions anyway */
  allowMismatch?: boolean;
  /** smallest share of the baseline's prompts that must also be in the current run */
  minCoverage?: number;
}

/** Below this, most of what the baseline checked is no longer being checked. */
export const DEFAULT_MIN_COVERAGE = 0.5;

/** Why a run does not cover its prompts, or null if it does. Computed from the data, so it also catches old files. */
function gap(name: string, r: EvalResult, shared: ReadonlySet<string>): string | null {
  const items = r.items.filter((i) => shared.has(i.promptId));
  const scored = new Set(items.filter((i) => !i.error).map((i) => i.promptId)).size;
  const failed = items.filter((i) => i.error).length;
  if (r.complete === false || scored < shared.size) return `${r.model}: the ${name} run is incomplete. It has answers for only ${scored} of the ${shared.size} matching prompts.`;
  if (failed / items.length > MAX_ERROR_RATE) return `${r.model}: ${failed} of ${items.length} API calls failed in the ${name} run.`;
  return null;
}

const key = (p: TestPrompt) => JSON.stringify([p.text, p.expected, [...(p.acceptable ?? [])].sort()]);

/**
 * Compare two eval runs on the prompts they share. Only shared prompts count: otherwise adding
 * hard prompts in a pull request would look like a regression.
 */
export function compareEvals(base: LoadedEval, cur: LoadedEval, maxDrop: number, opts: CompareOptions = {}): Comparison {
  const warnings: string[] = [];
  const problems: string[] = [];
  const baseKeys = new Map(base.prompts.map((p) => [p.id, key(p)]));
  const shared = new Map(cur.prompts.filter((p) => baseKeys.get(p.id) === key(p)).map((p) => [p.id, p]));
  if (shared.size === 0) throw new Error("The two runs share no prompts, so they cannot be compared. Use the same --prompts file for both.");
  const skipped = Math.max(base.prompts.length, cur.prompts.length) - shared.size;
  if (skipped > 0) warnings.push(`${skipped} prompt(s) are not in both runs and were left out of the comparison.`);
  const coverage = shared.size / base.prompts.length;
  const minCoverage = opts.minCoverage ?? DEFAULT_MIN_COVERAGE;
  if (coverage < minCoverage) {
    problems.push(`Only ${shared.size} of the baseline's ${base.prompts.length} prompts are in the current run unchanged (${Math.floor(coverage * 100)}%, and at least ${Math.round(minCoverage * 100)}% is required).`);
  }
  if (base.run?.toolsHash && base.run.toolsHash === cur.run?.toolsHash) {
    warnings.push("Both runs tested exactly the same tools, so any difference is model noise, not the effect of a change.");
  }
  if (JSON.stringify(base) === JSON.stringify(cur)) warnings.push("The two reports are identical. Check that you did not compare a report with a copy of itself.");
  for (const k of ["policy", "seed", "repeats"] as const) {
    const [a, b] = [base.run?.[k], cur.run?.[k]];
    if (a !== undefined && b !== undefined && a !== b) {
      (opts.allowMismatch ? warnings : problems).push(`The runs used a different ${k} (${a} vs ${b}), which can change results on its own.`);
    }
  }

  const models: ModelComparison[] = [];
  for (const after of cur.results) {
    const before = base.results.find((r) => r.model === after.model);
    if (!before) {
      warnings.push(`${after.model} is not in the baseline, so it was not compared.`);
      continue;
    }
    const ids = new Set(shared.keys());
    for (const g of [gap("previous", before, ids), gap("current", after, ids)]) if (g) (opts.allowIncomplete ? warnings : problems).push(g);
    // Score both sides on the same prompts: 29/30 against 1/1 is not a comparison.
    const scoredIn = (r: EvalResult) => new Set(r.items.filter((i) => !i.error).map((i) => i.promptId));
    const [inBefore, inAfter] = [scoredIn(before), scoredIn(after)];
    const both = (i: Item) => ids.has(i.promptId) && inBefore.has(i.promptId) && inAfter.has(i.promptId);
    const a: Item[] = before.items.filter(both);
    const b: Item[] = after.items.filter(both);
    // Carry `complete` so a truncated run is not mistaken for a full one.
    const ma = modelMetrics({ ...before, items: a });
    const mb = modelMetrics({ ...after, items: b });
    if (ma.n === 0 || mb.n === 0) throw new Error(`${after.model} has no scored answers on the shared prompts, so it cannot be compared.`);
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
    if (!cur.results.some((c) => c.model === r.model)) (opts.allowIncomplete ? warnings : problems).push(`${r.model} is in the baseline but missing from the current run.`);
  }
  if (models.length === 0) throw new Error("The two runs have no model in common, so there is nothing to compare.");
  return { models, maxDrop, prompts: shared.size, warnings, problems, regressed: models.some((m) => m.regressed) };
}

