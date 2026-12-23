import type { Context } from "@opencode/plugin/effect/plugin"
import { Effect } from "effect"
import { lstatSync } from "node:fs"
import { join } from "node:path"
import { evaluate } from "../ast-grep/permissions"
import type { DagController } from "../dag/controller"
import { handoff } from "../dag/handoff"
import type { FlowCompletion } from "../dag/notices"
import { FLOW_PERMISSION } from "../dag/tool"
import type { DagNodeDefinition } from "../dag/types"
import { PLANNING_MARKER } from "../roles/plan"
import { isTopLevel } from "../roles/tier"

// Workspace.md alone also exists in tasks-only vaults. Check the owning checkout,
// not the run's target directory, and never load the CLI, note contents or links.
function knowledgeWorkspace(directory: string) {
  const regular = (path: string) => {
    const stat = lstatSync(join(directory, path), { throwIfNoEntry: false })
    return stat?.isFile() && stat.nlink === 1
  }
  try {
    return lstatSync(directory).isDirectory() && regular("Workspace.md")
      && lstatSync(join(directory, "wiki"), { throwIfNoEntry: false })?.isDirectory() && regular("wiki/Index.md")
  } catch { return false }
}

function planning(node: DagNodeDefinition) {
  return node.agent === "prometheus" || node.prompt.includes(PLANNING_MARKER)
}

export function knowledgeReportHint(directory: string, node: DagNodeDefinition) {
  if (planning(node) || !knowledgeWorkspace(directory)) return
  return "Only for a new durable decision established by delivery, if the requested format permits, use short non-sensitive plain lines 'Decision: …' and 'Basis: …' (or '决定：…' and '依据：…') in your report. Otherwise omit them. No extra work or writes."
}

function substantive(text?: string) {
  if (!text || !/\p{L}/u.test(text)) return false
  const normalized = text.replace(/[ _-]+/g, " ").trim()
  if (/^(?:none|unchanged|skip|nothing (?:new|durable|to record)|no (?:new |durable |knowledge |long term )*(?:changes?|updates?|findings?|knowledge|decisions?|delta))\b/i.test(normalized)) return false
  if (/^(?:本次)?(?:暂无|无|没有|未有|无需)(?:新增|长期|持久|知识)*(?:变更|变化|增量|更新|改动|结论|知识|记录)/.test(text)) return false
  return !/^(?:done|pass|ok|unknown|tbd|无|无新增|已完成|通过|跳过)[。.!！]?$/i.test(normalized)
}

export function flowKnowledgeHint(ctx: Context, controller: Pick<DagController, "viewRun" | "sessionAssignment">,
  { runID, ownerSessionID, generation }: FlowCompletion, previewEnabled: boolean) {
  return Effect.gen(function* () {
    if (!knowledgeWorkspace(ctx.location.directory)) return
    const owner = yield* ctx.session.get({ sessionID: ownerSessionID as never })
    if (owner.id !== ownerSessionID || !owner.agent || String(owner.agent) === "prometheus" || !isTopLevel(owner) || owner.fork || owner.time.archived
      || owner.metadata?.iolaus_dag_run !== undefined || controller.sessionAssignment(ownerSessionID, true)
      || owner.location.directory !== ctx.location.directory || owner.location.workspaceID !== ctx.location.workspaceID) return
    const agent = (yield* ctx.agent.get({ agentID: owner.agent })).data
    if (!agent) return
    const rules = [...(agent.permissions ?? []), ...(owner.permissions ?? [])]
    if (evaluate(FLOW_PERMISSION, "*", rules) !== "allow") return
    const run = yield* controller.viewRun(runID, ownerSessionID)
    if (!run || run.runID !== runID) return
    // A receipt, approval or successful run alone says nothing about lasting knowledge.
    // Do not create a preview slot or interpolate even redacted work text into owner instructions.
    const draft = handoff(run, ownerSessionID, generation)
    if (!draft || !substantive(draft.findings.decision)) return
    const sources = new Set(draft.sources.map(s => s.nodeID))
    if (run.nodes.some(n => sources.has(n.definition.id) && (planning(n.definition) || n.result?.provenance.receipt?.status === "unverified"))) return
    if (!substantive(draft.findings.basis) && !draft.sources.some(s => s.verification === "verified" && s.checksPassed.length > 0)) return
    const preview = previewEnabled && evaluate("execute", "*", rules) !== "deny"
      ? ` Only on explicit request in a new user turn, tools.flow.handoff({run_id, generation: ${generation}}) can preview untrusted findings.` : ""
    return `Knowledge candidate: skip if nothing durable changed; otherwise briefly suggest @i-wiki to verify sources and preview with iolaus-workspace wiki candidate TITLE [--repo ALIAS] [--domain ID] [--source SOURCE] [--no-change].${preview} No automatic tools, writes or memory saves for this hint.`
  })
}
