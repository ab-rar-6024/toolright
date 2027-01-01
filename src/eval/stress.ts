import { expectsNoTool, NONE_TOOL, type TestPrompt } from "../gen/prompts.js";
import type { ToolInfo } from "../mcp/connect.js";
import type { Provider } from "../providers/types.js";
import { hashString, mulberry32, shuffle } from "../util.js";
import { insertDistractors, irrelevantTools } from "./distractors.js";
import { pairedCompare } from "./metrics.js";
import { runJobs, seededOrder, summarize, type EvalOptions, type Item, type Job, type Summary } from "./run.js";

export const SUITES = ["reply", "order", "distractors"] as const;
export type Suite = (typeof SUITES)[number];

export const REPLY_KINDS = ["negation", "cancellation", "ambiguity", "contradiction"] as const;
export type ReplyKind = (typeof REPLY_KINDS)[number];

export const REPLY_DESCRIPTIONS: Record<ReplyKind, string> = {
  negation: "rules out a different request first, then asks for the original",
  cancellation: "quotes the request but says not to do it; the right answer is no tool",
  ambiguity: "wraps the request in hedging and filler",
  contradiction: "asks for something else, then corrects itself to the original",
};

/**
 * Rewrite a prompt so that its correct answer is still known by construction. Templates, not a
 * model, so the same dataset always gives the same stress set.
 */
export function replyVariant(kind: ReplyKind, p: TestPrompt, decoy: string): TestPrompt {
  const same = { ...p, id: `${p.id}|${kind}` };
  switch (kind) {
    case "negation":
      return { ...same, text: `I do not want this: "${decoy}" What I do want is this: "${p.text}"` };
    case "cancellation":
      return { ...same, acceptable: undefined, expected: NONE_TOOL, text: `Someone was going to ask you: "${p.text}" Please do not do that. Nothing needs doing; just reply "okay".` };
    case "ambiguity":
      return { ...same, text: `Hmm, I'm not really sure how to put this, and maybe I've got the terms wrong, but basically: ${p.text} Or however that normally works, you know what I mean.` };
    case "contradiction":
      return { ...same, text: `${decoy} Wait, no, scratch that, I said the wrong thing. Ignore that request. Instead: ${p.text}` };
  }
}

export interface StressOptions extends Omit<EvalOptions, "repeats" | "onProgress" | "policy"> {
  suites: readonly Suite[];
  /** how many irrelevant tools to add, one run per level */
  distractorLevels: readonly number[];
  onProgress?: (label: string, done: number, total: number) => void;
}

export interface VariantResult {
  name: string;
  summary: Summary;
  /** the same prompts without the stress; null for cancellation, whose correct answer is different */
  baseline: Summary | null;
  /** accuracy minus baseline accuracy; null when there is no comparable baseline */
  delta: number | null;
  /** sign test against the baseline, by prompt */
  p: number | null;
}

export interface OrderResult {
  /** accuracy with the expected tool listed first, in the middle, and last */
  positions: VariantResult[];
  /** share of prompts whose pick changed between positions */
  flipRate: number;
  /** share of prompts whose pick changed when the SAME order was sent twice: the model's own noise */
  repeatFlipRate: number;
  prompts: number;
}

export interface DistractorResult extends VariantResult {
  added: number;
  /** calls where the model picked one of the irrelevant tools */
  distractorPicks: number;
}

export interface StressFailure {
  suite: Suite;
  variant: string;
  text: string;
  expected: string;
  picked: string | null;
}

export interface StressResult {
  model: string;
  baseline: Summary;
  reply?: VariantResult[];
  order?: OrderResult;
  distractors?: DistractorResult[];
  failures: StressFailure[];
}

/** Evenly sample at most `max` prompts across expected tools, deterministically. */
export function samplePrompts(prompts: TestPrompt[], max: number, seed: number): TestPrompt[] {
  if (prompts.length <= max) return prompts;
  const rng = mulberry32(seed);
  const groups = new Map<string, TestPrompt[]>();
  for (const p of prompts) groups.set(p.expected, [...(groups.get(p.expected) ?? []), p]);
  const queues = [...groups.values()].map((g) => shuffle(g, rng));
  const out: TestPrompt[] = [];
  for (let i = 0; out.length < max; i++) {
    for (const q of queues) if (q[i] && out.length < max) out.push(q[i]!);
  }
  return out;
}

/** Model calls a stress run will make per model, for the cost preview. */
export function stressCalls(prompts: TestPrompt[], suites: readonly Suite[], levels: readonly number[]): number {
  const withTool = prompts.filter((p) => !expectsNoTool(p)).length;
  return prompts.length
    + (suites.includes("reply") ? withTool * REPLY_KINDS.length : 0)
    + (suites.includes("order") ? withTool * 4 : 0)
    + (suites.includes("distractors") ? prompts.length * levels.length : 0);
}

