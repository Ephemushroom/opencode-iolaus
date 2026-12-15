import { lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"

export const HIDDEN_PLANS = ".iolaus/plans"
export const VISIBLE_PLANS = "work/plans"
export const PLAN_ROOT_MARKER = ".iolaus/plan-root"
export const PLAN_MIGRATION_LOCK = ".iolaus/plan-migration.lock"
export type PlanRoot = typeof HIDDEN_PLANS | typeof VISIBLE_PLANS

export function planSlug(value: string): boolean {
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value)
}

// Check all existing ancestors, including dangling links. New plan files and
// absent plan directories are valid; paths supplied by a marker are never used.
export function assertPlanPath(directory: string, relativePath: string): void {
  const parts = relativePath.split("/")
  if (parts.some(part => !part || part === "." || part === ".." || /[\\:\x00-\x1f]/.test(part)))
    throw new Error(`Invalid plan path: ${relativePath}`)
  let target = directory
  for (const [i, part] of parts.entries()) {
    target = join(target, part)
    const stat = lstatSync(target, { throwIfNoEntry: false })
    if (!stat) return
    if (stat.isDirectory()) continue
    if (i !== parts.length - 1 || !stat.isFile() || stat.nlink !== 1) throw new Error(`Unsafe plan path: ${relativePath}`)
  }
}

/** Explicit per-checkout storage choice, never inferred from notes or other checkouts. */
export function planRoot(directory: string): PlanRoot {
  assertPlanPath(directory, PLAN_MIGRATION_LOCK)
  if (lstatSync(join(directory, PLAN_MIGRATION_LOCK), { throwIfNoEntry: false }))
    throw new Error(`Plan storage is locked: inspect ${PLAN_MIGRATION_LOCK} and backups before continuing`)
  return planSelection(directory)
}

/** Only the migration holding the lock may revalidate the marker directly. */
export function planSelection(directory: string): PlanRoot {
  assertPlanPath(directory, PLAN_ROOT_MARKER)
  const marker = join(directory, PLAN_ROOT_MARKER)
  const stat = lstatSync(marker, { throwIfNoEntry: false })
  if (stat) {
    if (!stat.isFile() || stat.size > 32 || !/^work\/plans(?:\r?\n)?$/.test(readFileSync(marker, "utf8")))
      throw new Error(`Invalid ${PLAN_ROOT_MARKER}; expected ${VISIBLE_PLANS}`)
    assertPlanPath(directory, "Workspace.md")
    if (!lstatSync(join(directory, "Workspace.md"), { throwIfNoEntry: false })?.isFile())
      throw new Error(`${PLAN_ROOT_MARKER} requires an initialized Workspace.md`)
  }
  const root = stat ? VISIBLE_PLANS : HIDDEN_PLANS
  assertPlanPath(directory, root)
  const existing = lstatSync(join(directory, root), { throwIfNoEntry: false })
  if (existing && !existing.isDirectory()) throw new Error(`Expected a plan directory: ${root}`)
  return root
}
