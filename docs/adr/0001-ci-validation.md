# CI validation inputs

## Status

Proposed.

## Context

The diff-evidence model treated a failed Git command as an empty diff. The dependency scanner sent npm versions inside the package object, where OSV ignores them, and treated an unreadable lockfile as clean. CI also executed a downloaded Swamp installer and OSV scanner without verifying them.

## Decision

Treat a failed Git diff as inconclusive. Query OSV with each npm version in its documented field, and fail the dependency scan when the lockfile or OSV response is missing, malformed, or incomplete. Run that scanner in CI instead of downloading a separate scanner. Download a fixed Swamp release and verify its pinned SHA-256 before execution.

## Consequences

An unavailable OSV service or a paginated response fails the scan rather than claiming the dependencies are clean. The scan covers npm packages recorded in `deno.lock`; it does not cover JSR or packages absent from the lockfile. OSV batch responses provide advisory IDs, not severity or fix details. Updating Swamp requires checking and changing the version and digest together in both workflows.

The existing pinned Deno and Gitleaks Actions also install binaries without verifying a digest. Their replacement is a separate pending decision; this change alone does not make the whole CI supply chain verified.
