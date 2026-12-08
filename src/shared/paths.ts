import { realpathSync } from "node:fs"
import { isAbsolute, relative, resolve, sep } from "node:path"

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
