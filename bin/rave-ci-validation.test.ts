import { assert, assertEquals } from "jsr:@std/assert@1";
import { parse } from "jsr:@std/yaml@1";

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Expected a mapping");
  }
  return Object.fromEntries(Object.entries(value));
}

async function workflowStep(
  jobName: string,
  stepName: string,
): Promise<string> {
  const workflow = record(
    parse(await Deno.readTextFile(".github/workflows/validate.yml")),
  );
  const job = record(record(workflow.jobs)[jobName]);
  if (!Array.isArray(job.steps)) throw new Error("Expected workflow steps");
  for (const value of job.steps) {
    const step = record(value);
    if (step.name === stepName && typeof step.run === "string") return step.run;
  }
  throw new Error(`Missing workflow step: ${stepName}`);
}

async function scan(script: string) {
  const dir = await Deno.makeTempDir();
  const scanner = `${dir}/gitleaks`;
  await Deno.writeTextFile(scanner, `#!/bin/sh\n${script}\n`);
  await Deno.chmod(scanner, 0o700);
  const step = await workflowStep("secrets", "Scan for secrets");
  return await new Deno.Command("bash", {
    args: ["-e", "-c", step],
    env: { RUNNER_TEMP: dir },
    stdout: "piped",
    stderr: "piped",
  }).output();
}

Deno.test("secret scan fails when the scanner exits unsuccessfully", async () => {
  const result = await scan("printf '[]'; exit 2");
  assert(!result.success);
});

Deno.test("secret scan fails when the scanner reports an error despite success", async () => {
  const result = await scan("printf '[]'; printf 'scan error\\n' >&2; exit 0");
  assert(!result.success);
});

Deno.test("secret scan does not expose scanner diagnostics", async () => {
  const marker = "SYNTHETIC_IGNORE_ENTRY_NOT_A_SECRET";
  const result = await scan(`printf '[]'; printf '${marker}\\n' >&2; exit 1`);
  assert(!new TextDecoder().decode(result.stderr).includes(marker));
  assert(!new TextDecoder().decode(result.stdout).includes(marker));
  assert(!result.success);
});

Deno.test("secret scan accepts a clean result", async () => {
  const result = await scan("printf 'null'; exit 0");
  assert(result.success);
});

Deno.test("secret scan preserves finding metadata without match data", async () => {
  const result = await scan(
    `printf '%s' '[{"RuleID":"rule","File":"fixture.txt","StartLine":2,"Commit":"abc","Match":"SYNTHETIC_MATCH","Secret":"SYNTHETIC_VALUE"}]'; exit 1`,
  );
  const output = new TextDecoder().decode(result.stdout);
  assert(!result.success);
  assertEquals(JSON.parse(output), {
    rule: "rule",
    file: "fixture.txt",
    line: 2,
    commit: "abc",
  });
  assert(!output.includes("SYNTHETIC_"));
});

async function checkActionReference(step: string, action?: string) {
  const dir = await Deno.makeTempDir();
  await Deno.mkdir(`${dir}/.github/workflows`, { recursive: true });
  await Deno.mkdir(`${dir}/.github/actions`, { recursive: true });
  await Deno.writeTextFile(
    `${dir}/.github/workflows/example.yml`,
    `name: fixture\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      ${step}\n`,
  );
  if (action !== undefined) {
    await Deno.mkdir(`${dir}/.github/actions/example`);
    await Deno.writeTextFile(
      `${dir}/.github/actions/example/action.yml`,
      action,
    );
  }
  const checker = "bin/rave-actions-pin-check.ts";
  try {
    await Deno.mkdir(`${dir}/bin`);
    await Deno.copyFile(checker, `${dir}/${checker}`);
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
  }
  const script = await workflowStep(
    "actions-sha-pinned",
    "Check external actions are pinned to commit SHAs",
  );
  return await new Deno.Command("bash", {
    args: ["-e", "-c", script],
    cwd: dir,
    env: {
      PATH: `${new URL(".", `file://${Deno.execPath()}`).pathname}:${
        Deno.env.get("PATH") ?? ""
      }`,
    },
    stdout: "piped",
    stderr: "piped",
  }).output();
}

Deno.test("action pin check rejects a quoted uses key", async () => {
  const result = await checkActionReference('- "uses": example/action@main');
  assert(!result.success);
});

Deno.test("action pin check rejects a flow-style step", async () => {
  const result = await checkActionReference(
    "- { name: fixture, uses: example/action@main }",
  );
  assert(!result.success);
});

Deno.test("action pin check accepts a pinned external action", async () => {
  const result = await checkActionReference(
    "- uses: example/action@0123456789012345678901234567890123456789",
  );
  assertEquals(result.success, true, new TextDecoder().decode(result.stderr));
});

Deno.test("action pin check inspects composite actions", async () => {
  const result = await checkActionReference(
    "- uses: ./local",
    "name: fixture\nruns:\n  using: composite\n  steps:\n    - {uses: example/action@main}\n",
  );
  assert(!result.success);
});
