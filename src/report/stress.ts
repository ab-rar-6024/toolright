import { REPLY_DESCRIPTIONS, type ReplyKind, type StressResult, type VariantResult } from "../eval/stress.js";
import { clip, mdCell, modelLabel, pct, points, pval, toolLabel } from "./format.js";

const acc = (v: VariantResult) => `${pct(v.summary.accuracy)} (${v.summary.correct}/${v.summary.n})`;

export function stressReport(results: StressResult[], prompts: number): string {
  const L: string[] = ["# Toolright stress test", ""];
  L.push(`${prompts} prompts per model. Change is against the same prompts unstressed; p is an exact sign test by prompt (above 0.05 can easily be chance).`);
  for (const r of results) {
    L.push("", `## ${mdCell(modelLabel(r.model))}`, "");
    L.push(`Baseline accuracy: **${pct(r.baseline.accuracy)}** (${r.baseline.correct}/${r.baseline.n}, CI ${pct(r.baseline.ci[0])}-${pct(r.baseline.ci[1])})`);
    if (r.reply?.length) {
      L.push("", "### Reply stress", "", "| Variant | What it does | Accuracy | Change | p |", "|---|---|---|---|---|");
      for (const v of r.reply) L.push(`| ${v.name} | ${REPLY_DESCRIPTIONS[v.name as ReplyKind]} | ${acc(v)} | ${points(v.delta)} | ${pval(v.p)} |`);
    }
    if (r.order) {
      L.push("", "### Tool order", "", "| Expected tool listed | Accuracy | Change | p |", "|---|---|---|---|");
      for (const v of r.order.positions) L.push(`| ${v.name} | ${acc(v)} | ${points(v.delta)} | ${pval(v.p)} |`);
      L.push("", `The pick changed with tool order on **${pct(r.order.flipRate)}** of ${r.order.prompts} prompts. Sending the same order twice changed it on ${pct(r.order.repeatFlipRate)}, which is the model's own noise.`);
    }
    if (r.distractors?.length) {
      L.push("", "### Distractors", "", "| Irrelevant tools added | Accuracy | Change | p | Picked a distractor |", "|---|---|---|---|---|");
      for (const v of r.distractors) L.push(`| ${v.added} | ${acc(v)} | ${points(v.delta)} | ${pval(v.p)} | ${v.distractorPicks} |`);
    } else if (r.distractors) {
      L.push("", "### Distractors", "", "Skipped: every built-in distractor overlaps with your tools.");
    }
    if (r.failures.length) {
      L.push("", "### Failure examples", "", "| Variant | Prompt | Expected | Picked |", "|---|---|---|---|");
      for (const f of r.failures.slice(0, 10)) L.push(`| ${f.variant} | ${mdCell(clip(f.text, 220))} | ${mdCell(toolLabel(f.expected))} | ${mdCell(toolLabel(f.picked))} |`);
      if (r.failures.length > 10) L.push("", `${r.failures.length - 10} more in stress.json and stress.html.`);
    }
  }
  return L.join("\n") + "\n";
}
