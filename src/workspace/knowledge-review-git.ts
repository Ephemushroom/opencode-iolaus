import { execFileSync } from "node:child_process"
import { lstatSync, realpathSync } from "node:fs"
import { delimiter, dirname, isAbsolute, join } from "node:path"

type Files = Map<string, string>
type Comparison = { drift: boolean; changed: string[]; missing: number } | { unknown: string; drift?: boolean }
type Compare = (revision: string, paths: string[]) => Comparison
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

// Only the explicitly selected checkout is a filesystem address. Compare tree
// entries, never worktree contents: no diff drivers, textconv, filters or hooks.
export function reviewCheckout(checkout: string, wanted: Set<string>): Compare {
  const unavailable = () => ({ unknown: "local Git root or HEAD unavailable" })
  try {
    if (!isAbsolute(checkout) || /^[/\\]{2}/.test(checkout) || !lstatSync(checkout).isDirectory()) return unavailable
    const cwd = realpathSync(checkout)
    const marker = lstatSync(join(cwd, ".git"))
    if (!marker.isDirectory() && !marker.isFile()) return unavailable
    const searchPath = process.env.PATH?.split(delimiter).filter(isAbsolute).join(delimiter)
    if (!searchPath) return unavailable
    const git = (...args: string[]) => execFileSync("git", [
      "--no-pager", "--no-lazy-fetch", "--no-replace-objects", "--no-optional-locks",
      "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "submodule.recurse=false", ...args,
    ], {
      cwd, encoding: "utf8", timeout: 3000, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"],
      env: { PATH: searchPath, GIT_CEILING_DIRECTORIES: dirname(cwd), GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null", GIT_ALLOW_PROTOCOL: "", GIT_TERMINAL_PROMPT: "0" },
    }).replace(/\n$/, "")
    if (git("rev-parse", "--show-toplevel") !== cwd) return unavailable
    const head = git("rev-parse", "--verify", "HEAD^{commit}")
    if (!oid.test(head)) return unavailable

    // Resolve abbreviated object IDs without accepting a same-named branch,
    // tag, ambiguous abbreviation or revision expression from frontmatter.
    const pins = new Map<string, string | undefined>()
    function resolve(revision: string) {
      if (!pins.has(revision)) {
        const id = git("rev-parse", `--disambiguate=${revision}`)
        pins.set(revision, oid.test(id) && id.startsWith(revision) && git("cat-file", "-t", id) === "commit" ? id : undefined)
      }
      return pins.get(revision)
    }

    // No source string becomes argv or a pathspec. Retain only the requested
    // regular files, and inspect each committed tree at most once per report.
    const trees = new Map<string, Files | undefined>()
    function files(commit: string) {
      if (trees.has(commit)) return trees.get(commit)
      trees.set(commit, undefined)
      const result: Files = new Map()
      let entries: string
      try { entries = git("ls-tree", "-rz", "--full-tree", commit) }
      catch { return undefined }
      for (const entry of entries.split("\0")) {
        const tab = entry.indexOf("\t"), path = entry.slice(tab + 1)
        if (wanted.has(path) && entry.startsWith("100")) result.set(path, entry.slice(0, tab))
      }
      trees.set(commit, result)
      return result
    }

    return (revision, paths) => {
      if (!/^[a-f0-9]{7,64}$/i.test(revision)) return { unknown: "invalid revision" }
      try {
        const base = resolve(revision.toLowerCase())
        if (!base) return { unknown: "missing or ambiguous commit" }
        const changed: string[] = []
        let missing = 0
        if (paths.length) {
          const before = files(base), now = files(head)
          if (!before || !now) return { drift: base !== head, unknown: "local file tree unavailable" }
          for (const path of paths) {
            if (!before.has(path) && !now.has(path)) missing++
            else if (before.get(path) !== now.get(path)) changed.push(path)
          }
        }
        return { drift: base !== head, changed, missing }
      } catch { return { unknown: "local commit unavailable" } }
    }
  } catch { return unavailable }
}
