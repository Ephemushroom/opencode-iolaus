import { execFileSync, spawn } from "node:child_process"
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import { join } from "node:path"
import type { HomeRepoStore } from "../state/home-repo-store"
import { validateBranchName } from "./git"

interface LocalSyncInput {
  directory: string
  commonDir: string
  branch: string
  oid: string
  store: HomeRepoStore
  allowed?: (path: string) => boolean
}

const busyPaths = ["index.lock", "HEAD.lock", "ORIG_HEAD.lock", "packed-refs.lock", "config.lock", "MERGE_HEAD",
  "MERGE_AUTOSTASH", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_START", "rebase-apply", "rebase-merge", "sequencer", "locked",
  "REBASE_HEAD.lock", "AUTO_MERGE.lock", "info/grafts", "shallow.lock"]

function busy(dir: string, prepared = false): boolean {
  if (busyPaths.some(path => !(prepared && path === "HEAD.lock") && lstatSync(join(dir, path), { throwIfNoEntry: false }))) return true
  // Conflict refs can outlive the operation. A detached rebase may still own the target branch.
  for (const name of ["REBASE_HEAD", "AUTO_MERGE"]) {
    const marker = lstatSync(join(dir, name), { throwIfNoEntry: false })
    if (!marker) continue
    const head = join(dir, "HEAD")
    if (!marker.isFile() || !lstatSync(head).isFile() || !/^ref: refs\/heads\/.+\n?$/.test(readFileSync(head, "utf8"))) return true
  }
  return false
}

