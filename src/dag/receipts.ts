import type { Database } from "bun:sqlite"
import { Effect, type Scope } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { openDatabase } from "../state/database"

export type ReceiptKind = "mutation" | "verify" | "command"
import type { ClaimReceiptMode } from "../config/options"
type CheckCategory = "test" | "typecheck" | "build" | "lint"

export interface ReceiptRecord {
  readonly id: number
  readonly sessionID: string
  readonly messageID: string
  readonly callID: string
  readonly kind: ReceiptKind
  readonly category: string
  readonly summary: string
  readonly ok: boolean
  readonly issueCount: number
  readonly createdAt: number
}

export type ReceiptEntry = Omit<ReceiptRecord, "id" | "createdAt" | "issueCount"> & {
  readonly createdAt?: number
  readonly issueCount?: number
}

export interface UnresolvedVerifyDetail {
  readonly checker: string
  readonly kind: "failed" | "issues"
  readonly count: number
}

export interface NodeReceiptSummary {
  readonly status: "clean" | "verified" | "unverified"
  readonly mutatedFiles: readonly string[]
  readonly checksPassed: readonly string[]
  readonly unverifiedClaims?: readonly string[]
  readonly unresolvedVerifyIssues?: number
  readonly unresolvedVerifyDetails?: readonly UnresolvedVerifyDetail[]
  readonly nudges?: number
}

const COLUMNS = "id, session_id AS sessionID, message_id AS messageID, call_id AS callID, kind, category, summary, ok, issue_count AS issueCount, created_at AS createdAt"

export class ReceiptStore {
  private readonly db: Database

  constructor(path: string) {
    this.db = openDatabase(path)
    this.pruneOlderThan(Date.now() - 30 * 24 * 60 * 60 * 1000)
  }

  record(entry: ReceiptEntry): number {
    this.db.run(`INSERT INTO session_receipts (session_id, message_id, call_id, kind, category, summary, ok, issue_count, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(session_id, call_id, kind, category) DO NOTHING`,
    [entry.sessionID, entry.messageID, entry.callID, entry.kind, entry.category, entry.summary.slice(0, 200), entry.ok ? 1 : 0, entry.issueCount ?? 0, entry.createdAt ?? Date.now()])
    return (this.db.query("SELECT id FROM session_receipts WHERE session_id = ? AND call_id = ? AND kind = ? AND category = ?").get(entry.sessionID, entry.callID, entry.kind, entry.category) as { id: number }).id
  }

  latestID(sessionID: string): number {
    return (this.db.query("SELECT COALESCE(MAX(id), 0) AS id FROM session_receipts WHERE session_id = ?").get(sessionID) as { id: number }).id
  }

  listAfter(sessionID: string, afterID: number): readonly ReceiptRecord[] {
    const rows = this.db.query(`SELECT ${COLUMNS} FROM session_receipts WHERE session_id = ? AND id > ? ORDER BY id`).all(sessionID, afterID) as (Omit<ReceiptRecord, "ok"> & { ok: number })[]
    return rows.map((row) => ({ ...row, ok: row.ok === 1 }))
  }

  pruneOlderThan(cutoffMs: number): void {
    this.db.run("DELETE FROM session_receipts WHERE created_at < ?", [cutoffMs])
  }

  close(): void { this.db.close() }
}

