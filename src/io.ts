import { readFile } from "node:fs/promises";

/** Read a JSON file (UTF-8, or UTF-16 as Windows PowerShell writes it), with errors that name the file and the likely fix. */
export async function readJson(path: string): Promise<unknown> {
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new Error(`File not found: ${path}`);
    if (code === "EISDIR") throw new Error(`Expected a file but found a directory: ${path}`);
    throw new Error(`Cannot read ${path}: ${(e as Error).message}`);
  }
  // `toolright list --json > tools.json` in Windows PowerShell 5.1 writes UTF-16 with a byte order mark.
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
  const text = bytes.toString(utf16 ? "utf16le" : "utf8").replace(/^\uFEFF/, "");
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`${path} is not valid JSON: ${(e as Error).message}`);
  }
}
