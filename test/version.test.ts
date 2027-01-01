import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { VERSION } from "../src/version.js";

describe("versions stay in lockstep", () => {
  const read = (p: string) => readFileSync(p, "utf8");

  it("src/version.ts reads package.json", () => {
    expect(VERSION).toBe(JSON.parse(read("package.json")).version);
  });

  it("the Python launcher pins the same version as the npm package", () => {
    const npm = JSON.parse(read("package.json")).version as string;
    const pyproject = /^version = "([^"]+)"/m.exec(read("python/pyproject.toml"))![1];
    const launcher = /^__version__ = "([^"]+)"/m.exec(read("python/src/toolright/_version.py"))![1];
    expect(pyproject).toBe(npm);
    expect(launcher).toBe(npm);
  });

  it("the GitHub Action installs this version", () => {
    expect(read("action.yml")).toContain(`default: "${VERSION}"`);
  });

  it("package.json promises only Node versions its dependencies support, and Python checks the same floor", () => {
    const floor = JSON.parse(read("package.json")).engines.node as string;
    expect(floor).toBe(JSON.parse(read("node_modules/commander/package.json")).engines.node);
    const [, major, minor] = /^MIN_NODE = \((\d+), (\d+)\)/m.exec(read("python/src/toolright/_engine.py"))!;
    expect(floor).toBe(`>=${major}.${minor}.0`);
  });

  it("the README status line names the current version", () => {
    expect(read("README.md")).toContain(`Status: v${VERSION}`);
  });
});
