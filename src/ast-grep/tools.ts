import { realpathSync } from "node:fs"
import { relative, resolve } from "node:path"
import type { Info, ToolContext } from "@opencode/plugin/promise/tool"
import {
  executeRewrite, executeScan, executeSearch, previewInputError, searchInputSchema,
  REWRITE_TOOL_DESCRIPTION, SCAN_TOOL_DESCRIPTION, SEARCH_TOOL_DESCRIPTION,
} from "@iolaus/ast-grep-core"
import { blockedResources, type PermissionRule } from "./permissions"
import type { DagReference } from "../dag/directory"
import { relativeInside } from "../shared/paths"

export const AST_GREP_NAMESPACE = "ast_grep"
export const AST_GREP_NAMESPACE_DESCRIPTION =
  "Read-only syntax search, replacement previews and YAML rule scans."

export interface AstGrepPermissions {
  readonly rules: readonly PermissionRule[]
}

/** What the tools need from the host, per call. */
export interface AstGrepHost {
  readonly directory: (sessionID: string) => Promise<string>
  readonly permissions: (sessionID: string, agent: string) => Promise<AstGrepPermissions>
  readonly references?: () => Promise<readonly DagReference[]>
  readonly trace?: (event: string, data: Record<string, unknown>) => void
}

const LANGUAGES = [
  "bash", "c", "cpp", "csharp", "css", "elixir", "go", "haskell", "html",
  "java", "javascript", "json", "kotlin", "lua", "nix", "php", "python",
  "ruby", "rust", "scala", "solidity", "swift", "typescript", "tsx", "yaml",
] as const
const STRICTNESS = ["cst", "smart", "ast", "relaxed", "signature"] as const
const PATTERN_BYTES_NOTE = "Max 16 KiB (16384 BYTES, UTF-8) — the limit counts bytes, not characters."
const REWRITE_BYTES_NOTE = "Max 64 KiB (65536 BYTES, UTF-8) — the limit counts bytes, not characters."

const paths = { type: "array", minItems: 1, maxItems: 64, items: { type: "string", minLength: 1, maxLength: 4096 }, description: "Files or directories, relative to the session directory or reference root. Required — there is no implicit '.' default." } as const
const globs = { type: "array", maxItems: 32, items: { type: "string", minLength: 1, maxLength: 1024 }, description: "Optional include/exclude globs passed through to ast-grep." } as const
const maxMatches = { type: "integer", minimum: 1, maximum: 500, description: "Maximum matches to return (default 50)." } as const
const timeoutMs = { type: "integer", minimum: 1000, maximum: 300000, description: "Whole-call timeout budget in milliseconds (default 300000)." } as const
const includeHidden = { type: "boolean", description: "Include hidden files (--no-ignore hidden)." } as const
const followSymlinks = { type: "boolean", description: "Follow symlinks (--follow)." } as const
const pattern = { type: "string", minLength: 1, description: `ast-grep pattern — code, not regex. ${PATTERN_BYTES_NOTE}` } as const
const language = { type: "string", enum: [...LANGUAGES], description: "Language the pattern must parse in." } as const
const selector = { type: "string", minLength: 1, maxLength: 128, description: "Optional sub-node selector." } as const
const strictness = { type: "string", enum: [...STRICTNESS], description: "Match strictness (default smart)." } as const
const force = { type: "boolean", description: "Bypass non-fatal pattern hint rejections." } as const
const apply = { type: "boolean", description: "Preview only. Omit or set false; true is rejected. Re-read targets before using an authorized native editor." } as const
const reference = { type: "string", minLength: 1, description: "Registered reference alias. Paths are relative to its canonical root instead of the session directory. All AST operations are read-only." } as const

const match = {
  type: "object",
  properties: {
    path: { type: "string" },
    language: { type: "string" },
    text: { type: "string" },
    replacement: { type: "string" },
    range: { type: "object", description: "{start, end}, each {line (1-based), column, byteOffset}." },
    metavariables: { type: "object", description: "{single: {NAME: text}, multi: {NAME: text}}." },
    rule: { type: "object", description: "scan only: {ruleId, severity, message, note}." },
  },
} as const

const output = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    kind: { type: "string" },
    workdir: { type: "string" },
    applied: { type: "boolean" },
    matches: { type: "array", items: match },
    counts: { type: "object", description: "search: returnedMatches, returnedFiles, totalMatches (null when truncated); rewrite/scan: plannedMatches, plannedFiles." },
    truncation: { type: "object", description: "{truncated, reason, maxMatches, maxPayloadBytes, salvagedRecords}." },
    warnings: { type: "array", items: { type: "string" } },
    error: { type: "object", description: "{code, message, retryable, phase, details} when ok is false." },
    durationMs: { type: "number" },
  },
  required: ["ok"],
} as const

type Payload = { readonly ok: boolean; readonly error?: { readonly code?: string } & Record<string, unknown>; readonly matches?: readonly unknown[]; readonly truncation?: { readonly truncated?: boolean }; readonly applied?: boolean }

function invalid(kind: string, message: string, code = "INVALID_ARGUMENT"): Payload & Record<string, unknown> {
  return { schemaVersion: 1, ok: false, kind, error: { code, message, retryable: false, phase: "preflight", details: {} } }
}

