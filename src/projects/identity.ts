import { createHash } from "node:crypto"
import { statSync } from "node:fs"
import { join } from "node:path"
import { checkoutMetadata } from "../homerepo/skill-scope"
import { realpathStrict } from "../shared/paths"
import type { ProjectStore } from "../state/project-store"
import type { ProjectTarget } from "./schema"

export type TechnicalLocation = { directory: string; projectID: string }
export type Observation = {
  home: string; id: string; slot: string; directory: string; file: string
  common: string; admin: string; host: string
}

// No remote lookup. OpenCode may normalize multiple clones to one ID, but
// may also derive it from a directory. Equality is only a diagnostic hint.
export function identityWarnings(store: ProjectStore, home: string, id: string, targets: ProjectTarget[],
  read: (path: string) => boolean, location?: TechnicalLocation) {
  const warnings = new Set<string>()
  function observe(slot: string, directory: string) {
    if (!read(directory) || realpathStrict(directory) !== directory) return
    const stat = statSync(directory, { bigint: true })
    const git = read(join(directory, ".git")) ? checkoutMetadata(directory) : undefined
    const metadata = git && read(git.common) && read(git.admin) ? git : undefined
    const technical = location?.directory === directory && location.projectID
    const host = technical && technical !== "global" ? createHash("sha256").update(technical).digest("hex") : ""
    const common = metadata?.common ?? "", admin = metadata?.admin ?? ""
    const file = `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`
    const history = store.observeIdentity({ home, id, slot, directory, file, common, admin, host })
    const ids = new Set<string>()
    for (const old of history) {
      const samePath = old.directory === directory
      const sameCheckout = old.file === file || !!admin && old.admin === admin
      const sameSlot = old.home === home && old.id === id && old.slot === slot
      if ((samePath || sameCheckout || common && common === old.common) && old.host) ids.add(old.host)
      if ((sameCheckout || sameSlot) && !samePath)
        warnings.add(slot ? "Checkout location changed; verify the binding." : "Home location changed; verify project ownership.")
      if (samePath && (old.file !== file || common && old.common && (old.common !== common || old.admin !== admin)))
        warnings.add("Local identity changed at this path; verify the checkout.")
      if (slot && old.slot && (sameCheckout || samePath) && !sameSlot)
        warnings.add("Checkout observed under another project mapping; check bindings.")
      if (host && host === old.host && common && old.common && common !== old.common && !sameCheckout)
        warnings.add("Distinct local repositories share an OpenCode ID; possible duplicate remote clones.")
    }
    if (ids.size > 1) warnings.add("OpenCode project ID changed; check the local mapping.")
  }
  try {
    observe("", home)
    for (const target of targets) if (!target.stale) observe(target.reference, target.directory)
  } catch { warnings.add("Project identity comparison unavailable.") }
  return [...warnings]
}
