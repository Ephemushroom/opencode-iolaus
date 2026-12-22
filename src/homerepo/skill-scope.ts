import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs"
import { dirname, isAbsolute, join, resolve } from "node:path"
import type { Context } from "@opencode/plugin/effect/plugin"
import { Effect } from "effect"
import { flowChildIdentity } from "../dag/ask"
import type { DagReference } from "../dag/directory"
import type { DagController } from "../dag/controller"
import type { HomeRepoStore } from "../state/home-repo-store"

// The Git common directory a checkout really belongs to, read from files only (no subprocess).
// Both halves of a linked worktree's link are checked: a copied .git file alone is not a checkout.
export function checkoutMetadata(root: string, enclosing = false): { common: string; admin: string } | undefined {
  try {
    const marker = join(root, ".git")
    const info = lstatSync(marker, { throwIfNoEntry: false })
    if (!info) return enclosing && dirname(root) !== root ? checkoutMetadata(dirname(root), true) : undefined
    if (info.isDirectory()) return statSync(join(marker, "HEAD")).isFile() ? { common: marker, admin: marker } : undefined
    if (!info.isFile()) return undefined
    const pointer = /^gitdir: (.+)$/.exec(readFileSync(marker, "utf8").trim())?.[1]
    if (!pointer) return undefined
    const admin = realpathSync(resolve(root, pointer))
    const link = (name: string) => realpathSync(resolve(admin, readFileSync(join(admin, name), "utf8").trim()))
    const common = link("commondir")
    return dirname(admin) === join(common, "worktrees") && link("gitdir") === marker && statSync(join(admin, "HEAD")).isFile() ? { common, admin } : undefined
  } catch { return undefined }
}

export function createHomeSkillScope(ctx: Context, controller: DagController, store: HomeRepoStore,
  references: (home: string) => Pick<Context["reference"], "list"> | undefined,
  inherits?: (home: string, refs: readonly DagReference[]) => boolean) {
  return (sessionID: string): Effect.Effect<string | undefined> => Effect.gen(function* () {
    const seen = new Set<string>()
    let current = sessionID
    let descendant: string | undefined
    let target: string | undefined
    let home: string | undefined
    let copied: { runID: string; nodeID: string; token: string; attempt: unknown } | undefined
    for (let depth = 0; depth <= 8; depth++) {
      if (!current || seen.has(current)) return
      seen.add(current)
      const session = yield* ctx.session.get({ sessionID: current as never })
      if (session.id !== current || !isAbsolute(session.location.directory)) return
      const directory = realpathSync(session.location.directory)
      target ??= directory
      const metadata = session.metadata
      if (copied && !metadata) return
      if (metadata && (copied || [metadata.iolaus_dag_run, metadata.iolaus_dag_node, metadata.iolaus_execution_token, metadata.iolaus_dag_attempt].some((v) => v !== undefined))) {
        const identity = flowChildIdentity(session)
        if (!identity?.token) return
        const { runID, nodeID, token } = identity
        const attempt = metadata.iolaus_dag_attempt
        if (copied && (copied.runID !== runID || copied.nodeID !== nodeID || copied.token !== token || copied.attempt !== attempt)) return
        const child = yield* controller.activeChild(identity)
        // Native subagents copy Flow metadata. Only the actual execution session can authorize the chain.
        if (!child && session.parentID) {
          copied = { runID, nodeID, token, attempt }
          current = session.parentID
          continue
        }
        if (!child || child.directoryDrift || child.node.runtime?.handoff || child.node.status !== "running"
          || child.node.attempt !== metadata.iolaus_dag_attempt || !session.agent || session.agent !== child.node.runtime?.identity.agent
          || session.agent !== child.node.execution?.identity?.agent || session.agent !== child.node.definition.agent) return
        home = child.ownerProject
        break
      }
      if (session.parentID === undefined) {
        if (!descendant) return
        home = yield* controller.observedProject(current, descendant)
        if (home !== directory) return
        break
      }
      descendant = current
      current = session.parentID
    }
    if (!home || !target || home === target || realpathSync(home) !== home || !statSync(target).isDirectory()) return
    const refs = store.listReferences(home)
    if (!refs.length) return
    // Cheap string match first; the target's Git identity is probed once, and only a matching reference is probed again.
    let identity: string | undefined | null = null
    const candidates = refs.filter((ref) => {
      if (ref.referencePath === target) return true
      if (!ref.commonDir) return false
      if (identity === null) identity = checkoutMetadata(target)?.common
      return identity === ref.commonDir
    })
    if (!candidates.length) return
    const source = references(home)
    if (!source) return
    const live = yield* source.list({ location: { directory: home } })
    // A host that ignored the requested location would list another home's references.
    if (realpathSync(live.location.directory) !== home) return
    if (inherits && !inherits(home, live.data)) return
    for (const ref of candidates) {
      if (ref.commonDir && checkoutMetadata(ref.referencePath, true)?.common !== ref.commonDir) continue
      const matches = live.data.filter((entry) => entry.name === ref.alias)
      if (matches.length === 1 && matches[0].source.type === "local" && realpathSync(matches[0].path) === ref.referencePath) return home
    }
  }).pipe(Effect.catchCause(() => Effect.succeed(undefined)))
}