function inside(directory: string, target: string): boolean {
  const rel = relative(directory, target)
  return relativeInside(rel) && !rel.startsWith("..")
}

/**
 * Plugin tools run in-process, so the host's per-resource checks do not apply to them.
 * Paths outside the session directory need an explicit `external_directory` allow,
 * the same rule the native read and grep tools consult.
 */
function scopeError(directory: string, targets: readonly string[], rules: readonly PermissionRule[]): string | undefined {
  const outside = targets.map((target) => resolve(directory, target)).filter((target) => !inside(directory, target))
  const blocked = blockedResources("external_directory", outside, rules)
  return blocked.length ? `Outside the session directory and not allowed by external_directory permission: ${blocked.join(", ")}. Narrow the scope or request access.` : undefined
}

export function createAstGrepTools(sgPath: string, host: AstGrepHost): Info[] {
  const run = (kind: "search" | "rewrite" | "scan", execute: (raw: Record<string, unknown>, directory: string, context: ToolContext) => Promise<Payload>) =>
    async (raw: unknown, context: ToolContext) => {
      const sessionID = String(context.sessionID)
      const input = (typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>
      let payload: Payload
      const issue = previewInputError(input.apply)
      if (kind === "search" && input.apply !== undefined) payload = invalid(kind, "Unknown property: apply")
      else if (issue) payload = invalid(kind, issue.message, issue.code)
      else if (input.workdir !== undefined) payload = invalid(kind, "workdir is fixed to the session directory; pass paths relative to it instead.")
      else {
        const [sessionDirectory, permissions] = await Promise.all([host.directory(sessionID), host.permissions(sessionID, String(context.agent))])
        let directory = sessionDirectory
        let referenceError: string | undefined
        if (input.reference !== undefined) {
          try {
            if (typeof input.reference !== "string" || !input.reference.trim()) throw new Error("reference must be a nonempty alias")
            const target = (await host.references?.())?.find((entry) => entry.name === input.reference)
            if (!target) throw new Error(`Unknown reference: ${input.reference}`)
            directory = realpathSync(target.path)
          } catch (error) { referenceError = error instanceof Error ? error.message : String(error) }
        }
        const targets = [...(Array.isArray(input.paths) ? input.paths.filter((p): p is string => typeof p === "string") : []), ...(typeof input.ruleFile === "string" ? [input.ruleFile] : [])]
        const scoped = referenceError ?? scopeError(directory, targets, permissions.rules)
        const { reference: _reference, ...args } = input
        payload = scoped ? invalid(kind, scoped) : await execute(args, directory, context)
      }
      host.trace?.("iolaus.ast_grep.call", {
        tool: kind, sessionID, agent: String(context.agent), ok: payload.ok, code: payload.error?.code ?? null,
        matches: payload.matches?.length ?? 0, truncated: payload.truncation?.truncated ?? false, applied: payload.applied ?? false,
      })
      return { output: payload }
    }

  return [
    {
      name: "search",
      description: `${SEARCH_TOOL_DESCRIPTION} Paths are relative to the session directory or the registered reference root.`,
      input: { type: "object", properties: { reference, pattern, language, paths, globs, selector, strictness, maxMatches, timeoutMs, includeHidden, followSymlinks, force }, required: ["pattern", "language", "paths"], additionalProperties: false },
      output,
      options: { namespace: AST_GREP_NAMESPACE, permission: "grep" },
      execute: run("search", async (raw, directory, context) => {
        let parsed
        try { parsed = searchInputSchema.parse(raw) } catch (error) { return invalid("search", error instanceof Error ? error.message : String(error)) }
        return executeSearch({ ...parsed, workdir: directory }, sgPath, context.signal)
      }),
    },
    {
      name: "rewrite",
      description: REWRITE_TOOL_DESCRIPTION,
      input: { type: "object", properties: { reference, pattern, rewrite: { type: "string", description: `Replacement code; empty previews deletion. ${REWRITE_BYTES_NOTE}` }, language, paths, globs, selector, strictness, apply, maxMatches, timeoutMs, includeHidden, followSymlinks, force }, required: ["pattern", "rewrite", "language", "paths"], additionalProperties: false },
      output,
      options: { namespace: AST_GREP_NAMESPACE, permission: "edit" },
      execute: run("rewrite", (raw, directory, context) => executeRewrite({ ...raw, workdir: directory }, sgPath, context.signal)),
    },
    {
      name: "scan",
      description: SCAN_TOOL_DESCRIPTION,
      input: { type: "object", properties: { reference, ruleFile: { type: "string", minLength: 1, maxLength: 4096, description: "Path to a YAML rule file. Mutually exclusive with inlineRules." }, inlineRules: { type: "string", minLength: 1, description: `Inline YAML rule text. Mutually exclusive with ruleFile. ${REWRITE_BYTES_NOTE}` }, paths, globs, maxMatches, timeoutMs, includeHidden, followSymlinks, includeMetadata: { type: "boolean", description: "Include rule metadata in each match." }, apply }, required: ["paths"], additionalProperties: false },
      output,
      options: { namespace: AST_GREP_NAMESPACE, permission: "grep" },
      execute: run("scan", (raw, directory, context) => executeScan({ ...raw, workdir: directory }, sgPath, context.signal)),
    },
  ] as unknown as Info[]
}
