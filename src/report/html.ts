import { modelMetrics, type Price } from "../eval/metrics.js";
import { confusions, perTool, type EvalResult } from "../eval/run.js";
import { REPLY_DESCRIPTIONS, type ReplyKind, type StressResult, type VariantResult } from "../eval/stress.js";
import type { TestPrompt } from "../gen/prompts.js";
import type { TuneResult } from "../tune/index.js";
import { int, modelLabel, ms, pct, points, pval, toolLabel, unnecessary, usd } from "./format.js";
import { headToHead } from "./index.js";

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
const esc = escapeHtml;
const code = (s: string) => `<code>${esc(s)}</code>`;

export interface HtmlData {
  evalResults?: EvalResult[];
  tuneResult?: TuneResult;
  stressResults?: StressResult[];
  prompts?: TestPrompt[];
  prices?: ReadonlyMap<string, Price>;
}

/** Cells are trusted HTML: every caller escapes its own text. */
function table(head: string[], rows: string[][], attrs = ""): string {
  return `<div class="scroll"><table ${attrs}><thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

/** An accuracy bar with its value beside it and, when known, its 95% interval as a thin bracket. */
function meter(value: number, n: number, ci?: [number, number]): string {
  if (n === 0) return "not scored";
  const w = (x: number) => (x * 100).toFixed(1);
  const range = ci ? `<i class="ci" style="left:${w(ci[0])}%;width:${w(ci[1] - ci[0])}%"></i>` : "";
  const tip = `${pct(value, 1)} of ${n}${ci ? `, 95% interval ${pct(ci[0])} to ${pct(ci[1])}` : ""}`;
  return `<div class="meter" title="${tip}"><div class="track"><div class="fill" style="width:${w(value)}%"></div>${range}</div><span class="num">${pct(value)}</span></div>`;
}

const card = (title: string, body: string, note = "") => `<section class="card"><h2>${title}</h2>${note ? `<p class="note">${note}</p>` : ""}${body}</section>`;

interface FailureRow {
  model: string;
  context: string;
  text: string;
  expected: string;
  picked: string | null;
  count: number;
}

const MAX_FAILURES = 300;

function failureCard(rows: FailureRow[]): string {
  if (rows.length === 0) return card("Failure examples", "<p>No wrong picks.</p>");
  const models = [...new Set(rows.map((r) => r.model))];
  const shown = rows.slice(0, MAX_FAILURES);
  const filters = `<div class="filters">
    <label>Model <select id="f-model"><option value="">All models</option>${models.map((m) => `<option>${esc(m)}</option>`).join("")}</select></label>
    <label>Search <input id="f-text" type="search" placeholder="prompt or tool name"></label>
    <span id="f-count" role="status"></span>
  </div>`;
  const body = table(
    ["Prompt", "Expected", "Picked", "Times", "Model", "Test"],
    shown.map((r) => [esc(r.text), code(toolLabel(r.expected)), code(toolLabel(r.picked)), String(r.count), esc(r.model), esc(r.context)]),
    'id="failures"',
  );
  const note = rows.length > MAX_FAILURES ? `Showing the first ${MAX_FAILURES} of ${rows.length}. The JSON report has all of them.` : "";
  return card("Failure examples", filters + body, note);
}

function evalFailures(results: EvalResult[], prompts: TestPrompt[]): FailureRow[] {
  const text = new Map(prompts.map((p) => [p.id, p.text]));
  const rows = new Map<string, FailureRow>();
  for (const r of results) {
    for (const i of r.items) {
      if (i.correct || i.error) continue;
      const key = JSON.stringify([r.model, i.promptId, i.picked]);
      const row = rows.get(key) ?? { model: r.model, context: "eval", text: text.get(i.promptId) ?? i.promptId, expected: i.expected, picked: i.picked, count: 0 };
      row.count++;
      rows.set(key, row);
    }
  }
  return [...rows.values()].sort((a, b) => b.count - a.count);
}

function evalSections(results: EvalResult[], prices?: ReadonlyMap<string, Price>): string {
  const all = results.map((r) => modelMetrics(r, prices));
  let out = card(
    "Evaluation Overview",
    table(
      ["Model", "Accuracy", "Correct / total", "Incorrect calls", "Missed calls", "Unnecessary calls", "API errors"],
      all.map((m) => [
        `<strong>${esc(modelLabel(m.model))}</strong>${m.complete ? "" : " (incomplete run)"}`,
        meter(m.accuracy, m.n, m.ci), `${m.correct} / ${m.n}`, String(m.incorrectCalls), String(m.missedCalls), unnecessary(m), String(m.errors),
      ]),
    ),
    "The thin line on each bar is the 95% confidence interval. Where two intervals overlap a lot, treat the models as tied.",
  );
  out += card(
    "Cost and speed",
    table(
      ["Model", "Input tokens", "Output tokens", "Mean latency", "Median", "p95", "Cost"],
      all.map((m) => [
        esc(modelLabel(m.model)), m.tokens ? int(m.tokens.input) : "n/a", m.tokens ? int(m.tokens.output) : "n/a",
        ms(m.latencyMs?.mean), ms(m.latencyMs?.p50), ms(m.latencyMs?.p95), usd(m.costUsd),
      ]),
    ),
    "Scored calls only. Cost appears when you pass --price.",
  );
  const duels = headToHead(results);
  if (duels.length) {
    out += card("Head to head", table(
      ["Model A", "Model B", "A better on", "B better on", "Sign test p"],
      duels.map((d) => [esc(d.a), esc(d.b), `${d.paired.worse.length} prompts`, `${d.paired.better.length} prompts`, pval(d.paired.p)]),
    ), "Same prompts for both models. A p above 0.05 means the difference could easily be chance.");
  }
  for (const r of results) {
    const tools = Object.entries(perTool(r.items)).sort((a, b) => a[1].accuracy - b[1].accuracy);
    const conf = confusions(r.items).slice(0, 8);
    out += card(
      `${esc(modelLabel(r.model))}: accuracy by tool`,
      table(["Tool", "Accuracy", "Correct / total"], tools.map(([name, s]) => [code(toolLabel(name)), meter(s.accuracy, s.n, s.ci), `${s.correct} / ${s.n}`])) +
        (conf.length
          ? `<h3>Most common wrong picks</h3>${table(["Expected", "Picked", "Times"], conf.map((c) => [code(toolLabel(c.expected)), code(toolLabel(c.picked)), String(c.count)]))}`
          : ""),
    );
  }
  return out;
}

function stressSections(results: StressResult[]): string {
  const row = (label: string, v: VariantResult, extra: string[] = []) => [
    label, meter(v.summary.accuracy, v.summary.n, v.summary.ci), points(v.delta), pval(v.p), ...extra,
  ];
  let out = "";
  for (const r of results) {
    let body = table(["Test", "Accuracy", "Change", "p"], [["Baseline (no stress)", meter(r.baseline.accuracy, r.baseline.n, r.baseline.ci), "", ""]]);
    if (r.reply?.length) {
      body += `<h3>Reply stress</h3>${table(["Variant", "Accuracy", "Change", "p"], r.reply.map((v) => row(`<strong>${esc(v.name)}</strong><br><small>${esc(REPLY_DESCRIPTIONS[v.name as ReplyKind])}</small>`, v)))}`;
    }
    if (r.order) {
      body += `<h3>Tool order</h3>${table(["Expected tool listed", "Accuracy", "Change", "p"], r.order.positions.map((v) => row(esc(v.name), v)))}
        <p>The pick changed with tool order on <strong>${pct(r.order.flipRate)}</strong> of ${r.order.prompts} prompts. Sending the same order twice changed it on ${pct(r.order.repeatFlipRate)}.</p>`;
    }
    if (r.distractors?.length) {
      body += `<h3>Distractors</h3>${table(["Irrelevant tools added", "Accuracy", "Change", "p", "Picked a distractor"], r.distractors.map((v) => row(String(v.added), v, [String(v.distractorPicks)])))}`;
    }
    out += card(`${esc(modelLabel(r.model))}: stress test`, body, "Change is against the same prompts without stress.");
  }
  return out;
}

function tuneSections(t: TuneResult): string {
  const accepted = t.rewrites.filter((r) => r.accepted);
  const rejected = t.rewrites.filter((r) => !r.accepted);
  return card(
    "Tuning and rewrite results",
    `<p><strong>Prompts:</strong> ${t.counts.train} train / ${t.counts.validate} validate / ${t.counts.test} test</p>
     <p><strong>Rewrites:</strong> ${accepted.length} accepted, ${rejected.length} rejected</p>
     <h3>Accepted rewrites</h3>
     ${accepted.length === 0
       ? "<p>No rewrite improved validation accuracy without a regression.</p>"
       : table(["Tool", "Before", "After"], accepted.map((r) => [code(r.tool), esc(r.before), esc(r.after)]))}
     ${rejected.length ? `<h3>Rejected candidates</h3>${table(["Tool", "Reason"], rejected.map((r) => [code(r.tool), esc(r.reason)]))}` : ""}`,
  );
}

const CSS = `
:root { color-scheme: light dark; --page:#f9f9f9; --surface:#fff; --ink:#191919; --ink-2:#666; --line:#e7e7e7; --axis:#c2c2c2; --bar:#257de0; --track:#e4effc; }
@media (prefers-color-scheme: dark) { :root { --page:#0b0b0b; --surface:#191919; --ink:#efefef; --ink-2:#9c9c9c; --line:#303030; --axis:#474747; --bar:#338ced; --track:#22303f; } }
* { box-sizing: border-box; }
body { font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; background: var(--page); color: var(--ink); margin: 0 auto; max-width: 1100px; padding: 2rem 1rem; }
h1 { font-size: 1.5rem; margin: 0 0 1.5rem; } h2 { font-size: 1.1rem; margin: 0 0 .5rem; } h3 { font-size: .95rem; margin: 1.5rem 0 .25rem; }
.card { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 1.25rem; margin-bottom: 1rem; }
.note, small, #f-count, footer { color: var(--ink-2); } .note { margin: 0 0 .5rem; }
.scroll { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
th, td { text-align: left; padding: .5rem .75rem .5rem 0; border-bottom: 1px solid var(--line); vertical-align: top; overflow-wrap: break-word; }
th { color: var(--ink-2); font-weight: 500; white-space: nowrap; } tbody tr:hover { background: var(--page); }
code { font-size: .88em; }
.meter { display: flex; align-items: center; gap: .6rem; min-width: 170px; } .num { min-width: 3em; }
.track { position: relative; flex: 1; height: 10px; background: var(--track); border-radius: 0 4px 4px 0; }
.fill { height: 100%; background: var(--bar); border-radius: 0 4px 4px 0; }
.ci { position: absolute; top: 4px; height: 2px; background: var(--ink); box-shadow: 0 0 0 1px var(--surface); }
.filters { display: flex; flex-wrap: wrap; gap: 1rem; align-items: center; margin: .5rem 0; }
select, input { font: inherit; color: inherit; background: var(--surface); border: 1px solid var(--axis); border-radius: 6px; padding: .3rem .5rem; }
`;

// Filters rows already in the page. It holds no report data, so nothing from a server or model enters a script.
const SCRIPT = `
const t = document.getElementById("failures");
if (t) {
  const rows = [...t.tBodies[0].rows], m = document.getElementById("f-model"), q = document.getElementById("f-text"), c = document.getElementById("f-count");
  const apply = () => {
    const needle = q.value.toLowerCase(); let n = 0;
    for (const r of rows) { const ok = (!m.value || r.cells[4].textContent === m.value) && r.textContent.toLowerCase().includes(needle); r.hidden = !ok; if (ok) n++; }
    c.textContent = n + " of " + rows.length + " shown";
  };
  m.addEventListener("change", apply); q.addEventListener("input", apply); apply();
}`;

export function generateHtmlReport(title: string, data: HtmlData): string {
  let body = "";
  const failures: FailureRow[] = [];
  if (data.evalResults?.length) {
    body += evalSections(data.evalResults, data.prices);
    failures.push(...evalFailures(data.evalResults, data.prompts ?? []));
  }
  if (data.stressResults?.length) {
    body += stressSections(data.stressResults);
    for (const r of data.stressResults) failures.push(...r.failures.map((f) => ({ model: r.model, context: `${f.suite}: ${f.variant}`, text: f.text, expected: f.expected, picked: f.picked, count: 1 })));
  }
  if (data.evalResults?.length || data.stressResults?.length) body += failureCard(failures);
  if (data.tuneResult) body += tuneSections(data.tuneResult);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)} - Toolright Report</title>
<style>${CSS}</style>
</head>
<body>
<h1>Toolright Report: ${esc(title)}</h1>
${body}
<script>${SCRIPT}</script>
</body>
</html>
`;
}
