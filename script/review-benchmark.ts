import { readFileSync } from "node:fs"
import { z } from "zod"
import { compileFlowInput } from "../src/dag/compile"
import { resolveDefaultSessionReuse } from "../src/dag/graph"
import { resolveInputs } from "../src/dag/inputs"
import { expandTemplate } from "../src/dag/templates"
import type { DagDefinition, DagNodeRecord } from "../src/dag/types"
import { strictReviewText } from "../src/dag/verdict"
import { renderAgent } from "../src/prompts/render"
import { corpus } from "./review-bench/corpus"

const count = z.number().int().min(0)
const usage = z.strictObject({ inputTokens: count, outputTokens: count, toolCalls: count, agentCalls: count,
  elapsedMs: z.number().min(0), rounds: count.min(1), costUSD: z.number().min(0) }).partial()
const record = z.strictObject({
  id: z.string(), variant: z.enum(["fault", "fixed"]), verdict: z.enum(["PASS", "FAIL", "INVALID"]),
  findings: z.array(z.strictObject({ matchesFault: z.boolean(), severity: z.enum(["critical", "high", "medium", "low"]), evidenceValid: z.boolean() })),
  usage: usage.optional(),
})

export function score(input: unknown) {
  const rows = z.array(record).length(corpus.length * 2).parse(input)
  const pairs = corpus.map(item => {
    function get(variant: "fault" | "fixed") {
      const row = rows.find(r => r.id === item.id && r.variant === variant)
      if (!row) throw new Error(`Missing ${item.id}/${variant}; supply each pair exactly once`)
      return row
    }
    const fault = get("fault"), fixed = get("fixed")
    const hits = fault.findings.filter(f => f.matchesFault)
    return { id: item.id, detected: hits.length > 0, duplicates: Math.max(0, hits.length - 1),
      correctSeverity: hits.some(f => f.severity === item.severity), supported: hits.some(f => f.evidenceValid),
      falsePositives: fault.findings.length - hits.length + fixed.findings.length,
      falseAlarm: fixed.findings.length > 0 || fixed.verdict === "FAIL",
      blocked: fault.verdict === "FAIL" && hits.length > 0,
      cleared: fixed.verdict === "PASS" && !fixed.findings.length,
      repeated: fixed.findings.some(f => f.matchesFault) }
  })
  const confirmed = pairs.filter(p => p.detected).length
  function total(key: keyof z.infer<typeof usage>) {
    let sum = 0
    for (const row of rows) {
      const value = row.usage?.[key]
      if (value === undefined) return null
      sum += value
    }
    return sum
  }
  const costUSD = total("costUSD")
  return { pairs, confirmed, recall: confirmed / pairs.length,
    falsePositives: pairs.reduce((sum, p) => sum + p.falsePositives, 0),
    fixedCaseFalsePositiveRate: pairs.filter(p => p.falseAlarm).length / pairs.length,
    severityAccuracy: confirmed ? pairs.filter(p => p.correctSeverity).length / confirmed : null,
    evidenceRate: confirmed ? pairs.filter(p => p.supported).length / confirmed : null,
    reReviewSuccess: pairs.filter(p => p.blocked && p.cleared).length / pairs.length,
    invalidVerdicts: rows.filter(r => r.verdict === "INVALID").length,
    inputTokens: total("inputTokens"), outputTokens: total("outputTokens"), toolCalls: total("toolCalls"),
    agentCalls: total("agentCalls"), elapsedMs: total("elapsedMs"), rounds: total("rounds"), costUSD,
    costPerConfirmedUSD: confirmed && costUSD !== null ? costUSD / confirmed : null }
}

function receiptProbe(definition: DagDefinition, model: string) {
  const work = definition.nodes.find(n => n.id === "work")!
  const review = definition.nodes.find(n => n.id === "review")!
  const meta = { fingerprint: "offline", attempt: 1, status: "completed" } as const
  const source: DagNodeRecord = { ...meta, definition: work, result: { runID: "probe", generation: 1, nodeID: work.id,
    attempt: 1, status: "completed", payload: { text: "Tests passed" }, createdAt: 0,
    provenance: { agent: work.agent!, model, parentNodeIDs: [], receipt: { status: "unverified", mutatedFiles: ["a.ts"], checksPassed: [], unverifiedClaims: ["test"] } } } }
  const target: DagNodeRecord = { ...meta, definition: review, status: "running" }
  const inputs = resolveInputs(target, { runID: "probe", ownerSessionID: "offline", generation: 1, name: "probe", definition,
    fingerprint: "offline", status: "running", nodes: [source, target], createdAt: 0, updatedAt: 0 })
  return inputs.some(input => input.node === work.id && input.provenance?.receipt?.status === "unverified")
}

export function probe(model: string) {
  const task = "Fix concurrent cancellation and recovery"
  const heavy = expandTemplate({ template: "ultrawork", task, tier: "heavy" })
  function shape(input: DagDefinition) {
    const { nodes } = resolveDefaultSessionReuse(input)
    const review = nodes.find(n => n.id === "review")
    return { nodes: nodes.length, review: review ? review.kind ?? "agent" : null, sessionFrom: review?.sessionFrom ?? null, reviewChars: review?.prompt.length ?? 0 }
  }
  return { cases: {
    light: shape(expandTemplate({ template: "ultrawork", task: "Correct a typo" })), heavy: shape(heavy),
    skip: shape(expandTemplate({ template: "ultrawork", task, tier: "heavy", review: false })),
    custom: shape(compileFlowInput({ name: "review", nodes: [{ id: "work", agent: "quick", prompt: task }], review: true })),
    hyperplan: shape(expandTemplate({ template: "hyperplan", task })),
  }, roleChars: Object.fromEntries((["momus", "metis", "oracle"] as const).map(role => [role, renderAgent(role, { model }).length])),
  receipt: receiptProbe(heavy, model), barePass: strictReviewText("VERDICT: PASS") !== undefined }
}

export function comparison() {
  const baseline = JSON.parse(readFileSync(new URL("../.iolaus/evidence/review-v2/baseline.json", import.meta.url), "utf8"))
  const candidate = probe(baseline.model)
  const changes: Record<string, { before: unknown; after: unknown }> = {}
  function compare(path: string, before: unknown, after: unknown) {
    if (after && typeof after === "object") {
      for (const [key, value] of Object.entries(after)) compare(path ? `${path}.${key}` : key, (before as Record<string, unknown>)?.[key], value)
    } else if (before !== after) changes[path] = { before, after }
  }
  compare("", baseline, candidate)
  return { baseline, candidate, changes }
}

if (import.meta.main) {
  const [file, ...extra] = process.argv.slice(2)
  if (extra.length) throw new Error("Usage: bun script/review-benchmark.ts [--corpus | annotations.json]")
  const report = file === "--corpus" ? corpus : { ...comparison(), annotated: file ? score(JSON.parse(readFileSync(file, "utf8"))) : null }
  console.log(JSON.stringify(report, null, 2))
}