/** The caller selects a configured long-lived branch and verifies the remote commit. */
export async function syncLocalBranch({ directory, commonDir, branch, oid, store, allowed }: LocalSyncInput): Promise<string> {
  try {
    validateBranchName(branch, "select")
    if (branch === "HEAD" || branch.startsWith("iolaus/") || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid)) return "skipped-invalid"
    const root = realpathSync(directory)
    if (allowed && (!allowed(root) || !allowed(join(commonDir, "refs/heads", branch)))) return "skipped-denied"
    const ref = `refs/heads/${branch}`
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))), GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" }
    const flags = ["--no-optional-locks", "--no-replace-objects", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "submodule.recurse=false"]
    function run(args: string[], input?: string): string {
      return execFileSync("git", [...flags, ...args], { cwd: root, env, encoding: "utf8", timeout: 10000,
        input, stdio: ["pipe", "pipe", "pipe"] }).replace(/\n$/, "")
    }
    const git = (...args: string[]) => run(args)
    function inspect(prepared = false) {
      const identity = git("rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--absolute-git-dir")
      if (identity !== [root, commonDir, commonDir].join("\n") || realpathSync(commonDir) !== commonDir
        || lstatSync(join(root, ".jj"), { throwIfNoEntry: false })) return "skipped-identity"
      const trees = git("worktree", "list", "--porcelain", "-z").split("\0\0").filter(Boolean).map(row => row.split("\0"))
      if (trees[0]?.[0] !== `worktree ${root}`) return "skipped-identity"
      for (const [index, tree] of trees.entries()) {
        if (!tree.some(field => field.startsWith("branch refs/heads/") || field === "detached")) return "skipped-unknown"
        if (index && tree.includes(`branch ${ref}`)) return "skipped-linked"
        if (tree.some(field => /^(locked|prunable)( |$)/.test(field))) return "skipped-busy"
      }
      if (busy(commonDir, prepared) || (!prepared && lstatSync(join(commonDir, `${ref}.lock`), { throwIfNoEntry: false }))) return "skipped-busy"
      // A linked rebase temporarily detaches HEAD while still owning the branch.
      const registry = join(commonDir, "worktrees")
      if (lstatSync(registry, { throwIfNoEntry: false })) {
        const links = readdirSync(registry, { withFileTypes: true })
        if (links.length !== trees.length - 1 || links.some(link => !link.isDirectory() || busy(join(registry, link.name)))) return "skipped-busy"
      } else if (trees.length !== 1) return "skipped-unknown"
      const checkedOut = trees[0].includes(`branch ${ref}`)
      const old = git("show-ref", "--verify", "--hash", ref)
      if (git("for-each-ref", "--format=%(refname) %(objectname) %(symref)", ref) !== `${ref} ${old} `
        || git("cat-file", "-t", old) !== "commit") return "skipped-ref"
      if (checkedOut) {
        if (git("symbolic-ref", "--no-recurse", "HEAD") !== ref || !trees[0].includes(`HEAD ${old}`)) return "skipped-identity"
        if (git("config", "--name-only", "--list").split("\n").includes(`branch.${branch}.mergeoptions`)) return "skipped-config"
        if (git("status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none")
          || git("ls-files", "-v", "-z").split("\0").some(row => row && !row.startsWith("H "))) return "skipped-dirty"
      }
      return { old, checkedOut, current: trees[0].find(field => field.startsWith("branch "))?.slice(7) }
    }
    const first = inspect()
    if (typeof first === "string") return first
    const { old, checkedOut } = first
    if (old === oid) return "current"
    if (git("cat-file", "-t", oid) !== "commit") return "skipped-ref"
    const [local, remote] = git("rev-list", "--left-right", "--count", `${old}...${oid}`).split("\t")
    if (local !== "0") return remote === "0" ? "ahead" : "diverged"
    const apply = () => store.withCleanupFence(() => {
      if (allowed && !allowed(root)) return "skipped-denied"
      if (store.hasLocalSyncAssignment(commonDir, root, branch, checkedOut)) return "skipped-busy"
      const last = inspect(checkedOut)
      if (typeof last === "string") return last
      if (last.old !== old || last.checkedOut !== checkedOut) return "skipped-race"
      if (checkedOut) {
        if (!lstatSync(join(commonDir, "HEAD.lock"), { throwIfNoEntry: false })?.isFile()) return "skipped-race"
        // Two-tree checkout can overwrite ignored paths. Reject every existing
        // addition and non-directory ancestor, including dangling symlinks.
        const changes = git("diff", "--no-renames", "--name-status", "-z", old, oid, "--").split("\0")
        for (let i = 0; i < changes.length - 1; i += 2) {
          const kind = changes[i], file = changes[i + 1]
          if (!file || file.includes("\uFFFD") || (allowed && !allowed(join(root, file)))) return "skipped-denied"
          if (kind !== "A") continue
          let path = root
          for (const part of file.split("/")) {
            path = join(path, part)
            const entry = lstatSync(path, { throwIfNoEntry: false })
            if (entry && (!entry.isDirectory() || path === join(root, file))) return "skipped-dirty"
          }
        }
        git("read-tree", "-m", "-u", old, oid)
        return "prepared"
      }
      if (!last.current || last.current !== first.current || !/^refs\/heads\/[A-Za-z0-9._/-]+$/.test(last.current)) return "skipped-race"
      run(["update-ref", "--no-deref", "--stdin", "-m", "Iolaus fast-forward"],
        `start\nsymref-verify HEAD ${last.current}\nupdate ${ref} ${oid} ${old}\nprepare\ncommit\n`)
      return git("show-ref", "--verify", "--hash", ref) === oid ? "fast-forwarded" : "skipped-race"
    })
    if (!checkedOut) return apply()
    // Lock the named branch with its expected old OID, never merge into an
    // ambient HEAD. Only proceed on backends that lock its HEAD alias too.
    return await new Promise<string>((resolve) => {
      const child = spawn("git", [...flags, "update-ref", "--no-deref", "--stdin", "-m", "Iolaus fast-forward"],
        { cwd: root, env, timeout: 60000, stdio: ["pipe", "pipe", "ignore"] })
      let output = "", result = "skipped-race", answered = false
      child.on("error", () => resolve("skipped-unavailable"))
      child.stdin.on("error", () => { /* close determines the transaction outcome */ })
      child.on("close", code => resolve(result !== "prepared" ? result : code === 0 && output.includes("commit: ok") ? "fast-forwarded" : "commit-unconfirmed"))
      child.stdout.on("data", data => {
        output += data
        if (answered || !output.includes("prepare: ok\n")) return
        answered = true
        try { result = apply() } catch { result = "skipped-unavailable" }
        child.stdin.end(result === "prepared" ? "commit\n" : "abort\n")
      })
      child.stdin.write(`start\nupdate ${ref} ${oid} ${old}\nprepare\n`)
    })
  } catch { return "skipped-unavailable" }
}