export function classifyShellCommand(command: string): CheckCategory | undefined {
  const text = command.trim().replace(/^(?:[A-Za-z_][\w]*=\S+\s+)+/, "")
  if (/[;&|\n`]/.test(text) || text.includes("$(")) return undefined
  if (/(?:^|\s)--(?:help|version|listTests|list-only|collect-only|dry-run)(?:\s|$)/.test(text)) return undefined
  const executable = text.replace(/^(?:npx|bunx|bun x|pnpm exec|npm exec)\s+/, "").replace(/^(?:\/|\.\/)?(?:[^\s/]+\/)+/, "")
  if (/^(?:(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?test(?:[\s:]|$)|(?:vitest|jest|pytest)(?:\s|$)|(?:cargo|go)\s+test(?:\s|$)|node\s+--test(?:\s|$)|python(?:3)?\s+-m\s+pytest(?:\s|$))/.test(executable)) return "test"
  if (/^(?:tsc\b(?=.*(?:^|\s)--noEmit(?:\s|$))|(?:(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?)?typecheck(?:[\s:]|$)|(?:mypy|pyright)(?:\s|$)|cargo\s+check(?:\s|$))/.test(executable)) return "typecheck"
  if (/^(?:(?:(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?)?(?:build|check:package)(?:[\s:]|$)|(?:cargo|go|vite)\s+build(?:\s|$))/.test(executable)) return "build"
  if (/^(?:(?:eslint|golangci-lint|clippy)(?:\s|$)|(?:biome\s+(?:lint|check)|ruff\s+check|cargo\s+clippy)(?:\s|$)|(?:(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?)?lint(?:[\s:]|$))/.test(executable)) return "lint"
  return undefined
}

export function shellCommandSucceeded(status: string, result: unknown): boolean {
  if (status !== "completed") return false
  const failed = (value: unknown): boolean => {
    if (typeof value === "string") {
      return [...value.matchAll(/\b(?:exit(?:ed)?(?:\s+with)?\s+(?:code|status)|exitCode|exit_code)["']?\s*[:=]?\s*["']?(-?\d+)/gi)].some((match) => Number(match[1]) !== 0)
        || /\b(?:timed out|killed by signal|terminated by signal|running in (?:the )?background|still running)\b/i.test(value)
    }
    if (Array.isArray(value)) return value.some(failed)
    if (!value || typeof value !== "object") return false
    const record = value as Record<string, unknown>
    for (const key of ["exitCode", "exit_code", "exitStatus", "exit_status", "exit", "code"]) {
      const code = record[key]
      if ((typeof code === "number" || (typeof code === "string" && /^-?\d+$/.test(code))) && Number(code) !== 0) return true
    }
    if (record.killed === true || record.timedOut === true || record.signal || record.background === true) return true
    if (typeof record.status === "string" && ["running", "error", "failed", "cancelled", "interrupted"].includes(record.status)) return true
    return ["metadata", "output", "content", "text", "stdout", "stderr"].some((key) => failed(record[key]))
  }
  return !failed(result)
}

const CHECKS: readonly CheckCategory[] = ["test", "typecheck", "build", "lint"]
const PASS = String.raw`\s*(?:[:=,\-]\s*)?(?:(?:is|are|was|were|all|has|have)\s+)*(?:pass(?:ed|es|ing)?|succeed(?:ed|s|ing)?|clean|successful(?:ly)?|0 errors)\b`
const CLAIMS: Record<CheckCategory, RegExp> = {
  test: new RegExp(String.raw`\btests?${PASS}|(?:测试|单测)(?:全部|均|都)?(?:通过|成功)`, "i"),
  typecheck: new RegExp(String.raw`\b(?:type[- ]?checks?|tsc(?:\s+--noEmit)?)${PASS}|类型检查(?:全部|均|都)?(?:通过|成功|无错误)`, "i"),
  build: new RegExp(String.raw`\bbuild${PASS}|构建(?:全部|均|都)?(?:成功|通过)`, "i"),
  lint: new RegExp(String.raw`\b(?:lint(?:er|ing)?|eslint|biome|ruff)${PASS}|\b0 lint errors\b|(?:代码检查|静态检查|lint)(?:全部|均|都)?(?:通过|成功|无错误)`, "i"),
}
const DISCLAIMER = /\b(?:no|not|never|unable|cannot|can't|couldn't|didn't|hasn't|haven't|failed|failure|skipped|unverified|unavailable|pending|should|would|will|may|might|if|expect(?:ed)?)\b|未(?:运行|执行|验证|通过|测试)|无法|不能|失败|跳过|尚未|预计|如果|[?？]/i

export function detectPassedClaims(text: string): readonly CheckCategory[] {
  const clauses = text.replace(/[`*_]/g, "").split(/\r?\n|[;。!！]|\.\s+/).filter((clause) => !DISCLAIMER.test(clause))
  return CHECKS.filter((category) => clauses.some((clause) => CLAIMS[category].test(clause)))
}

/** Path lists are capped at 200 characters. A closing bracket can be part of a cut filename. */
export function completePathSummary(summary: string): boolean {
  if (!summary.endsWith("]")) return false
  try {
    const paths: unknown = JSON.parse(summary)
    return Array.isArray(paths) && paths.length > 0 && paths.every(path => typeof path === "string" && path.length > 0)
  } catch { return false }
}

function receiptPaths(summary: string): string[] {
  if (!summary.startsWith("[")) return []
  const paths: string[] = []
  for (const match of summary.matchAll(/"(?:[^"\\]|\\.)*"/g)) {
    try { paths.push(JSON.parse(match[0]) as string) } catch {}
  }
  return paths
}

function verifyCategory(category: string): CheckCategory | undefined {
  if (/^(?:tsc|cargo|typecheck|mypy|pyright)(?:\s|$)/i.test(category)) return "typecheck"
  if (/^(?:eslint|biome|ruff|lint|clippy|golangci-lint)(?:\s|$)/i.test(category)) return "lint"
  return undefined
}

