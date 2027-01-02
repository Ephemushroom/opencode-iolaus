import { AGENT_NAMES, CATEGORY_NAMES, MODE_NAMES, type AgentName, type CategoryName, type ModeName } from "../prompts/catalog"
import { isAbsolute, resolve } from "node:path"
import { canonicalTargetPath } from "../shared/paths"

export const MCP_NAMES = ["context7", "grep_app"] as const
export type McpName = (typeof MCP_NAMES)[number]
export type ClaimReceiptMode = "off" | "shadow" | "nudge"
export type WorktrunkMode = "off" | "copy-ignored" | "hooks"
export type HomeRepoWorktrunkConfig = { mode: WorktrunkMode; requireInclude: boolean; timeoutMs: number }
export const HOME_REPO_TAG = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/

const baselinePolicy = {
  defaultBase: "production", fetch: "required", verifyRemote: true,
  onDivergence: "warn", onRemoteRewrite: "block", reuseWorktree: "report-only",
} as const

export type HomeRepoBaselineConfig = typeof baselinePolicy & {
  syncLocal: { production: "off" | "ff-only"; integration: "off" | "ff-only" }
}

export interface HomeRepoRepositoryConfig {
  homeRoot: string
  repoRoot: string
  prodBranch?: string
  integrationBranch?: string
  containerDir?: string
  guardIntegrationAncestry?: boolean
  worktrunk?: false | WorktrunkMode
  baseline?: HomeRepoBaselineConfig
  tags?: readonly string[]
  dependsOn?: readonly string[]
}

export interface HomeRepoConfig {
  enabled: boolean
  inheritSkills: boolean
  /** Only user configuration can authorize requests from a Home file. */
  baselineGrants?: { default?: HomeRepoBaselineConfig; byHome: ReadonlyMap<string, HomeRepoBaselineConfig | undefined> }
  repositories: readonly HomeRepoRepositoryConfig[]
  worktrunk: HomeRepoWorktrunkConfig
}

export interface Options {
  enabled: boolean
  memoryPolicy: boolean
  agents: AgentName[]
  categories: CategoryName[]
  modes: ModeName[]
  /** Register the `ast_grep` Code Mode tools when an ast-grep binary is available. */
  astGrep: boolean
  /** Built-in remote MCP servers to register unless the user already defines the same name. `[]` disables them. */
  mcps: McpName[]
  referenceMcp: "remote-only" | "all" | false
  /** Post-edit verification: `false` disables; an object configures checkers. */
  verify: boolean | Record<string, unknown>
  /** Register the read-only `gh` Code Mode tools when an authenticated gh CLI is available. */
  gh: boolean
  /** `background_task.defaultConcurrency`: most DAG nodes one run may execute at once; a run's own `maxParallel` can only lower it. */
  defaultConcurrency: number
  rescue: { ownerModel: boolean }
  claimReceipt: { mode: ClaimReceiptMode; maxNudges: number }
  homeRepo: HomeRepoConfig
}

function selection<T extends string>(value: unknown, allowed: readonly T[], name: string): T[] {
  if (value === undefined) return [...allowed]
  if (!Array.isArray(value) || value.some((item) => !allowed.includes(item))) {
    throw new TypeError(`Iolaus ${name} must contain only: ${allowed.join(", ")}`)
  }
  return [...new Set<T>(value)]
}

