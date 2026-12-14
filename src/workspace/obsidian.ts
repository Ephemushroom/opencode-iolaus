import { execFileSync } from "node:child_process"
import { realpathSync } from "node:fs"
import { isAbsolute } from "node:path"
import { isoWeek, tasks } from "./tasks"
import type { Note } from "./notes"

export function invoke(args: string[]) {
  try {
    // The CLI client can ignore TERM while waiting for a desktop operation.
    return execFileSync("obsidian", args, { encoding: "utf8", timeout: 60000, killSignal: "SIGKILL", stdio: "pipe" })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("Obsidian CLI not found on PATH. Offline commands remain available.")
    if ((error as NodeJS.ErrnoException).code === "ETIMEDOUT") throw new Error("Obsidian CLI timed out. Desktop changes may have completed; inspect plugin state and backups before retrying.")
    throw error
  }
}

function pinned(root: string, vault: string, cli: typeof invoke) {
  if (!vault?.trim() || vault !== vault.trim() || /[\x00-\x1f]/.test(vault)) throw new Error("Specify an open Obsidian vault name or ID")
  const target = `vault=${vault}`
  return (...args: string[]) => {
    const path = cli([target, "vault", "info=path"]).trim()
    if (!isAbsolute(path) || realpathSync(path) !== realpathSync(root)) throw new Error("Obsidian vault does not match this Home Repo")
    return cli([target, ...args]).trim()
  }
}

export function noteLinks(root: string, notes: Note[], vault: string, name: string, cli = invoke) {
  const note = notes.find(n => n.path === name && n.data.type === "knowledge" && n.path.startsWith("wiki/"))
  if (!note || /[\x00-\x1f]/.test(name)) throw new Error("Specify an existing wiki topic path including .md")
  const run = pinned(root, vault, cli)
  return ["links", "backlinks"].map(command => `${command}:\n${run(command, `path=${note.path}`)}`).join("\n")
}

/** Explicit opt-in only: even a read-only Obsidian CLI call can launch the desktop app. */
export function checkViews(root: string, notes: Note[], today: string, vault: string, cli = invoke) {
  const run = pinned(root, vault, cli)
  const all = tasks(notes)
  const week = isoWeek(today)
  const checks = [["All tasks", all], ["This week", all.filter(task =>
    task.week === week || (task.scheduled && isoWeek(task.scheduled) === week))]] as const
  const result: string[] = []
  for (const [view, expected] of checks) {
    const output = run("base:query", "path=views/Tasks.base", `view=${view}`, "format=paths")
    const actual = output.split(/\r?\n/).filter(Boolean).sort()
    const wanted = expected.map(t => t.note.path).sort()
    if (actual.length !== wanted.length || actual.some((name, i) => name !== wanted[i]))
      throw new Error(`${view}: Obsidian paths differ from local notes; check the view filters, index and CLI output`)
    result.push(`${view}: ${actual.length} matching notes`)
  }
  return result.join("\n")
}
