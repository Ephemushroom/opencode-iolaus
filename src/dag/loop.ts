import { DELTA_REVIEW } from "../prompts/agents/specialists/momus-intent"
import { DEFAULT_VERDICT_TOKENS, STRICT_REVIEW_CONTRACT, STRICT_REVIEW_MARKER, lastLineHasToken, reviewVerdict, reviewVerdictCondition, testsReviewVerdict } from "./verdict"
import type { DagCondition, DagDefinition, DagLoop, DagNodeDefinition, DagNodeRecord, DagRunRecord, JsonValue } from "./types"

export const MAX_LOOP_ROUNDS = 3
export const LOOP_JUDGE_AFTER_ROUNDS = 2
export const LOOP_JUDGE_CONTINUE = "DECISION: CONTINUE"
export const LOOP_JUDGE_STOP = "DECISION: STOP"

export function isLoopJudgeID(id: string, loop: DagLoop): boolean {
  const base = `${loop.review}-judge`
  return id === base || (id.startsWith(base) && /^[1-9]\d*$/.test(id.slice(base.length)))
}

export function loopJudgeDecision(payload: JsonValue | undefined): "continue" | "stop" | undefined {
  if (lastLineHasToken(payload, LOOP_JUDGE_STOP)) return "stop"
  if (lastLineHasToken(payload, LOOP_JUDGE_CONTINUE)) return "continue"
  return undefined
}

export function continuationJudge(definition: DagDefinition, reviewID: string): DagNodeDefinition | undefined {
  const loop = definition.loop
  return loop ? definition.nodes.find((node) => isLoopJudgeID(node.id, loop) && node.dependsOn.includes(reviewID)) : undefined
}

/**
 * The scheduler's round: any positive integer suffix, as the released loop has
 * always read it. Growth, retry and the newest-review choice keep this reading so
 * a stored definition naming its rounds `review01` schedules exactly as before.
 */
export function scheduledRound(id: string, base: string): number | undefined {
  if (id === base) return 0
  if (typeof base !== "string" || base === "" || !id.startsWith(base)) return undefined
  const round = Number(id.slice(base.length))
  return Number.isInteger(round) && round > 0 ? round : undefined
}

/** The view's round: a canonical decimal only, so `review01` is not silently called round 1. */
function displayRound(id: string, base: string): number | undefined {
  if (id === base) return 0
  const round = scheduledRound(id, base)
  return round !== undefined && String(round) === id.slice(base.length) ? round : undefined
}

/**
 * The first reason a loop cannot grow, or undefined. Create/amend, the scheduler and the
 * view share it, so a stored loop that validation would refuse is never half-read.
 */
export function loopProblem(loop: DagLoop | undefined): string | undefined {
  if (!loop) return undefined
  if (typeof loop.failIncludes !== "string" || loop.failIncludes === "") return "Loop failIncludes must be a nonempty string"
  if (typeof loop.passIncludes !== "string" || loop.passIncludes === "") return "Loop passIncludes must be a nonempty string"
  if (typeof loop.executorPrompt !== "string" || loop.executorPrompt === "") return "Loop executorPrompt must be a nonempty string"
  if (typeof loop.reviewerPrompt !== "string" || loop.reviewerPrompt === "") return "Loop reviewerPrompt must be a nonempty string"
  return undefined
}

/** The newest review node id in the loop and how many fix rounds already exist. */
export function loopState(definition: DagDefinition): { readonly latestReview: string; readonly rounds: number } | undefined {
  const loop = definition.loop
  if (!loop || loopProblem(loop) || typeof loop.review !== "string" || typeof loop.fix !== "string") return undefined
  const byID = new Map(definition.nodes.map((node) => [node.id, node]))
  const depths = new Map<string, number>()
  const visiting = new Set<string>()
  const depth = (id: string): number => {
    const known = depths.get(id)
    if (known !== undefined) return known
    const node = byID.get(id)
    if (!node || visiting.has(id)) return 0
    visiting.add(id)
    const value = node.dependsOn.length ? 1 + Math.max(...node.dependsOn.map(depth)) : 0
    visiting.delete(id)
    depths.set(id, value)
    return value
  }
  // The newest review is the one furthest downstream: a grown round always sits below the review it answers, whatever
  // either is called and wherever it stands in the node list. Only reviews at the same depth (stored siblings) fall
  // back to the released reading: the higher round, then the first in the list.
  let latest: { readonly id: string; readonly round: number; readonly depth: number } | undefined
  let rounds = 0
  for (const node of definition.nodes) {
    const round = scheduledRound(node.id, loop.review)
    if (round !== undefined) {
      const at = depth(node.id)
      if (!latest || at > latest.depth || (at === latest.depth && round > latest.round)) latest = { id: node.id, round, depth: at }
    }
    if (scheduledRound(node.id, loop.fix) !== undefined && node.id !== loop.fix) rounds++
    if (node.id === loop.fix) rounds = Math.max(rounds, 1)
  }
  return { latestReview: latest?.id ?? loop.review, rounds }
}