export function parseOptions(input: Record<string, unknown>): Options {
  const unknown = Object.keys(input).filter((key) => !["enabled", "memoryPolicy", "agents", "categories", "modes", "models", "astGrep", "mcps", "referenceMcp", "verify", "gh", "background_task", "rescue", "claimReceipt", "homeRepo"].includes(key))
  if (unknown.length) throw new TypeError(`Unknown Iolaus options: ${unknown.join(", ")}`)
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
    throw new TypeError("Iolaus enabled must be a boolean")
  }
  if (input.memoryPolicy !== undefined && typeof input.memoryPolicy !== "boolean") {
    throw new TypeError("Iolaus memoryPolicy must be a boolean")
  }
  if (input.astGrep !== undefined && typeof input.astGrep !== "boolean") {
    throw new TypeError("Iolaus astGrep must be a boolean")
  }
  if (input.gh !== undefined && typeof input.gh !== "boolean") {
    throw new TypeError("Iolaus gh must be a boolean")
  }
  const background = input.background_task
  const claimReceipt = parseClaimReceipt(input.claimReceipt)
  const referenceMcp = input.referenceMcp ?? "remote-only"
  if (input.referenceMcp === null || (referenceMcp !== false && referenceMcp !== "remote-only" && referenceMcp !== "all")) {
    throw new TypeError('Iolaus referenceMcp must be "remote-only", "all" or false')
  }
  const rescue = input.rescue
  if (rescue !== undefined) {
    if (typeof rescue !== "object" || rescue === null || Array.isArray(rescue)) throw new TypeError("Iolaus rescue must be an object")
    if (Object.keys(rescue).some((key) => key !== "ownerModel")) throw new TypeError("Unknown Iolaus rescue option")
    if ("ownerModel" in rescue && typeof rescue.ownerModel !== "boolean") throw new TypeError("Iolaus rescue.ownerModel must be a boolean")
  }
  if (background !== undefined) {
    if (typeof background !== "object" || background === null || Array.isArray(background)) throw new TypeError("Iolaus background_task must be an object")
    const unknownBackground = Object.keys(background).filter((key) => key !== "defaultConcurrency")
    if (unknownBackground.length) throw new TypeError(`Unknown Iolaus background_task options: ${unknownBackground.join(", ")}`)
    const concurrency = (background as Record<string, unknown>).defaultConcurrency
    if (concurrency !== undefined && (!Number.isInteger(concurrency) || (concurrency as number) < 1)) {
      throw new TypeError("Iolaus background_task.defaultConcurrency must be a positive integer")
    }
  }
  if (input.verify !== undefined && typeof input.verify !== "boolean" && (typeof input.verify !== "object" || input.verify === null || Array.isArray(input.verify))) {
    throw new TypeError("Iolaus verify must be a boolean or an object")
  }
  return {
    enabled: input.enabled !== false,
    memoryPolicy: input.memoryPolicy !== false,
    agents: selection(input.agents, AGENT_NAMES, "agents"),
    categories: selection(input.categories, CATEGORY_NAMES, "categories"),
    modes: selection(input.modes, MODE_NAMES, "modes"),
    astGrep: input.astGrep !== false,
    gh: input.gh !== false,
    mcps: input.mcps === undefined ? ["grep_app"] : selection(input.mcps, MCP_NAMES, "mcps"),
    referenceMcp,
    verify: input.verify === undefined ? true : (input.verify as boolean | Record<string, unknown>),
    defaultConcurrency: ((background as { defaultConcurrency?: number } | undefined)?.defaultConcurrency) ?? 5,
    rescue: { ownerModel: typeof rescue === "object" && rescue !== null && "ownerModel" in rescue && rescue.ownerModel === true },
    claimReceipt,
    homeRepo: parseHomeRepo(input.homeRepo),
  }
}

function worktrunkMode(value: unknown): value is WorktrunkMode {
  return value === "off" || value === "copy-ignored" || value === "hooks"
}

function parseWorktrunk(value: unknown): HomeRepoWorktrunkConfig {
  const defaults: HomeRepoWorktrunkConfig = { mode: "copy-ignored", requireInclude: true, timeoutMs: 60_000 }
  if (value === undefined) return defaults
  if (value === false || worktrunkMode(value)) return { ...defaults, mode: value === false ? "off" : value }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError("Iolaus homeRepo.worktrunk must be false, a mode or an object")
  const record = value as Record<string, unknown>
  if (Object.keys(record).some((key) => !["mode", "requireInclude", "timeoutMs"].includes(key))) throw new TypeError("Unknown Iolaus homeRepo.worktrunk option")
  if (record.mode !== undefined && !worktrunkMode(record.mode)) throw new TypeError("Invalid Iolaus homeRepo.worktrunk.mode")
  if (record.requireInclude !== undefined && typeof record.requireInclude !== "boolean") throw new TypeError("Iolaus homeRepo.worktrunk.requireInclude must be a boolean")
  if (record.timeoutMs !== undefined && (!Number.isInteger(record.timeoutMs) || (record.timeoutMs as number) < 1_000 || (record.timeoutMs as number) > 300_000)) throw new TypeError("Iolaus homeRepo.worktrunk.timeoutMs must be an integer from 1000 to 300000")
  return { mode: record.mode as WorktrunkMode | undefined ?? defaults.mode, requireInclude: record.requireInclude as boolean | undefined ?? defaults.requireInclude,
    timeoutMs: record.timeoutMs as number | undefined ?? defaults.timeoutMs }
}

