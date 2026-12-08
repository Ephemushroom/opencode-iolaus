import { canonicalProject } from "../shared/paths"
import { DagValidationError } from "./errors"
import { sameRepository } from "./worktree"
import type { DagDefinition } from "./types"

export interface DagReference {
  readonly name: string
  readonly path: string
  readonly source: { readonly type: "local" | "git" }
}

export function resolveDirectories(definition: DagDefinition, project: string, references: readonly DagReference[], allowed?: (directory: string) => boolean): DagDefinition {
  const local = references.filter((entry) => entry.source.type === "local").map((entry) => canonicalProject(entry.path))
  const directoryAllowed = allowed ?? ((directory: string) => sameRepository(project, directory)
    || local.some((root) => root === directory || sameRepository(root, directory)))
  const target = <Target extends { readonly directory?: string; readonly reference?: string }>(input: Target): Target => {
    let directory = input.directory === undefined ? undefined : canonicalProject(input.directory)
    if (input.reference !== undefined) {
      const reference = references.find((entry) => entry.name === input.reference)
      if (!reference) throw new DagValidationError(`Unknown reference: ${input.reference}`)
      if (reference.source.type !== "local") throw new DagValidationError(`Reference ${input.reference} is a git reference; writable Flow routing requires a local reference`)
      const root = canonicalProject(reference.path)
      if (directory !== undefined && directory !== root && !sameRepository(root, directory))
        throw new DagValidationError(`directory ${directory} does not match reference ${input.reference} or a worktree of it`)
      directory ??= root
    }
    if (directory !== undefined && !directoryAllowed(directory))
      throw new DagValidationError(`directory ${directory} is not a worktree of this project's repository or a registered local reference`)
    return directory === undefined ? input : { ...input, directory }
  }
  return { ...target(definition), nodes: definition.nodes.map(target) }
}
