import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";

/** "eval.json" -> "eval.previous.json" */
export const previousName = (name: string): string => `${name.slice(0, name.length - extname(name).length)}.previous${extname(name)}`;

/**
 * Write reports into `dir`. An earlier report with different content is kept as "<name>.previous.<ext>"
 * instead of being lost: it may be the baseline the user is about to compare with.
 * Returns the names that were moved aside.
 */
export async function saveReports(dir: string, files: Record<string, string>): Promise<string[]> {
  await mkdir(dir, { recursive: true });
  const moved: string[] = [];
  for (const [name, content] of Object.entries(files)) {
    const path = join(dir, name);
    const old = await readFile(path, "utf8").catch(() => undefined);
    if (old !== undefined && old !== content) {
      await rename(path, join(dir, previousName(name)));
      moved.push(name);
    }
    await writeFile(path, content);
  }
  return moved;
}
