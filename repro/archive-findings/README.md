# Archive findings reproduction

An independent review of the Rave release candidate at commit 6d52631 (version 2026.12.15.1) reported six possible high-severity problems. These tests check each one offline, using made-up data and a fake token. They are not part of CI.

Each `FINDING` test asserts the safe behaviour, so **a failing `FINDING` test means the problem is real**. Each `CONTROL` test should pass, which shows the harness itself works.

On 6d52631 all six findings reproduced (12 finding tests failed) and all six controls passed:

1. Prometheus evidence sends the vault token to any `baseUrl`, including plain HTTP.
2. A `claimId` containing `../`, a symlinked claim file or a symlinked `rave/claims` folder lets the claim model write outside `rave/claims`.
3. Inconclusive evidence, or evidence with an unreadable timestamp, counts as fully fresh.
4. An unreadable `rave/claims` folder makes the readiness report say READY.
5. A threshold or regex condition on a missing field, or a threshold with no threshold value, returns `not_triggered`.
6. The diff guard misses a claim moved out of `rave/claims` and quoted non-ASCII file names.

None of these is fixed yet; Mark decides the repair scope. To run against a checkout of another commit:

```sh
RC=/path/to/checkout deno test --config /path/to/checkout/deno.json -A --no-check repro/archive-findings/
```
