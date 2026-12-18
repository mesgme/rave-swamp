/**
 * Fail when a workflow or composite action uses an external action or Docker
 * image that is not pinned to an immutable reference.
 *
 * Usage: deno run --allow-read check-action-pins.ts [dir ...]
 * (default: .github/workflows .github/actions)
 *
 * The files are parsed as YAML, so quoted keys such as `"uses":` and flow
 * mappings such as `{uses: owner/action@v4}` are checked like plain keys.
 *
 * @module
 */
import { parse } from "jsr:@std/yaml@1";
import { join } from "jsr:@std/path@1";

/** One `uses` value that is not pinned. */
export interface PinProblem {
  file: string;
  uses: string;
}

const SHA = /^[^@\s]+@[0-9a-f]{40}$/;
const DOCKER_DIGEST = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/;

/** True when a `uses` value is a local path, a full commit SHA or a Docker digest. */
export function isPinned(uses: string): boolean {
  return uses.startsWith("./") || SHA.test(uses) || DOCKER_DIGEST.test(uses);
}

/** Collect every value under a `uses` key anywhere in a parsed document. */
export function collectUses(node: unknown, out: unknown[] = []): unknown[] {
  if (Array.isArray(node)) {
    for (const item of node) collectUses(item, out);
  } else if (node !== null && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "uses") out.push(value);
      else collectUses(value, out);
    }
  }
  return out;
}

/** Check one YAML document's text; an unparseable file is itself a problem. */
export function checkText(file: string, text: string): PinProblem[] {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch {
    return [{ file, uses: "<file is not valid YAML>" }];
  }
  return collectUses(doc)
    .filter((u) => typeof u !== "string" || !isPinned(u))
    .map((u) => ({ file, uses: String(u) }));
}

async function* yamlFiles(dir: string): AsyncGenerator<string> {
  let entries: Deno.DirEntry[];
  try {
    entries = [];
    for await (const e of Deno.readDir(dir)) entries.push(e);
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return;
    throw e;
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, e.name);
    if (e.isDirectory) yield* yamlFiles(path);
    else if (e.isFile && /\.ya?ml$/.test(e.name)) yield path;
  }
}

/** Check every .yml and .yaml file under the given directories. */
export async function checkDirs(dirs: string[]): Promise<PinProblem[]> {
  const problems: PinProblem[] = [];
  for (const dir of dirs) {
    for await (const file of yamlFiles(dir)) {
      problems.push(...checkText(file, await Deno.readTextFile(file)));
    }
  }
  return problems;
}

if (import.meta.main) {
  const dirs = Deno.args.length > 0
    ? Deno.args
    : [".github/workflows", ".github/actions"];
  const problems = await checkDirs(dirs);
  for (const p of problems) console.error(`${p.file}: uses ${p.uses}`);
  if (problems.length > 0) {
    console.error(
      "ERROR: found action reference with a mutable tag — pin all external actions to a full commit SHA (see claim-actions-sha-pinned-001)",
    );
    Deno.exit(1);
  }
  console.log("All external action references are SHA-pinned.");
}
