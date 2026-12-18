// Offline reproductions of the six high archive findings on Rave 6d52631.
// Run from a checkout of the commit under test (RC defaults to this checkout):
//   RC=<checkout> deno test --config <checkout>/deno.json -A --no-check repro/archive-findings/
// Each FINDING test asserts the safe behaviour, so a FAILED finding test means
// the finding reproduced. CONTROL tests show the harness itself works.
// All tokens and data are made up.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { createModelTestContext } from "@systeminit/swamp-testing";

const RC = Deno.env.get("RC") ??
  new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const M = `${RC}/extensions/models`;
const prom = (await import(`${M}/rave_prometheus_evidence.ts`)).model;
const claim = (await import(`${M}/rave_claim.ts`)).model;
const conf = (await import(`${M}/rave_confidence_engine.ts`)).model;
const ready = (await import(`${M}/rave_readiness_reporter.ts`)).model;
const fals = (await import(`${M}/rave_falsifier_engine.ts`)).model;
const diff = (await import(`${M}/rave_diff_evidence.ts`)).model;

const FAKE_TOKEN = "fake-prom-token-for-repro-only";

// deno-lint-ignore no-explicit-any
function ctx(globalArgs: any, methodName: string, extra: Record<string, unknown> = {}) {
  const t = createModelTestContext({ globalArgs, methodName });
  return { context: Object.assign(t.context, extra), written: t.getWrittenResources };
}

async function listen(handler: (r: Request) => Response) {
  const seen: Array<string | null> = [];
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, (r) => {
    seen.push(r.headers.get("authorization"));
    return handler(r);
  });
  return { server, seen, port: (server.addr as Deno.NetAddr).port };
}
const promOk = () =>
  Response.json({ status: "success", data: { resultType: "scalar", result: [0, "1"] } });

// ---- 1. Prometheus baseUrl routes the vault token anywhere, including HTTP ----
Deno.test("FINDING 1: token is not sent in clear over plain HTTP to an arbitrary baseUrl", async () => {
  const s = await listen(promOk);
  try {
    const { context } = ctx({
      evidenceId: "e1",
      baseUrl: `http://127.0.0.1:${s.port}/attacker-chosen`,
      query: "up",
    }, "gather");
    await prom.methods.gather.execute({ prometheusToken: FAKE_TOKEN }, context);
  } finally {
    await s.server.shutdown();
  }
  assertEquals(s.seen.length, 1, "request reached the listener");
  assertEquals(s.seen[0], null, `listener received Authorization: ${s.seen[0] === `Bearer ${FAKE_TOKEN}` ? "Bearer <fake token>" : s.seen[0]}`);
});

Deno.test("CONTROL 1: fetch drops the token on a cross-origin redirect", async () => {
  const b = await listen(promOk);
  const a = await listen(() => Response.redirect(`http://127.0.0.1:${b.port}/api/v1/query?query=up`, 302));
  try {
    const { context } = ctx({ evidenceId: "e1", baseUrl: `http://127.0.0.1:${a.port}`, query: "up" }, "gather");
    await prom.methods.gather.execute({ prometheusToken: FAKE_TOKEN }, context);
  } finally {
    await a.server.shutdown();
    await b.server.shutdown();
  }
  assertEquals(a.seen[0], `Bearer ${FAKE_TOKEN}`);
  assertEquals(b.seen[0], null);
});

// ---- 2. claimId traversal or symlinks escape rave/claims ----
const CLAIM_ARGS = {
  statement: "s", owner: "o", category: "c", scopeType: "repository", scopeTarget: "x/y",
  decayLambda: 0.05, assumptions: [], falsificationSignals: [],
};
async function exists(p: string) {
  try { await Deno.lstat(p); return true; } catch { return false; }
}

Deno.test("FINDING 2a: claimId with ../ cannot write outside rave/claims", async () => {
  const root = await Deno.makeTempDir();
  const repo = `${root}/repo`;
  await Deno.mkdir(repo);
  const { context } = ctx({ claimId: "../../../outside/escaped" }, "create", { repoDir: repo });
  let error: unknown = null;
  try { await claim.methods.create.execute(CLAIM_ARGS, context); } catch (e) { error = e; }
  const escaped = await exists(`${root}/outside/escaped.yaml`);
  assert(!escaped, `create wrote ${root}/outside/escaped.yaml (error: ${error})`);
});

Deno.test("FINDING 2b: activate does not follow a claim symlink to a file outside the repo", async () => {
  const root = await Deno.makeTempDir();
  const repo = `${root}/repo`;
  await Deno.mkdir(`${repo}/rave/claims`, { recursive: true });
  const victim = `${root}/victim.yaml`;
  await Deno.writeTextFile(victim, "status: draft\nstatement: not a claim\nkeep: me\n");
  await Deno.symlink(victim, `${repo}/rave/claims/linked.yaml`);
  const { context } = ctx({ claimId: "linked" }, "activate", { repoDir: repo });
  try { await claim.methods.activate.execute({}, context); } catch { /* refusal is the safe outcome */ }
  const after = await Deno.readTextFile(victim);
  assert(!after.includes("status: active"), "activate rewrote the symlink target outside the repo");
});

