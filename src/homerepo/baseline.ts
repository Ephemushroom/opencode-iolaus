import type { HomeRepoRepositoryConfig } from "../config/options"
import { join } from "node:path"
import type { HomeRepoStore } from "../state/home-repo-store"
import { fetchOrigin, fetchVerifiedHead, inspectRepository, isAncestor, remoteDefaultBranch, RemoteRewrite,
  resolveBaseRef, resolveCreateBase, type CreateBase, type RepositoryInfo } from "./git"
import { syncLocalBranch } from "./local-sync"

export interface BaselineHealth {
  freshness: "fresh" | "stale" | "unknown"
  verifiedAt?: number
  remoteOid?: string
  error?: string
  localSync?: string
  rewritten?: boolean
  integrationSync?: string
}

export function baselineHealth(store: HomeRepoStore, commonDir: string, branch: string, currentOid?: string, config?: HomeRepoRepositoryConfig): BaselineHealth | undefined {
  const row = store.baseline(commonDir, branch)
  if (!row) return config?.baseline ? { freshness: "unknown" } : undefined
  const integration = config?.baseline?.syncLocal.integration === "ff-only" && config.integrationBranch
    ? store.baseline(commonDir, config.integrationBranch.replace(/^origin\//, "")) : undefined
  const integrationSync = integration?.error ?? integration?.localSync
  const age = Date.now() - (row.verifiedAt ?? 0)
  const fresh = !row.error && age >= 0 && age < 5 * 60_000 && currentOid === row.remoteOid
  return { freshness: !row.verifiedAt ? "unknown" : fresh ? "fresh" : "stale",
    ...(integrationSync ? { integrationSync } : {}),
    ...(row.verifiedAt ? { verifiedAt: row.verifiedAt } : {}), ...(row.remoteOid ? { remoteOid: row.remoteOid } : {}),
    ...(row.error ? { error: row.error } : {}), ...(row.localSync ? { localSync: row.localSync } : {}), ...(row.rewritten ? { rewritten: true } : {}) }
}

export function baselineConfigs(repositories: readonly HomeRepoRepositoryConfig[]) {
  const configs = new Map<string, HomeRepoRepositoryConfig>()
  for (const config of repositories) {
    const common = inspectRepository(config.repoRoot)?.commonDir
    if (!common) throw new Error(`Cannot identify configured repository ${config.repoRoot}`)
    if (configs.has(common)) throw new Error(`Multiple configurations identify ${common}`)
    configs.set(common, config)
  }
  return configs
}

export function creationHealth(store: HomeRepoStore, info: RepositoryInfo, production: string, config?: HomeRepoRepositoryConfig) {
  let current: string | undefined
  try { current = resolveBaseRef(info.mainRoot, `origin/${production}`) } catch { /* Tracking ref moved or disappeared after pinning. */ }
  return baselineHealth(store, info.commonDir, production, current, config)
}

// A batch lives for exactly one admission. Network results are never cached
// across tasks; only durable pins, not health observations, authorize reuse.
export class BaselineBatch {
  private readonly heads = new Map<string, Promise<string>>()
  private readonly defaults = new Map<string, Promise<string>>()
  private readonly updates = new Map<string, () => Promise<void>>()

  constructor(private readonly store: HomeRepoStore, private readonly allowed?: (path: string) => boolean) {}

  private head(info: RepositoryInfo, branch: string): Promise<string> {
    const key = JSON.stringify([info.commonDir, branch])
    let pending = this.heads.get(key)
    if (!pending) {
      const { commonDir } = info
      if (this.allowed && !this.allowed(join(commonDir, "refs/remotes/origin", branch))) throw new Error(`Baseline edit denied: origin/${branch}`)
      const previous = this.store.baseline(commonDir, branch)
      const changed = () => {
        const latest = this.store.baseline(commonDir, branch)
        return latest?.verifiedAt !== previous?.verifiedAt || latest?.remoteOid !== previous?.remoteOid
      }
      pending = fetchVerifiedHead(info, branch, previous?.remoteOid ?? undefined).then(oid => {
        this.store.withCleanupFence(() => {
          if (changed() && this.store.baseline(commonDir, branch)?.remoteOid !== oid) throw new Error(`Concurrent verification: origin/${branch}`)
          if (resolveBaseRef(info.mainRoot, `origin/${branch}`) !== oid) throw new Error(`Tracking ref changed: origin/${branch}`)
          this.store.recordBaseline(commonDir, branch, { oid, verifiedAt: Date.now() })
        })
        return oid
      }, error => {
        const rewritten = error instanceof RemoteRewrite
        const message = rewritten ? error.message : `git fetch origin failed: cannot verify refs/heads/${branch}`
        this.store.withCleanupFence(() => {
          if (!changed()) this.store.recordBaseline(commonDir, branch, { error: message, rewritten })
        })
        throw new Error(message)
      })
      this.heads.set(key, pending)
    }
    return pending
  }

  private schedule(info: RepositoryInfo, branch: string, oid: string) {
    const { commonDir, mainRoot: directory } = info
    this.updates.set(JSON.stringify([commonDir, branch]), async () => {
      const result = await syncLocalBranch({ directory, commonDir, branch, oid, store: this.store, allowed: this.allowed })
      this.store.recordLocalSync(commonDir, branch, oid, result)
    })
  }

  async syncLocal() {
    for (const update of this.updates.values()) await update()
    this.updates.clear()
  }

  async resolve(info: RepositoryInfo, config?: HomeRepoRepositoryConfig, baseRef?: string, fetch = false, reportOnly = false): Promise<CreateBase & { production?: string }> {
    const policy = config?.baseline
    const selected = baseRef?.match(/^(?:refs\/remotes\/)?origin\/(.+)$/)?.[1]
    if (!policy && !reportOnly) {
      if (fetch) fetchOrigin(info.mainRoot)
      return resolveCreateBase(info.topLevel, { ...config, baseRef })
    }
    if (info.colocatedJj) throw new Error("Baseline refresh is disabled for colocated Jujutsu repositories")
    if (this.allowed && (!this.allowed(info.commonDir) || !this.allowed(info.mainRoot))) throw new Error("Baseline refresh requires edit permission on repository and metadata")
    const originDefault = () => {
      let pending = this.defaults.get(info.commonDir)
      if (!pending) this.defaults.set(info.commonDir, pending = remoteDefaultBranch(info.mainRoot))
      return pending
    }
    const production = config?.prodBranch ?? await originDefault()
    const prodOid = await this.head(info, production)
    const ref = baseRef ?? `refs/remotes/origin/${production}`
    const branch = selected === "HEAD" ? await originDefault() : selected
    const baseOid = !baseRef ? prodOid : branch ? await this.head(info, branch) : resolveBaseRef(info.topLevel, ref)
    if (config?.guardIntegrationAncestry && (!prodOid || !isAncestor(info.mainRoot, baseOid, prodOid)))
      throw new Error(`Base ${ref} is not an ancestor of production`)
    let integrationAncestor = false
    if (!reportOnly && (config?.prodBranch || ["main", "master"].includes(production)) && policy?.syncLocal.production === "ff-only") this.schedule(info, production, prodOid)
    if (!reportOnly && config?.integrationBranch) {
      const integration = config.integrationBranch.replace(/^origin\//, "")
      const sync = policy?.syncLocal.integration === "ff-only" && integration !== production
      let integrationOid: string | undefined
      try {
        integrationOid = sync ? await this.head(info, integration) : resolveBaseRef(info.mainRoot, config.integrationBranch)
      } catch { /* An unavailable optional integration branch does not invalidate verified production. */ }
      if (integrationOid) {
        integrationAncestor = isAncestor(info.mainRoot, integrationOid, baseOid)
        if (sync) this.schedule(info, integration, integrationOid)
      }
    }
    return { requestedBaseRef: ref, baseOid, integrationAncestor, production,
      source: baseRef ? "explicit" : config?.prodBranch ? "configured_prod" : "origin_head" }
  }
}
