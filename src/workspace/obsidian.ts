import { execFileSync } from "node:child_process"
import { realpathSync } from "node:fs"
import { isAbsolute } from "node:path"
import { isoWeek, tasks } from "./tasks"
import type { Note } from "./notes"

function invoke(args: string[]) {
  return execFileSync("obsidian", args, { encoding: "utf8", timeout: 15000, stdio: "pipe" })
}

/** Explicit opt-in only: even a read-only Obsidian CLI call can launch the desktop app. */
export function checkBoard(root: string, notes: Note[], today: string, vault: string, cli = invoke) {
  if (!vault?.trim() || /[\x00-\x1f]/.test(vault)) throw new Error("Specify an open Obsidian vault name or ID")
  const target = `vault=${vault}`
  const all = tasks(notes)
  const week = isoWeek(today)
  const checks = [["All tasks", all], ["This week", all.filter(task => task.week === week)]] as const
  const result: string[] = []
  for (const [view, expected] of checks) {
    const path = cli([target, "vault", "info=path"]).trim()
    if (!isAbsolute(path) || realpathSync(path) !== realpathSync(root)) throw new Error("Obsidian vault does not match this Home Repo")
    const output = cli([target, "base:query", "path=views/Tasks.base", `view=${view}`, "format=paths"])
    const actual = output.trim().split(/\r?\n/).filter(Boolean).sort()
    const wanted = expected.map(t => t.note.path).sort()
    if (actual.length !== wanted.length || actual.some((name, i) => name !== wanted[i]))
      throw new Error(`${view}: Obsidian paths differ from local notes; check the view filters, index and CLI output`)
    result.push(`${view}: ${actual.length} matching notes`)
  }
  return result.join("\n")
}
