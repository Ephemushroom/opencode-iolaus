import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { constants, type BigIntStats } from "node:fs"
import { lstat, open, readdir, realpath } from "node:fs/promises"
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { promisify } from "node:util"
import { Effect, Semaphore } from "effect"
import { inside } from "../shared/paths"

export type ReviewSnapshot = {
  root: string
  kind?: "plan"
  head?: string
  files: Record<string, string>
  complete: boolean
  reason?: string
}

const run = promisify(execFile)
const slots = Semaphore.makeUnsafe(2)
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/

async function git(cwd: string, ...args: string[]) {
  const PATH = process.env.PATH?.split(delimiter).filter(p => isAbsolute(p) && !inside(cwd, p)).join(delimiter)
  if (!PATH) throw new Error()
  const { stdout, stderr } = await run("git", [
    "--no-pager", "--no-optional-locks", "--no-replace-objects", "--no-lazy-fetch",
    "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "submodule.recurse=false",
    "-c", "core.excludesFile=/dev/null", "-c", "core.untrackedCache=false", ...args,
  ], {
    cwd, encoding: "buffer", timeout: 3000, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024,
    env: { PATH, GIT_CEILING_DIRECTORIES: dirname(cwd), GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null", GIT_ALLOW_PROTOCOL: "", GIT_TERMINAL_PROMPT: "0" },
  })
  if (stderr.length) throw new Error()
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(stdout)
}

function safeKey(key: string) {
  return !/[\\<>\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(key) && !isAbsolute(key)
    && key.split("/").every(part => part && !/^(?:\.{1,2}|\.git|__proto__|constructor|prototype)$/i.test(part))
}

function checkoutKey(root: string, path: string) {
  return relative(root, resolve(root, path)).split(sep).join("/")
}

type Entry = { mode: string; blob: string; ctime: bigint; mtime: bigint; size: bigint }

// Even a worktree diff with --no-ext-diff can invoke a clean filter. Ask Git for
// the index stat cache instead; fail closed if its --debug format is unfamiliar.
function inventory(text: string) {
  const files = new Map<string, Entry | undefined>()
  const header = /(?:\? ([^\0]+)|H (100644|100755|120000) ([0-9a-f]+) 0\t([^\0]+))\0/y
  const stats = /  ctime: (\d+):(\d+)\n  mtime: (\d+):(\d+)\n  dev: \d+\tino: \d+\n  uid: \d+\tgid: \d+\n  size: (\d+)\tflags: [0-9a-f]+\n/y
  const ns = (seconds: string, nanos: string) => BigInt(seconds) * 1_000_000_000n + BigInt(nanos)
  while (header.lastIndex < text.length) {
    const row = header.exec(text)
    if (!row) throw new Error()
    if (row[1]) { files.set(row[1], undefined); continue }
    stats.lastIndex = header.lastIndex
    const stat = stats.exec(text)
    if (!stat || !oid.test(row[3])) throw new Error()
    files.set(row[4], { mode: row[2], blob: row[3], ctime: ns(stat[1], stat[2]), mtime: ns(stat[3], stat[4]), size: BigInt(stat[5]) })
    header.lastIndex = stats.lastIndex
  }
  return files
}

async function fileStat(root: string, key: string) {
  let path = root
  try {
    for (const part of key.split("/").slice(0, -1)) {
      path = join(path, part)
      if (!(await lstat(path)).isDirectory()) throw new Error()
    }
    return await lstat(join(root, key), { bigint: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw error
  }
}

async function fingerprint(path: string, stat: BigIntStats | undefined, index: Entry | undefined, required: boolean, deadline: number) {
  const mode = stat?.isSymbolicLink() ? "120000" : stat && stat.mode & 0o100n ? "100755" : "100644"
  const sameMode = index?.mode === mode
  if (stat && !required && sameMode && stat.size === index.size && stat.ctimeNs === index.ctime && stat.mtimeNs === index.mtime) return
  const hash = createHash("sha256").update(index ? `${index.mode}:${index.blob}:` : "-:")
  if (!stat) return hash.update("missing").digest("hex")
  if (!stat.isFile() || stat.nlink !== 1n || !constants.O_NOFOLLOW || !constants.O_NONBLOCK) throw new Error()
  const stable = (s: BigIntStats) => s.isFile() && s.nlink === 1n && s.dev === stat.dev && s.ino === stat.ino
    && s.ctimeNs === stat.ctimeNs && s.mtimeNs === stat.mtimeNs && s.size === stat.size
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!stable(await handle.stat({ bigint: true })) || await realpath(path) !== path) throw new Error()
    // A timestamp-only change is not a content change. No attributes or filters.
    const blob = !required && sameMode ? createHash(index.blob.length === 40 ? "sha1" : "sha256").update(`blob ${stat.size}\0`) : undefined
    hash.update(`${mode}:`)
    const buffer = Buffer.allocUnsafe(64 * 1024)
    let remaining = Number(stat.size)
    while (remaining > 0) {
      if (Date.now() > deadline) throw new Error()
      const { bytesRead } = await handle.read(buffer, 0, Math.min(remaining, buffer.length), null)
      if (!bytesRead) throw new Error()
      remaining -= bytesRead
      const bytes = buffer.subarray(0, bytesRead)
      hash.update(bytes)
      blob?.update(bytes)
    }
    if (!stable(await handle.stat({ bigint: true }))) throw new Error()
    if (blob && blob.digest("hex") === index?.blob) return
    return hash.digest("hex")
  } finally { await handle.close() }
}

/** A foreign Atlas reviewer has access to the pinned plan, not its containing checkout. */
export async function capturePlanSnapshot(root: string, allowed: (path: string) => boolean, reviewed: readonly string[] = []): Promise<ReviewSnapshot> {
  try {
    const tickets = join(root, "tickets")
    if (!allowed(root) || !allowed(tickets) || await realpath(root) !== root || !(await lstat(tickets)).isDirectory()) throw new Error()
    const list = async () => (await readdir(tickets)).filter(file => file.endsWith(".md")).sort()
    const names = await list()
    const keys = new Set(["spec.md", ...names.map(name => `tickets/${name}`)])
    if (!names.length || reviewed.some(path => path !== root && path !== tickets && !keys.has(checkoutKey(root, path)))) throw new Error()
    const files: Record<string, string> = Object.create(null)
    const deadline = Date.now() + 5000
    for (const key of keys) {
      const path = join(root, key)
      if (!safeKey(key) || !allowed(path)) throw new Error()
      const stat = await fileStat(root, key)
      if (!stat) throw new Error()
      const hash = await fingerprint(path, stat, undefined, true, deadline)
      if (!hash) throw new Error()
      files[key] = hash
    }
    if (JSON.stringify(names) !== JSON.stringify(await list())) throw new Error()
    return { kind: "plan", root, files, complete: true }
  } catch { return { kind: "plan", root, files: {}, complete: false, reason: "plan_unavailable" } }
}

/** extraPaths adds read dependencies (including clean files); it is not an exhaustive allowlist. */
export async function captureSnapshot(directory: string, extraPaths: readonly string[] = [], allowed: (absolutePath: string) => boolean = () => true, reviewed: readonly string[] = []): Promise<ReviewSnapshot> {
  return Effect.runPromise(slots.withPermit(Effect.promise(async (): Promise<ReviewSnapshot> => {
    let root = resolve(directory)
    let reason = "checkout_unavailable"
    try {
      if (!directory || allowed(root) !== true || !(await lstat(root)).isDirectory()) throw new Error()
      root = await realpath(root)
      if (allowed(root) !== true || allowed(join(root, ".git")) !== true || allowed(join(root, ".gitignore")) !== true) throw new Error()
      const marker = await lstat(join(root, ".git"))
      if (!marker.isDirectory() && !marker.isFile()) throw new Error()
      const identity = () => git(root, "rev-parse", "--show-toplevel", "--verify", "HEAD^{commit}")
      const start = await identity()
      const head = start.slice(root.length + 1, -1)
      if (start !== `${root}\n${head}\n` || !oid.test(head)) throw new Error()
      const selected = new Set(extraPaths.map(path => checkoutKey(root, path)))
      if (![...selected].every(safeKey)) throw new Error()
      const listing = () => git(root, "ls-files", "-tz", "--stage", "--debug", "--cached", "--others", "--exclude-standard")
      const source = await listing()
      const entries = inventory(source)
      // An ignored input discovered only after review has no pre-review hash.
      // Do not silently treat an unchanged Git inventory as coverage of that file.
      reason = "uncovered_read"
      for (const path of reviewed) {
        const key = checkoutKey(root, path)
        if (!key || entries.has(key) || selected.has(key)) continue
        if (!safeKey(key) || !allowed(join(root, key)) || !(await fileStat(root, key))?.isDirectory()) throw new Error()
      }
      reason = "checkout_unavailable"
      const staged = await git(root, "diff-index", "--cached", "--no-renames", "--no-ext-diff", "--no-textconv", "--name-only", "-z", head, "--")
      for (const path of staged.split("\0")) if (path) selected.add(path)
      for (const path of selected) if (!entries.has(path)) entries.set(path, undefined)
      const files: Record<string, string> = Object.create(null)
      reason = "path_unavailable"
      const deadline = Date.now() + 5000
      const pending = entries.entries()
      async function worker() {
        for (const [key, index] of pending) {
          const path = join(root, key)
          if (Date.now() > deadline || !safeKey(key) || allowed(path) !== true) throw new Error()
          const value = await fingerprint(path, await fileStat(root, key), index, selected.has(key) || !index, deadline)
          if (value) files[key] = value
        }
      }
      const workers = await Promise.allSettled(Array.from({ length: Math.min(8, entries.size) }, worker))
      if (workers.some(result => result.status === "rejected")) throw new Error()
      reason = "checkout_changed"
      if (await listing() !== source || await identity() !== start) throw new Error()
      return { root, head, files, complete: true }
    } catch { return { root, files: {}, complete: false, reason } }
  })))
}

/** Only an explicitly exhaustive file scope may narrow the dirty-set union. Never infer one from receipts. */
export function compareSnapshots(before: ReviewSnapshot, after: ReviewSnapshot, scope: readonly string[] = []): { status: "current" | "stale" | "unknown"; changed: string[]; reason?: string } {
  if (!before.complete || !after.complete || before.kind !== after.kind || (before.kind !== "plan" && (!before.head || !after.head))) return { status: "unknown", changed: [], reason: "incomplete_snapshot" }
  if (before.root !== after.root) return { status: "stale", changed: [], reason: "checkout_changed" }
  const keys = [...new Set(scope.length ? scope.map(path => checkoutKey(before.root, path)) : [...Object.keys(before.files), ...Object.keys(after.files)])]
  if (!keys.every(safeKey)) return { status: "unknown", changed: [], reason: "unsafe_path" }
  const changed = keys.filter(key => before.files[key] !== after.files[key]).sort()
  if (before.head !== after.head) return { status: "stale", changed, reason: "head_changed" }
  if (scope.length && !changed.length && keys.some(key => !Object.hasOwn(before.files, key))) return { status: "unknown", changed, reason: "scope_not_captured" }
  return { status: changed.length ? "stale" : "current", changed }
}
