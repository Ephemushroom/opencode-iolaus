import { escapeText, line } from "./tasks"
import type { Check, Iteration, WeeklyWindow } from "./weekly-iteration"

export type CheckEvidence = {
  iteration: string; check: string; phase: string; environment: string
  at: number; source: string; verified: boolean
  state: "done" | "pending" | "reopened" | "revoked"
}

function assess(check: Check, events: readonly CheckEvidence[], start: number) {
  const matching = events.filter(e => e.check === check.id && e.phase === check.phase && e.environment === check.environment)
  const latest = matching.reduce((time, e) => Math.max(time, e.at), -Infinity)
  const current = matching.filter(e => e.at === latest)
  const states = new Set(current.map(e => e.state))
  const state = states.size > 1 ? "conflict" : current[0]?.state ?? "unknown"
  return { ...check, state, at: current.length ? latest : undefined, thisWeek: latest >= start,
    sources: [...new Set(current.map(e => e.source))].sort() }
}

function display(done: number, total: number, known: boolean) {
  if (!known) return { percent: null, terminal: "— 待确认", obsidian: "— 待确认" }
  const percent = done === total ? 100 : done ? Math.max(1, Math.min(99, Math.round(100 * done / total))) : 0
  const filled = Math.floor(10 * done / total)
  const label = `${percent}%（${done}/${total}）`
  return { percent, terminal: `${"█".repeat(filled)}${"░".repeat(10 - filled)} ${label}`,
    obsidian: `<progress value="${percent}" max="100"></progress> ${label}` }
}

export function weeklyProgress(iteration: Iteration | undefined, window: WeeklyWindow, evidence: readonly CheckEvidence[] = []) {
  const title = iteration ? escapeText(iteration.name) : "待确认"
  const sections = ["本周工作总览", `本期重点工作 — ${title}`, "专项工作与技术建设", "风险与待跟进事项", "下周工作计划"]
  const events = evidence.filter(e => iteration && e.iteration === iteration.id && e.verified === true && line(e.source)
    && Number.isSafeInteger(e.at) && e.at >= iteration.start && e.at < window.end && e.at < iteration.end)
  const rows = (iteration?.directions ?? []).map(d => {
    const checks = d.checks.map(c => assess(c, events, window.start))
    const total = checks.length, done = checks.filter(c => c.state === "done").length
    const conflict = checks.some(c => c.state === "conflict")
    const unknown = checks.some(c => c.state === "unknown")
    const known = total > 0 && !conflict && (done > 0 || !unknown)
    const status = !total ? "缺少清单" : conflict ? "核验冲突，待确认" : done === total ? "全部条件已核实"
      : checks.some(c => c.state === "reopened" || c.state === "revoked") ? "已重开或撤销"
      : unknown ? "缺少核验依据" : "尚有未完成条件"
    return { id: d.id, group: d.group, name: d.name, checks, done, total, status, ...display(done, total, known) }
  }).sort((a, b) => a.group === b.group ? 0 : a.group === "main" ? -1 : 1)
  function table(mode: "terminal" | "obsidian") {
    return ["| 工作分类 | 工作方向 | 本周进展 | 当前状态 |", "|---|---|---|---|",
      ...rows.map(r => `| ${r.group === "main" ? `本期重点工作 · ${title}` : sections[2]} | ${escapeText(r.name)} | ${r[mode]} | ${r.status} |`)].join("\n")
  }
  return { sections, rows, terminal: table("terminal"), obsidian: table("obsidian") }
}