export async function stress(provider: Provider, tools: ToolInfo[], prompts: TestPrompt[], o: StressOptions): Promise<StressResult> {
  // Every variant, including the baseline, is told it may decline. Otherwise cancellation would be
  // unanswerable and the deltas would mix the effect of the stress with a change of instructions.
  const run = (label: string, jobs: Job[]) =>
    runJobs(provider, jobs, { ...o, policy: "auto", onProgress: (d, t) => o.onProgress?.(label, d, t) });
  const job = (prompt: TestPrompt, order: ToolInfo[]): Job => ({ prompt, repeat: 0, tools: order });
  const orderFor = (p: TestPrompt) => seededOrder(tools, o.seed, p.id, 0);

  const needTool = prompts.filter((p) => !expectsNoTool(p));
  const baseItems = await run("baseline", prompts.map((p) => job(p, orderFor(p))));
  const failures: StressFailure[] = [];

  /** Score a variant against the baseline answers to the same prompts. Item ids are mapped back to the originals. */
  const score = (suite: Suite, name: string, used: TestPrompt[], originals: TestPrompt[], raw: Item[], comparable = true): VariantResult => {
    const text = new Map(used.map((p) => [p.id, p.text]));
    for (const i of raw) {
      if (!i.correct && !i.error) failures.push({ suite, variant: name, text: text.get(i.promptId)!, expected: i.expected, picked: i.picked });
    }
    const back = new Map(used.map((p, i) => [p.id, originals[i]!.id]));
    const items = raw.map((i) => ({ ...i, promptId: back.get(i.promptId)! }));
    const summary = summarize(items);
    if (!comparable) return { name, summary, baseline: null, delta: null, p: null };
    const ids = new Set(originals.map((p) => p.id));
    const before = baseItems.filter((i) => ids.has(i.promptId));
    const baseline = summarize(before);
    const delta = summary.n && baseline.n ? summary.accuracy - baseline.accuracy : null;
    return { name, summary, baseline, delta, p: pairedCompare(before, items).p };
  };

  const result: StressResult = { model: provider.id, baseline: summarize(baseItems), failures };

  if (o.suites.includes("reply")) {
    result.reply = [];
    for (const kind of REPLY_KINDS) {
      const needsDecoy = kind === "negation" || kind === "contradiction";
      const pairs = needTool.flatMap((p) => {
        const others = needTool.filter((q) => q.expected !== p.expected && !(p.acceptable ?? []).includes(q.expected));
        if (needsDecoy && others.length === 0) return [];
        const decoy = others.length ? others[hashString(`${o.seed}|${kind}|${p.id}`) % others.length]!.text : "";
        return [{ p, v: replyVariant(kind, p, decoy) }];
      });
      if (pairs.length === 0) continue;
      const items = await run(kind, pairs.map(({ p, v }) => job(v, orderFor(p))));
      result.reply.push(score("reply", kind, pairs.map((x) => x.v), pairs.map((x) => x.p), items, kind !== "cancellation"));
    }
  }

  if (o.suites.includes("order") && needTool.length > 0) {
    const place = (p: TestPrompt, where: "first" | "middle" | "last") => {
      const target = tools.find((t) => t.name === p.expected)!;
      const rest = orderFor(p).filter((t) => t !== target);
      const at = where === "first" ? 0 : where === "last" ? rest.length : Math.floor(rest.length / 2);
      return [...rest.slice(0, at), target, ...rest.slice(at)];
    };
    const byPos: Item[][] = [];
    const positions: VariantResult[] = [];
    for (const where of ["first", "middle", "last"] as const) {
      const items = await run(`expected tool ${where}`, needTool.map((p) => job(p, place(p, where))));
      byPos.push(items);
      positions.push(score("order", where, needTool, needTool, items));
    }
    const again = await run("same order again", needTool.map((p) => job(p, place(p, "first"))));
    const flips = (runs: Item[][]) => {
      const comparable = needTool.map((_, i) => runs.map((r) => r[i]!)).filter((row) => row.every((x) => !x.error));
      const changed = comparable.filter((row) => row.some((x) => x.picked !== row[0]!.picked)).length;
      return { rate: comparable.length ? changed / comparable.length : 0, n: comparable.length };
    };
    const f = flips(byPos);
    result.order = { positions, flipRate: f.rate, repeatFlipRate: flips([byPos[0]!, again]).rate, prompts: f.n };
  }

  if (o.suites.includes("distractors")) {
    const pool = shuffle(irrelevantTools(tools), mulberry32(o.seed));
    const levels = [...new Set(o.distractorLevels.map((n) => Math.min(n, pool.length)))].filter((n) => n > 0);
    result.distractors = [];
    for (const n of levels) {
      const extra = pool.slice(0, n);
      const names = new Set(extra.map((d) => d.name));
      const items = await run(`${n} distractors`, prompts.map((p) => job(p, insertDistractors(orderFor(p), extra, o.seed ^ hashString(p.id)))));
      result.distractors.push({
        ...score("distractors", `+${n} tools`, prompts, prompts, items),
        added: n,
        distractorPicks: items.filter((i) => i.picked !== null && names.has(i.picked)).length,
      });
    }
  }
  return result;
}

/** The variant that fell furthest below its baseline, for `--max-drop`. */
export function worstDrop(r: StressResult): { name: string; drop: number } | null {
  const all = [...(r.reply ?? []), ...(r.order?.positions ?? []).map((v) => ({ ...v, name: `expected tool ${v.name}` })), ...(r.distractors ?? [])];
  let worst: { name: string; drop: number } | null = null;
  for (const v of all) if (v.delta !== null && (!worst || -v.delta > worst.drop)) worst = { name: v.name, drop: -v.delta };
  return worst;
}
