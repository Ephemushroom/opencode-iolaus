import { execFileSync } from "node:child_process"
import { accessSync, constants, statSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, join } from "node:path"
import type { HomeRepoRepositoryConfig, HomeRepoWorktrunkConfig, WorktrunkMode } from "../config/options"

export interface WorktrunkBinary {
  readonly path: string
  readonly version: string
  readonly supportsCopyIgnoredJson: boolean
}

export interface WorktrunkProbeResult {
  readonly binary?: WorktrunkBinary
  readonly reason?: "disabled" | "not_found" | "incompatible"
  readonly candidate?: string
  readonly version?: string
}

export interface WorktreeHydrationSummary {
  provider: "worktrunk"
  status: "ok" | "partial" | "failed"
  files?: number
  reflinked?: number
  hooks?: "ok" | "partial" | "failed"
  error?: string
}

export interface WorktreeHydrationResult {
  provider: "worktrunk"
  status: "skipped" | "ok" | "partial" | "failed"
  reason?: string
  copyIgnored?: { outcome: "copied" | "same_worktree" | "skipped" | "failed"; reason?: string; files?: number; bytes?: number; reflinked?: number; written?: number; error?: string }
  hooks?: { preStart?: { ok: boolean; error?: string }; postStart?: { ok: boolean; error?: string } }
  durationMs: number
}

type Trace = (event: string, data?: Record<string, unknown>) => void
export type WorktreeHydrator = (targetPath: string, mainRoot: string) => WorktreeHydrationResult | undefined

export function resolveWorktrunkBinary(options: { env?: NodeJS.ProcessEnv; directories?: readonly string[]; enabled?: boolean } = {}): WorktrunkProbeResult {
  if (options.enabled === false) return { reason: "disabled" }
  const env = options.env ?? process.env
  const candidates = env.IOLAUS_WT_BIN ? [env.IOLAUS_WT_BIN] : (options.directories ?? [
    ...(env.PATH ?? "").split(delimiter).filter(Boolean), "/opt/homebrew/bin", "/usr/local/bin", "/home/linuxbrew/.linuxbrew/bin", join(homedir(), ".cargo", "bin"),
  ]).map((directory) => join(directory, "wt"))
  let incompatible: WorktrunkProbeResult | undefined
  for (const candidate of new Set(candidates)) {
    try { if (!statSync(candidate).isFile()) continue; accessSync(candidate, constants.X_OK) } catch { continue }
    let version: string | undefined
    try {
      const run = (args: string[]) => execFileSync(candidate, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
        env: { ...env, GIT_TERMINAL_PROMPT: "0", NO_COLOR: "1" }, timeout: 5_000, killSignal: "SIGKILL", maxBuffer: 1024 * 1024 })
      version = run(["--version"]).trim().match(/^(?:wt|worktrunk)\s+(?:version\s+)?v?(\d+\.\d+\.\d+[^\s]*)\b/i)?.[1]
      if (version) {
        const help = run(["step", "copy-ignored", "--help"])
        if (help.includes("--require-include") && help.includes("--format")) return { binary: { path: candidate, version, supportsCopyIgnoredJson: true } }
      }
    } catch {}
    incompatible ??= { reason: "incompatible", candidate, ...(version ? { version } : {}) }
  }
  return incompatible ?? { reason: "not_found", ...(env.IOLAUS_WT_BIN ? { candidate: env.IOLAUS_WT_BIN } : {}) }
}

export function resolveEffectiveWorktrunkMode(config: Pick<HomeRepoWorktrunkConfig, "mode">, repoConfig?: Pick<HomeRepoRepositoryConfig, "worktrunk">): WorktrunkMode {
  return repoConfig?.worktrunk === false ? "off" : repoConfig?.worktrunk ?? config.mode
}

function compactError(error: unknown): string {
  const failure = error as { stderr?: unknown; message?: unknown; code?: string }
  return String(failure?.stderr || failure?.message || error).replace(/\x1b\[[0-9;]*m/g, "").replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 500)
}

export function runWorktrunkRemoveHook(input: { binary?: WorktrunkBinary; config: HomeRepoWorktrunkConfig; repoConfig?: Pick<HomeRepoRepositoryConfig, "worktrunk">;
  phase: "pre-remove" | "post-remove"; cwd: string; trace?: Trace }): { ok: boolean; skipped?: boolean; error?: string } {
  if (resolveEffectiveWorktrunkMode(input.config, input.repoConfig) !== "hooks") return { ok: true, skipped: true }
  let result: { ok: boolean; error?: string }
  try {
    if (!input.binary) throw new Error("Worktrunk unavailable")
    execFileSync(input.binary.path, ["hook", input.phase, ...(input.phase === "post-remove" ? ["--foreground"] : [])], { cwd: input.cwd,
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0", NO_COLOR: "1" },
      timeout: input.config.timeoutMs, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024 })
    result = { ok: true }
  } catch (error) { result = { ok: false, error: compactError(error) } }
  try { input.trace?.("iolaus.homerepo.remove-hook", { phase: input.phase, cwd: input.cwd, ...result }) } catch {}
  return result
}

