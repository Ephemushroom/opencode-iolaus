import { realpathSync } from "node:fs"
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path"

export function canonicalProject(directory: string): string {
  const path = resolve(directory)
  try { return realpathSync(path) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return path
    throw error
  }
}

export function relativeInside(path: string): boolean {
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path))
}

export function inside(directory: string, target: string): boolean {
  return relativeInside(relative(directory, target))
}

export function canonicalTargetPath(target: string): string {
  let ancestor = resolve(target)
  const tail: string[] = []
  while (true) {
    try { return resolve(realpathSync(ancestor), ...tail) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      const parent = dirname(ancestor)
      if (parent === ancestor) throw error
      tail.unshift(basename(ancestor))
      ancestor = parent
    }
  }
}

export function realpathStrict(target: string): string | undefined {
  try { return realpathSync(resolve(target)) } catch (error) {
    if (["ENOENT", "ENOTDIR", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined
    throw error
  }
}
