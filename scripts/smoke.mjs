// Installs the real npm tarball and Python package the way a user would, and runs both.
// Catches what unit tests can't: missing files in the package, broken launchers, bad metadata.
// Usage: npm run build && node scripts/smoke.mjs   (needs Python 3.8+; PYTHON overrides the command)
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const win = process.platform === "win32";
const tmp = mkdtempSync(join(tmpdir(), "toolright smoke ")); // the space is deliberate
const run = (cmd, args, opts = {}) => {
  console.log(`> ${cmd} ${args.join(" ")}`);
  return execFileSync(cmd, args, { cwd: tmp, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...opts });
};
const check = (ok, what) => {
  if (!ok) throw new Error(`smoke test failed: ${what}`);
  console.log(`ok: ${what}`);
};

try {
  const npmCli = process.env.npm_execpath ?? (win ? join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js") : join(dirname(process.execPath), "../lib/node_modules/npm/bin/npm-cli.js"));
  const [{ filename }] = JSON.parse(run(process.execPath, [npmCli, "pack", "--json", "--ignore-scripts", "--pack-destination", tmp], { cwd: root }));
  const tarball = join(tmp, filename);

  const python = process.env.PYTHON ?? (win ? "python" : "python3");
  run(python, ["-m", "venv", "venv"]);
  const bin = join(tmp, "venv", win ? "Scripts" : "bin");
  run(join(bin, win ? "python.exe" : "python"), ["-m", "pip", "install", "--quiet", "--disable-pip-version-check", join(root, "python")]);

  const env = { ...process.env, TOOLRIGHT_NPM_SPEC: tarball, TOOLRIGHT_CACHE_DIR: join(tmp, "cache") };
  delete env.TOOLRIGHT_CLI;
  const toolright = join(bin, win ? "toolright.exe" : "toolright");
  check(run(toolright, ["--version"], { env }).trim() === version, `the Python launcher installs and runs the npm package (${version})`);

  const tools = join(root, "fixtures/confusing-tools.json");
  check(run(toolright, ["lint", "--tools", tools, "--fail-on", "none"], { env }).includes("5 tools checked"), "lint works");

  check(run(toolright, ["demo"], { env }).includes("TOOLRIGHT DEMO"), "the demo and its data are in the package");

  writeFileSync(join(tmp, "sdk.py"), [
    "import sys",
    "from toolright import Evaluator",
    "report = Evaluator(sys.argv[1]).evaluate(model='heuristic', dataset=sys.argv[2], repeats=1)",
    "report.summary()",
  ].join("\n"));
  const out = run(join(bin, win ? "python.exe" : "python"), ["sdk.py", tools, join(root, "fixtures/prompts.json")], { env });
  check(out.includes("heuristic"), "the Python API works");
} finally {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
