import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { conclusion, demoText, liveRuns, loadDemo, recordedRuns } from "../src/demo.js";
import { datasetHash, modelMetrics, toolsHash } from "../src/eval/metrics.js";
import { Budget } from "../src/eval/run.js";
import { heuristicProvider } from "../src/providers/heuristic.js";
import { saveReports } from "../src/report/save.js";

describe("demo", () => {
  it("replays answers that really belong to the bundled tools and prompts", async () => {
    const d = await loadDemo();
    const r = await recordedRuns();
    for (const [run, tools] of [[r.before, d.before], [r.after, d.after]] as const) {
      const meta = run.run as unknown as { datasetHash: string; toolsHash: string };
      expect(meta.datasetHash).toBe(datasetHash(d.prompts));
      expect(meta.toolsHash).toBe(toolsHash(tools)); // editing a description makes the recording stale
      expect(run.results).toHaveLength(1);
      expect(run.results[0]!.items).toHaveLength(d.prompts.length);
    }
  });

  it("labels recorded answers as recorded and prints the measured scores", async () => {
    const r = await recordedRuns();
    const text = await demoText(await loadDemo(), r);
    expect(text).toContain("Recorded earlier from a real run of ollama:");
    for (const run of [r.before, r.after]) {
      const m = modelMetrics(run.results[0]!);
      expect(text).toContain(`${m.correct} of ${m.n} requests`);
    }
  });

  it("can run live, and then does not claim to be a recording", async () => {
    const d = await loadDemo();
    const budget = new Budget();
    const text = await demoText(d, await liveRuns(d, heuristicProvider(), budget, () => {}));
    expect(text).toContain("Just now, heuristic answered");
    expect(text).not.toContain("Recorded");
    expect(budget.calls).toBe(d.prompts.length * 2);
  });

  it("only concludes what the numbers support", () => {
    expect(conclusion(0, 1, false)).toMatch(/no measurable difference/);
    expect(conclusion(-0.1, 0.3, false)).toMatch(/scored higher.*could still be chance/);
    expect(conclusion(-0.3, 0.001, false)).not.toMatch(/chance/);
    expect(conclusion(0.2, 0.01, true)).toMatch(/would fail your build/);
  });

  it("works from the command line and saves files that compare accepts", async () => {
    const cli = (...a: string[]) => spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...a], { encoding: "utf8" });
    const dir = join(await mkdtemp(join(tmpdir(), "tr-")), "demo");
    const r = cli("demo", "--out", dir);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("TOOLRIGHT DEMO");
    expect(await readdir(dir)).toContain("demo.html");
    expect(cli("compare", join(dir, "before.json"), join(dir, "after.json"), "--no-fail").status).toBe(0);
    expect(cli("lint", "--tools", join(dir, "tools-before.json")).status).toBe(0);
  }, 60_000);
});

describe("saveReports", () => {
  it("keeps an earlier report instead of overwriting it, but ignores an identical one", async () => {
    const dir = join(await mkdtemp(join(tmpdir(), "tr-")), "new", "dir");
    expect(await saveReports(dir, { "eval.json": "one" })).toEqual([]);
    expect(await saveReports(dir, { "eval.json": "one" })).toEqual([]);
    expect(await saveReports(dir, { "eval.json": "two" })).toEqual(["eval.json"]);
    expect(await readFile(join(dir, "eval.json"), "utf8")).toBe("two");
    expect(await readFile(join(dir, "eval.previous.json"), "utf8")).toBe("one");
  });
});
