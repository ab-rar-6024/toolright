import { confusions, filterItems, perTool, summarize, type EvalResult } from "../eval/run.js";
import type { TestPrompt } from "../gen/prompts.js";
import { modelMetrics, pairedCompare, type Paired, type Price } from "../eval/metrics.js";
import type { ToolPolicy } from "../providers/types.js";
import { pct } from "../util.js";
import { int, mdCell, modelLabel, ms, pval, toolLabel, unnecessary, usd } from "./format.js";
import type { TuneResult } from "../tune/index.js";

const fmt = (s: ReturnType<typeof summarize>) =>
  s.n === 0 ? "n/a" : `${pct(s.accuracy)} (${s.correct}/${s.n}, CI ${pct(s.ci[0])}-${pct(s.ci[1])})`;

export interface ReportExtras {
  prices?: ReadonlyMap<string, Price>;
  policy?: ToolPolicy;
}

export function evalReport(results: EvalResult[], prompts: TestPrompt[], repeats: number, extras: ReportExtras = {}): string {
  const L: string[] = [];
  const all = results.map((r) => modelMetrics(r, extras.prices));
  L.push("# Toolright eval", "");
  L.push(`${prompts.length} prompts x ${repeats} runs per model. CI is a 95% Wilson interval.`, "");
  if (extras.policy === "auto") L.push("Some prompts need no tool, so models were told they may decline to call one.", "");
  L.push("| Model | Accuracy | Incorrect calls | Missed calls | Unnecessary calls | API errors |", "|---|---|---|---|---|---|");
  for (const m of all) {
    L.push(`| ${modelLabel(m.model)}${m.complete ? "" : " (incomplete run)"} | ${fmt(m)} | ${m.incorrectCalls} | ${m.missedCalls} | ${unnecessary(m)} | ${m.errors} |`);
  }
  L.push("", "## Cost and speed", "", "| Model | Input tokens | Output tokens | Mean latency | p95 latency | Cost |", "|---|---|---|---|---|---|");
  for (const m of all) {
    L.push(`| ${modelLabel(m.model)} | ${m.tokens ? int(m.tokens.input) : "n/a"} | ${m.tokens ? int(m.tokens.output) : "n/a"} | ${ms(m.latencyMs?.mean)} | ${ms(m.latencyMs?.p95)} | ${usd(m.costUsd)} |`);
  }
  L.push("", "Tokens are as reported by the provider for scored calls. Retries, the test call and prompt generation are not included. Cost uses your --price values.");
  const duels = headToHead(results);
  if (duels.length) {
    L.push("", "## Head to head", "", "| Model A | Model B | A better on | B better on | Sign test p |", "|---|---|---|---|---|");
    for (const d of duels) L.push(`| ${d.a} | ${d.b} | ${d.paired.worse.length} prompts | ${d.paired.better.length} prompts | ${pval(d.paired.p)} |`);
  }
  for (const r of results) {
    L.push("", `## ${r.model}`, "", "| Tool | Accuracy |", "|---|---|");
    const rows = Object.entries(perTool(r.items)).sort((a, b) => a[1].accuracy - b[1].accuracy);
    for (const [tool, s] of rows) L.push(`| ${mdCell(toolLabel(tool))} | ${fmt(s)} |`);
    const conf = confusions(r.items).slice(0, 8);
    if (conf.length) {
      L.push("", "Most common wrong picks:", "");
      for (const c of conf) L.push(`- expected \`${toolLabel(c.expected)}\`, picked \`${toolLabel(c.picked)}\`: ${c.count}x`);
    }
  }
  return L.join("\n") + "\n";
}

/** Every pair of models on the prompts both answered. `better` means B beat A. */
export function headToHead(results: EvalResult[]): Array<{ a: string; b: string; paired: Paired }> {
  return results.flatMap((a, i) => results.slice(i + 1).map((b) => ({ a: a.model, b: b.model, paired: pairedCompare(a.items, b.items) })));
}

export function tuneReport(r: TuneResult): string {
  const testIds = new Set(r.final[0]?.items.map((i) => i.promptId) ?? []);
  const L: string[] = [];
  const accepted = r.rewrites.filter((x) => x.accepted);
  L.push("# Toolright report", "");
  L.push(
    `Prompts: ${r.counts.train} train / ${r.counts.validate} validate / ${r.counts.test} test, ${r.repeats} run(s) each. ` +
      "The rewriter only saw train failures. Candidates were gated on validate. The numbers below come from the test split, which no decision used.",
    "",
  );
  if (r.stoppedEarly) L.push(`> **Stopped early:** ${r.stoppedEarly}`, "");
  if (r.note) L.push(`> **Note:** ${r.note}`, "");
  if (!r.finalMeasured) L.push("> **The \"after\" column is not measured with the new descriptions**, so ignore it. The budget ran out first.", "");

  L.push("## Accuracy on held-out test prompts", "", "| Model | Before | After |", "|---|---|---|");
  for (const base of r.baseline) {
    const after = r.final.find((f) => f.model === base.model)!;
    const b = summarize(filterItems(base, testIds));
    const a = summarize(after.items);
    L.push(`| ${base.model}${base.model === "heuristic" ? " (not a real model)" : ""} | ${fmt(b)} | ${r.finalMeasured ? fmt(a) : "not measured"} |`);
  }

  L.push("", `## Rewrites (${accepted.length} accepted, ${r.rewrites.length - accepted.length} rejected)`, "");
  if (r.rewrites.length === 0) L.push(r.note ? "No rewrites were tried (see the note above)." : "No weak tools found, so nothing was rewritten.");
  for (const w of r.rewrites) {
    L.push(`### ${w.accepted ? "Accepted" : "Rejected"}: \`${w.tool}\``, "");
    L.push(`- Before: ${w.before || "(empty)"}`, `- After: ${w.after || "(empty)"}`);
    const v = w.validateAfter === null ? "not measured" : `${pct(w.validateBefore)} -> ${pct(w.validateAfter)}`;
    L.push(`- Validation accuracy (mean over models): ${v}`, `- Decision: ${w.reason}`, "");
  }
  L.push(
    "## Review before merging",
    "",
    "Generated prompts are only a proxy for real user requests, and each rewrite was written by a model. Read every accepted description: it must be true of the tool. Numbers are per model; a gain on one model is not a gain on all.",
  );
  return L.join("\n") + "\n";
}

/** Plain before/after diff of descriptions for accepted rewrites. */
export function descriptionDiff(r: TuneResult): string {
  const out: string[] = [];
  for (const w of r.rewrites.filter((x) => x.accepted)) {
    out.push(`@@ ${w.tool} @@`, `- ${w.before}`, `+ ${w.after}`, "");
  }
  return out.join("\n");
}

export { generateHtmlReport } from "./html.js";
export { compareReport } from "./compare.js";
export { stressReport } from "./stress.js";

export function tuneJson(r: TuneResult) {
  const testIds = new Set(r.final[0]?.items.map((i) => i.promptId) ?? []);
  return {
    models: r.models,
    counts: r.counts,
    repeats: r.repeats,
    finalMeasured: r.finalMeasured,
    stoppedEarly: r.stoppedEarly ?? null,
    note: r.note ?? null,
    test: r.baseline.map((base) => ({
      model: base.model,
      before: summarize(filterItems(base, testIds)),
      after: r.finalMeasured ? summarize(r.final.find((f) => f.model === base.model)!.items) : null,
    })),
    rewrites: r.rewrites,
    descriptions: Object.fromEntries(r.finalTools.map((t) => [t.name, t.description])),
  };
}
