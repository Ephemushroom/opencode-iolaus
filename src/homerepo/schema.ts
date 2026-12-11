import { isAbsolute } from "node:path"
import { z } from "zod"
import { validateBaseRef, validateBranchName } from "./git"

export const HOMEREPO_MUTATION_TOOLS: ReadonlySet<string> = new Set(["homerepo_create", "homerepo_bind", "homerepo_unbind"])

export const alias = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/)
export const slug = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/)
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
  repo: repo.optional(), query: z.string().min(1).max(128).optional(), dirtyOnly: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).optional(), cursor: z.string().min(1).max(512).optional(),
})
export const homerepoResolveSchema = z.strictObject({ repo, selector })
export const homerepoCreateSchema = z.strictObject({ repo, branch: branchCreate, slug: slug.optional(), baseRef: baseRef.optional(), fetch: z.boolean().optional(), hydrate: z.boolean().optional() })
export const homerepoBindSchema = z.strictObject({ repo, scope, selector: bindSelector, replace: z.boolean().optional() })
export const homerepoUnbindSchema = z.strictObject({ repo, scope, expectedPath: absPath, expectedBranch: branchSelect })

export function homerepoJsonSchema(schema: z.ZodType) {
  const { $schema, ...json } = z.toJSONSchema(schema)
  return json
}
