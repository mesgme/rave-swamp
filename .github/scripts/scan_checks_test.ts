import { assert, assertEquals } from "jsr:@std/assert@1";
import { evaluateScan } from "./gitleaks-scan.ts";
import { checkText, isPinned } from "./check-action-pins.ts";

// Built at runtime so this file contains no token-shaped string.
const FAKE = ["ghp", "_", "Fake".repeat(9)].join("");
const FINDING = JSON.stringify([{
  RuleID: "github-pat",
  File: "config.txt",
  StartLine: 1,
  Commit: "252ce220b4c9ddeaf3963c458a56464c439a6ea9",
  Match: FAKE,
  Secret: FAKE,
}]);

// Log lines as Gitleaks 8.30.1 writes them.
const OK_LOG = "5:44PM INF 80 commits scanned.\n5:44PM INF no leaks found\n";
const GIT_ERROR_LOG = [
  "5:43PM ERR [git] fatal: unable to read 4b826573bd45c9e39641d89ab4ab159e7a24867b",
  '5:43PM ERR error="stderr is not empty"',
  "5:43PM INF 0 commits scanned.",
  "5:43PM INF no leaks found",
].join("\n");

Deno.test("gitleaks: a finding fails the scan and prints only safe fields", () => {
  const r = evaluateScan(
    1,
    "5:44PM INF 1 commits scanned.\n5:44PM WRN leaks found: 1\n",
    FINDING,
  );
  assertEquals(r.exitCode, 1);
  assert(r.lines.some((l) => l.includes('"rule":"github-pat"')));
  assert(!r.lines.join("\n").includes(FAKE));
});

Deno.test("gitleaks: a Git read error with an empty report and exit 0 fails", () => {
  const r = evaluateScan(0, GIT_ERROR_LOG, "[]");
  assertEquals(r.exitCode, 1);
  assert(!r.lines.join("\n").includes("4b826573"), "error text is withheld");
});

Deno.test("gitleaks: zero commits scanned fails even without an error line", () => {
  assertEquals(
    evaluateScan(0, "5:43PM INF 0 commits scanned.\n", "[]").exitCode,
    1,
  );
});

Deno.test("gitleaks: a missing or malformed report fails", () => {
  assertEquals(evaluateScan(0, OK_LOG, null).exitCode, 1);
  assertEquals(evaluateScan(0, OK_LOG, "{}").exitCode, 1);
  assertEquals(evaluateScan(0, OK_LOG, "not json").exitCode, 1);
});

Deno.test("gitleaks: a non-zero exit without findings fails", () => {
  assertEquals(evaluateScan(2, OK_LOG, "[]").exitCode, 1);
});

Deno.test("gitleaks: an invalid .gitleaksignore entry is counted, never echoed", () => {
  const log =
    `5:44PM WRN Invalid .gitleaksignore entry fingerprint=config.txt:${FAKE}\n${OK_LOG}`;
  const r = evaluateScan(0, log, "[]");
  const out = r.lines.join("\n");
  assert(!out.includes(FAKE));
  assert(out.includes("1 .gitleaksignore entries are invalid"));
});

Deno.test("gitleaks: a clean scan passes", () => {
  assertEquals(evaluateScan(0, OK_LOG, "[]").exitCode, 0);
});

const PINNED = "actions/checkout@34e114876b0b11c390a56381ad16ebd13914f8d5";

Deno.test("action pins: quoted keys and flow mappings are checked", () => {
  const text = `
jobs:
  a:
    steps:
      - "uses": actions/checkout@v4
      - 'uses': actions/setup-node@v4
      - {uses: actions/cache@v4}
      - { name: x, "uses": "actions/upload-artifact@v4" }
      - uses: ${PINNED}  # v4
      - uses: ./.github/actions/setup-deno
  reusable:
    uses: org/repo/.github/workflows/w.yml@main
`;
  assertEquals(checkText("w.yml", text).map((p) => p.uses), [
    "actions/checkout@v4",
    "actions/setup-node@v4",
    "actions/cache@v4",
    "actions/upload-artifact@v4",
    "org/repo/.github/workflows/w.yml@main",
  ]);
});

Deno.test("action pins: composite action steps are checked", () => {
  const text =
    "runs:\n  using: composite\n  steps:\n    - uses: actions/setup-python@v5\n";
  assertEquals(checkText("action.yml", text).length, 1);
});

Deno.test("action pins: SHA-like but wrong references are not pinned", () => {
  assert(isPinned(PINNED));
  assert(!isPinned(PINNED.slice(0, -1)), "39 hex characters");
  assert(
    !isPinned(
      PINNED.toUpperCase().replace("ACTIONS/CHECKOUT", "actions/checkout"),
    ),
  );
  assert(!isPinned(`${PINNED}-x`));
  assert(!isPinned("docker://alpine:3"));
  assert(isPinned(`docker://alpine@sha256:${"a".repeat(64)}`));
});

Deno.test("action pins: an unparseable file is reported", () => {
  assertEquals(checkText("bad.yml", "steps: [\n").length, 1);
});
