import { execFileSync } from "node:child_process"
import { realpathSync } from "node:fs"

export interface WeeklyGitScope {
  repo: string
  branch: string
}

export type Reachability = { status: "unknown"; reason: string } | {
  status: "reachable" | "not-reachable"
  asOf: "now"
  tip: string
}

// Never project today's ancestry back to a report cutoff or infer authorship.
export function weeklyGit(cwd: string, scope: WeeklyGitScope | undefined, sha: string): Reachability {
  const unknown = (reason: string): Reachability => ({ status: "unknown", reason })
  if (!scope) return unknown("disabled")
  const { repo, branch } = scope
  if (!/^[\w-]+\/[\w.-]+$/.test(repo) || !/^[a-z\d_][\w./-]*$/i.test(branch)
    || !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(sha)) return unknown("invalid reference")
  const git = (...args: string[]) => execFileSync("git", ["--no-lazy-fetch", "--no-replace-objects", "--no-optional-locks", ...args], {
    cwd, encoding: "utf8", timeout: 3000, maxBuffer: 8192, stdio: ["ignore", "pipe", "ignore"],
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ALLOW_PROTOCOL: "" },
  }).trim()
  try {
    if (realpathSync(git("rev-parse", "--show-toplevel")) !== realpathSync(cwd)) return unknown("not repository root")
    const remote = git("config", "--local", "--no-includes", "--get-all", "remote.origin.url")
    const slug = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(remote)?.[1]
    if (slug?.toLowerCase() !== repo.toLowerCase()) return unknown("repository mismatch")
    if (git("rev-parse", "--is-shallow-repository") !== "false") return unknown("shallow history")
    const ref = `refs/heads/${branch}`
    git("check-ref-format", ref)
    const tip = git("show-ref", "--verify", "--hash", ref)
    if (tip.length !== sha.length || git("cat-file", "-t", sha) !== "commit") return unknown("not a commit")
    try {
      git("merge-base", "--is-ancestor", sha, tip)
      return { status: "reachable", asOf: "now", tip }
    } catch (error) {
      if ((error as { status?: number }).status === 1) return { status: "not-reachable", asOf: "now", tip }
      throw error
    }
  } catch {
    return unknown("local Git, origin, branch or commit unavailable")
  }
}

type Environment = "dev" | "staging" | "prod"
export type PhaseCheck = (
  | { source: "github-pr"; stage: "merge" }
  | { source: "github-ci"; stage: "check"; run: string }
  | { source: "deployment"; stage: "release"; environment: Environment }
  | { source: "acceptance"; stage: "acceptance"; environment: Environment }
) & { ref: string } & (
  | { result: "unknown"; reason: string }
  | { result: "positive" | "negative"; at: number; locator: string }
)

// Agent-supplied checks only. Evaluate runs separately, including contrary results.
export function phaseAt(check: PhaseCheck, end: number) {
  if (check.result === "unknown") return { status: "unknown", reason: check.reason } as const
  if (!check.locator.trim() || !Number.isFinite(check.at)) return { status: "unknown", reason: "missing evidence" } as const
  if (!(check.at < end)) return { status: "unknown", reason: "outside cutoff" } as const
  return { status: check.result, locator: check.locator, at: check.at } as const
}
