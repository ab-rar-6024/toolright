import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// On Windows a bare `bash` can be WSL, which sees neither these paths nor this Node. Use Git's.
const gitBash = "C:/Program Files/Git/bin/bash.exe";
const bash = process.platform === "win32" ? gitBash : "bash";

describe.skipIf(process.platform === "win32" && !existsSync(gitBash))("scripts/action.sh", { timeout: 120_000 }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "tr-action-"));
  // Runs the TypeScript source, so the test never depends on a stale build.
  const cli = join(tmp, "cli.mjs");
  writeFileSync(cli, `import { register } from ${JSON.stringify(pathToFileURL(resolve("node_modules/tsx/dist/esm/api/index.mjs")).href)};\nregister();\nawait import(${JSON.stringify(pathToFileURL(resolve("src/cli.ts")).href)});\n`);

  const run = (env: Record<string, string>, cwd = process.cwd()) => {
    const temp = mkdtempSync(join(tmp, "run-"));
    const r = spawnSync(bash, [resolve("scripts/action.sh")], { encoding: "utf8", cwd, env: { ...process.env, RUNNER_TEMP: temp, TOOLRIGHT_CLI: cli, TR_MODEL: "heuristic", ...env } });
    const report = join(temp, "toolright/report.md");
    return { ...r, report: existsSync(report) ? readFileSync(report, "utf8") : "" };
  };

  it("lint: honours fail-on for a snapshot and for a server command", () => {
    const tools = "fixtures/confusing-tools.json";
    expect(run({ TR_TOOLS: tools, TR_FAIL_ON: "none" }).status).toBe(0);
    const warn = run({ TR_TOOLS: tools, TR_FAIL_ON: "warn" });
    expect(warn.status).toBe(1);
    expect(warn.report).toContain("Toolright Lint Report");
    // Regression: --fail-on used to be appended after `--`, so it went to the server and was ignored.
    expect(run({ TR_SERVER: "node --import tsx fixtures/confusing-server.ts", TR_FAIL_ON: "warn" }).status).toBe(1);
  });

  it("does not execute shell syntax in inputs", () => {
    const marker = join(tmp, "pwned");
    run({ TR_TOOLS: `$(touch '${marker}')"; touch '${marker}'; "` });
    expect(existsSync(marker)).toBe(false);
  });

  it("eval: compares the pull request's tools with the base commit", () => {
    const repo = mkdtempSync(join(tmp, "repo-"));
    const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...a], { cwd: repo, encoding: "utf8" }).trim();
    const tools = [
      { name: "find_book", description: "Search the library catalogue for a book by title or author" },
      { name: "pay_fine", description: "Pay an overdue fine with a card" },
    ];
    const save = (t: object[]) => writeFileSync(join(repo, "tools.json"), JSON.stringify(t));
    writeFileSync(join(repo, "prompts.json"), JSON.stringify([
      { text: "search the catalogue for a title by Orwell", expected: "find_book" },
      { text: "I want to settle my overdue fine by card", expected: "pay_fine" },
      { text: "renew the loan on my novel", expected: "renew_loan" },
    ]));
    git("init", "-q");
    save(tools);
    git("add", ".");
    git("commit", "-qm", "base");
    const env = { TR_MODE: "eval", TR_TOOLS: "tools.json", TR_PROMPTS: "prompts.json", TR_BASE_SHA: git("rev-parse", "HEAD") };
    const renew = { name: "renew_loan", description: "Renew the loan on a novel" };

    save([...tools, renew]); // a new tool whose prompt the base can't answer
    const good = run(env, repo);
    expect(good.stderr + good.stdout).not.toContain("::error");
    expect(good.status).toBe(0);
    expect(good.report).toContain("no regression");

    save([{ ...tools[0]!, description: "Does things" }, { ...tools[1]!, description: "Search the catalogue for a title; settle an overdue fine by card" }, renew]);
    const bad = run(env, repo);
    expect(bad.status).toBe(2);
    expect(bad.report).toContain("regressed");

    expect(run({ ...env, TR_BASE_SHA: "" }, repo).status).toBe(0); // first run: nothing to compare with
  });

  it("explains missing inputs", () => {
    expect(run({}).stdout).toContain("::error::Set the tools or server input");
    expect(run({ TR_MODE: "nope" }).status).toBe(1);
  });
});
