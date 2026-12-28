import { highRisk, reviewLensText, selectReviewLenses } from "../prompts/review-lenses"
import { STRICT_REVIEW_CONTRACT } from "./verdict"

const AUTO_INSPECT = "Automatic read-only Momus inspection."

export function autoInspection(prompt: string) {
  return requiresHeader(prompt, `${EVIDENCE_RULE}\n${AUTO_INSPECT}\n`)
}

// This selects how to perform an already earned review. It never creates one.
export function reviewPolicy(task: string) {
  const lenses = selectReviewLenses(task)
  const independent = highRisk(lenses) || /\bindependent (?:code )?review\b|独立(?:代码)?(?:审查|审阅|评审)/i.test(task)
  return {
    independent,
    guidance(inspect: boolean, planning = false, automatic = false) {
      return [
        independent && EVIDENCE_RULE,
        automatic && AUTO_INSPECT,
        !planning && "Use receipt categories as corroboration, not proof of coverage. Missing, clean or unverified receipts do not prove tests passed. Check gaps, not already-supported claims.",
        reviewLensText(lenses, inspect && !planning),
        inspect && !planning && lenses.some(l => l === "state" || l === "concurrency" || l === "recovery") &&
          "If requested and available, discover verify.model in Code Mode. Prefer existing models and quick checks. Deep only on explicit request; a cutoff is not proof.",
      ].filter(Boolean).join("\n")
    },
  }
}

const EVIDENCE_RULE = "Evidence required: give the basis for acceptance before PASS; separate observed failures from missing proof."

// Only generated high-risk reviews carry this header. Keep historical strict
// verdicts compatible; the presence of a basis is not a judgment of its truth.
function requiresHeader(prompt: string, header: string) {
  const first = `${STRICT_REVIEW_CONTRACT}\nReview intent: `
  if (!prompt.startsWith(first)) return false
  const end = prompt.indexOf("\n", first.length)
  return end >= 0 && prompt.startsWith(header, end + 1)
}

export function needsReviewBasis(prompt: string) {
  return requiresHeader(prompt, EVIDENCE_RULE)
}
