import type { ToolInfo } from "../mcp/connect.js";
import { expectsNoTool, isCorrect, type TestPrompt } from "../gen/prompts.js";
import type { Provider, ToolPolicy, Usage } from "../providers/types.js";
import { dict, hashString, mapLimit, mulberry32, shuffle, wilson } from "../util.js";

export class BudgetExceeded extends Error {
  /** results gathered before the budget ran out */
  partial: Item[] = [];
  constructor(max: number) {
    super(`Call budget of ${max} model calls reached. Raise it with --max-calls.`);
  }
}

/** Shared cap on model calls across a whole run. */
export class Budget {
  calls = 0;
  constructor(public max = Infinity) {}
  charge(n = 1): void {
    if (this.calls + n > this.max) throw new BudgetExceeded(this.max);
    this.calls += n;
  }
}

/** Thrown when a provider fails call after call (bad key, server down) so we stop instead of burning the run. */
export class ProviderUnavailable extends Error {
  constructor(provider: string, lastError: string) {
    super(`${provider} is failing every request, so the run was stopped. Last error: ${lastError}`);
  }
}

/** Above this share of failed API calls, the remaining answers may not represent the prompt set. */
export const MAX_ERROR_RATE = 0.1;

/** Consecutive failed calls before we give up on a provider. */
export const MAX_CONSECUTIVE_ERRORS = 8;

export interface Item {
  promptId: string;
  expected: string;
  picked: string | null;
  correct: boolean;
  repeat: number;
  error?: string;
  latencyMs?: number;
  usage?: Usage;
}

export interface EvalResult {
  model: string;
  /** false when the run stopped before every prompt was scored */
  complete?: boolean;
  items: Item[];
}

export interface EvalOptions {
  repeats: number;
  concurrency: number;
  seed: number;
  budget?: Budget;
  /** what the model is told about declining; by default "auto" if any prompt needs no tool, else "forced" */
  policy?: ToolPolicy;
  onProgress?: (done: number, total: number) => void;
}

/** Which instruction to give the model. One run uses one policy throughout, so its prompts are comparable. */
export function defaultPolicy(prompts: TestPrompt[]): ToolPolicy {
  const noTool = (p: TestPrompt) => expectsNoTool(p) || (p.acceptable ?? []).some((expected) => expectsNoTool({ expected }));
  return prompts.some(noTool) ? "auto" : "forced";
}

/** Deterministic tool order for one (prompt, repeat). */
export function seededOrder(tools: ToolInfo[], seed: number, promptId: string, repeat: number): ToolInfo[] {
  return shuffle(tools, mulberry32((seed ^ hashString(promptId) ^ Math.imul(repeat + 1, 0x9e3779b1)) >>> 0));
}

export interface Job {
  prompt: TestPrompt;
  repeat: number;
  /** tools in exactly the order the model will see them */
  tools: ToolInfo[];
}

/** Ask the model about every job. Results line up with `jobs`. */
export async function runJobs(
  provider: Provider,
  jobs: Job[],
  opts: Omit<EvalOptions, "repeats" | "seed">,
): Promise<Item[]> {
  const policy = opts.policy ?? defaultPolicy(jobs.map((j) => j.prompt));
  let done = 0;
  let consecutiveErrors = 0;
  let fatal: ProviderUnavailable | undefined;
  let overBudget: BudgetExceeded | undefined;
  const results = await mapLimit(jobs, opts.concurrency, async ({ prompt: p, repeat, tools }): Promise<Item | undefined> => {
    if (fatal || overBudget) return undefined; // another worker already stopped the run
    try {
      opts.budget?.charge();
    } catch (e) {
      if (!(e instanceof BudgetExceeded)) throw e;
      overBudget ??= e;
      return undefined;
    }
    const res = await provider.pick(tools, p.text, { policy });
    opts.onProgress?.(++done, jobs.length);
    if (res.error) {
      if (++consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) fatal ??= new ProviderUnavailable(provider.id, res.error);
    } else {
      consecutiveErrors = 0;
    }
    return {
      promptId: p.id,
      expected: p.expected,
      picked: res.tool,
      correct: !res.error && isCorrect(p, res.tool),
      repeat,
      ...(res.error ? { error: res.error } : {}),
      ...(res.latencyMs !== undefined ? { latencyMs: Math.round(res.latencyMs * 10) / 10 } : {}),
      ...(res.usage ? { usage: res.usage } : {}),
    };
  });
  if (fatal) throw fatal;
  const items = results.filter((i): i is Item => i !== undefined);
  if (overBudget) {
    overBudget.partial = items;
    throw overBudget;
  }
  return items;
}

/**
 * Run every prompt `repeats` times and record which tool the model picks.
 * Tool order is shuffled per (prompt, repeat) but deterministically from the seed, so a
 * before/after comparison shows the model the same orderings: differences come from the
 * descriptions, not from luck of the shuffle.
 */
export async function evaluate(
  provider: Provider,
  tools: ToolInfo[],
  prompts: TestPrompt[],
  opts: EvalOptions,
): Promise<EvalResult> {
  const jobs = prompts.flatMap((prompt) =>
    Array.from({ length: opts.repeats }, (_, repeat) => ({ prompt, repeat, tools: seededOrder(tools, opts.seed, prompt.id, repeat) })));
  return { model: provider.id, items: await runJobs(provider, jobs, opts) };
}

export interface Summary {
  n: number;
  correct: number;
  errors: number;
  accuracy: number;
  ci: [number, number];
}

/** Accuracy over items (API errors are excluded from the denominator and counted separately). */
export function summarize(items: Item[]): Summary {
  const errors = items.filter((i) => i.error).length;
  const valid = items.filter((i) => !i.error);
  const correct = valid.filter((i) => i.correct).length;
  return {
    n: valid.length,
    correct,
    errors,
    accuracy: valid.length ? correct / valid.length : 0,
    ci: wilson(correct, valid.length),
  };
}

export function filterItems(res: EvalResult, promptIds: Set<string>): Item[] {
  return res.items.filter((i) => promptIds.has(i.promptId));
}

export function perTool(items: Item[]): Record<string, Summary> {
  const by = new Map<string, Item[]>();
  for (const i of items) by.set(i.expected, [...(by.get(i.expected) ?? []), i]);
  return dict([...by].map(([k, v]) => [k, summarize(v)] as const));
}

export interface Confusion {
  expected: string;
  picked: string | null;
  count: number;
}

export function confusions(items: Item[]): Confusion[] {
  const m = new Map<string, Confusion>();
  for (const i of items) {
    if (i.correct || i.error) continue;
    const key = `${i.expected}\u0000${i.picked}`;
    const c = m.get(key) ?? { expected: i.expected, picked: i.picked, count: 0 };
    c.count++;
    m.set(key, c);
  }
  return [...m.values()].sort((a, b) => b.count - a.count);
}

/** Rough prompt-token estimate for one pick call, used only for the pre-run cost preview. */
export function estimateTokensPerCall(tools: ToolInfo[]): number {
  const chars = tools.reduce((n, t) => n + t.name.length + t.description.length + JSON.stringify(t.inputSchema).length, 0);
  return Math.ceil(chars / 4) + 150;
}
