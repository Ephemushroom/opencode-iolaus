import { expect, test } from "bun:test"
import { Cause, Effect, Exit } from "effect"
import { createOpenCodeDagRunner } from "../src/dag/runner"
import { DagRunnerError } from "../src/dag/errors"
import type { DagExecutionRef } from "../src/dag/types"
import { nodeFingerprint } from "../src/dag/fingerprint"

const identity = { token: "token", agent: "deep-low", model: "proxy-codex/gpt-6-astra#high" }
const ref: DagExecutionRef = { nodeID: "stage3-canvas", attempt: 1, sessionID: "ses_child", directory: "/project", identity }
const matching = () => ({ agent: identity.agent, model: { providerID: "proxy-codex", id: "gpt-6-astra", variant: "high" },
  metadata: { iolaus_execution_token: identity.token }, location: { directory: "/project" } })
const verifier = (session: ReturnType<typeof matching>) => createOpenCodeDagRunner({ session: { get: () => Effect.succeed(session) } } as never)
async function failure(effect: Effect.Effect<unknown, DagRunnerError>) {
  const result = await Effect.runPromise(Effect.exit(effect))
  if (Exit.isSuccess(result)) throw new Error("Expected identity rejection")
  const error = Cause.squash(result.cause)
  expect(error).toBeInstanceOf(DagRunnerError)
  return error as DagRunnerError
}

test("identity diagnostics name each mismatched field without raw model JSON", async () => {
  const session = matching()
  session.agent = "quick"
  session.metadata.iolaus_execution_token = "other"
  session.location.directory = "/elsewhere"
  session.model = { providerID: "other", id: "model", variant: "default" }
  const error = await failure(verifier(session).verify!(ref))
  expect(error.message).toBe("Execution identity drift for stage3-canvas: agent expected deep-low, got quick; execution token differs; directory expected /project, got /elsewhere; model expected proxy-codex/gpt-6-astra#high, got other/model. The session was not changed.")
  expect(error.modelDrift).toBeUndefined()
})

test("explicit model-only drift is classified and lane-only identity ignores it", async () => {
  const session = matching()
  session.model.variant = "low"
  const runner = verifier(session)
  expect(await failure(runner.verify!(ref))).toMatchObject({ modelDrift: true, nonRetryable: true })
  await Effect.runPromise(runner.verify!({ ...ref, identity: { ...identity, laneOnly: true } }))
})

test.each(["agent", "token", "directory"])("lane-only identity still fences %s drift", async (field) => {
  const session = matching()
  session.model.variant = "low"
  if (field === "agent") session.agent = "quick"
  if (field === "token") session.metadata.iolaus_execution_token = "other"
  if (field === "directory") session.location.directory = "/elsewhere"
  const error = await failure(verifier(session).verify!({ ...ref, identity: { ...identity, laneOnly: true } }))
  expect(error.message).toContain(field === "token" ? "execution token differs" : `${field} expected`)
  expect(error.message).not.toContain("model expected")
  expect(error.modelDrift).toBeUndefined()
})

test("missing model and default variant have readable canonical diagnostics", async () => {
  const runner = createOpenCodeDagRunner({ session: { get: () => Effect.succeed({ ...matching(), model: undefined }) } } as never)
  const error = await failure(runner.verify!({ ...ref, identity: { ...identity, model: "test/model#default" } }))
  expect(error.message).toContain("model expected test/model, got none")
  expect(error.modelDrift).toBe(true)
})

test("lane inheritance does not alter fingerprints", () => {
  const node = { id: "work", agent: "quick", model: "test/model", prompt: "work", dependsOn: [] }
  expect(nodeFingerprint({ ...node, modelFromLane: true })).toBe(nodeFingerprint(node))
})
