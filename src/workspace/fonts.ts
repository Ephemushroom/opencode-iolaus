import { execFileSync } from "node:child_process"
import { lstatSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, isAbsolute, join, resolve } from "node:path"
import { inspect } from "./vault"

type Fields = Record<string, unknown>
export interface FontPack { version: 1; appearance: Fields; style: Fields }

function json(file: string): Fields {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024) throw new Error("Expected a regular settings file under 1 MiB")
  const data = JSON.parse(readFileSync(file, "utf8"))
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Expected a JSON object")
  return data
}

function vaultPath(source: string) {
  if (isAbsolute(source)) return resolve(source)
  const base = process.platform === "darwin" ? join(homedir(), "Library/Application Support") :
    process.env.APPDATA || process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
  const registry = json(join(base, "obsidian/obsidian.json"))
  const paths = Object.values(registry.vaults ?? {}).map(v => v?.path)
    .filter(path => typeof path === "string" && isAbsolute(path) && basename(path) === source)
  if (paths.length !== 1) throw new Error("Unknown or ambiguous font source; specify an absolute vault directory")
  return paths[0] as string
}

// Do not import source CSS, plugin data, links or arbitrary appearance keys.
export function readFonts(source: string, pack = false): FontPack {
  const root = pack ? "" : vaultPath(source)
  const data = pack ? json(resolve(source)) : undefined
  if (data && data.version !== 1) throw new Error("Unsupported font pack version")
  function section(name: string, path: string): Fields {
    if (data) {
      const fields = data[name]
      if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw new Error(`Invalid font pack: ${name}`)
      return fields as Fields
    }
    if (!lstatSync(root).isDirectory()) throw new Error("Expected a vault directory, not a symlink")
    if (!inspect(root, path)) {
      if (name === "style") return {}
      throw new Error("Source vault has no appearance.json")
    }
    return json(join(root, path))
  }
  const appearance = section("appearance", ".obsidian/appearance.json")
  const style = section("style", ".obsidian/plugins/obsidian-style-settings/data.json")
  const pick = (obj: Fields, keys: string[]) => Object.fromEntries(keys.flatMap(key => {
    const value = obj[key]
    if (value === undefined) return []
    if (key === "baseFontSize" ? typeof value !== "number" || !Number.isInteger(value) || value < 12 || value > 32 :
        typeof value !== "string" || value.length > 512 || /[^\p{L}\p{M}\p{N} ,.'"_-]/u.test(value))
      throw new Error(`Unsupported font setting: ${key}`)
    return [[key, value]]
  }))
  return { version: 1, appearance: pick(appearance, ["baseFontSize", "interfaceFontFamily", "textFontFamily", "monospaceFontFamily"]),
    style: pick(style, ["h1-font", "h2-font", "h3-font", "h4-font", "font-family-folder-file-title", "font-family-inline-code"].map(k => `blue-topaz-theme@@${k}`)) }
}

export function fontHealth(pack: FontPack) {
  const families = new Set([...Object.values(pack.appearance), ...Object.values(pack.style)]
    .flatMap(v => typeof v === "string" ? v.split(",") : []).map(s => s.trim().replace(/^['"]|['"]$/g, ""))
    .filter(s => s && !/^(?:sans-serif|serif|system-ui|monospace|ui-monospace)$/i.test(s)))
  let installed: Set<string> | undefined
  try {
    const names = execFileSync("fc-list", ["--format", "%{family},%{fullname}\\n"], { encoding: "utf8", timeout: 8000, maxBuffer: 8 * 1024 * 1024, stdio: "pipe" })
    if (names.trim()) installed = new Set(names.toLowerCase().split(/[,\n]/))
  } catch { /* Fontconfig is optional; never install anything during inspection. */ }
  return [...families].map(f => `${f}: ${!installed ? "unknown" : installed.has(f.toLowerCase()) ? "available" : "not listed by fontconfig"}`).join("\n")
}