export function evaluateReceipts(records: readonly ReceiptRecord[], replyText: string, nudges = 0): NodeReceiptSummary {
  const ordered = [...records].sort((left, right) => left.id - right.id)
  const mutations = ordered.filter((record) => record.kind === "mutation")
  const lastMutationID = mutations.at(-1)?.id ?? 0
  const mutatedFiles = [...new Set(mutations.flatMap((record) => receiptPaths(record.summary)))]
  const complete = mutations.every(record => completePathSummary(record.summary))
  // A single edit may touch multiple checker roots or paths with no applicable checker.
  const checksPassed = CHECKS.filter(category => {
    const covered = new Set<string>()
    for (const record of ordered) {
      if (record.id <= lastMutationID || !record.ok || record.issueCount !== 0) continue
      if (record.kind === "command" && record.category === category) return true
      if (record.kind === "verify" && verifyCategory(record.category) === category && completePathSummary(record.summary)) {
        for (const path of receiptPaths(record.summary)) covered.add(path)
      }
    }
    return complete && covered.size > 0 && mutatedFiles.every(path => covered.has(path))
  })
  const base = { mutatedFiles, checksPassed, ...(nudges ? { nudges } : {}) }
  if (!mutations.length) return { status: "clean", ...base }

  const latest = new Map<string, Map<string, ReceiptRecord>>()
  for (const record of ordered) {
    if (record.kind !== "verify" || record.id <= mutations[0]!.id) continue
    const targets = receiptPaths(record.summary).filter((path) => !complete || mutatedFiles.includes(path))
    // An identical prefix cannot establish that a later checker covered the same files.
    if (!completePathSummary(record.summary)) targets.push(`incomplete:${record.id}`)
    for (const path of targets) {
      const byChecker = latest.get(path) ?? new Map<string, ReceiptRecord>()
      byChecker.set(record.category, record)
      latest.set(path, byChecker)
    }
  }
  const unresolved = new Map<number, ReceiptRecord>()
  for (const byChecker of latest.values()) for (const record of byChecker.values()) {
    if (record.ok && record.issueCount === 0) continue
    const category = verifyCategory(record.category)
    if (category && ordered.some((command) => command.kind === "command" && command.id > record.id && command.ok && command.issueCount === 0 && command.category === category)) continue
    unresolved.set(record.id, record)
  }
  const unresolvedRecords = [...unresolved.values()]
  const unresolvedVerifyIssues = unresolvedRecords.reduce((count, record) => count + Math.max(1, record.issueCount), 0)
  const groupedDetails = new Map<string, { checker: string; kind: "failed" | "issues"; count: number }>()
  for (const record of unresolvedRecords) {
    const kind = record.issueCount > 0 ? "issues" : "failed"
    const key = `${record.category}\0${kind}`
    const existing = groupedDetails.get(key)
    const delta = record.issueCount > 0 ? record.issueCount : 1
    if (existing) existing.count += delta
    else groupedDetails.set(key, { checker: record.category, kind, count: delta })
  }
  const unresolvedVerifyDetails: readonly UnresolvedVerifyDetail[] = [...groupedDetails.values()]
  const unverifiedClaims = detectPassedClaims(replyText).filter((category) => !checksPassed.includes(category))
  return {
    status: unverifiedClaims.length || unresolvedVerifyIssues ? "unverified" : "verified",
    ...base,
    ...(unverifiedClaims.length ? { unverifiedClaims } : {}),
    ...(unresolvedVerifyIssues ? { unresolvedVerifyIssues } : {}),
    ...(unresolvedVerifyDetails.length ? { unresolvedVerifyDetails } : {}),
  }
}

export function buildClaimReceiptNudge(summary: NodeReceiptSummary): string {
  return [
    "<iolaus-claim-receipt>",
    ...(summary.unverifiedClaims?.length ? [`Missing passing receipts after your last edit: ${summary.unverifiedClaims.join(", ")}. Run those checks or correct the unsupported claims.`] : []),
    ...(summary.unresolvedVerifyIssues ? [`${summary.unresolvedVerifyIssues} verify issue(s) remain unresolved. Fix and rerun the affected checkers; do not claim they are clean without evidence.`] : []),
    "Continue this task in the same session, then report the actual verification results.",
    "</iolaus-claim-receipt>",
  ].join("\n")
}

export function registerCommandReceiptHook(
  ctx: { tool: Pick<Context["tool"], "hook"> },
  store: Pick<ReceiptStore, "record">,
  trace?: (event: string, data: Record<string, unknown>) => void,
): Effect.Effect<void, never, Scope.Scope> {
  return ctx.tool.hook("execute.after", (event) => Effect.sync(() => {
    if (event.tool !== "shell" && event.tool !== "bash") return
    if (!event.input || typeof event.input !== "object" || !("command" in event.input) || typeof event.input.command !== "string") return
    const category = classifyShellCommand(event.input.command)
    if (!category) return
    try {
      store.record({ sessionID: String(event.sessionID), messageID: String(event.messageID), callID: String(event.id), kind: "command", category,
        summary: event.input.command.slice(0, 200), ok: shellCommandSucceeded(event.status, event.status === "completed" ? event.result : undefined) })
    } catch (error) {
      try { trace?.("iolaus.receipt.failed", { tool: event.tool, sessionID: String(event.sessionID), error: String(error) }) } catch {}
    }
  })).pipe(Effect.asVoid)
}
