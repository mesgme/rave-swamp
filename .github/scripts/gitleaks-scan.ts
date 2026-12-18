/**
 * Run Gitleaks over the history reachable from HEAD and fail closed.
 *
 * Usage: deno run --allow-run --allow-read --allow-write gitleaks-scan.ts <gitleaks> <repo>
 *
 * Gitleaks 8.30.1 can log a Git read error, scan nothing and still exit 0
 * with an empty report, and its log can repeat text from .gitleaksignore.
 * This wrapper therefore never prints Gitleaks' own output. It prints each
 * finding's rule, file, line and commit, and fails when Gitleaks fails, logs
 * an error, scans no commits, or writes a report that is not a JSON array.
 *
 * @module
 */

/** A finding reduced to fields that cannot contain the matched text. */
export interface SafeFinding {
  rule: string;
  file: string;
  line: number;
  commit: string;
}

/** The outcome of one scan: an exit code and the lines safe to print. */
export interface ScanResult {
  exitCode: number;
  lines: string[];
}

const LOG_LINE = /^\S+\s+(TRC|DBG|INF|WRN|ERR|FTL|PNC)\s/;

/**
 * Decide the scan outcome from Gitleaks' exit code, its log and its report.
 * Only counts and the finding fields in {@link SafeFinding} reach the result.
 */
export function evaluateScan(
  gitleaksExit: number,
  log: string,
  report: string | null,
): ScanResult {
  const lines: string[] = [];
  const levels = log.split("\n").map((l) => LOG_LINE.exec(l)?.[1]);
  const errors =
    levels.filter((l) => l === "ERR" || l === "FTL" || l === "PNC").length;
  const invalidIgnores =
    log.split("\n").filter((l) => l.includes("Invalid .gitleaksignore entry"))
      .length;
  const scanned = /(\d+) commits scanned/.exec(log);
  const commits = scanned ? Number(scanned[1]) : 0;

  let findings: SafeFinding[] | null = null;
  try {
    const parsed = report === null ? null : JSON.parse(report);
    if (Array.isArray(parsed)) {
      findings = parsed.map((f) => ({
        rule: String(f.RuleID),
        file: String(f.File),
        line: Number(f.StartLine),
        commit: String(f.Commit),
      }));
    }
  } catch {
    findings = null;
  }

  for (const f of findings ?? []) lines.push(JSON.stringify(f));
  lines.push(`Gitleaks scanned ${commits} commits and exited ${gitleaksExit}.`);
  if (invalidIgnores > 0) {
    lines.push(
      `${invalidIgnores} .gitleaksignore entries are invalid; their text is withheld because it may contain a secret.`,
    );
  }

  const problems: string[] = [];
  if (errors > 0) {
    problems.push(
      `Gitleaks logged ${errors} errors (withheld because they may contain repository text)`,
    );
  }
  if (commits === 0) problems.push("Gitleaks scanned no commits");
  if (findings === null) {
    problems.push("the Gitleaks report is missing or is not a JSON array");
  }
  if (gitleaksExit !== 0 && (findings === null || findings.length === 0)) {
    problems.push(
      `Gitleaks exited ${gitleaksExit} without reporting a finding`,
    );
  }
  if (findings !== null && findings.length > 0) {
    problems.push(`Gitleaks found ${findings.length} possible secrets`);
  }

  if (problems.length > 0) {
    lines.push(`Secret scan failed: ${problems.join("; ")}.`);
    return { exitCode: 1, lines };
  }
  lines.push("Secret scan passed: no findings.");
  return { exitCode: 0, lines };
}

/** Run Gitleaks on `repo` and evaluate the result. */
export async function runScan(
  gitleaks: string,
  repo: string,
): Promise<ScanResult> {
  const dir = await Deno.makeTempDir({ prefix: "gitleaks-" });
  const reportPath = `${dir}/report.json`;
  try {
    const out = await new Deno.Command(gitleaks, {
      args: [
        "git",
        "--redact=100",
        "--no-banner",
        "--no-color",
        "--log-opts=HEAD",
        "--report-format=json",
        `--report-path=${reportPath}`,
        repo,
      ],
      stdout: "piped",
      stderr: "piped",
    }).output();
    const log = new TextDecoder().decode(out.stderr) +
      new TextDecoder().decode(out.stdout);
    let report: string | null = null;
    try {
      report = await Deno.readTextFile(reportPath);
    } catch {
      report = null;
    }
    return evaluateScan(out.code, log, report);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

if (import.meta.main) {
  const [gitleaks, repo] = Deno.args;
  if (!gitleaks || !repo) {
    console.error("usage: gitleaks-scan.ts <gitleaks> <repo>");
    Deno.exit(2);
  }
  const result = await runScan(gitleaks, repo);
  for (const line of result.lines) console.log(line);
  Deno.exit(result.exitCode);
}