export function parseHomeRepo(value: unknown): HomeRepoConfig {
  if (value === false) return { enabled: false, inheritSkills: false, repositories: [], worktrunk: parseWorktrunk(false) }
  const object = (input: unknown, keys: readonly string[]): Record<string, unknown> => {
    if (typeof input !== "object" || input === null || Array.isArray(input)) throw new TypeError("Iolaus homeRepo must contain objects")
    if (Object.keys(input).some((key) => !keys.includes(key))) throw new TypeError("Unknown Iolaus homeRepo option")
    return input as Record<string, unknown>
  }
  function parseBaseline(input: unknown, parent?: HomeRepoBaselineConfig): HomeRepoBaselineConfig | undefined {
    if (input === undefined) return parent
    if (input === false) return undefined
    const policy = object(input === true ? {} : input, [...Object.keys(baselinePolicy), "syncLocal"])
    for (const [key, expected] of Object.entries(baselinePolicy)) {
      if (policy[key] !== undefined && policy[key] !== expected) throw new TypeError(`Invalid Iolaus homeRepo.baseline.${key}`)
    }
    const syncLocal = { production: "off", integration: "off", ...parent?.syncLocal } satisfies HomeRepoBaselineConfig["syncLocal"]
    if (policy.syncLocal !== undefined) {
      const overrides = object(policy.syncLocal, ["production", "integration"])
      for (const key of ["production", "integration"] as const) {
        const mode = overrides[key]
        if (mode === undefined) continue
        if (mode !== "off" && mode !== "ff-only") throw new TypeError(`Invalid Iolaus homeRepo.baseline.syncLocal.${key}`)
        syncLocal[key] = mode
      }
    }
    return { ...baselinePolicy, syncLocal }
  }
  const config = object(value === undefined ? {} : value, ["enabled", "inheritSkills", "homes", "worktrunk", "baseline"])
  const globalBaseline = parseBaseline(config.baseline)
  const byHome = new Map<string, HomeRepoBaselineConfig | undefined>()
  if (config.enabled !== undefined && typeof config.enabled !== "boolean") throw new TypeError("Iolaus homeRepo.enabled must be a boolean")
  if (config.inheritSkills !== undefined && typeof config.inheritSkills !== "boolean") throw new TypeError("Iolaus homeRepo.inheritSkills must be a boolean")
  if (config.homes !== undefined && !Array.isArray(config.homes)) throw new TypeError("Iolaus homeRepo.homes must be an array")
  const path = (input: unknown, name: string, homeRoot?: string): string => {
    if (typeof input !== "string" || !input.trim() || (homeRoot === undefined && !isAbsolute(input)) || /[\x00-\x1f\x7f-\x9f]/.test(input)) throw new TypeError(`Iolaus homeRepo.${name} must be ${homeRoot === undefined ? "an absolute" : "a nonempty"} path without control characters`)
    return canonicalTargetPath(homeRoot === undefined ? input : resolve(homeRoot, input))
  }
  const branch = (input: unknown, name: string): string | undefined => {
    if (input === undefined) return undefined
    if (typeof input !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/.test(input) || input.includes("..") || input.includes("//") || /[./]$|\.lock$/.test(input) || input.startsWith("refs/")
      || input.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock"))
      || (input.startsWith("origin/") && (name === "prodBranch" || !/^[A-Za-z0-9]/.test(input.slice(7))))) {
      throw new TypeError(`Iolaus homeRepo.${name} must be a short branch name${name === "integrationBranch" ? " or origin/<branch>" : ""}`)
    }
    return input
  }
  const seenHomes = new Set<string>()
  const strings = (input: unknown, name: string, limit: number, valid: (s: string) => boolean): string[] => {
    if (!Array.isArray(input) || input.length > limit || new Set(input).size !== input.length || !Array.from(input).every(s => typeof s === "string" && valid(s))) {
      throw new TypeError(`Invalid Iolaus homeRepo.${name}: expected at most ${limit} unique valid strings`)
    }
    return [...input]
  }
  const repositories = (config.homes as unknown[] | undefined ?? []).flatMap((entry): HomeRepoRepositoryConfig[] => {
    const home = object(entry, ["root", "repositories", "baseline"])
    const homeBaseline = parseBaseline(home.baseline, globalBaseline)
    const homeRoot = path(home.root, "root")
    if (config.baseline !== false && home.baseline !== undefined) byHome.set(homeRoot, homeBaseline)
    if (seenHomes.has(homeRoot)) throw new TypeError("Duplicate Iolaus homeRepo home root")
    seenHomes.add(homeRoot)
    if (home.repositories !== undefined && !Array.isArray(home.repositories)) throw new TypeError("Iolaus homeRepo.homes[].repositories must be an array")
    const seenRepositories = new Set<string>()
    return (home.repositories as unknown[] | undefined ?? []).map((entry): HomeRepoRepositoryConfig => {
      const repo = object(entry, ["path", "prodBranch", "integrationBranch", "containerDir", "guardIntegrationAncestry", "worktrunk", "tags", "dependsOn", "baseline"])
      const baseline = parseBaseline(repo.baseline, homeBaseline)
      const repoRoot = path(repo.path, "path", homeRoot)
      if (seenRepositories.has(repoRoot)) throw new TypeError("Duplicate Iolaus homeRepo repository")
      seenRepositories.add(repoRoot)
      if (repo.guardIntegrationAncestry !== undefined && typeof repo.guardIntegrationAncestry !== "boolean") throw new TypeError("Iolaus homeRepo.guardIntegrationAncestry must be a boolean")
      if (repo.worktrunk !== undefined && repo.worktrunk !== false && !worktrunkMode(repo.worktrunk)) throw new TypeError("Iolaus homeRepo repository worktrunk must be false or a mode")
      return { homeRoot, repoRoot,
        ...(config.enabled === false || !baseline ? {} : { baseline }),
        ...(repo.prodBranch === undefined ? {} : { prodBranch: branch(repo.prodBranch, "prodBranch") }),
        ...(repo.integrationBranch === undefined ? {} : { integrationBranch: branch(repo.integrationBranch, "integrationBranch") }),
        ...(repo.tags === undefined ? {} : { tags: strings(repo.tags, "tags", 16, s => HOME_REPO_TAG.test(s)) }),
        ...(repo.dependsOn === undefined ? {} : { dependsOn: strings(repo.dependsOn, "dependsOn", 32, s => !!s.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(s)) }),
        ...(repo.containerDir === undefined ? {} : { containerDir: path(repo.containerDir, "containerDir", homeRoot) }),
        ...(repo.worktrunk === undefined ? {} : { worktrunk: repo.worktrunk as false | WorktrunkMode }),
        ...(repo.guardIntegrationAncestry === undefined ? {} : { guardIntegrationAncestry: repo.guardIntegrationAncestry as boolean }) }
    })
  })
  const worktrunk = parseWorktrunk(config.worktrunk)
  const enabled = config.enabled !== false
  return { enabled, inheritSkills: enabled && config.inheritSkills !== false, repositories, worktrunk: enabled ? worktrunk : { ...worktrunk, mode: "off" },
    ...(enabled && (globalBaseline || byHome.size) ? { baselineGrants: { default: globalBaseline, byHome } } : {}) }
}

function parseClaimReceipt(value: unknown): Options["claimReceipt"] {
  if (value === undefined) return { mode: "nudge", maxNudges: 1 }
  if (value === false) return { mode: "off", maxNudges: 1 }
  if (value === "off" || value === "shadow" || value === "nudge") return { mode: value, maxNudges: 1 }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError("Iolaus claimReceipt must be false, a mode or an object")
  const record = value as Record<string, unknown>
  if (Object.keys(record).some((key) => key !== "mode" && key !== "maxNudges")) throw new TypeError("Unknown Iolaus claimReceipt option")
  if (record.mode !== undefined && record.mode !== "off" && record.mode !== "shadow" && record.mode !== "nudge") throw new TypeError('Iolaus claimReceipt.mode must be "off", "shadow" or "nudge"')
  if (record.maxNudges !== undefined && (!Number.isInteger(record.maxNudges) || (record.maxNudges as number) < 1 || (record.maxNudges as number) > 2)) throw new TypeError("Iolaus claimReceipt.maxNudges must be an integer from 1 to 2")
  return { mode: record.mode as ClaimReceiptMode | undefined ?? "nudge", maxNudges: record.maxNudges as number | undefined ?? 1 }
}
