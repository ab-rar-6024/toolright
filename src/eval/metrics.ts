import { createHash } from "node:crypto";
import { expectsNoTool, type TestPrompt } from "../gen/prompts.js";
import type { ToolInfo } from "../mcp/connect.js";
import type { ToolPolicy } from "../providers/types.js";
import { VERSION } from "../version.js";
import { summarize, type EvalResult, type Item, type Summary } from "./run.js";

/** US dollars per million tokens. Always supplied by the user: a built-in price list would go stale. */
export interface Price {
  input: number;
  output: number;
}

/** Parse `--price "groq:some/model=0.15,0.60"`. Model ids may contain ":" and "/", so split on the last "=". */
export function parsePrice(spec: string): [string, Price] {
  const i = spec.lastIndexOf("=");
  const parts = spec.slice(i + 1).split(",").map((s) => (s.trim() === "" ? NaN : Number(s)));
  if (i < 1 || parts.length !== 2 || parts.some((n) => !Number.isFinite(n) || n < 0)) {
    throw new Error(`--price must look like "provider:model=<input>,<output>" in USD per million tokens (got "${spec}").`);
  }
  return [spec.slice(0, i).trim(), { input: parts[0]!, output: parts[1]! }];
}

export interface ModelMetrics extends Summary {
  model: string;
  complete: boolean;
  /** a tool was needed and the model called a wrong one */
  incorrectCalls: number;
  /** a tool was needed and the model called none */
  missedCalls: number;
  /** no tool was needed and the model called one anyway */
  unnecessaryCalls: number;
  /** scored calls whose prompt needed no tool */
  negatives: number;
  latencyMs: { mean: number; p50: number; p95: number } | null;
  /** totals over the calls that reported usage; retries and the preflight call are not included */
  tokens: { input: number; output: number; reportedCalls: number } | null;
  /** null when no --price was given or the provider reported no tokens */
  costUsd: number | null;
}

/** Nearest-rank percentile of an ascending list. */
function percentile(sorted: number[], p: number): number {
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;
}

export function modelMetrics(r: EvalResult, prices: ReadonlyMap<string, Price> = new Map()): ModelMetrics {
  const valid = r.items.filter((i) => !i.error);
  const wrong = valid.filter((i) => !i.correct);
  const lat = valid.flatMap((i) => (i.latencyMs === undefined ? [] : [i.latencyMs])).sort((a, b) => a - b);
  const used = valid.flatMap((i) => (i.usage ? [i.usage] : []));
  const tokens = used.length
    ? { input: used.reduce((s, u) => s + u.input, 0), output: used.reduce((s, u) => s + u.output, 0), reportedCalls: used.length }
    : null;
  const price = prices.get(r.model);
  return {
    model: r.model,
    complete: r.complete !== false,
    ...summarize(r.items),
    incorrectCalls: wrong.filter((i) => !expectsNoTool(i) && i.picked !== null).length,
    missedCalls: wrong.filter((i) => !expectsNoTool(i) && i.picked === null).length,
    unnecessaryCalls: wrong.filter((i) => expectsNoTool(i)).length,
    negatives: valid.filter((i) => expectsNoTool(i)).length,
    latencyMs: lat.length ? { mean: lat.reduce((a, b) => a + b, 0) / lat.length, p50: percentile(lat, 0.5), p95: percentile(lat, 0.95) } : null,
    tokens,
    costUsd: price && tokens ? (tokens.input * price.input + tokens.output * price.output) / 1e6 : null,
  };
}

/** Exact two-sided sign test on paired outcomes: how surprising is this split if both sides were equal? */
export function signTest(better: number, worse: number): number {
  const n = better + worse;
  if (n === 0) return 1;
  const k = Math.min(better, worse);
  // Sum in log space so large n doesn't overflow.
  let logC = 0;
  let tail = 0;
  for (let i = 0; i <= k; i++) {
    tail += Math.exp(logC - n * Math.LN2);
    logC += Math.log(n - i) - Math.log(i + 1);
  }
  return Math.min(1, 2 * tail);
}

export interface Paired {
  /** prompts scored on both sides */
  prompts: number;
  better: string[];
  worse: string[];
  p: number;
}

/** Mean correctness per prompt. Repeats of one prompt are not independent, so the prompt is the unit. */
export function promptScores(items: Item[]): Map<string, number> {
  const by = new Map<string, { ok: number; n: number }>();
  for (const i of items) {
    if (i.error) continue;
    const s = by.get(i.promptId) ?? { ok: 0, n: 0 };
    s.n++;
    if (i.correct) s.ok++;
    by.set(i.promptId, s);
  }
  return new Map([...by].map(([id, s]) => [id, s.ok / s.n]));
}

/** Prompt-by-prompt comparison of two sets of results ("better" = b beats a). */
export function pairedCompare(a: Item[], b: Item[]): Paired {
  const sa = promptScores(a);
  const sb = promptScores(b);
  const better: string[] = [];
  const worse: string[] = [];
  let prompts = 0;
  for (const [id, before] of sa) {
    const after = sb.get(id);
    if (after === undefined) continue;
    prompts++;
    if (after > before) better.push(id);
    else if (after < before) worse.push(id);
  }
  return { prompts, better, worse, p: signTest(better.length, worse.length) };
}

const sha = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 16);

/** Fingerprint of exactly what was asked, so two reports can prove they used the same dataset. */
export const datasetHash = (prompts: TestPrompt[]): string =>
  sha([...prompts].sort((a, b) => (a.id < b.id ? -1 : 1)).map((p) => [p.id, p.text, p.expected, p.acceptable ?? []]));
export const toolsHash = (tools: ToolInfo[]): string =>
  sha([...tools].sort((a, b) => (a.name < b.name ? -1 : 1)).map((t) => [t.name, t.description, t.inputSchema]));

/** The eval.json document. `results` and `prompts` keep their 0.0.x shape. */
export interface EvalDocument {
  schemaVersion: 1;
  toolright: string;
  run: { seed: number; repeats: number; policy: ToolPolicy; datasetHash: string; toolsHash: string; tools: number; modelCalls: number };
  summary: ModelMetrics[];
  results: EvalResult[];
  prompts: TestPrompt[];
}

export function evalDocument(
  results: EvalResult[],
  prompts: TestPrompt[],
  tools: ToolInfo[],
  run: { seed: number; repeats: number; policy: ToolPolicy; modelCalls: number },
  prices?: ReadonlyMap<string, Price>,
): EvalDocument {
  return {
    schemaVersion: 1,
    toolright: VERSION,
    run: { ...run, datasetHash: datasetHash(prompts), toolsHash: toolsHash(tools), tools: tools.length },
    summary: results.map((r) => modelMetrics(r, prices)),
    results,
    prompts,
  };
}
