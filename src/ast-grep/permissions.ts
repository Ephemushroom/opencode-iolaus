import { relative } from "node:path"
import { inside } from "../shared/paths"

export interface PermissionRule {
  readonly action: string
  readonly resource: string
  readonly effect: "allow" | "deny" | "ask"
}

/** Mirrors the host's rule glob: `*` spans any characters, `?` one, and a trailing ` *` also matches nothing. */
export function wildcardMatch(value: string, pattern: string, ignoreCase = false): boolean {
  let source = pattern.replaceAll("\\", "/").replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")
  if (source.endsWith(" .*")) source = `${source.slice(0, -3)}( .*)?`
  return new RegExp(`^${source}$`, ignoreCase ? "si" : "s").test(value.replaceAll("\\", "/"))
}

/** Last matching rule wins; no match resolves to `ask`, as in the host evaluator. */
export function evaluate(action: string, resource: string, rules: readonly PermissionRule[], absolute?: string): PermissionRule["effect"] {
  const file = action === "read" || action === "edit"
  const values = file && absolute ? [resource, absolute] : [resource]
  const windows = process.platform === "win32"
  // OpenCode 2.7 PermissionPolicy.matchLast orders rules, not spellings of one target.
  return rules.findLast(rule => wildcardMatch(action, rule.action, windows) && values.some(value => {
    const fold = windows || ((file || action === "external_directory") &&
      (process.platform === "darwin" || /^(?:[A-Za-z]:[\\/]|\/\/|\\\\)/.test(value)))
    return wildcardMatch(value, rule.resource, fold)
  }))?.effect ?? "ask"
}

/** Callers supply resolved absolute paths. External targets never borrow a checkout-relative grant. */
export function allowsPath(action: "read" | "edit", directory: string, target: string, rules: readonly PermissionRule[]): boolean {
  if (inside(directory, target)) return evaluate(action, relative(directory, target) || ".", rules, target) === "allow"
  return evaluate("external_directory", target, rules) === "allow" && evaluate(action, target, rules) === "allow"
}

/**
 * Plugin tools cannot raise an interactive permission request, so only an explicit
 * `allow` passes. `ask` is reported as a denial that names the native tool to use.
 */
export function blockedResources(action: string, resources: readonly string[], rules: readonly PermissionRule[]): string[] {
  return resources.filter((resource) => evaluate(action, resource, rules) !== "allow")
}