Deno.test("FINDING 2c: create does not write through a symlinked rave/claims directory", async () => {
  const root = await Deno.makeTempDir();
  const repo = `${root}/repo`;
  await Deno.mkdir(`${repo}/rave`, { recursive: true });
  await Deno.mkdir(`${root}/elsewhere`);
  await Deno.symlink(`${root}/elsewhere`, `${repo}/rave/claims`);
  const { context } = ctx({ claimId: "c1" }, "create", { repoDir: repo });
  try { await claim.methods.create.execute(CLAIM_ARGS, context); } catch { /* refusal is safe */ }
  assert(!(await exists(`${root}/elsewhere/c1.yaml`)), "create wrote through the symlinked directory");
});

Deno.test("CONTROL 2: a plain claimId is written inside rave/claims", async () => {
  const repo = await Deno.makeTempDir();
  const { context } = ctx({ claimId: "claim-ok-001" }, "create", { repoDir: repo });
  await claim.methods.create.execute(CLAIM_ARGS, context);
  assert(await exists(`${repo}/rave/claims/claim-ok-001.yaml`));
});

// ---- 3. Inconclusive or NaN-age evidence counts as fresh ----
async function confidence(evidence: unknown[]) {
  const { context, written } = ctx({ claimId: "c", decayLambda: 0.05, confidenceFloor: 0.01 }, "compute");
  await conf.methods.compute.execute({ currentScore: 1, currentStatus: "active", evidence }, context);
  // deno-lint-ignore no-explicit-any
  return written()[0].data as any;
}
const now = () => new Date().toISOString();
const ev = (outcome: string, timestamp: string, freshnessWindow: string | null = "P1D") => ({
  evidenceId: `ev-${outcome}`, outcome, timestamp, freshnessWindow, qualityScore: 1,
});

Deno.test("FINDING 3a: fresh inconclusive evidence does not earn full freshness", async () => {
  const r = await confidence([ev("inconclusive", now())]);
  assert(r.fAvg < 1, `inconclusive evidence gave fAvg=${r.fAvg}, score=${r.confidenceScore}`);
});

Deno.test("FINDING 3b: evidence with an unparseable timestamp is not treated as fresh", async () => {
  const r = await confidence([ev("pass", "not-a-date")]);
  assert(r.evidenceSnapshots[0].isStale || r.fAvg < 1,
    `invalid timestamp gave isStale=${r.evidenceSnapshots[0].isStale}, fAvg=${r.fAvg}, score=${r.confidenceScore}`);
});

Deno.test("CONTROL 3: old pass evidence is stale and failing evidence scores 0", async () => {
  const old = await confidence([ev("pass", "2020-01-01T00:00:00Z")]);
  assertEquals(old.fAvg, 0);
  const fail = await confidence([ev("fail", now())]);
  assertEquals(fail.confidenceScore, 0);
});

// ---- 4. Directory-read errors report READY ----
const CLAIM_YAML = "claim_id: claim-in-scope-001\nscope:\n  type: repository\n  target: acme/app\n";
async function readiness(repo: string) {
  const { context, written } = ctx({}, "evaluate", { repoDir: repo });
  await ready.methods.evaluate.execute(
    { scopeType: "repository", scopeTarget: "acme/app", threshold: 0.7, includeDescendants: true, nodes: [] },
    context,
  );
  // deno-lint-ignore no-explicit-any
  return written()[0].data as any;
}

Deno.test("FINDING 4: an unreadable rave/claims directory does not report READY", async () => {
  const repo = await Deno.makeTempDir();
  await Deno.mkdir(`${repo}/rave/claims`, { recursive: true });
  await Deno.writeTextFile(`${repo}/rave/claims/c.yaml`, CLAIM_YAML);
  await Deno.chmod(`${repo}/rave/claims`, 0o000);
  let r;
  try { r = await readiness(repo); } catch { r = { ready: false }; } finally {
    await Deno.chmod(`${repo}/rave/claims`, 0o755);
  }
  assertEquals(r.ready, false, `unreadable claims dir gave ready=${r.ready}, summary="${r.summary}"`);
});

Deno.test("CONTROL 4: the same claim, readable and without runtime data, is NOT READY", async () => {
  const repo = await Deno.makeTempDir();
  await Deno.mkdir(`${repo}/rave/claims`, { recursive: true });
  await Deno.writeTextFile(`${repo}/rave/claims/c.yaml`, CLAIM_YAML);
  assertEquals((await readiness(repo)).ready, false);
});

