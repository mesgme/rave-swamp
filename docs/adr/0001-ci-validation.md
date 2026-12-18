# CI validation inputs

## Status

Proposed.

## Context

The diff-evidence model treated a failed Git command as an empty diff. The dependency scanner sent npm versions inside the package object, where OSV ignores them, and treated an unreadable lockfile as clean. CI also executed a downloaded Swamp installer, OSV scanner and Deno and Gitleaks binaries without verifying them.

## Decision

Treat a failed Git diff as inconclusive. Query OSV with each npm version in its documented field, and fail the dependency scan when the lockfile or OSV response is missing, malformed, or incomplete. Run that scanner in CI instead of downloading a separate scanner. Download fixed Swamp, Deno and Gitleaks releases and verify their pinned SHA-256 values before extraction or execution. Run Gitleaks on the history reachable from the checked-out commit through a wrapper that shows only the rule, file, line and commit for each finding. The wrapper fails when Gitleaks exits non-zero, logs an error, scans no commits or writes no valid report, and it never prints Gitleaks' own log. Run every step in the validate workflow with bash and `pipefail`. Check action pins by parsing each workflow and composite action as YAML rather than matching lines.

## Consequences

An unavailable OSV service or a paginated response fails the scan rather than claiming the dependencies are clean. The scan covers npm packages recorded in `deno.lock`; it does not cover JSR or packages absent from the lockfile. OSV batch responses provide advisory IDs, not severity or fix details. Updating Swamp requires checking and changing the version and digest together in both workflows.

The secret scan now checks all history reachable from the checked-out commit instead of limiting pull requests to their changed commits. Old findings can therefore block a build. Gitleaks redacts its JSON report, but some matches can contain other sensitive values, so CI filters out the match and secret fields rather than printing them. Gitleaks 8.30.1 can log a Git read error, scan nothing and exit successfully with an empty report, and its log repeats invalid `.gitleaksignore` entries in full, so the wrapper treats any error or zero commits as a failure and reports only how many ignore entries are invalid. Diagnosing a failed scan therefore means running Gitleaks locally. It does not post pull-request comments, create a job summary or upload the SARIF artifact produced by the former action. Updating Deno or Gitleaks requires checking the release version and digest together. These checks do not verify every part of the CI supply chain.
