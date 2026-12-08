# Native Gate Form Verification

Branch: `iolaus/gate-native-form`. Host: OpenCode 2.4.6. Date: 2026-12-08.

## Final Results

| Check | Result | Evidence |
| --- | --- | --- |
| `bun install --frozen-lockfile` | PASS | 299 packages installed; lockfile unchanged |
| `bun run typecheck` | PASS | Exit 0 |
| `bun run check:package` | PASS | Build, package exports and host singleton checks; exit 0 |
| `bun test` | PASS | 885 tests, 47 files, 91,460 assertions; 0 failures |
| `bun test tests/gate-forms.test.ts` | PASS | 16 tests, 48 assertions |
| `bun pm pack --dry-run` | PASS | 7 packaged files; build/package checks rerun successfully |
| `node --check script/qa-flow-communication.mjs` | PASS | Exit 0 |
| `node --check script/qa-live.mjs` | PASS | Exit 0 |
| `git diff --check` | PASS | No whitespace errors |
| Communication live QA | PASS | [18 checks](flow-communication/receipt.json), [trace](flow-communication/trace.ndjson) |
| General live QA | PASS | [31 checks](live-final/receipt.json) |
| Native TUI regression QA | PASS | [receipt](tui/receipt.json), [trace](tui/trace.ndjson) |

Commands:

```sh
node script/qa-flow-communication.mjs .iolaus/evidence/gate-native-form/flow-communication
node script/qa-live.mjs .iolaus/evidence/gate-native-form/live-final
node script/qa-tui.mjs .iolaus/evidence/gate-native-form/tui
```

The communication receipt records SHA-256 hashes of all three build outputs. The
final build was compared against these hashes with exact matches. Live QA used
real host processes with a local mock model provider, not user credentials.

## Native Form Outcomes

- The real host accepted the deterministic `frm_iolaus_gate_<hash>` ID and exact
  decision/note fields through `ctx.session.form.create`. The pending form was
  read back through `GET /api/session/:owner/form`; invalid decisions returned 400.
- Reload while paused retained exactly one form with the same ID. Native approval
  with `QA_FORM_APPROVED` completed the gate and its downstream node without an
  owner approval tool call. Native rejection blocked downstream nodes.
- RPC rejection cancelled the native form. Native cancellation left the gate
  waiting and a subsequent explicit RPC approval succeeded.
- The waking gate notice retained its user-decision prefix and summary guidance.
  Owner-session forms were not projected as child host prompts. Child-question
  notices retained their correlation prefix and preferred native `question`.
- Unit tests additionally cover missing host support, duplicate events, external
  amend/cancel/retry, stale replies, wrong owners, unrelated/foreign forms,
  readiness, unknown binding recovery, and answers received while unloaded.

## Host Contract Details And Initial Failures

OpenCode 2.4.6 cancels session forms through
`DELETE /api/session/:owner/form/:id`, not `POST .../:id/cancel`. The initial live
attempt confirmed approval/reload/RPC cancellation but stopped at that incorrect
requested endpoint; the driver now uses the installed client's documented route.

Noninteractive `opencode run --auto` cancels input forms and exits 1 with
`Cancelled a request for input this run cannot answer: Flow gate ...`. The first
general live run therefore failed three old exit-0 assertions; its compact
[receipt](live/receipt.json) is retained. The driver now asserts exit 1 and that
exact native-input error for its three gated scenarios, while retaining every
existing downstream/routing/loop assertion. Other scenarios still require exit 0.
The mock model explicitly supplies the fixture decisions in these regression
scenarios; native form-only decisions are separately tested by communication QA.

A communication rerun also exposed a pre-existing timing assumption: cancelling
before the owner's idle hold can let the quiet notice be consumed by its already
running turn instead of remaining in the inbox. The driver now waits for the hold
before measuring silent cancellation. The final run passed all checks.

The edit checker flags the pre-existing `changed as requested by the user` string
in `qa-live.mjs`; that string is deliberate negative-test input for comment
verification, not a newly introduced source comment.

## Isolation And Cleanup

Every live run used isolated HOME/XDG/IOLAUS_HOME paths. Receipts verify host config
hashes were unchanged and only sandbox databases were opened. Communication QA
confirmed its process group was gone, the mock closed and the sandbox removed.
General live QA recorded every process closed; recorded PIDs were checked again
after verification. TUI QA recorded no surviving tracked PIDs and unchanged host
database users. No unrelated OpenCode process was stopped.

Large mock request dumps and redundant screenshots/logs were removed after QA;
compact receipts, the communication/TUI traces, representative screenshots and
the three noninteractive gate logs are retained. Receipt inventories describe the
full executed QA, not only the retained subset of artifacts.
