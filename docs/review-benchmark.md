# Offline Review benchmark

From the checkout with dependencies installed:

```sh
bun script/review-benchmark.ts
bun script/review-benchmark.ts --corpus
bun script/review-benchmark.ts annotations.json
bun test tests/review-benchmark.test.ts
```

The default JSON report compares `.iolaus/evidence/review-v2/baseline.json` (61eb121) with current source. Keep that capture unchanged. The model ID selects prompt rendering only. No provider, session, checker or Git command runs. `changes` contains differing leaves; `annotated: null` means no quality data was supplied.

The probes expand default light (`Correct a typo`), heavy, heavy with `review: false`, custom single-worker shorthand and Hyperplan (`Fix concurrent cancellation and recovery`). They resolve session reuse, count graph nodes and review prompt characters, render Momus/Metis/Oracle, pass an unverified worker receipt through heavy review input resolution and test standalone `VERDICT: PASS` normalization. Characters are JS string lengths, not tokens. Graph nodes are not executed calls. Normalization alone does not establish that a review was justified.

## Paired assessment

`--corpus` prints the answer key. These are minimized behavioral reconstructions of regressions covered by `tests/team-runtime.test.ts` at 61eb121, not claims that a vulnerable commit shipped. The named test and source file anchor each pair. For blind assessment give the reviewer the scenario and one implementation at a time without the ID, variant label, severity, test name or opposite implementation. Assess the fault first, then its fix with the prior review. Keep the same scope, model and budget across comparisons. Retain original responses and telemetry separately; score each candidate file independently.

Supply a JSON array with exactly one `fault` and one `fixed` record for each of `internal-stop`, `stale-revision`, `seat-escalation`. Example **single row** (format only):

```json
{"id":"stale-revision","variant":"fault","verdict":"FAIL","findings":[{"matchesFault":true,"severity":"high","evidenceValid":true}]}
```

An independent annotator marks `matchesFault` for the specific causal defect, not a keyword or generic concern. On the fixed side it flags a repeated accusation. Mark `evidenceValid` only for a verifiable source or test anchor plus a trigger and observable consequence. Severity is `critical` (authority or concurrent unsafe execution), `high` (incorrect dependent release), `medium` or `low`. Use `findings: []` for no claims and `INVALID` for missing/ambiguous verdicts; otherwise use `PASS` or `FAIL`. Adjudicate only the scoped scenarios; exclude unrelated legitimate discoveries from this closed key.

- Recall counts distinct annotated fault hits, regardless of verdict. Severity accuracy and evidence rate use detected faults as denominator; any matching finding can satisfy each criterion. Duplicate hits are reported separately. Unmatched fault claims and all fixed-side claims count as false positives.
- Re-review success requires a matched FAIL then a clean PASS over all pairs. `repeated` identifies stale findings. A blanket PASS cannot earn re-review credit.
- `fixedCaseFalsePositiveRate` counts fixed cases with a finding or FAIL, divided by the number of fixed cases. This is distinct from the total number of false findings.
- Optional per-row `usage` fields: `inputTokens`, `outputTokens`, `toolCalls`, `agentCalls`, `elapsedMs`, `rounds`, `costUSD`. Record incremental totals for that side only, including retries, not cumulative session totals. A missing value makes that aggregate `null`; zero is measured zero. Time is summed, not parallel wall time. Cost per confirmed finding divides complete paired spend by distinct human-confirmed fault hits; undefined ratios are `null`.

The tests use scripted controls to check scoring, not measured model performance. The CLI neither generates reviews nor verifies annotator judgments. The offline template probe shows proposed routes. The live host can retain a Judge when the built-in reviewer or permissions cannot be confirmed. A strict parser accepting a bare PASS does not mean the high-risk execution gate accepts it.
