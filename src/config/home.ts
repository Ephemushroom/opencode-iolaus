import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { HIDDEN_PLANS, planRoot } from "./plan-root"

/**
 * The user layer owns configuration and grants. A Home root may additionally
 * declare repository policy. The project layer holds plans and QA evidence.
 * User skills and cross-session memory come from the host and its plugins;
 * Iolaus owns no skills directory or memory store.
 */
export interface IolausHome {
  readonly user: string
  readonly project: string
  readonly projectPlans: string
  readonly database: string
}

export const HOME_ENV = "IOLAUS_HOME"
export const PLANS_DIR = HIDDEN_PLANS
export const PLAN_REPAIR = "Planning disabled. Check the owner checkout with iolaus-workspace plans. Wait for any migration to finish or ask the owner to review the lock, .iolaus/plan-root, Workspace.md and unsafe paths. Do not fall back to another root."

export function resolveHome(projectDirectory: string, env: NodeJS.ProcessEnv = process.env): IolausHome {
  const user = resolve(env[HOME_ENV] ?? join(homedir(), ".iolaus"))
  const directory = resolve(projectDirectory)
  return { user, project: join(directory, ".iolaus"), get projectPlans() { return join(directory, planRoot(directory)) }, database: join(user, "iolaus.db") }
}

const USER_README = `# Iolaus home

Shared across projects. iolaus.json configures features, models and verification;
iolaus.db stores DAG runs and session state. A Home Repo can declare policy for
its local references in its own root iolaus.json. Run iolaus-workspace plans for the
active plan directory. .iolaus/evidence/ holds QA evidence, not configuration overrides or
runtime state. Legacy state files are ignored.
`

export interface ProvisionResult {
  readonly created: readonly string[]
}

/** Creates only the user layer. Project plans and QA evidence are created when written. */
export function provisionHome(home: IolausHome): ProvisionResult {
  const created: string[] = []
  for (const dir of [home.user]) {
    if (existsSync(dir)) continue
    mkdirSync(dir, { recursive: true })
    created.push(dir)
  }
  const readme = join(home.user, "README.md")
  if (!existsSync(readme)) { writeFileSync(readme, USER_README); created.push(readme) }
  const config = join(home.user, "iolaus.json")
  try { writeFileSync(config, "{}\n", { flag: "wx" }); created.push(config) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error }
  return { created }
}

/** Sentence appended to every rendered prompt so agents write to the right place. */
export function homeContract(home: IolausHome, plans?: string): string {
  if (!plans) {
    try { plans = `plans belong in ${home.projectPlans}.` }
    catch { plans = PLAN_REPAIR }
  }
  return `<iolaus-home>Iolaus config: ${home.user}/iolaus.json. DAG and session state: ${home.database}; ${plans} User skills and cross-session memory come from the host and its plugins; Iolaus owns no skills directory or memory store.</iolaus-home>`
}
