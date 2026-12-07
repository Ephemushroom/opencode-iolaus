import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from "node:child_process"
import { createHash } from "node:crypto"

export function gitSnapshot(directory: string): { head: string; dirtyHash: string } | undefined {
  try {
    const options: ExecFileSyncOptionsWithStringEncoding = { cwd: directory, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 1000, maxBuffer: 256 * 1024 }
    const head = execFileSync("git", ["rev-parse", "HEAD"], options).trim()
    const status = execFileSync("git", ["status", "--porcelain"], options)
    return { head, dirtyHash: createHash("sha256").update(status).digest("hex").slice(0, 16) }
  } catch { return undefined }
}
