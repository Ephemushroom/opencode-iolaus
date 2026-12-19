import { readdirSync } from "node:fs"
import { join } from "node:path"

// OpenCode 2.6 resolves a named local directory via its exports. Without this
// manifest a dist/ install only looks for plugin.toml next to index.js.
export const localPackage = {
  name: "opencode-iolaus",
  type: "module",
  exports: { ".": "./index.js", "./tui": "./tui.js", "./prompts": "./prompts.js", "./gui-experimental": "./gui/plugin.toml" },
}

export function desktopFiles(root: string, prefix = ""): string[] {
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap((item): string[] => {
    const name = prefix + item.name
    if (item.isDirectory() && /^(icons|locales|[a-z][a-z0-9-]*)$/.test(item.name)) {
      return desktopFiles(root, name + "/")
    }
    if (name === "tsconfig.json" && root === "gui") return []
    if (!item.isFile() || name.split("/").length > 4 || /(?:^|\/)\.|\.(?:test|spec|d)\.[jt]sx?$/.test(name) ||
      !/^(?:plugin\.toml|[\w/-]+(?:\.[\w-]+)*\.[jt]sx?|locales\/[\w-]+\.json|icons\/[\w/-]+\.svg)$/.test(name)) {
      throw new Error(`Unexpected Desktop asset: ${name}`)
    }
    return [name]
  }).sort()
}
