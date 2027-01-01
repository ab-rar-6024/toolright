#!/usr/bin/env node
import { realpath, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { Command, InvalidArgumentError } from "commander";
import { attachBranding } from "./brand.js";
import { VERSION } from "./version.js";
import { compareEvals, DEFAULT_MIN_COVERAGE, evalPath, loadEval } from "./eval/compare.js";
import { demoText, liveRuns, loadDemo, recordedRuns } from "./demo.js";
import { previousName, saveReports } from "./report/save.js";
import { evalDocument, parsePrice, type Price } from "./eval/metrics.js";
import { Budget, BudgetExceeded, defaultPolicy, MAX_ERROR_RATE, estimateTokensPerCall, evaluate, summarize, type EvalResult } from "./eval/run.js";
import { samplePrompts, stress, stressCalls, SUITES, worstDrop, type StressResult, type Suite } from "./eval/stress.js";
import { builtinNegatives, MAX_NEGATIVES } from "./gen/negatives.js";
import { generatePrompts, loadPrompts, promptCoverage, promptFile, savePrompts, type TestPrompt } from "./gen/prompts.js";
import { exitCode, formatLint, formatLintMarkdown, lint } from "./lint/index.js";
import { siblingMap, type SimilarityMethod } from "./lint/overlap.js";
import type { Severity } from "./lint/structure.js";
import { loadTools, type ToolInfo, type ToolSource } from "./mcp/connect.js";
import { createProvider, type Provider } from "./providers/index.js";
import { compareReport, descriptionDiff, evalReport, generateHtmlReport, stressReport, tuneJson, tuneReport } from "./report/index.js";
import { tune } from "./tune/index.js";
import { ingestLogs } from "./gen/ingest.js";
import { startMcpServer } from "./server.js";

const program = new Command();
program.name("toolright").description("Does your agent pick the right tool?").version(VERSION);

// Branding: only on an interactive terminal (never in pipes, --json output or CI), color adapts to the terminal.
attachBranding(program, { version: VERSION });

const log = (m: string) => console.error(m);

/**
 * Exit codes. 0: fine. 1: the command failed, or its result can't be trusted (also lint findings).
 * 2: the run was sound but missed a quality gate you set (--min-accuracy, --max-drop).
 */
const EXIT_FAILED = 1;
const EXIT_GATE = 2;

// ---------- option parsing ----------
const posInt = (name: string) => (v: string) => {
  if (!/^\d+$/.test(v) || Number(v) < 1) throw new InvalidArgumentError(`${name} must be a positive integer (got "${v}").`);
  return Number(v);
};
const anyInt = (name: string) => (v: string) => {
  if (!/^-?\d+$/.test(v)) throw new InvalidArgumentError(`${name} must be an integer (got "${v}").`);
  return Number(v);
};
const unit = (name: string) => (v: string) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1) throw new InvalidArgumentError(`${name} must be a number between 0 and 1 (got "${v}").`);
  return n;
};
const levels = (name: string) => (v: string) => v.split(",").map((s) => posInt(name)(s.trim()));
const suiteList = (v: string): Suite[] => {
  const out = v.split(",").map((s) => s.trim()) as Suite[];
  const bad = out.find((s) => !SUITES.includes(s));
  if (bad !== undefined) throw new InvalidArgumentError(`--suite must be a comma-separated list of ${SUITES.join(", ")} (got "${bad}").`);
  return [...new Set(out)];
};
const collect = (v: string, prev: string[]) => [...prev, v];

/** Expand ${NAME} from the environment so secrets needn't appear on the command line. */
function expandEnv(s: string): string {
  return s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, name: string) => {
    const v = process.env[name];
    if (v === undefined) throw new Error(`--header refers to \${${name}} but that environment variable is not set.`);
    return v;
  });
}

function parseHeaders(list: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const h of list) {
    const i = h.indexOf(":");
    if (i < 1) throw new Error(`--header must look like "Name: value" (got "${h}").`);
    out[h.slice(0, i).trim()] = expandEnv(h.slice(i + 1).trim());
  }
  return out;
}

