import { evaluateCondition } from "./condition"
import type { DagCondition, DagLoop, JsonValue } from "./types"

export const REVIEW_VERDICT_PASS = "VERDICT: PASS"
export const REVIEW_VERDICT_FAIL = "VERDICT: FAIL"

type Verdict = "pass" | "fail"
type VerdictTokens = Pick<DagLoop, "passIncludes" | "failIncludes">
export const DEFAULT_VERDICT_TOKENS: VerdictTokens = { passIncludes: REVIEW_VERDICT_PASS, failIncludes: REVIEW_VERDICT_FAIL }

export function verdictTokensValid(tokens: Partial<VerdictTokens> | undefined): tokens is VerdictTokens {
  return typeof tokens?.passIncludes === "string" && tokens.passIncludes !== ""
    && typeof tokens.failIncludes === "string" && tokens.failIncludes !== ""
}

const escapeRegex = (token: string) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** A token that is missing or empty (a stored loop written before validation) never matches, instead of throwing. */
const tokenRegex = (token: unknown) => typeof token === "string" && token !== "" ? escapeRegex(token) : "(?!)"

function lastLineContains(node: string, token: unknown): DagCondition {
  const breaks = "\\r\\n\\u2028\\u2029"
  const line = `[^${breaks}]*`
  const escaped = tokenRegex(token)
  const matches = escaped === "(?!)" || /[\r\n\u2028\u2029]/.test(String(token)) ? "(?!)" : `(?:^|[${breaks}])(?=${line}\\S)${line}${escaped}${line}\\s*$`
  return { any: [
    { node, field: "text", matches },
    { all: [{ not: { node, field: "text", exists: true } }, { node, matches }] },
  ] }
}

export function lastLineHasToken(payload: JsonValue | undefined, token: string): boolean {
  const node = "reply"
  return evaluateCondition(lastLineContains(node, token), new Map([[node, payload ?? null]]))
}

export function reviewVerdictCondition(node: string, verdict: Verdict, tokens = DEFAULT_VERDICT_TOKENS): DagCondition {
  const pass = lastLineContains(node, tokens.passIncludes)
  return verdict === "pass" ? pass : { all: [lastLineContains(node, tokens.failIncludes), { not: pass }] }
}

export function reviewVerdict(payload: JsonValue | undefined, tokens = DEFAULT_VERDICT_TOKENS): Verdict | undefined {
  const node = "review"
  const source = new Map([[node, payload ?? null]])
  if (evaluateCondition(reviewVerdictCondition(node, "pass", tokens), source)) return "pass"
  if (evaluateCondition(reviewVerdictCondition(node, "fail", tokens), source)) return "fail"
  return undefined
}

export function testsReviewVerdict(condition: DagCondition, node: string, tokens: VerdictTokens): boolean {
  if ("all" in condition) return condition.all.some((entry) => testsReviewVerdict(entry, node, tokens))
  if ("any" in condition) return condition.any.some((entry) => testsReviewVerdict(entry, node, tokens))
  if ("not" in condition) return testsReviewVerdict(condition.not, node, tokens)
  if (condition.node !== node) return false
  return [tokens.passIncludes, tokens.failIncludes].some((token) => token !== "" && (
    condition.includes?.includes(token) ||
    (typeof condition.equals === "string" && condition.equals.includes(token)) ||
    condition.matches?.includes(escapeRegex(token))
  ))
}
