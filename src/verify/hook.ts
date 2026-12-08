import { relative, resolve } from "node:path"
import { Effect, type Scope } from "effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { canonicalProject, inside } from "../shared/paths"
import type { ReceiptEntry } from "../dag/receipts"
import { loadVerifyConfig, MUTATION_TOOLS } from "../config/verification"
import { externalProjectRoot, mutatedPaths, projectRootForFile, renderReport, verify } from "./run"

export interface VerifyHost {
  readonly directory: (sessionID: string) => Promise<string>
  readonly trace?: (event: string, data: Record<string, unknown>) => void
  readonly config?: Record<string, unknown>
  readonly roots?: () => Promise<readonly string[]>
  readonly onReceipt?: (entry: ReceiptEntry) => void
}

type AfterEvent = {
  readonly tool: string
  readonly input: unknown
  readonly sessionID: string
  readonly agent: string
  readonly id?: string
  readonly messageID?: string
} & ({ readonly status: "completed"; result: { output?: unknown; content?: unknown } } | { readonly status: "error"; error: unknown })

/**
 * After a successful edit/write/patch, run the project's checkers on the changed
 * files and append any diagnostics to the tool result the model sees. Failures of
 * the hook itself never fail the edit.
 */
export function registerVerifyHook(ctx: { tool: Pick<Context["tool"], "hook"> }, host: VerifyHost): Effect.Effect<void, never, Scope.Scope> {
  return ctx.tool.hook("execute.after", (event) => Effect.promise(async (signal) => {
    const e = event as unknown as AfterEvent
    if (!MUTATION_TOOLS.has(e.tool) || e.status !== "completed") return
    try {
      const directory = await host.directory(e.sessionID)
      if (signal.aborted) return
      const paths = mutatedPaths(e.input, directory)
      const callID = e.id ?? crypto.randomUUID()
      const receipt = (entry: Pick<ReceiptEntry, "kind" | "category" | "summary" | "ok" | "issueCount">, suffix = "") => {
        try { host.onReceipt?.({ sessionID: e.sessionID, messageID: e.messageID ?? "", callID: `${callID}${suffix}`, ...entry }) }
        catch (error) {
          try { host.trace?.("iolaus.receipt.failed", { tool: e.tool, sessionID: e.sessionID, error: String(error) }) } catch {}
        }
      }
      receipt({ kind: "mutation", category: e.tool, summary: JSON.stringify(paths).slice(0, 200), ok: true })
      if (!paths.length) {
        host.trace?.("iolaus.verify.skipped", { tool: e.tool, reason: "no paths in input", keys: typeof e.input === "object" && e.input ? Object.keys(e.input) : [] })
        return
      }
      const groups = new Map<string, string[]>()
      const local = paths.filter((path) => inside(directory, path))
      for (const path of local) {
        const root = host.config === undefined ? projectRootForFile(path, directory) : directory
        groups.set(root, [...(groups.get(root) ?? []), path])
      }
      const external = paths.filter((path) => !inside(directory, path))
      if (external.length && host.roots) {
        try {
          const roots = await host.roots()
          if (signal.aborted) return
          for (const path of external) {
            const root = externalProjectRoot(path, roots)
            if (!root) continue
            groups.set(root, [...(groups.get(root) ?? []), canonicalProject(path)])
          }
        } catch (error) {
          if (signal.aborted) return
          host.trace?.("iolaus.verify.failed", { tool: e.tool, reason: "reference roots", error: String(error) })
        }
      }
      const reports: string[] = []
      for (const [root, changed] of groups) {
        const config = loadVerifyConfig(root, host.config, inside(directory, root) ? directory : root)
        if (config.source === "disabled") continue
        const report = await verify(config, root, changed, signal)
        if (signal.aborted) return
        for (const checker of report.checkers) receipt({
          kind: "verify", category: checker.name,
          summary: JSON.stringify(report.paths.map((path) => resolve(root, path))).slice(0, 200),
          ok: checker.ok && checker.diagnostics.length === 0, issueCount: checker.diagnostics.length,
        }, `:${root}`)
        const displayPath = (path: string) => inside(directory, root) ? relative(directory, resolve(root, path)) : resolve(root, path)
        const diagnostic = (item: { path: string; line?: number; message: string }) => ({ ...item, path: displayPath(item.path) })
        reports.push(renderReport(root === directory ? report : {
          paths: report.paths.map(displayPath),
          checkers: report.checkers.map((checker) => ({ ...checker, name: `${checker.name} (${inside(directory, root) ? relative(directory, root) : root})`, diagnostics: checker.diagnostics.map(diagnostic) })),
          comments: report.comments.map(diagnostic),
        }))
        host.trace?.("iolaus.verify.ran", {
          tool: e.tool, agent: e.agent, directory: root, paths: report.paths, source: config.source,
          checkers: report.checkers.map((c) => ({ name: c.name, ok: c.ok, diagnostics: c.diagnostics.length, durationMs: c.durationMs, error: c.error ?? null })),
          comments: report.comments.length,
        })
      }
      const text = reports.join("")
      if (!text) return
      const result = e.result
      if (typeof result.content === "string" || result.content === undefined) {
        result.content = `${result.content ?? (typeof result.output === "string" ? "" : "")}${text}`
      } else if (Array.isArray(result.content)) {
        result.content = [...result.content, { type: "text", text }]
      }
      if (typeof result.output === "string" && result.content === undefined) result.output = `${result.output}${text}`
    } catch (error) {
      if (signal.aborted) return
      host.trace?.("iolaus.verify.failed", { tool: e.tool, error: String(error) })
    }
  })).pipe(Effect.asVoid)
}