export function failureSignature(payload: JsonValue | undefined): string | undefined {
  const text = typeof payload === "string" ? payload : payload && typeof payload === "object" && !Array.isArray(payload) && typeof payload.text === "string" ? payload.text : ""
  const lines = text.trim().split(/[\r\n\u2028\u2029]+/)
  if (/VERDICT:\s*(?:FAIL|PASS)/i.test(lines.at(-1) ?? "")) lines.pop()
  // Only use identifiers for complete, unambiguous finding lists. Mixed free
  // text might contain a new blocker, so retain the historical comparison there.
  const ids = lines.filter(line => line.trim()).map(line => /^Finding \[([A-Z][A-Z0-9-]{1,63})\]:\s+\S/.exec(line.trim())?.[1])
  if (ids.length && ids.every(Boolean) && new Set(ids).size === ids.length) return `findings:${ids.sort().join(",")}`
  const normalized = lines.join(" ").toLowerCase()
    .replace(/:\d+(?::\d+)?|\b(?:line|column|col)\s*\d+(?:\s*[-:,]\s*\d+)?|#l\d+(?:-l?\d+)?/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ")
  return normalized.replaceAll(" ", "").length >= 16 ? normalized : undefined
}

function repeatedFailure(run: DagRunRecord, record: DagNodeRecord): boolean {
  const loop = run.definition.loop!
  if (loop.stopOnRepeat === false) return false
  const signature = failureSignature(record.result?.payload)
  if (!signature) return false
  const byID = new Map(run.nodes.map((node) => [node.definition.id, node]))
  let frontier = [...record.definition.dependsOn]
  const visited = new Set<string>()
  while (frontier.length) {
    const next: string[] = []
    for (const id of frontier) {
      if (visited.has(id)) continue
      visited.add(id)
      const previous = byID.get(id)
      if (!previous) continue
      if (scheduledRound(id, loop.review) !== undefined)
        return (previous.status === "completed" || previous.status === "reused") && reviewVerdict(previous.result?.payload, loop) === "fail" && failureSignature(previous.result?.payload) === signature
      next.push(...previous.definition.dependsOn)
    }
    frontier = next
  }
  return false
}

export function loopExhausted(run: DagRunRecord): { readonly nodeID: string; readonly rounds: number; readonly maxRounds: number; readonly stopReason: "max_rounds" | "judge_stopped" | "same_failure_signature"; readonly judgeNodeID?: string } | undefined {
  const loop = run.definition.loop
  const state = loopState(run.definition)
  if (!loop || !state || loopProblem(loop)) return undefined
  const record = run.nodes.find((node) => node.definition.id === state.latestReview)
  if ((record?.status !== "completed" && record?.status !== "reused") || reviewVerdict(record.result?.payload, loop) !== "fail") return undefined
  const result = { nodeID: state.latestReview, rounds: state.rounds, maxRounds: loop.maxRounds }
  if (repeatedFailure(run, record)) return { ...result, stopReason: "same_failure_signature" }
  if (state.rounds >= loop.maxRounds) return { ...result, stopReason: "max_rounds" }
  if (state.rounds >= LOOP_JUDGE_AFTER_ROUNDS) {
    const judge = continuationJudge(run.definition, state.latestReview)
    const judgeRecord = judge ? run.nodes.find((node) => node.definition.id === judge.id) : undefined
    if (judge && (judgeRecord?.status === "completed" || judgeRecord?.status === "reused") && loopJudgeDecision(judgeRecord.result?.payload) !== "continue")
      return { ...result, stopReason: "judge_stopped", judgeNodeID: judge.id }
  }
  return undefined
}

export function classifyReview(node: DagNodeRecord, definition: DagDefinition): { verdict?: "pass" | "fail"; round?: number } | undefined {
  const { id, kind } = node.definition
  const { loop } = definition
  if (loop && isLoopJudgeID(id, loop)) return undefined
  const round = loop ? displayRound(id, loop.review) : undefined
  const testedBy = (tokens: typeof DEFAULT_VERDICT_TOKENS) => definition.nodes.some((other) =>
    other.id !== id && other.when && testsReviewVerdict(other.when, id, tokens))
  // A stored loop written before tokens were validated falls back to the standard ones instead of reading them.
  const tokens = loop && loopProblem(loop) === undefined && (round !== undefined || testedBy(loop)) ? loop : DEFAULT_VERDICT_TOKENS
  if (kind !== "judge" && node.definition.review !== true && round === undefined && !testedBy(tokens)) return undefined
  const verdict = node.status === "completed" && node.result ? reviewVerdict(node.result.payload, tokens) : undefined
  return { ...(verdict ? { verdict } : {}), ...(round !== undefined ? { round: round + 1 } : {}) }
}

export function isReviewRole(node: DagNodeRecord, definition: DagDefinition): boolean {
  return node.definition.review === true || (definition.loop && scheduledRound(node.definition.id, definition.loop.review) !== undefined)
    || !!classifyReview(node, definition)
}

/**
 * If `settled` is the loop's newest review and it failed with rounds left, return
 * the definition with the next fix/review pair appended and the tail rewired to
 * the new review. Otherwise undefined.
 */
export function growLoop(run: DagRunRecord, settled: string): DagDefinition | undefined {
  const loop = run.definition.loop
  const state = loopState(run.definition)
  if (!loop || !state || settled !== state.latestReview) return undefined
  // A stored loop validation would refuse cannot grow: growth would write a condition that never opens.
  if (loopProblem(loop)) return undefined
  const record = run.nodes.find((node) => node.definition.id === settled)
  if (!record || record.status !== "completed") return undefined
  if (reviewVerdict(record.result?.payload, loop) !== "fail") return undefined
  if (repeatedFailure(run, record)) return undefined
  if (state.rounds >= loop.maxRounds) return undefined
  // `round` counts consumed rounds. The id suffix only has to be free, so a stored node that
  // already carries the canonical name (`review1` beside `review`) is never duplicated.
  const round = state.rounds
  const taken = new Set(run.definition.nodes.map((node) => node.id))
  let suffix = round
  while (taken.has(`${loop.fix}${suffix}`) || taken.has(`${loop.review}${suffix}`)) suffix++
  const fixID = `${loop.fix}${suffix}`, reviewID = `${loop.review}${suffix}`
  const reviewer = run.definition.nodes.find((node) => node.id === loop.review)!
  const executor = run.definition.nodes.find((node) => node.id === loop.fix)!
  const tail = new Set(loop.tail ?? [])
  const existingJudge = state.rounds >= LOOP_JUDGE_AFTER_ROUNDS ? continuationJudge(run.definition, settled) : undefined
  if (state.rounds >= LOOP_JUDGE_AFTER_ROUNDS) {
    if (!existingJudge) {
      const base = `${loop.review}-judge`
      let judgeID = base
      for (let suffix = 2; taken.has(judgeID); suffix++) judgeID = `${base}${suffix}`
      const ancestors = new Set<string>()
      const byID = new Map(run.definition.nodes.map((node) => [node.id, node]))
      const visit = (id: string) => {
        if (ancestors.has(id)) return
        ancestors.add(id)
        for (const dependency of byID.get(id)?.dependsOn ?? []) visit(dependency)
      }
      visit(settled)
      const judge: DagNodeDefinition = {
        id: judgeID, title: `Judge round ${state.rounds + 1}`, kind: "judge", agent: reviewer.agent,
        ...(reviewer.model !== undefined ? { model: reviewer.model } : {}),
        ...(reviewer.modelFromLane ? { modelFromLane: true } : {}),
        ...(reviewer.fallbackModels !== undefined ? { fallbackModels: reviewer.fallbackModels } : {}),
        ...(reviewer.maxAttempts !== undefined ? { maxAttempts: reviewer.maxAttempts } : {}),
        dependsOn: [settled],
        inputs: [...new Set(run.definition.nodes.filter((node) => ancestors.has(node.id) &&
          (scheduledRound(node.id, loop.fix) !== undefined || scheduledRound(node.id, loop.review) !== undefined)).map((node) => node.id))].map((node) => ({ node })),
        prompt: `Inspect the work and review history across rounds 1..${state.rounds} in <iolaus-dag-inputs>. Decide whether entering ${state.rounds + 1 === loop.maxRounds ? "final " : ""}round ${state.rounds + 1} is likely to converge cleanly. If so, briefly state what the next fix must focus on and choose ${LOOP_JUDGE_CONTINUE}. If blockers are repeating, expanding, or exposing a specification or approach flaw, explain the root cause for the user and choose ${LOOP_JUDGE_STOP}. End with exactly one line: ${LOOP_JUDGE_CONTINUE} or ${LOOP_JUDGE_STOP}.`,
      }
      const tailNodes = run.definition.nodes.filter((node) => tail.has(node.id)).map((node) => node.dependsOn.includes(settled)
        ? { ...node, dependsOn: [...new Set([...node.dependsOn, judgeID])] } : node)
      return { ...run.definition, nodes: [...run.definition.nodes.filter((node) => !tail.has(node.id)), judge, ...tailNodes] }
    }
    const judgeRecord = run.nodes.find((node) => node.definition.id === existingJudge.id)
    if (judgeRecord?.status !== "completed" || loopJudgeDecision(judgeRecord.result?.payload) !== "continue") return undefined
  }
  // The work this review judged: the fix it depends on, which is `fix<round - 1>` whenever the names are canonical.
  const previousWork = record.definition.dependsOn.find((id) => scheduledRound(id, loop.fix) !== undefined)
    ?? (round === 1 ? loop.fix : `${loop.fix}${round - 1}`)
  const displayed = suffix + 1
  // Generated prompts reserve the first placeholder; later occurrences belong to user data.
  const interpolate = (prompt: string) => loop.reviewerPrompt.startsWith(STRICT_REVIEW_MARKER)
    ? prompt.replace("{round}", String(displayed)) : prompt.replaceAll("{round}", String(displayed))
  const fix: DagNodeDefinition = { ...executor, id: fixID, title: `Fix round ${displayed}`, prompt: interpolate(loop.executorPrompt), dependsOn: [existingJudge?.id ?? settled], inputs: [{ node: previousWork }, { node: settled }, ...(existingJudge ? [{ node: existingJudge.id }] : [])], when: undefined,
    sessionFrom: loop.reuseSession !== false && (executor.kind ?? "agent") === "agent" ? previousWork : undefined, sessionFromInferred: undefined,
    ...(loop.fixModel ? { model: loop.fixModel, modelFromLane: undefined } : {}) }
  // A fresh judge call per round: it sees the fixed work and the blockers the previous review cited.
  const git = reviewer.kind === "judge" || reviewer.prompt.startsWith(`${STRICT_REVIEW_CONTRACT}\nReview intent: plan\n`) || reviewer.prompt.includes("<iolaus-planning>")
    ? undefined : record.result?.provenance.git
  const delta = loop.deltaReview !== false ? `\n\n${DELTA_REVIEW}${git?.head ? ` Previous review HEAD: ${git.head}; compare against that revision including current uncommitted changes.` : ""}${git?.dirtyHash ? ` Previous working-tree status hash: ${git.dirtyHash} (not a content diff; use the prior blockers and current diff as evidence).` : ""}` : ""
  const review: DagNodeDefinition = { ...reviewer, id: reviewID, title: `Review round ${displayed}`, prompt: interpolate(loop.reviewerPrompt) + delta, dependsOn: [fixID], inputs: [{ node: fixID }, { node: settled }], when: undefined,
    ...((reviewer.kind ?? "agent") === "agent" ? { review: true,
      sessionFrom: reviewer.sessionFrom === false ? false : (executor.kind ?? "agent") === "agent" ? fixID : undefined,
      sessionFromInferred: (executor.kind ?? "agent") === "agent" ? reviewer.sessionFromInferred : undefined }
      : { sessionFrom: undefined, sessionFromInferred: undefined }) }
  // Tail nodes follow the newest review, and their inputs naming the previous work read the newest work.
  const nodes = run.definition.nodes.map((node) => tail.has(node.id)
    ? {
        ...node,
        dependsOn: [...new Set(node.dependsOn.filter((dependency) => dependency !== existingJudge?.id).map((dependency) => dependency === settled ? reviewID : dependency))],
        ...(node.dependsOn.includes(settled) ? { when: reviewVerdictCondition(reviewID, "pass", loop) } : {}),
        ...(node.inputs ? { inputs: node.inputs.map((input) => input.node === previousWork ? { ...input, node: fixID } : input.node === settled ? { ...input, node: reviewID } : input) } : {}),
      }
    : node)
  return { ...run.definition, nodes: [...nodes.filter((node) => !tail.has(node.id)), fix, review, ...nodes.filter((node) => tail.has(node.id))] }
}

function renamed(condition: DagCondition, rename: (id: string) => string): DagCondition {
  if ("all" in condition) return { all: condition.all.map((value) => renamed(value, rename)) }
  if ("any" in condition) return { any: condition.any.map((value) => renamed(value, rename)) }
  if ("not" in condition) return { not: renamed(condition.not, rename) }
  return { ...condition, node: rename(condition.node) }
}

/**
 * The inverse of `growLoop`: when the reviews in `rerun` are about to run again, the rounds grown to answer them
 * answered a verdict that no longer exists. A grown round is found by how it was grown, not by its name: its fix
 * depends on the review it answers and its review on that fix. Returns the definition without those rounds and with
 * whatever followed them following the review they were grown from again, or undefined when no grown round is affected.
 */
export function shrinkLoop(definition: DagDefinition, rerun: ReadonlySet<string>): DagDefinition | undefined {
  const loop = definition.loop
  // A stored loop that validation would refuse cannot grow again, so its grown rounds are kept and simply rerun:
  // dropping them would send the definition back through a validation it can no longer pass.
  if (!loop || loopProblem(loop)) return undefined
  const isReview = (id: string) => scheduledRound(id, loop.review) !== undefined
  const isGrownFix = (id: string) => id !== loop.fix && scheduledRound(id, loop.fix) !== undefined
  // Each dropped node, with the surviving review whose verdict it was grown from.
  const grown = new Map<string, { readonly from: string; readonly kind: "fix" | "review" | "judge" }>()
  const byID = new Map(definition.nodes.map((node) => [node.id, node]))
  for (let found = true; found;) {
    found = false
    for (const node of definition.nodes) {
      if (grown.has(node.id)) continue
      if (isLoopJudgeID(node.id, loop)) {
        const answered = node.dependsOn.find((id) => isReview(id) && (rerun.has(id) || grown.has(id)))
        if (answered === undefined) continue
        grown.set(node.id, { from: grown.get(answered)?.from ?? answered, kind: "judge" }); found = true
      } else if (isGrownFix(node.id)) {
        const answered = node.dependsOn.find((id) => (isReview(id) || isLoopJudgeID(id, loop)) && (rerun.has(id) || grown.has(id)))
        if (answered === undefined) continue
        const from = grown.get(answered)?.from ?? (isLoopJudgeID(answered, loop) ? byID.get(answered)!.dependsOn.find(isReview)! : answered)
        grown.set(node.id, { from, kind: "fix" }); found = true
      } else if (isReview(node.id) && node.id !== loop.review) {
        const fix = node.dependsOn.find((id) => grown.get(id)?.kind === "fix")
        if (fix === undefined) continue
        grown.set(node.id, { from: grown.get(fix)!.from, kind: "review" }); found = true
      }
    }
  }
  if (!grown.size) return undefined
  // What a tail read from a dropped round, it reads from the review that round answered and the work that review judged.
  const rename = (id: string) => {
    const entry = grown.get(id)
    if (!entry) return id
    return entry.kind !== "fix" ? entry.from : byID.get(entry.from)?.dependsOn.find((dependency) => scheduledRound(dependency, loop.fix) !== undefined) ?? loop.fix
  }
  const tail = new Set(loop.tail ?? [])
  const follows = (node: DagNodeDefinition) => tail.has(node.id) || node.dependsOn.some((id) => grown.has(id)) || (node.inputs ?? []).some((input) => grown.has(input.node)) || (typeof node.sessionFrom === "string" && grown.has(node.sessionFrom))
  return { ...definition, nodes: definition.nodes.filter((node) => !grown.has(node.id)).map((node) => follows(node) ? {
    ...node,
    dependsOn: [...new Set(node.dependsOn.flatMap((id) => {
      const dependency = rename(id)
      const judge = tail.has(node.id) ? continuationJudge(definition, dependency) : undefined
      return judge && !grown.has(judge.id) && rerun.has(judge.id) ? [dependency, judge.id] : [dependency]
    }))],
    ...(node.when ? { when: renamed(node.when, rename) } : {}),
    ...(node.inputs ? { inputs: node.inputs.map((input) => ({ ...input, node: rename(input.node) })) } : {}),
    ...(typeof node.sessionFrom === "string" && grown.has(node.sessionFrom) ? { sessionFrom: rename(node.sessionFrom) } : {}),
  } : node) }
}

export function buildLoop(input: Omit<DagLoop, "tail"> & { readonly tail?: readonly string[] }): DagLoop {
  return input
}
