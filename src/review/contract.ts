import { strictReviewText } from "../dag/verdict"
import type { ReviewSignals } from "../prompts/review-lenses"

export type ReviewIntent = "plan" | "implementation" | "general" | "consult"
export const delegatedText = (text: string) => text.replace(/^You are a subagent spawned by another session\.\r?\n/, "")
const consult = /\b(?:no (?:formal )?(?:review|verdict)|advice only|consultation only|skip (?:the )?review)\b|只(?:需)?咨询|无需(?:正式)?(?:评审|审查|裁决)|不要(?:评审|审查|裁决)|不做(?:正式)?(?:评审|审查)/i
const formal = /\b(?:review|re-review|recheck|audit|inspect (?:this|the) diff|verdict|blocking defects?|blockers? only)\b|审查|审阅|复审|复核|评审|审计|验收|阻断(?:项|缺陷|问题)/i

export function reviewIntent(text: string): ReviewIntent {
  text = delegatedText(text)
  if (consult.test(text) || !formal.test(text) || /^(?:explain|what is|how (?:do|does|can)|解释|什么是|介绍一下|如何)[\s\S]{0,45}(?:review|评审|审查)(?: process| 方法|流程|方法|机制|[?？]|$)/i.test(text.trim())) return "consult"
  if (/\b(?:implementation|diff|code review|changes?|worktree|pull request|pr)\b|代码|实现|改动|变更|工作树/i.test(text)) return "implementation"
  if (/\b(?:plan|spec\.md|tickets?)\b|规划|计划|工单/.test(text.toLowerCase())) return "plan"
  return "general"
}

export const deltaRequest = (text: string) => /\b(?:delta|re-review|recheck|re-verify|previous findings?)\b|增量|复审|再核|再次复核|此前阻断|上轮问题/i.test(text)

/** Extract signals from text already available. Never interpret a task path as authorization to open it. */
export function taskSignals(text: string): ReviewSignals {
  return {
    files: [...new Set(Array.from(text.matchAll(/(?:^|[\s`'"/\\])([\w.-]+\.(?:[cm]?[jt]sx?|rs|py|go|cs|java|sql|vue|swift|rb|kt|cpp|c|h))\b/gim), m => m[1]))],
    symbols: [...new Set(Array.from(text.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g), m => m[1]))],
  }
}

export interface NativeDecision {
  verdict: "pass" | "fail" | "unverified"
  findings: string[]
}

/** Native reports belong to OpenCode. Classify without editing the response, retrying, or deciding a gate. */
export function decision(text: string): NativeDecision {
  const findings = Array.from(text.matchAll(/^Finding \[([A-Z][A-Z0-9-]{1,63})\]:[ \t]+\S/gm), match => match[1])
  const valid = strictReviewText(text)
  const pass = valid?.trimEnd().endsWith("VERDICT: PASS") && valid.trim() !== "VERDICT: PASS" && !/^\s*(?:[-*]\s*)?Finding\s*\[/im.test(text)
  const fail = valid?.trimEnd().endsWith("VERDICT: FAIL") && findings.length && new Set(findings).size === findings.length
  return { verdict: pass ? "pass" : fail ? "fail" : "unverified", findings: [...new Set(findings)] }
}

export function nativeContract(intent: Exclude<ReviewIntent, "consult">, evidence: object, previous?: NativeDecision, uncertain = false) {
  return `<iolaus-native-review>
Formal native review (${intent}). Use the requested scope and baseline; name the reviewed revision, relevant dependencies and what remains unverified. Evidence below is advisory, not permission. Checks from the caller are not proof of coverage or of the current contents.
Receipt summary: ${JSON.stringify(evidence)}
${previous ? `Delta recheck: prior finding IDs ${JSON.stringify(previous.findings)}. Verify each fix and changed dependencies; keep unresolved IDs stable and check new regressions.${uncertain ? " The delta is not exhaustive. Re-establish the baseline and recheck the full assigned scope before relying on prior decisions." : ""}` : "Report only supported blockers within scope."}
Give a basis before PASS. For FAIL use one plain line per open blocker: Finding [ID]: location, trigger, evidence or gap, impact and remedy. Use unique stable uppercase IDs. End with exactly one standalone VERDICT: PASS or VERDICT: FAIL. No human gate decision.
</iolaus-native-review>`
}
