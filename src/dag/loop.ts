import { DEFAULT_VERDICT_TOKENS, reviewVerdict, reviewVerdictCondition, testsReviewVerdict, verdictTokensValid } from "./verdict"
import type { DagCondition, DagDefinition, DagLoop, DagNodeDefinition, DagNodeRecord, DagRunRecord } from "./types"

/**
 * The scheduler's round: any positive integer suffix, as the released loop has
 * always read it. Growth, retry and the newest-review choice keep this reading so
 * a stored definition naming its rounds `review01` schedules exactly as before.
 */
function scheduledRound(id: string, base: string): number | undefined {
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

export function classifyReview(node: DagNodeRecord, definition: DagDefinition): { verdict?: "pass" | "fail"; round?: number } | undefined {
  const { id, kind } = node.definition
  const { loop } = definition
  const round = loop ? displayRound(id, loop.review) : undefined
  const testedBy = (tokens: typeof DEFAULT_VERDICT_TOKENS) => definition.nodes.some((other) =>
    other.id !== id && other.when && testsReviewVerdict(other.when, id, tokens))
  // A stored loop written before tokens were validated falls back to the standard ones instead of reading them.
  const tokens = loop && loopProblem(loop) === undefined && (round !== undefined || testedBy(loop)) ? loop : DEFAULT_VERDICT_TOKENS
  if (kind !== "judge" && node.definition.review !== true && round === undefined && !testedBy(tokens)) return undefined
  const verdict = node.status === "completed" && node.result ? reviewVerdict(node.result.payload, tokens) : undefined
  return { ...(verdict ? { verdict } : {}), ...(round !== undefined ? { round: round + 1 } : {}) }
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
  if (state.rounds >= loop.maxRounds) return undefined
  // `round` is the budget and the number the prompts name. The id suffix only has to be free, so a stored node that
  // already carries the canonical name (`review1` beside `review`) is never duplicated.
  const round = state.rounds
  const taken = new Set(run.definition.nodes.map((node) => node.id))
  let suffix = round
  while (taken.has(`${loop.fix}${suffix}`) || taken.has(`${loop.review}${suffix}`)) suffix++
  const fixID = `${loop.fix}${suffix}`, reviewID = `${loop.review}${suffix}`
  const reviewer = run.definition.nodes.find((node) => node.id === loop.review)!
  const executor = run.definition.nodes.find((node) => node.id === loop.fix)!
  // The work this review judged: the fix it depends on, which is `fix<round - 1>` whenever the names are canonical.
  const previousWork = record.definition.dependsOn.find((id) => scheduledRound(id, loop.fix) !== undefined)
    ?? (round === 1 ? loop.fix : `${loop.fix}${round - 1}`)
  const fix: DagNodeDefinition = { ...executor, id: fixID, title: `Fix round ${round}`, prompt: loop.executorPrompt.replaceAll("{round}", String(round)), dependsOn: [settled], inputs: [{ node: previousWork }, { node: settled }], when: undefined }
  // A fresh judge call per round: it sees the fixed work and the blockers the previous review cited.
  const review: DagNodeDefinition = { ...reviewer, id: reviewID, title: `Review round ${round}`, prompt: loop.reviewerPrompt.replaceAll("{round}", String(round)), dependsOn: [fixID], inputs: [{ node: fixID }, { node: settled }], when: undefined }
  const tail = new Set(loop.tail ?? [])
  // Tail nodes follow the newest review, and their inputs naming the previous work read the newest work.
  const nodes = run.definition.nodes.map((node) => tail.has(node.id)
    ? {
        ...node,
        dependsOn: node.dependsOn.map((d) => d === settled ? reviewID : d),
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
  const grown = new Map<string, { readonly from: string; readonly kind: "fix" | "review" }>()
  for (let found = true; found;) {
    found = false
    for (const node of definition.nodes) {
      if (grown.has(node.id)) continue
      if (isGrownFix(node.id)) {
        const answered = node.dependsOn.find((id) => isReview(id) && (rerun.has(id) || grown.has(id)))
        if (answered === undefined) continue
        grown.set(node.id, { from: grown.get(answered)?.from ?? answered, kind: "fix" }); found = true
      } else if (isReview(node.id) && node.id !== loop.review) {
        const fix = node.dependsOn.find((id) => grown.get(id)?.kind === "fix")
        if (fix === undefined) continue
        grown.set(node.id, { from: grown.get(fix)!.from, kind: "review" }); found = true
      }
    }
  }
  if (!grown.size) return undefined
  const byID = new Map(definition.nodes.map((node) => [node.id, node]))
  // What a tail read from a dropped round, it reads from the review that round answered and the work that review judged.
  const rename = (id: string) => {
    const entry = grown.get(id)
    if (!entry) return id
    return entry.kind === "review" ? entry.from : byID.get(entry.from)?.dependsOn.find((dependency) => scheduledRound(dependency, loop.fix) !== undefined) ?? loop.fix
  }
  const tail = new Set(loop.tail ?? [])
  const follows = (node: DagNodeDefinition) => tail.has(node.id) || node.dependsOn.some((id) => grown.has(id)) || (node.inputs ?? []).some((input) => grown.has(input.node))
  return { ...definition, nodes: definition.nodes.filter((node) => !grown.has(node.id)).map((node) => follows(node) ? {
    ...node,
    dependsOn: [...new Set(node.dependsOn.map(rename))],
    ...(node.when ? { when: renamed(node.when, rename) } : {}),
    ...(node.inputs ? { inputs: node.inputs.map((input) => ({ ...input, node: rename(input.node) })) } : {}),
  } : node) }
}

export function buildLoop(input: Omit<DagLoop, "tail"> & { readonly tail?: readonly string[] }): DagLoop {
  return input
}
