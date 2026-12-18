import { parse } from "jsr:@std/yaml@1";

function mapping(value: unknown, context: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${context} must be a mapping`);
  }
  return Object.fromEntries(Object.entries(value));
}

function checkReference(value: unknown, context: string): void {
  if (typeof value !== "string") throw new Error(`${context} must be a string`);
  if (value.startsWith("./")) return;
  if (!/^[^\s@]+@[0-9a-f]{40}$/.test(value)) {
    throw new Error(`${context} must reference a full commit SHA`);
  }
}

function checkSteps(value: unknown, context: string): void {
  if (!Array.isArray(value)) throw new Error(`${context} must be a sequence`);
  for (const [index, item] of value.entries()) {
    const step = mapping(item, `${context}[${index}]`);
    if (Object.hasOwn(step, "uses")) {
      checkReference(step.uses, `${context}[${index}].uses`);
    }
  }
}

async function yamlFiles(dir: string): Promise<string[]> {
  const files: string[] = [];
  for await (const entry of Deno.readDir(dir)) {
    const path = `${dir}/${entry.name}`;
    if (entry.isSymlink) {
      throw new Error(`Symbolic link not supported: ${path}`);
    }
    if (entry.isDirectory) files.push(...await yamlFiles(path));
    else if (entry.isFile && /\.ya?ml$/.test(entry.name)) files.push(path);
  }
  return files.sort();
}

async function main(): Promise<void> {
  const workflows = await yamlFiles(".github/workflows");
  if (workflows.length === 0) throw new Error("No workflow files found");
  for (const file of workflows) {
    const workflow = mapping(parse(await Deno.readTextFile(file)), file);
    const jobs = mapping(workflow.jobs, `${file}: jobs`);
    for (const [name, value] of Object.entries(jobs)) {
      const context = `${file}: jobs.${name}`;
      const job = mapping(value, context);
      if (Object.hasOwn(job, "uses")) {
        checkReference(job.uses, `${context}.uses`);
      }
      if (Object.hasOwn(job, "steps")) {
        checkSteps(job.steps, `${context}.steps`);
      }
    }
  }

  for (const file of await yamlFiles(".github/actions")) {
    if (!/\/action\.ya?ml$/.test(file)) continue;
    const action = mapping(parse(await Deno.readTextFile(file)), file);
    const runs = mapping(action.runs, `${file}: runs`);
    if (Object.hasOwn(runs, "steps")) {
      checkSteps(runs.steps, `${file}: runs.steps`);
    }
  }
  console.log("All external action references are SHA-pinned.");
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(
      `Action pin check failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    Deno.exit(1);
  }
}