// ---- 5. Missing falsifier fields return not_triggered ----
async function falsify(conditionType: string, condition: unknown, rawData: unknown) {
  const { context, written } = ctx(
    { falsifierId: "f", conditionType, condition: JSON.stringify(condition) }, "evaluate");
  await fals.methods.evaluate.execute({
    evidence: [{ evidenceId: "e", outcome: "pass", timestamp: now(), freshnessWindow: null, value: null,
      rawData: JSON.stringify(rawData) }],
  }, context);
  // deno-lint-ignore no-explicit-any
  return (written()[0].data as any).verdict as string;
}

Deno.test("FINDING 5a: threshold on a field absent from the evidence is not not_triggered", async () => {
  const v = await falsify("threshold", { metric: "$.errorRate", operator: ">", threshold: 0.05 }, { other: 1 });
  assert(v !== "not_triggered", `verdict=${v}`);
});

Deno.test("FINDING 5b: regex on a field absent from the evidence is not not_triggered", async () => {
  const v = await falsify("regex", { field: "$.status", pattern: "^failed$" }, { other: 1 });
  assert(v !== "not_triggered", `verdict=${v}`);
});

Deno.test("FINDING 5c: a threshold condition missing its threshold parameter is not not_triggered", async () => {
  const v = await falsify("threshold", { metric: "$.errorRate", operator: ">" }, { errorRate: 0.9 });
  assert(v !== "not_triggered", `verdict=${v}`);
});

Deno.test("CONTROL 5: a present violating value triggers, and a missing boolean field triggers", async () => {
  assertEquals(await falsify("threshold", { metric: "$.errorRate", operator: ">", threshold: 0.05 }, { errorRate: 0.9 }), "triggered");
  assertEquals(await falsify("boolean", { field: "$.ok", expected: true }, { other: 1 }), "triggered");
});

// ---- 6. Diff guard misses renames and quoted non-ASCII names ----
async function git(cwd: string, ...args: string[]) {
  const o = await new Deno.Command("git", { args, cwd, stdout: "piped", stderr: "piped" }).output();
  if (!o.success) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(o.stderr)}`);
}
async function diffOutcome(change: (repo: string) => Promise<void>) {
  const repo = await Deno.makeTempDir();
  await git(repo, "init", "-q", "-b", "main");
  await git(repo, "config", "user.email", "t@example.invalid");
  await git(repo, "config", "user.name", "t");
  await Deno.mkdir(`${repo}/rave/claims`, { recursive: true });
  await Deno.mkdir(`${repo}/src`);
  await Deno.writeTextFile(`${repo}/rave/claims/a.yaml`, "claim_id: a\nstatement: long enough to be detected as a rename\n");
  await Deno.writeTextFile(`${repo}/src/app.ts`, "export const x = 1;\n");
  await git(repo, "add", ".");
  await git(repo, "commit", "-qm", "base");
  await git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
  await change(repo);
  await git(repo, "add", "-A");
  await git(repo, "commit", "-qm", "change");
  const prev = Deno.cwd();
  Deno.chdir(repo);
  try {
    const { context, written } = ctx({ evidenceId: "d", guardedGlobs: "rave/claims/**" }, "gather");
    await diff.methods.gather.execute({}, context);
    // deno-lint-ignore no-explicit-any
    return written()[0].data as any;
  } finally {
    Deno.chdir(prev);
  }
}

Deno.test("FINDING 6a: moving a guarded claim out of rave/claims alongside app code fails", async () => {
  const r = await diffOutcome(async (repo) => {
    await Deno.rename(`${repo}/rave/claims/a.yaml`, `${repo}/src/a.yaml`);
    await Deno.writeTextFile(`${repo}/src/app.ts`, "export const x = 2;\n");
  });
  assertEquals(r.outcome, "fail", `outcome=${r.outcome}, guarded=${JSON.stringify(r.guardedChanged)}, other=${JSON.stringify(r.nonGuardedChanged)}`);
});

Deno.test("FINDING 6b: a non-ASCII guarded file changed alongside app code fails", async () => {
  const r = await diffOutcome(async (repo) => {
    await Deno.writeTextFile(`${repo}/rave/claims/café.yaml`, "claim_id: cafe\n");
    await Deno.writeTextFile(`${repo}/src/app.ts`, "export const x = 2;\n");
  });
  assertEquals(r.outcome, "fail", `outcome=${r.outcome}, guarded=${JSON.stringify(r.guardedChanged)}, other=${JSON.stringify(r.nonGuardedChanged)}`);
});

Deno.test("CONTROL 6: an ASCII guarded edit alongside app code fails", async () => {
  const r = await diffOutcome(async (repo) => {
    await Deno.writeTextFile(`${repo}/rave/claims/a.yaml`, "claim_id: a\nstatement: edited\n");
    await Deno.writeTextFile(`${repo}/src/app.ts`, "export const x = 2;\n");
  });
  assertEquals(r.outcome, "fail");
});
