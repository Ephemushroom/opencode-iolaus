import type { DagRunRecord } from "./types"
import { fingerprint } from "./fingerprint"
import { isLoopJudgeID, isReviewRole, loopState, scheduledRound } from "./loop"
import { DEFAULT_VERDICT_TOKENS, lastLineHasToken, reviewVerdict } from "./verdict"

export const labels = { problem: "问题", decision: "决定", basis: "依据", rejected: "否决方案", unknowns: "未知项" }
const sensitive = /password|passwd|secret|credential|token|authorization|bearer|cookie|api.?key|private.?key|sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-|[a-z0-9_-]{32}|prompt|tool.?output|stdout|stderr|shell|审批|批准|密钥|口令|密码|凭证|提示词|工具日志|approved/iu
const safe = (s: string) => s.length <= 240 && !sensitive.test(s) && /^[\p{L}\p{N} .,，。；、()（）!?！？_-]+$/u.test(s)

export function handoff(run: DagRunRecord, owner: string, generation: number, edits: Record<string, string> = {}) {
  if (run.ownerSessionID !== owner || run.generation !== generation || run.status !== "completed" || run.definition.observed) return
  const sources = []
  const findings: Record<string, string> = {}
  const disputed = new Set<string>()
  const reviews = []
  const allowed = (s: string) => safe(s) && !run.definition.nodes.some(n => n.prompt.trim() && s.includes(n.prompt.trim()))
  const loop = run.definition.loop
  const latest = loopState(run.definition)?.latestReview
  const superseded = new Set<string>()
  const replaced = new Set(run.nodes.flatMap(n => {
    const source = n.result?.provenance.sessionReusedFrom
    return source && n.status === "completed" && !isReviewRole(n, run.definition) ? [source.nodeID] : []
  }))
  if (loop) {
    const final = run.nodes.find(n => n.definition.id === latest)
    if (!final) return
    if (latest !== loop.review) {
      const byID = new Map(run.nodes.map(n => [n.definition.id, n.definition]))
      const fix = byID.get(final.definition.dependsOn[0])
      if (!fix) return
      for (const id of fix.dependsOn) superseded.add(id)
      for (const id of superseded) for (const parent of byID.get(id)?.dependsOn ?? []) superseded.add(parent)
    }
  }
  for (const node of run.nodes) {
    const { definition, result, attempt } = node
    if (loop && definition.kind !== "gate" && superseded.has(definition.id) &&
      (isLoopJudgeID(definition.id, loop) || !isReviewRole(node, run.definition) || scheduledRound(definition.id, loop.review) !== undefined)) continue
    const review = isReviewRole(node, run.definition)
    if (!review && definition.kind !== "gate" && (node.status === "skipped" || replaced.has(definition.id))) continue
    if (node.status !== "completed" || result?.status !== "completed" || result.attempt !== attempt || result.generation !== generation
      || result.nodeID !== definition.id || result.runID !== run.runID) return
    const { payload, provenance } = result
    if (definition.kind === "gate") {
      if (provenance.agent !== "human" || !payload || typeof payload !== "object" || !("decision" in payload) || payload.decision !== "approved") return
      continue
    }
    if (sensitive.test(definition.id) || !/^[\p{L}\p{N}_.-]{1,120}$/u.test(definition.id)) return
    if (review) {
      const tokens = loop && definition.id === latest ? loop : DEFAULT_VERDICT_TOKENS
      if (reviewVerdict(payload, tokens) !== "pass" || lastLineHasToken(payload, tokens.failIncludes)) return
      reviews.push({ nodeID: definition.id, attempt })
      continue
    }
    const text = typeof payload === "string" ? payload : payload && typeof payload === "object" && "text" in payload ? payload.text : undefined
    if (typeof text === "string" && !/```|~~~|<|tool.?output|stdout|stderr|工具日志/i.test(text)) for (const [key, label] of Object.entries(labels)) {
      for (const match of text.matchAll(new RegExp(`^(?:${key}|${label})[:：] *(.+)$`, "gim"))) {
        const value = match[1].trim()
        if (!allowed(value) || (findings[key] && findings[key] !== value)) disputed.add(key)
        if (disputed.has(key)) delete findings[key]
        else findings[key] = value
      }
    }
    const receipt = provenance.receipt
    const project = definition.reference ?? (definition.directory ? "unverified" : run.definition.reference ?? (run.definition.directory ? "unverified" : "Home"))
    sources.push({ nodeID: definition.id, attempt, generation: result.generation, project: safe(project) ? project : "unverified",
      branch: "unverified", verification: receipt?.status ?? "unverified",
      checksPassed: receipt?.checksPassed.filter(check => ["test", "typecheck", "lint", "build"].includes(check)) ?? [] })
  }
  if (!sources.length) return
  for (const [key, value] of Object.entries(edits)) {
    if (!Object.hasOwn(labels, key) || typeof value !== "string" || (value && !allowed(value))) return
    if (value.trim()) findings[key] = value.trim()
    else delete findings[key]
  }
  const projects = new Set(sources.map(s => s.project))
  const suggestedProject = projects.size === 1 && !projects.has("unverified") ? sources[0].project : "Home"
  const body = { version: 1, runID: run.runID, generation, decisionID: "final", suggestedProject, findings, sources, reviews,
    implementation: "unverified", review: reviews.length ? "pass" : "unverified", merge: "unverified", deployment: "unverified" }
  return { ...body, revision: fingerprint(body) }
}
