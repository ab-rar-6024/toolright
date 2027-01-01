import { expectsNoTool } from "../gen/prompts.js";
import { pct } from "../util.js";
import type { ModelMetrics } from "../eval/metrics.js";

/** A tool name for people: the internal "no tool" marker is never shown. */
export const toolLabel = (name: string | null): string => (name === null || expectsNoTool({ expected: name }) ? "(no tool)" : name);

/**
 * Text from a server, dataset or model made safe for a Markdown table cell in a PR comment:
 * it can't break the table, inject HTML or links, or @-mention people.
 */
export function mdCell(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/([\\|`*[\]])/g, "\\$1")
    .replace(/(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/g, "\\_") // inside a word, _ is plain text
    .replace(/@/g, "@\u200b")
    .trim();
}

export const clip = (s: string, max = 160): string => (s.length > max ? `${s.slice(0, max - 3)}...` : s);
export const ms = (n: number | undefined): string => (n === undefined ? "n/a" : n >= 10_000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`);
export const int = (n: number): string => Math.round(n).toLocaleString("en-US");
export const usd = (n: number | null): string => (n === null ? "n/a" : n > 0 && n < 0.01 ? `$${n.toFixed(5)}` : `$${n.toFixed(2)}`);
export const points = (d: number | null): string => (d === null ? "n/a" : `${d > 0 ? "+" : ""}${(d * 100).toFixed(1)} pts`);
export const pval = (p: number | null): string => (p === null ? "n/a" : p < 0.001 ? "<0.001" : p.toFixed(3));
export const modelLabel = (id: string): string => (id === "heuristic" ? "heuristic (not a real model)" : id);
export const unnecessary = (m: ModelMetrics): string => (m.negatives ? `${m.unnecessaryCalls}/${m.negatives}` : "not tested");
export { pct };