function source(opts: { url?: string; tools?: string; header?: string[]; timeout?: number }, command: string[]): ToolSource {
  return { command, url: opts.url, toolsFile: opts.tools, headers: parseHeaders(opts.header ?? []), timeoutMs: opts.timeout };
}

function withServer(cmd: Command): Command {
  return cmd
    .option("--url <endpoint>", "connect to a remote MCP server over streamable HTTP")
    .option("--header <header>", 'extra HTTP header for --url, e.g. "Authorization: Bearer ${TOKEN}" (repeatable; ${VAR} is read from the environment)', collect, [] as string[])
    .option("--tools <file>", "use a tools snapshot from `toolright list --json` instead of connecting")
    .option("--timeout <ms>", "give up connecting to / listing the server after this long", posInt("--timeout"), 30_000)
    .argument("[server...]", "server command after --, e.g. -- node server.js")
    .allowExcessArguments(true);
}

function requireComparable(tools: ToolInfo[]): void {
  if (tools.length < 2) {
    throw new Error(`The server exposes ${tools.length} tool(s). Tool selection needs at least 2 tools to compare.`);
  }
}

// ---------- cost gate ----------
interface CallPlan {
  /** calls whose answers are scored (an upper estimate for tune) */
  scored: number;
  /** calls that write prompts or rewrites */
  writing?: number;
  /** one small test call per model */
  preflight: number;
  maxCalls?: number;
}

async function confirmCost(providers: Provider[], plan: CallPlan, tools: ToolInfo[], yes: boolean): Promise<void> {
  const calls = plan.scored + (plan.writing ?? 0) + plan.preflight;
  const paid = providers.filter((p) => !p.local);
  const tokens = estimateTokensPerCall(tools) * calls;
  const parts = [plan.scored && `${plan.scored} scored`, plan.writing && `${plan.writing} writing`, `${plan.preflight} test`].filter(Boolean).join(" + ");
  log(`Plan: ${calls} model calls (${parts}), ~${tokens.toLocaleString("en-US")} input tokens. Retries after failures are extra.`);
  if (plan.maxCalls !== undefined && plan.maxCalls < calls) log(`warning: --max-calls ${plan.maxCalls} is below the ${calls} calls this plan needs, so the run may stop early.`);
  if (paid.length === 0) return;
  log(`Cloud models: ${paid.map((p) => p.id).join(", ")}. Your tool names, descriptions and test prompts are sent to those providers. Check their pricing: this tool does not estimate dollars.`);
  if (yes) return;
  if (!process.stdin.isTTY) throw new Error("Refusing to spend API calls without confirmation. Re-run with --yes.");
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const ans = (await rl.question("Proceed? [y/N] ")).trim().toLowerCase();
  rl.close();
  if (ans !== "y" && ans !== "yes") throw new Error("Aborted.");
}

