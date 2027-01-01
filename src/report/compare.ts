import type { Comparison, ModelComparison } from "../eval/compare.js";
import { clip, mdCell, modelLabel, ms, int, pct, pval, toolLabel, unnecessary } from "./format.js";

function verdict(m: ModelComparison, maxDrop: number): string {
  const { better, worse, p } = m.paired;
  const moved = `${better.length} prompt(s) improved, ${worse.length} got worse (sign test p = ${pval(p)})`;
  if (m.regressed) return `**Regression:** accuracy fell ${(m.drop * 100).toFixed(1)} points, more than the ${(maxDrop * 100).toFixed(1)} allowed. ${moved}.${p > 0.05 ? " This could still be chance: add prompts or repeats to be sure." : ""}`;
  if (worse.length === 0 && better.length === 0) return "No prompt changed.";
  return `Within the allowed drop. ${moved}.`;
}

export function compareReport(c: Comparison): string {
  const L: string[] = [`## Toolright: ${c.problems.length ? "no verdict" : c.regressed ? "tool selection regressed" : "no regression"}`, ""];
  L.push(c.problems.length ? `${c.prompts} matching prompts found. Comparison skipped.` : `Compared on ${c.prompts} matching prompts.`);
  if (c.problems.length) {
    L.push("", "**These runs can't be compared fairly, so this is neither a pass nor a regression:**", "");
    for (const p of c.problems) L.push(`- ${mdCell(p)}`);
  }
  for (const w of c.warnings) L.push("", `> **Note:** ${mdCell(w)}`);
  if (c.problems.length) return L.join("\n") + "\n"; // scores here would invite the conclusion we just declined to draw
  for (const m of c.models) {
    const [a, b] = [m.before, m.after];
    L.push("", `### ${mdCell(modelLabel(m.model))}`, "", "| Metric | Previous | Current |", "|---|---|---|");
    L.push(`| Tool accuracy | ${pct(a.accuracy)} (${a.correct}/${a.n}) | ${pct(b.accuracy)} (${b.correct}/${b.n}) |`);
    L.push(`| Incorrect calls | ${a.incorrectCalls} | ${b.incorrectCalls} |`);
    L.push(`| Missed calls | ${a.missedCalls} | ${b.missedCalls} |`);
    L.push(`| Unnecessary calls | ${unnecessary(a)} | ${unnecessary(b)} |`);
    L.push(`| Average latency | ${ms(a.latencyMs?.mean)} | ${ms(b.latencyMs?.mean)} |`);
    L.push(`| Tokens per call | ${perCall(a.tokens)} | ${perCall(b.tokens)} |`);
    L.push("", verdict(m, c.maxDrop));
    if (m.tools.length) {
      L.push("", "| Tool | Previous | Current |", "|---|---|---|");
      for (const t of m.tools.slice(0, 15)) L.push(`| ${mdCell(toolLabel(t.tool))} | ${pct(t.before)} | ${pct(t.after)} |`);
    }
    if (m.newFailures.length) {
      L.push("", "<details><summary>Prompts that got worse</summary>", "", "| Prompt | Expected | Was | Now |", "|---|---|---|---|");
      for (const f of m.newFailures.slice(0, 15)) {
        L.push(`| ${mdCell(clip(f.text))} | ${mdCell(toolLabel(f.expected))} | ${mdCell(toolLabel(f.before))} | ${mdCell(toolLabel(f.after))} |`);
      }
      L.push("", "</details>");
    }
  }
  return L.join("\n") + "\n";
}

const perCall = (t: ModelComparison["before"]["tokens"]): string => (t ? int((t.input + t.output) / t.reportedCalls) : "n/a");
