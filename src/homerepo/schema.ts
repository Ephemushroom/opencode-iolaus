import { isAbsolute } from "node:path"
import { z } from "zod"
import { HOME_REPO_TAG } from "../config/options"
import { validateBaseRef, validateBranchName } from "./git"

export const HOMEREPO_MUTATION_TOOLS: ReadonlySet<string> = new Set(["homerepo_refresh", "homerepo_create", "homerepo_create_set", "homerepo_bind", "homerepo_unbind", "homerepo_remove", "homerepo_prune"])

export const alias = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/)
export const slug = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/)
const tagSlug = z.string().regex(HOME_REPO_TAG)
export const repo = z.union([z.strictObject({ reference: alias }), z.strictObject({ self: z.literal(true) })])
export const scope = z.union([z.strictObject({ task: slug }), z.strictObject({ session: z.literal(true) }), z.strictObject({ plan: slug })])
export const absPath = z.string().min(1).refine((value) => isAbsolute(value) && !/[\x00-\x1f\x7f-\x9f]/.test(value), "Expected an absolute path without control characters")

function validated(check: (value: string) => void, message: string) {
  return z.string().min(1).refine((value) => {
    try { check(value); return true } catch { return false }
  }, message)
}

export const branchSelect = validated((value) => validateBranchName(value, "select"), "Invalid branch name")
export const branchCreate = validated((value) => validateBranchName(value, "create"), "Expected an unprotected topic branch")
export const baseRef = validated(validateBaseRef, "Invalid base ref")
export const bindSelector = z.union([z.strictObject({ branch: branchSelect }), z.strictObject({ path: absPath })])
export const selector = z.union([z.strictObject({ branch: branchSelect }), z.strictObject({ path: absPath }), z.strictObject({ binding: scope })])

export const homerepoStatusSchema = z.strictObject({
  // OpenCode repairs unknown fields before execute. Declare the shorthand so it cannot become an unscoped scan.
  repo: repo.optional(), reference: alias.optional(), query: z.string().min(1).max(128).optional(), dirtyOnly: z.boolean().optional(),
  includeHealth: z.boolean().default(false), tag: tagSlug.optional(),
  limit: z.number().int().min(1).max(200).optional(), cursor: z.string().min(1).max(512).optional(),
}).refine(input => !input.repo || !input.reference, "Specify repo or reference, not both")
  .transform(({ reference, repo, limit = 50, ...input }) => ({ repo: reference ? { reference } : repo, limit, ...input }))
export const homerepoResolveSchema = z.strictObject({ repo, selector })
export const homerepoRefreshSchema = z.strictObject({ repo })
export const homerepoCreateSchema = z.strictObject({ repo, branch: branchCreate, slug: slug.optional(), baseRef: baseRef.optional(), fetch: z.boolean().optional(), hydrate: z.boolean().optional() })
export const homerepoCreateSetSchema = z.strictObject({ task: slug, branch: branchCreate,
  repos: z.array(z.strictObject({ repo, branch: branchCreate.optional(), slug: slug.optional(), baseRef: baseRef.optional() })).min(1).max(16).optional(),
  tag: tagSlug.optional(), includeDependents: z.boolean().default(false), baseRef: baseRef.optional(), fetch: z.boolean().default(false),
  bind: z.boolean().default(true), replaceBindings: z.boolean().default(false), hydrate: z.boolean().default(true),
}).refine(input => input.repos !== undefined || input.tag !== undefined, "Specify repos or tag")
export const homerepoBindSchema = z.strictObject({ repo, scope, selector: bindSelector, replace: z.boolean().optional() })
export const homerepoUnbindSchema = z.strictObject({ repo, scope, expectedPath: absPath, expectedBranch: branchSelect })
const removeOptions = { dryRun: z.boolean().default(false), deleteBranch: z.boolean().default(true),
  branchPolicy: z.enum(["safe", "merged-only", "force"]).default("safe"), allowUnmanaged: z.boolean().default(false), force: z.boolean().default(false) }
export const homerepoRemoveSchema = z.union([z.strictObject({ repo, selector, ...removeOptions }), z.strictObject({ task: slug, ...removeOptions })])
export const homerepoPruneSchema = z.strictObject({ repo: repo.optional(), dryRun: z.boolean().default(true), includeMerged: z.boolean().default(false),
  minAgeHours: z.number().min(0).max(8760).default(24), retireOrphanReceipts: z.boolean().default(true), cleanStaleBindings: z.boolean().default(true) })

export function homerepoJsonSchema(schema: z.ZodType) {
  const { $schema, ...json } = z.toJSONSchema(schema, { io: "input" })
  return json
}