function copyResult(stdout: string): NonNullable<WorktreeHydrationResult["copyIgnored"]> {
  const value: unknown = JSON.parse(stdout)
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid worktrunk JSON result")
  const record = value as Record<string, unknown>
  if (!["copied", "same_worktree", "skipped"].includes(String(record.outcome)) || record.dry_run === true) throw new Error("Invalid worktrunk copy outcome")
  const result: NonNullable<WorktreeHydrationResult["copyIgnored"]> = { outcome: record.outcome as "copied" | "same_worktree" | "skipped" }
  for (const key of ["files", "bytes", "reflinked", "written"] as const) {
    if (!Number.isSafeInteger(record[key]) || (record[key] as number) < 0) throw new Error(`Invalid worktrunk ${key} count`)
    result[key] = record[key] as number
  }
  if (typeof record.reason === "string") result.reason = compactError(record.reason)
  return result
}

export function summarizeHydration(result?: WorktreeHydrationResult): WorktreeHydrationSummary | undefined {
  if (!result || result.status === "skipped") return undefined
  const hooks = Object.values(result.hooks ?? {}).filter((hook) => hook !== undefined)
  if (result.status === "ok" && !result.copyIgnored?.files && !hooks.length) return undefined
  const errors = [result.copyIgnored?.error, ...hooks.map((hook) => hook.error)].filter(Boolean)
  return { provider: "worktrunk", status: result.status,
    ...(result.copyIgnored?.files === undefined ? {} : { files: result.copyIgnored.files }),
    ...(result.copyIgnored?.reflinked === undefined ? {} : { reflinked: result.copyIgnored.reflinked }),
    ...(hooks.length ? { hooks: hooks.every((hook) => hook.ok) ? "ok" as const : hooks.some((hook) => hook.ok) ? "partial" as const : "failed" as const } : {}),
    ...(errors.length || result.reason ? { error: compactError(errors.join("; ") || result.reason) } : {}) }
}

/** Git creation and its receipt have already succeeded. No acceleration failure may escape this boundary. */
export function hydrateWorktree(input: { binary?: WorktrunkBinary; config: HomeRepoWorktrunkConfig; repoConfig?: Pick<HomeRepoRepositoryConfig, "worktrunk">; targetPath: string; trace?: Trace }): WorktreeHydrationResult {
  const started = Date.now()
  const result: WorktreeHydrationResult = { provider: "worktrunk", status: "skipped", durationMs: 0 }
  try {
    const mode = resolveEffectiveWorktrunkMode(input.config, input.repoConfig)
    if (mode === "off") result.reason = "disabled"
    else if (!input.binary) result.reason = "not_found"
    else if (!input.binary.supportsCopyIgnoredJson) result.reason = "incompatible"
    else {
      const run = (args: string[]) => execFileSync(input.binary!.path, args, { cwd: input.targetPath, encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0", NO_COLOR: "1" },
        timeout: input.config.timeoutMs, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024 })
      try { result.copyIgnored = copyResult(run(["step", "copy-ignored", ...(input.config.requireInclude ? ["--require-include"] : []), "--format=json"])) }
      catch (error) {
        // Worktrunk can report counts before exiting nonzero after a partial copy.
        let partial: WorktreeHydrationResult["copyIgnored"]
        try { partial = copyResult(String((error as { stdout?: unknown }).stdout ?? "")) } catch {}
        result.copyIgnored = { ...partial, outcome: "failed", error: compactError(error) }
      }
      if (mode === "hooks") {
        const hook = (args: string[]) => { try { run(args); return { ok: true } } catch (error) { return { ok: false, error: compactError(error) } } }
        result.hooks = { preStart: hook(["hook", "pre-start"]), postStart: hook(["hook", "post-start", "--foreground"]) }
      }
      const steps = [result.copyIgnored.outcome !== "failed", ...Object.values(result.hooks ?? {}).map((hook) => hook.ok)]
      result.status = steps.every(Boolean) ? "ok" : steps.some(Boolean) || (result.copyIgnored.files ?? 0) > 0 ? "partial" : "failed"
    }
  } catch (error) { result.status = "failed"; result.reason = compactError(error) }
  result.durationMs = Date.now() - started
  try { input.trace?.("iolaus.homerepo.hydrated", { targetPath: input.targetPath, ...result }) } catch {}
  return result
}
