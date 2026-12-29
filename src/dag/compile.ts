import { DagValidationError, validateDefinition } from "./graph"
import { MAX_LOOP_ROUNDS } from "./loop"
import { flowInputSchema, parseFlowSchema } from "./flow-schema"
import type { DagDefinition, DagNodeDefinition } from "./types"
import { DEFAULT_VERDICT_TOKENS, STRICT_REVIEW_CONTRACT, reviewVerdictCondition } from "./verdict"
import { CORRECTNESS_REVIEW, SPEC_REVIEW, SUPPLIED_REVIEW } from "../prompts/agents/specialists/momus-intent"
import { reviewPolicy } from "./review-policy"
import { taskSignals } from "../review/contract"

const inspection = "Inspect actual files rather than trusting the report alone. In planning sessions use read-only inspection without shell commands; otherwise inspect diffs and run relevant checks where permitted."

export function compileFlowInput(raw: unknown): DagDefinition {
  const input = parseFlowSchema(flowInputSchema, raw)
  if ((input.stages === undefined) === (input.nodes === undefined)) throw new DagValidationError("Provide exactly one of stages or nodes")
  if (input.review && input.loop) throw new DagValidationError("review cannot be combined with loop")
  const stages = input.stages?.map((stage) => Array.isArray(stage) ? stage : [stage]) ?? [input.nodes!]
  const nodes: DagNodeDefinition[] = []
  for (const [index, stage] of stages.entries()) {
    const previous = index > 0 ? stages[index - 1].map((node) => node.id) : []
    for (const node of stage) {
      const { after, inputs, dependsOn, ...rest } = node
      const implicit = after === undefined && dependsOn === undefined && index > 0
      const afterIDs = after === undefined ? [] : typeof after === "string" ? [after] : after
      const dependencies = [...new Set([...(dependsOn ?? (implicit ? previous : [])), ...afterIDs])]
      const bindings = inputs === false ? undefined : inputs ?? (after !== undefined && afterIDs.length
        ? dependencies.every((id) => afterIDs.includes(id))
          ? [{ node: "*" }] : [...new Set(afterIDs)].map((id) => ({ node: id }))
        : implicit && node.kind !== "gate" ? [{ node: "*" }] : undefined)
      nodes.push({ ...rest, dependsOn: dependencies, ...(bindings !== undefined ? { inputs: bindings } : {}) })
    }
  }
  const { name, maxParallel, directory, reference } = input
  let definition: DagDefinition = { name, nodes,
    ...(input.baseRef !== undefined ? { baseRef: input.baseRef } : {}),
    ...(maxParallel !== undefined ? { maxParallel } : {}),
    ...(directory !== undefined ? { directory } : {}),
    ...(reference !== undefined ? { reference } : {}),
    ...(input.loop !== undefined ? { loop: input.loop } : {}),
  }
  validateDefinition({ ...definition, loop: undefined })
  const dependedOn = new Set(nodes.flatMap((node) => node.dependsOn))
  const terminalIDs = input.stages ? stages.at(-1)!.map((node) => node.id) : nodes.filter((node) => !dependedOn.has(node.id)).map((node) => node.id)
  let reviewID: string | undefined
  if (input.review) {
    const review = input.review === true ? {} : input.review
    const mode = review.mode ?? "agent"
    if (mode === "judge" && (review.session !== undefined || review.reference !== undefined || review.directory !== undefined))
      throw new DagValidationError("Judge review cannot specify session, reference or directory")
    const rounds = review.maxRounds ?? MAX_LOOP_ROUNDS
    const candidates = terminalIDs.filter((id) => nodes.find((node) => node.id === id)!.kind !== "gate")
    const target = review.target ?? (candidates.length === 1 ? candidates[0] : undefined)
    if (review.target !== undefined && !nodes.some((node) => node.id === review.target && node.kind !== "gate"))
      throw new DagValidationError("review.target must name an existing non-gate node")
    if (!target && rounds > 1) throw new DagValidationError("review.target is required for multi-round review when the final stage has multiple nodes")
    const dependencies = review.target !== undefined ? [review.target] : candidates
    if (!dependencies.length) throw new DagValidationError("Review requires a non-gate target")
    reviewID = review.id ?? "review"
    const tasks = dependencies.map((id) => `Target ${id}:\n${nodes.find((node) => node.id === id)!.prompt}`).join("\n\n")
    const text = `${review.prompt ?? ""}\n${tasks}`
    const policy = reviewPolicy(text, { ...taskSignals(text), metadata: [name, ...nodes.flatMap(n => n.title && dependencies.includes(n.id) ? [n.title] : [])] })
    const header = `${STRICT_REVIEW_CONTRACT}\nReview intent: general work\n${policy.guidance(mode === "agent")}`
    const criteria = `${mode === "agent" ? inspection : SUPPLIED_REVIEW}\nCheck the upstream results against the original tasks below. Unless narrowed by the assigned axis, apply both rules:\n${CORRECTNESS_REVIEW}\n${SPEC_REVIEW}\n\n${review.prompt ? review.prompt + "\n\n" : ""}${tasks}`
    const prompt = `${header}\n${criteria}`
    nodes.push({ id: reviewID, title: review.title ?? "Review", agent: review.agent ?? "momus", prompt,
      dependsOn: dependencies, inputs: [{ node: "*" }],
      ...(mode === "judge" ? { kind: "judge" } : { review: true, ...(review.session === "fresh" || (!review.session && policy.independent) ? { sessionFrom: false } : {}) }),
      ...(review.model !== undefined ? { model: review.model } : {}),
      ...(review.maxAttempts !== undefined ? { maxAttempts: review.maxAttempts } : {}),
      ...(review.reference !== undefined ? { reference: review.reference } : {}),
      ...(review.directory !== undefined ? { directory: review.directory } : {}),
    })
    if (rounds > 1) definition = { ...definition, loop: {
      review: reviewID, fix: target!, maxRounds: rounds, ...DEFAULT_VERDICT_TOKENS,
      executorPrompt: `Round {round}: ${review.fixPrompt ?? (nodes.find((node) => node.id === target)?.kind === "judge" ? "Revise the answer using the supplied evidence and prior blockers." : "Fix every in-scope blocker from the previous review, run affected checks, and report the evidence.")}\n\n${tasks}`,
      reviewerPrompt: `${header}\nRound {round}: reassess the revised work and prior blockers.\n${criteria}`,
      reuseSession: true, deltaReview: review.deltaReview !== false, stopOnRepeat: review.stopOnRepeat !== false,
      ...(review.fixModel !== undefined ? { fixModel: review.fixModel } : {}),
    } }
  }
  if (input.gate !== undefined && input.gate !== false) {
    const gate = typeof input.gate === "object" ? input.gate : undefined
    const id = gate?.id ?? "accept"
    const gateReviewID = definition.loop?.review ?? reviewID
    nodes.push({ id, title: gate?.title ?? "Approve", kind: "gate",
      prompt: typeof input.gate === "string" ? input.gate : gate?.prompt ?? `Approve "${name}"?`,
      dependsOn: gateReviewID ? [gateReviewID] : terminalIDs,
      ...(gateReviewID ? { when: reviewVerdictCondition(gateReviewID, "pass", definition.loop) } : {}),
    })
    if (definition.loop) definition = { ...definition, loop: { ...definition.loop, tail: [...new Set([...(definition.loop.tail ?? []), id])] } }
  }
  validateDefinition(definition)
  return definition
}