/** One tiny call per model, before any real spend, so a bad key or a stopped server fails in a second. */
async function preflight(providers: Provider[], rewriter: Provider | undefined, tools: ToolInfo[], budget: Budget): Promise<void> {
  for (const p of providers) {
    budget.charge();
    const r = await p.pick(tools, "Preflight check: pick any tool.");
    if (r.error) {
      const local = p.id.startsWith("ollama:");
      const hint = local && /404|not found/i.test(r.error) ? `\nDownload it first: ollama pull ${p.id.slice("ollama:".length)}`
        : local && /cannot connect/i.test(r.error) ? "\nStart Ollama, or install it from https://ollama.com" : "";
      throw new Error(`${p.id} failed a test call: ${r.error.trim()}${hint}`);
    }
  }
  if (rewriter) {
    budget.charge();
    try {
      await rewriter.complete("Reply with the single word OK.", "OK?", { maxTokens: 8, temperature: 0 });
    } catch (e) {
      throw new Error(`${rewriter.id} failed a test call: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/** Save reports, and say so when that moved earlier ones aside. */
async function save(dir: string, files: Record<string, string>): Promise<void> {
  const moved = await saveReports(dir, files);
  if (moved.length) log(`warning: ${dir}/ already had results. The earlier ones are now ${moved.map(previousName).join(", ")}, and the next run replaces those. Use -o <dir> to keep runs apart.`);
}

// ---------- list ----------
withServer(program.command("list").description("Print the tools an MCP server exposes").option("--json", "print JSON")).action(
  async (server: string[], opts) => {
    const tools = await loadTools(source(opts, server));
    if (opts.json) return void console.log(JSON.stringify(tools, null, 2));
    console.log(`${tools.length} tools\n`);
    for (const t of tools) console.log(`- ${t.name}: ${t.description || "(no description)"}`);
  },
);

// ---------- lint (Tier 1) ----------
withServer(
  program
    .command("lint")
    .description("Tier 1: instant checks, no model and no API key")
    .option("--json", "print JSON")
    .option("--markdown", "print Markdown (useful for GitHub PR comments and summaries)")
    .option("--embeddings", "use a small local embedding model for overlap (experimental; needs @huggingface/transformers)")
    .option("--threshold <n>", "similarity above which two tools count as confusable (0-1)", unit("--threshold"))
    .option("--fail-on <level>", "exit 1 on findings at this level or worse: error | warn | info | none", "error"),
).action(async (server: string[], opts) => {
  if (!["error", "warn", "info", "none"].includes(opts.failOn)) throw new Error(`--fail-on must be error, warn, info or none (got "${opts.failOn}").`);
  const tools = await loadTools(source(opts, server));
  const method: SimilarityMethod = opts.embeddings ? "embeddings" : "lexical";
  const result = await lint(tools, { method, threshold: opts.threshold });
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (opts.markdown) {
    console.log(formatLintMarkdown(result));
  } else {
    console.log(formatLint(result, process.stdout.isTTY));
  }
  process.exitCode = exitCode(result, opts.failOn as Severity | "none");
});

// ---------- prompt generation helper ----------
/** A tool needs at least this many generated prompts for a run to mean anything. */
const MIN_PROMPTS_PER_TOOL = 3;

function thinTools(prompts: TestPrompt[], tools: ToolInfo[]): string[] {
  return promptCoverage(prompts, tools)
    .filter((c) => c.total < MIN_PROMPTS_PER_TOOL)
    .map((c) => `${c.tool} (${c.total})`);
}

/**
 * Generate prompts with a model. With `strict`, refuse to continue when some tool is left with
 * almost no prompts: scoring a run on a set with holes gives numbers that look real and aren't.
 */
async function generate(
  gen: Provider,
  tools: ToolInfo[],
  opts: { perTool: number; nearMiss: number; seed: number },
  strict: boolean,
  budget: Budget,
): Promise<TestPrompt[]> {
  const lintRes = await lint(tools);
  let stopped: BudgetExceeded | undefined;
  const counted: Provider = {
    ...gen,
    complete: async (...args) => {
      try {
        budget.charge();
      } catch (e) {
        if (e instanceof BudgetExceeded) stopped ??= e; // generatePrompts treats errors as bad model output
        throw e;
      }
      return gen.complete(...args);
    },
  };
  const prompts = await generatePrompts(counted, tools, {
    perTool: opts.perTool,
    nearMiss: opts.nearMiss,
    seed: opts.seed,
    siblings: siblingMap(lintRes.pairs),
    onProgress: (d, t) => log(`generated prompts for ${d}/${t} tools`),
    onWarn: (m) => log(`warning: ${m}`),
  });
  if (stopped) throw stopped;
  const thin = thinTools(prompts, tools);
  log(`Prompts per tool: ${promptCoverage(prompts, tools).map((c) => `${c.tool}=${c.total}`).join(", ")}`);
  if (thin.length > 0) {
    const msg = `Generation left these tools with fewer than ${MIN_PROMPTS_PER_TOOL} prompts: ${thin.join(", ")}. Small models often fail at this and sometimes mislabel near-miss prompts. Use a stronger --generator, or run "toolright gen", fix prompts.json by hand, and pass --prompts.`;
    if (strict) throw new Error(msg);
    log(`warning: ${msg}`);
  }
  if (prompts.length === 0) {
    throw new Error(`${gen.id} produced no usable prompts. Check the model can follow JSON instructions, or write a prompts file by hand.`);
  }
  return prompts;
}

/** Tools with no prompts are silently unmeasured otherwise. */
function warnUncovered(prompts: TestPrompt[], tools: ToolInfo[]): void {
  const none = promptCoverage(prompts, tools).filter((c) => c.total === 0).map((c) => c.tool);
  if (none.length > 0) log(`warning: no prompts for ${none.join(", ")}. These tools are not evaluated and will not be rewritten.`);
}

// ---------- gen ----------
withServer(
  program
    .command("gen")
    .description("Generate test prompts (needs a model) and save them for human review")
    .requiredOption("--generator <model>", "model that writes the prompts, e.g. groq:<model>")
    .option("--per-tool <n>", "direct prompts per tool", posInt("--per-tool"), 6)
    .option("--near-miss <n>", "near-miss prompts per tool", posInt("--near-miss"), 3)
    .option("--seed <n>", "random seed", anyInt("--seed"), 1)
    .option("-o, --out <file>", "output file", "prompts.json")
    .option("--yes", "skip the cost confirmation"),
).action(async (server: string[], opts) => {
  const tools = await loadTools(source(opts, server));
  requireComparable(tools);
  const gen = createProvider(opts.generator);
  await confirmCost([gen], { scored: 0, writing: tools.length, preflight: 1 }, tools, !!opts.yes);
  const budget = new Budget();
  await preflight([], gen, tools, budget);
  const prompts = await generate(gen, tools, opts, false, budget);
  await savePrompts(opts.out, tools, prompts);
  console.log(`Wrote ${prompts.length} prompts to ${opts.out}. Read them before trusting any score: edit or delete bad ones.`);
});

// ---------- shared eval/tune options ----------
function evalOptions(cmd: Command): Command {
  return cmd
    .option("-m, --model <spec>", "model to test (repeatable), e.g. ollama:qwen2.5:3b", collect, [] as string[])
    .option("--prompts <file>", "prompts file from `toolright gen` (or your own)")
    .option("--generator <model>", "model that writes prompts if --prompts is not given (defaults to first --model)")
    .option("--per-tool <n>", "direct prompts per tool when generating", posInt("--per-tool"), 6)
    .option("--near-miss <n>", "near-miss prompts per tool when generating", posInt("--near-miss"), 3)
    .option("--repeats <n>", "runs per prompt per model (tool order is reshuffled each run)", posInt("--repeats"), 3)
    .option("--concurrency <n>", "parallel calls (default 1 for local models, 4 otherwise)", posInt("--concurrency"))
    .option("--max-calls <n>", "hard cap on model calls", posInt("--max-calls"))
    .option("--seed <n>", "random seed", anyInt("--seed"), 1)
    .option("--yes", "skip the cost confirmation");
}

function buildProviders(specs: string[]): Provider[] {
  if (specs.length === 0) throw new Error("Pass at least one --model, e.g. --model ollama:qwen2.5:3b");
  return specs.map((s) => createProvider(s));
}

/**
 * Load prompts from a file (free), or return null if they must be generated.
 * Generation costs model calls, so callers confirm the cost BEFORE calling generate().
 */
async function maybeLoadPrompts(opts: any, tools: ToolInfo[]): Promise<TestPrompt[] | null> {
  return opts.prompts
    ? loadPrompts(opts.prompts, tools, opts.seed, { skipUnknownTools: !!opts.skipUnknownTools, onWarn: (m) => log(`warning: ${m}`) })
    : null;
}

/** Explain and flag results that should not be read as a finished measurement. */
function checkTrustworthy(results: EvalResult[], expectedModels: number): void {
  const fail = (m: string) => {
    log(`error: ${m}`);
    process.exitCode = EXIT_FAILED;
  };
  if (results.length < expectedModels || results.some((r) => r.complete === false)) fail("the run is incomplete, so its numbers cover only part of the prompts.");
  for (const r of results) {
    const s = summarize(r.items);
    const total = s.n + s.errors;
    if (total > 0 && s.errors / total > MAX_ERROR_RATE) fail(`${r.model}: ${s.errors} of ${total} API calls failed. First error: ${r.items.find((i) => i.error)!.error}`);
  }
}

const progress = (label: string) => (done: number, total: number) => {
  if (process.stderr.isTTY) process.stderr.write(`\r${label} ${done}/${total}   `);
  if (done === total && process.stderr.isTTY) process.stderr.write("\n");
};

// ---------- eval (Tier 2/3) ----------
evalOptions(
  withServer(
    program
      .command("eval")
      .description("Measure how often each model picks the correct tool (repeat --model to compare models)")
      .option("-o, --out <dir>", "write report here", "toolright-out")
      .option("--negatives <n>", `also ask n built-in prompts that need no tool (max ${MAX_NEGATIVES})`, posInt("--negatives"))
      .option("--price <model=in,out>", "USD per million input,output tokens, to report cost (repeatable)", collect, [] as string[])
      .option("--min-accuracy <n>", "exit 2 if any model scores below this (0-1)", unit("--min-accuracy"))
      .option("--skip-unknown-tools", "drop prompts whose expected tool is not in the tool list instead of failing")
      .option("--json", "print the JSON report instead of Markdown"),
  ),
).action(async (server: string[], opts) => {
  const prices = new Map<string, Price>((opts.price as string[]).map(parsePrice));
  const tools = await loadTools(source(opts, server));
  requireComparable(tools);
  const providers = buildProviders(opts.model);
  if (opts.negatives > MAX_NEGATIVES) throw new Error(`--negatives can be at most ${MAX_NEGATIVES}. Add your own prompts with "expected": "none" for more.`);
  const negatives = builtinNegatives(opts.negatives ?? 0);
  let prompts = await maybeLoadPrompts(opts, tools);
  const generator = prompts ? undefined : createProvider(opts.generator ?? opts.model[0]);
  const nPrompts = (prompts ? prompts.length : tools.length * (opts.perTool + opts.nearMiss)) + negatives.length;
  await confirmCost(generator ? [...providers, generator] : providers, {
    scored: nPrompts * opts.repeats * providers.length,
    writing: generator ? tools.length : 0,
    preflight: providers.length + (generator ? 1 : 0),
    maxCalls: opts.maxCalls,
  }, tools, !!opts.yes);

  const budget = new Budget(opts.maxCalls ?? Infinity);
  await preflight(providers, generator, tools, budget);
  if (!prompts && generator) {
    log(`Generating prompts with ${generator.id}`);
    prompts = await generate(generator, tools, opts, true, budget);
  }
  const finalPrompts = [...prompts!, ...negatives];
  warnUncovered(finalPrompts, tools);
  const policy = defaultPolicy(finalPrompts);

  const results: EvalResult[] = [];
  for (const p of providers) {
    try {
      results.push(
        await evaluate(p, tools, finalPrompts, {
          repeats: opts.repeats,
          concurrency: opts.concurrency ?? (p.local ? 1 : 4),
          seed: opts.seed,
          budget,
          policy,
          onProgress: progress(p.id),
        }),
      );
    } catch (e) {
      if (!(e instanceof BudgetExceeded)) throw e;
      log(e.message);
      if (e.partial.length > 0) results.push({ model: p.id, items: e.partial, complete: false });
      break;
    }
  }
  const md = evalReport(results, finalPrompts, opts.repeats, { prices, policy });
  const doc = evalDocument(results, finalPrompts, tools, { seed: opts.seed, repeats: opts.repeats, policy, modelCalls: budget.calls }, prices);
  await save(opts.out, {
    "eval.md": md,
    "eval.json": JSON.stringify(doc, null, 2),
    "eval.html": generateHtmlReport("Eval Run", { evalResults: results, prompts: finalPrompts, prices }),
  });
  console.log(opts.json ? JSON.stringify(doc, null, 2) : md);
  log(`Saved to ${opts.out}/ (eval.md, eval.json, eval.html). ${budget.calls} model calls used.`);

  if (opts.minAccuracy !== undefined) {
    for (const m of doc.summary.filter((m) => m.accuracy < opts.minAccuracy)) {
      log(`${m.model}: accuracy ${(m.accuracy * 100).toFixed(1)}% is below --min-accuracy ${(opts.minAccuracy * 100).toFixed(1)}%.`);
      process.exitCode = EXIT_GATE;
    }
  }
  checkTrustworthy(results, providers.length); // last: an untrustworthy run outranks a missed gate
});

// ---------- stress ----------
withServer(
  program
    .command("stress")
    .description("Test whether tool choice survives tricky wording, a different tool order and irrelevant tools")
    .option("-m, --model <spec>", "model to test (repeatable), e.g. ollama:qwen2.5:3b", collect, [] as string[])
    .requiredOption("--prompts <file>", "prompts file from `toolright gen` (or your own)")
    .option("--suite <list>", `comma-separated: ${SUITES.join(", ")}`, suiteList, [...SUITES])
    .option("--distractors <list>", "how many irrelevant tools to add, one run per number", levels("--distractors"), [5, 15])
    .option("--max-prompts <n>", "sample at most this many prompts, spread evenly across tools", posInt("--max-prompts"))
    .option("--max-drop <n>", "exit 2 if any test lowers accuracy by more than this (0-1)", unit("--max-drop"))
    .option("--concurrency <n>", "parallel calls (default 1 for local models, 4 otherwise)", posInt("--concurrency"))
    .option("--max-calls <n>", "hard cap on model calls", posInt("--max-calls"))
    .option("--seed <n>", "random seed", anyInt("--seed"), 1)
    .option("--yes", "skip the cost confirmation")
    .option("--json", "print the JSON report instead of Markdown")
    .option("-o, --out <dir>", "write report here", "toolright-out"),
).action(async (server: string[], opts) => {
  const tools = await loadTools(source(opts, server));
  requireComparable(tools);
  const providers = buildProviders(opts.model);
  const loaded = await loadPrompts(opts.prompts, tools, opts.seed);
  const prompts = samplePrompts(loaded, opts.maxPrompts ?? Infinity, opts.seed);
  await confirmCost(providers, {
    scored: stressCalls(prompts, opts.suite, opts.distractors) * providers.length,
    preflight: providers.length,
    maxCalls: opts.maxCalls,
  }, tools, !!opts.yes);
  const budget = new Budget(opts.maxCalls ?? Infinity);
  await preflight(providers, undefined, tools, budget);

  const results: StressResult[] = [];
  for (const p of providers) {
    results.push(
      await stress(p, tools, prompts, {
        suites: opts.suite,
        distractorLevels: opts.distractors,
        concurrency: opts.concurrency ?? (p.local ? 1 : 4),
        seed: opts.seed,
        budget,
        onProgress: (label, d, t) => progress(`${p.id} ${label}`)(d, t),
      }),
    );
  }
  const md = stressReport(results, prompts.length);
  const doc = { schemaVersion: 1, toolright: VERSION, seed: opts.seed, prompts: prompts.length, results };
  await save(opts.out, {
    "stress.md": md,
    "stress.json": JSON.stringify(doc, null, 2),
    "stress.html": generateHtmlReport("Stress Test", { stressResults: results }),
  });
  console.log(opts.json ? JSON.stringify(doc, null, 2) : md);
  log(`Saved to ${opts.out}/ (stress.md, stress.json, stress.html). ${budget.calls} model calls used.`);

  if (opts.maxDrop !== undefined) {
    for (const r of results) {
      const w = worstDrop(r);
      if (w && w.drop > opts.maxDrop + 1e-9) {
        log(`${r.model}: "${w.name}" lowered accuracy by ${(w.drop * 100).toFixed(1)} points, more than --max-drop allows.`);
        process.exitCode = EXIT_GATE;
      }
    }
  }
  for (const r of results) {
    const parts = [r.baseline, ...[...(r.reply ?? []), ...(r.order?.positions ?? []), ...(r.distractors ?? [])].map((v) => v.summary)];
    const errors = parts.reduce((n, s) => n + s.errors, 0);
    const total = parts.reduce((n, s) => n + s.n + s.errors, 0);
    if (errors / total > MAX_ERROR_RATE) {
      log(`error: ${r.model}: ${errors} of ${total} API calls failed, so these numbers are unreliable.`);
      process.exitCode = EXIT_FAILED;
    }
  }
});

// ---------- compare ----------
program
  .command("compare <baseline> <current>")
  .description("Compare two eval results (eval.json or the folder holding it) and exit 2 if tool selection got worse")
  .option("--max-drop <n>", "largest accuracy drop allowed per model (0-1)", unit("--max-drop"), 0.05)
  .option("--json", "print JSON instead of Markdown")
  .option("-o, --out <file>", "also write the Markdown report to this file")
  .option("--min-coverage <n>", "smallest share of the baseline's prompts the current run must still contain (0-1)", unit("--min-coverage"), DEFAULT_MIN_COVERAGE)
  .option("--allow-incomplete", "compare runs that stopped early or lost many API calls, on the prompts both scored")
  .option("--allow-mismatch", "compare runs made with a different seed, repeats or instructions")
  .option("--no-fail", "report a regression but still exit 0 (an untrustworthy comparison still exits 1)")
  .action(async (baseline: string, current: string, opts) => {
    const [a, b] = [await evalPath(baseline), await evalPath(current)];
    const real = (p: string) => realpath(p).catch(() => p); // a missing file is reported by loadEval
    if ((await real(a)) === (await real(b))) throw new Error(`Both arguments are the same file (${a}), so there is nothing to compare.`);
    const c = compareEvals(await loadEval(a), await loadEval(b), opts.maxDrop, {
      minCoverage: opts.minCoverage, allowIncomplete: !!opts.allowIncomplete, allowMismatch: !!opts.allowMismatch });
    const md = compareReport(c);
    if (opts.out) await writeFile(opts.out, md);
    console.log(opts.json ? JSON.stringify(c, null, 2) : md);
    if (c.problems.length) {
      for (const p of c.problems) log(`error: ${p}`);
      log("No verdict. Re-run with the same settings, or see `toolright compare --help` for options that compare anyway.");
      process.exitCode = EXIT_FAILED;
    } else if (c.regressed && opts.fail) process.exitCode = EXIT_GATE;
  });

// ---------- tune ----------
evalOptions(
  withServer(
    program
      .command("tune")
      .description("Baseline, rewrite weak descriptions, keep only measured improvements")
      .requiredOption("--rewriter <model>", "model that proposes rewrites (use your strongest)")
      .option("--max-rewrites <n>", "most tools to try rewriting", posInt("--max-rewrites"), 5)
      .option("--weak-threshold <n>", "tools below this train accuracy are rewrite candidates (0-1)", unit("--weak-threshold"), 0.9)
      .option("-o, --out <dir>", "write results here", "toolright-out"),
  ),
).action(async (server: string[], opts) => {
  const tools = await loadTools(source(opts, server));
  requireComparable(tools);
  const providers = buildProviders(opts.model);
  const rewriter = createProvider(opts.rewriter);
  let prompts = await maybeLoadPrompts(opts, tools);
  const generator = prompts ? undefined : createProvider(opts.generator ?? opts.model[0]);
  const maxRewrites: number = opts.maxRewrites;
  const nPrompts = prompts ? prompts.length : tools.length * (opts.perTool + opts.nearMiss);
  await confirmCost([...providers, rewriter, ...(generator ? [generator] : [])], {
    scored: Math.round(nPrompts * opts.repeats * providers.length * (1 + maxRewrites * 0.75 + 0.25)),
    writing: maxRewrites + (generator ? tools.length : 0),
    preflight: providers.length + 1,
    maxCalls: opts.maxCalls,
  }, tools, !!opts.yes);

  const budget = new Budget(opts.maxCalls ?? Infinity);
  await preflight(providers, rewriter, tools, budget);
  if (!prompts && generator) {
    log(`Generating prompts with ${generator.id}`);
    prompts = await generate(generator, tools, opts, true, budget);
  }
  const finalPrompts = prompts!;
  warnUncovered(finalPrompts, tools);

  const concurrency = opts.concurrency ?? (providers.every((p) => p.local) ? 1 : 4);
  const result = await tune({
    tools,
    prompts: finalPrompts,
    providers,
    rewriter,
    evalOpts: { repeats: opts.repeats, concurrency, seed: opts.seed, budget },
    maxRewrites,
    weakThreshold: opts.weakThreshold,
    log,
  });
  await save(opts.out, {
    "report.md": tuneReport(result),
    "report.json": JSON.stringify(tuneJson(result), null, 2),
    "report.html": generateHtmlReport("Tune Run", { tuneResult: result, prompts: finalPrompts }),
    "descriptions.diff": descriptionDiff(result),
    "prompts.json": promptFile(tools, finalPrompts),
  });
  console.log(tuneReport(result));
  console.error(`Saved report.md, report.json, report.html, descriptions.diff, prompts.json to ${opts.out}/. ${budget.calls} model calls used.`);
});

// ---------- demo ----------
program
  .command("demo")
  .description("See what Toolright does in a few seconds: no server, no model, no API key")
  .option("-m, --model <spec>", "run it for real with this model instead of replaying recorded answers")
  .option("-o, --out <dir>", "also save the example tools, prompts, results and an HTML report here")
  .option("--yes", "skip the cost confirmation")
  .action(async (opts) => {
    const data = await loadDemo();
    let runs;
    if (opts.model) {
      const provider = createProvider(opts.model);
      await confirmCost([provider], { scored: data.prompts.length * 2, preflight: 1 }, data.before, !!opts.yes);
      const budget = new Budget();
      await preflight([provider], undefined, data.before, budget);
      runs = await liveRuns(data, provider, budget, (label, d, t) => progress(`${provider.id} ${label}`)(d, t));
    } else {
      runs = await recordedRuns();
    }
    console.log(await demoText(data, runs));
    if (opts.out) {
      const json = (v: unknown) => JSON.stringify(v, null, 2) + "\n";
      const label = (r: EvalResult, when: string) => ({ ...r, model: `${r.model} (${when})` });
      await save(opts.out, {
        "tools-before.json": json(data.before),
        "tools-after.json": json(data.after),
        "prompts.json": promptFile(data.before, data.prompts),
        "before.json": json(runs.before),
        "after.json": json(runs.after),
        "demo.html": generateHtmlReport("Demo", { evalResults: [label(runs.before.results[0]!, "before"), label(runs.after.results[0]!, "after")], prompts: data.prompts }),
      });
      log(`Saved to ${opts.out}/. Open demo.html, or try: toolright compare ${opts.out}/before.json ${opts.out}/after.json`);
    }
  });

// ---------- ingest-logs ----------
program
  .command("ingest-logs <file>")
  .description("Extract evaluation prompts from real agent conversation logs (JSONL)")
  .option("-o, --out <file>", "prompts output file", "prompts.json")
  .option("--tools <file>", "filter prompts to match tools in this snapshot")
  .action(async (file: string, opts) => {
    let allowed: string[] | undefined;
    if (opts.tools) {
      const tools = await loadTools({ toolsFile: opts.tools });
      allowed = tools.map((t) => t.name);
    }
    const prompts = await ingestLogs(file, allowed);
    if (prompts.length === 0) {
      throw new Error(`No tool call prompts could be extracted from ${file}.`);
    }
    await savePrompts(
      opts.out,
      allowed ? allowed.map((n) => ({ name: n, description: "", inputSchema: { type: "object" } })) : [],
      prompts,
    );
    console.log(`Extracted ${prompts.length} real prompts and saved to ${opts.out}.`);
  });

// ---------- serve (MCP server) ----------
program
  .command("serve")
  .description("Run Toolright as an MCP server over stdio for agents (Claude Desktop, Cursor, etc.)")
  .action(async () => {
    await startMcpServer();
  });

program.parseAsync().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
