import { DagValidationError, validateDefinition } from "./graph"
import { MAX_LOOP_ROUNDS } from "./loop"
import { flowInputSchema, parseFlowSchema } from "./flow-schema"
import type { DagDefinition, DagNodeDefinition } from "./types"
import { DEFAULT_VERDICT_TOKENS, REVIEW_VERDICT_FAIL, REVIEW_VERDICT_PASS, reviewVerdictCondition } from "./verdict"

const verdictContract = `End with exactly one final line: "${REVIEW_VERDICT_PASS}" or "${REVIEW_VERDICT_FAIL}".`
const inspection = "Inspect actual files and diffs and run relevant checks rather than trusting the report alone."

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
    let prompt = review.prompt ?? `Review the upstream work against its task. Report blockers first, with concrete evidence and required fixes. ${verdictContract}`
    if (!prompt.includes(REVIEW_VERDICT_PASS) || !prompt.includes(REVIEW_VERDICT_FAIL)) prompt += `\n\n${verdictContract}`
    if (mode === "agent") prompt += `\n\n${inspection}`
    nodes.push({ id: reviewID, title: review.title ?? "Review", agent: review.agent ?? "momus", prompt,
      dependsOn: dependencies, inputs: [{ node: "*" }],
      ...(mode === "judge" ? { kind: "judge" } : { review: true, ...(review.session === "fresh" ? { sessionFrom: false } : {}) }),
      ...(review.model !== undefined ? { model: review.model } : {}),
      ...(review.maxAttempts !== undefined ? { maxAttempts: review.maxAttempts } : {}),
      ...(review.reference !== undefined ? { reference: review.reference } : {}),
      ...(review.directory !== undefined ? { directory: review.directory } : {}),
    })
    if (rounds > 1) definition = { ...definition, loop: {
      review: reviewID, fix: target!, maxRounds: rounds, ...DEFAULT_VERDICT_TOKENS,
      executorPrompt: review.fixPrompt ?? "Round {round}: fix every in-scope blocker from the previous review, run affected checks, and report the evidence.",
      reviewerPrompt: `Round {round}: inspect the prior blockers and the changed work only.\n\n${prompt}`,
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
