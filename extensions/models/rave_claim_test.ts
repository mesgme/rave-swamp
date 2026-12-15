import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { createModelTestContext } from "@systeminit/swamp-testing";
import { parse } from "npm:yaml@2.8.3";
import { model } from "./rave_claim.ts";

const ARGS = {
  statement:
    "The main branch requires a pull request before any commit can be merged.",
  owner: "platform-team",
  category: "governance",
  scopeType: "repository",
  scopeTarget: "example/app",
  decayLambda: 0.05,
  assumptions: [],
  falsificationSignals: [],
};

function contextIn(repoDir: string) {
  const { context } = createModelTestContext({
    globalArgs: { claimId: "claim-main-protected" },
    methodName: "create",
  });
  return Object.assign(context, { repoDir });
}

Deno.test("create writes a draft claim in a repository that has no rave/claims folder yet", async () => {
  const repoDir = await Deno.makeTempDir({ prefix: "rave-claim-" });
  try {
    await model.methods.create.execute(ARGS, contextIn(repoDir));
    const claim = parse(
      await Deno.readTextFile(
        `${repoDir}/rave/claims/claim-main-protected.yaml`,
      ),
    );
    assertEquals(claim.status, "draft");
    assertEquals(claim.scope, { type: "repository", target: "example/app" });
  } finally {
    await Deno.remove(repoDir, { recursive: true });
  }
});

Deno.test("create refuses to overwrite an existing claim", async () => {
  const repoDir = await Deno.makeTempDir({ prefix: "rave-claim-" });
  try {
    await model.methods.create.execute(ARGS, contextIn(repoDir));
    await assertRejects(
      () => model.methods.create.execute(ARGS, contextIn(repoDir)),
      Error,
      "already exists",
    );
  } finally {
    await Deno.remove(repoDir, { recursive: true });
  }
});
