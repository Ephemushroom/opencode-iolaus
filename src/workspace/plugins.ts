import { lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { matches, settings, sidebarIcons } from "./plugin-settings"

export type PluginID = keyof typeof settings

function selected(plugins: readonly PluginID[]) {
  for (const id of plugins) if (typeof id !== "string" || !Object.hasOwn(settings, id)) throw new Error("Unknown plugin")
  return [...new Set(plugins)]
}

export function pluginFiles(plugins: readonly PluginID[]): Record<string, string> {
  return Object.fromEntries(selected(plugins).map(id => {
    const data = id === "obsidian-icon-folder" ? { ...settings[id], ...sidebarIcons } : settings[id]
    return [`.obsidian/plugins/${id}/data.json`, JSON.stringify(data, null, 2) + "\n"]
  }))
}

function inspect(root: string, path: string) {
  let target = root
  const parts = path.split("/")
  for (const [i, part] of parts.entries()) {
    target = join(target, part)
    const stat = lstatSync(target, { throwIfNoEntry: false })
    if (!stat) return false
    if (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)
      throw new Error(`Unsafe plugin path: ${target}`)
  }
  return true
}

type PluginState = { id: PluginID; installed: boolean; enabled: boolean; version?: string; seed?: Buffer; conflict?: string }

function audit(root: string, state: PluginState) {
  const { id, installed } = state
  const dir = `.obsidian/plugins/${id}`
  const manifest = inspect(root, `${dir}/manifest.json`)
  const main = inspect(root, `${dir}/main.js`)
  const style = inspect(root, `${dir}/styles.css`)
  const data = inspect(root, `${dir}/data.json`)
  if (manifest !== installed || main !== installed || (!installed && style)) return "CLI and plugin files disagree"
  if (inspect(root, `${dir}/data.json.bak`) && !installed) return "existing data.json.bak; review manually before installing"
  try {
    if (installed) {
      const info = JSON.parse(readFileSync(join(root, dir, "manifest.json"), "utf8"))
      if (info.id !== id || typeof info.version !== "string" || !info.version) return "invalid manifest"
      state.version = info.version
      if (id === "tasknotes" && info.version !== "5.2.0") return "requires TaskNotes 5.2.0; review version manually"
      if (id === "templater-obsidian" && info.version !== "2.27.0") return "requires Templater 2.27.0; review local security settings manually"
    }
    if (!data) return "missing data.json; run workspace init with this plugin first"
    const bytes = readFileSync(join(root, dir, "data.json"))
    const actual = JSON.parse(bytes.toString("utf8"))
    if (!actual || typeof actual !== "object" || Array.isArray(actual)) return "invalid data.json"
    const keys = Object.keys(settings[id]).filter(key => {
      // Charts 3.9.0: Enable Theme Colors is a preference, not a requirement.
      if (id === "obsidian-charts" && key === "themeable") return false
      // Older vaults may already have all defaults and intentionally opt out of regeneration.
      if (id === "tasknotes" && key === "autoCreateDefaultBasesFiles" && actual?.[key] === false) return false
      return !matches(actual, { [key]: Reflect.get(settings[id], key) })
    })
    if (id === "templater-obsidian") {
      for (const key of ["trigger_on_file_creation", "enable_startup_templates", "enable_system_commands"]) {
        if (actual?.[key]) keys.push(key)
      }
      if (!inspect(root, "templates/templater/engineering/Meeting.md")) return "missing manual templates; run init first"
    }
    if (id === "tasknotes" && !inspect(root, settings.tasknotes.taskCreationDefaults.bodyTemplate)) return "missing TaskNotes body template; run init first"
    if (id === "tasknotes" && actual?.fieldMapping !== undefined) {
      for (const key of ["id", "title", "status", "priority", "due", "scheduled", "projects", "completedDate", "dateCreated", "timeEntries"]) {
        if (actual.fieldMapping?.[key] !== key) keys.push(`fieldMapping.${key}`)
      }
    }
    if (keys.length) return `merge data.json manually: ${keys.join(", ")}`
    if (!installed) state.seed = bytes
  } catch {
    return "unreadable manifest or data.json; review manually"
  }
}

// Obsidian can move the pre-seeded settings aside during installation. Only
// recreate that exact file, never replace a new file or consume the backup.
function restoreSeed(root: string, id: PluginID, seed: Buffer) {
  const file = `.obsidian/plugins/${id}/data.json`
  if (inspect(root, file)) {
    if (!readFileSync(join(root, file)).equals(seed)) throw new Error(`${id}: settings changed during installation`)
    return
  }
  const backup = `${file}.bak`
  if (!inspect(root, backup) || !readFileSync(join(root, backup)).equals(seed))
    throw new Error(`${id}: missing or changed data.json.bak; recover settings manually before enabling`)
  writeFileSync(join(root, file), seed, { flag: "wx", mode: 0o600 })
}

function list(output: string) {
  const rows = JSON.parse(output)
  if (!Array.isArray(rows)) throw new Error("Unexpected Obsidian plugin list")
  const ids = new Set<string>()
  for (const row of rows) {
    const id = typeof row === "string" ? row : row?.id
    if (typeof id !== "string" || !/^[\w.-]+$/.test(id) || ids.has(id)) throw new Error("Ambiguous Obsidian plugin list")
    ids.add(id)
  }
  return ids
}

export function managePlugins(root: string, vault: string, plugins: readonly PluginID[], apply: boolean, cli?: (args: string[]) => string): string {
  const ids = selected(plugins)
  if (!ids.length) return "No plugins selected"
  if (!cli || !vault?.trim() || vault !== vault.trim() || /[\x00-\x1f]/.test(vault)) throw new Error("Specify the Obsidian CLI and an explicit vault name or ID")
  if (!lstatSync(root).isDirectory()) throw new Error("Unsafe vault root")
  const run = (...args: string[]) => cli([`vault=${vault}`, ...args]).trim()
  function checkTarget() {
    const path = run("vault", "info=path")
    if (!lstatSync(root).isDirectory() || !isAbsolute(path) || realpathSync(path) !== realpathSync(root)) throw new Error("Obsidian vault does not match this Home Repo")
    inspect(root, ".obsidian/community-plugins.json")
    const restricted = run("plugins:restrict")
    if (!/^(?:restricted mode:\s*)?(?:off|disabled|false)$/i.test(restricted)) throw new Error("Restricted mode is on or unknown; no automatic changes to restricted mode")
  }
  checkTarget()
  const version = run("version")
  const parsed = /^(?:Obsidian )?(\d+)\.(\d+)\.(\d+)(?: \(installer (\d+)\.(\d+)\.\d+\))?$/.exec(version)
  const minimal = ids.includes("obsidian-minimal-settings")
  const minor = minimal ? 14 : ids.some(id => ["tasknotes", "homepage", "templater-obsidian"].includes(id)) ? 13 : 12
  if (!parsed || parsed[1] !== "1" || +parsed[2] < minor || (ids.includes("tasknotes") && +parsed[2] === 13 && +parsed[3] < 1) ||
      (parsed[4] && (parsed[4] !== "1" || +parsed[5] < 12)))
    throw new Error(`Unsupported Obsidian version: ${version}`)

  function snapshot(restore?: { id: PluginID; seed: Buffer }) {
    // Since Templater data v2 these three permissions are device-local, not in data.json.
    if (ids.includes("templater-obsidian")) {
      const local = run("eval", 'code=JSON.stringify(["trigger_on_file_creation","enable_startup_templates","enable_system_commands"].map(k=>(app.loadLocalStorage("templater-local-settings")??{})[k]??false))')
      if (local !== "=> [false,false,false]") throw new Error("Templater: verify automatic creation, startup templates and system commands are off on this device")
    }
    const installed = list(run("plugins", "filter=community", "format=json"))
    const enabled = list(run("plugins:enabled", "filter=community", "format=json"))
    for (const id of enabled) if (!installed.has(id)) throw new Error("Inconsistent enabled plugin list")
    if (restore) {
      if (!installed.has(restore.id) || enabled.has(restore.id)) throw new Error(`${restore.id}: install not verified`)
      restoreSeed(root, restore.id, restore.seed)
    }
    return ids.map(id => {
      const row: PluginState = { id, installed: installed.has(id), enabled: enabled.has(id) }
      row.conflict = audit(root, row)
      return row
    })
  }
  function preflight(restore?: { id: PluginID; seed: Buffer }) {
    checkTarget()
    const state = snapshot(restore)
    const conflict = state.find(row => row.conflict)
    if (conflict) throw new Error(`${conflict.id}: ${conflict.conflict}`)
    return state
  }
  let state = apply ? preflight() : snapshot()
  const theme: string[] = []
  if (minimal) {
    const folder = ".obsidian/themes/Minimal"
    function installedTheme() {
      const manifest = inspect(root, `${folder}/manifest.json`)
      const css = inspect(root, `${folder}/theme.css`)
      if (manifest !== css || (manifest && JSON.parse(readFileSync(join(root, folder, "manifest.json"), "utf8")).name !== "Minimal"))
        throw new Error("Incomplete Minimal installation; inspect existing theme files")
      return manifest
    }
    if (apply) {
      if (!inspect(root, ".obsidian/appearance.json"))
        throw new Error("Initialize --theme minimal first")
      if (!installedTheme()) {
        checkTarget()
        run("theme:install", "name=Minimal")
        if (!installedTheme()) throw new Error("Minimal installation not verified")
      }
      if (run("theme") !== "Minimal") {
        checkTarget()
        run("theme:set", "name=Minimal")
      }
      if (run("theme") !== "Minimal") throw new Error("Minimal activation not verified")
      state = preflight()
    }
    theme.push(`Minimal: ${!installedTheme() ? "not installed" : run("theme") === "Minimal" ? "active" : "installed, inactive"}`)
  }
  if (apply) {
    for (const id of ids) {
      const row = state.find(item => item.id === id)!
      if (row.enabled) continue
      if (!row.installed) {
        if (!row.seed) throw new Error(`${id}: missing approved settings`)
        run("plugin:install", `id=${id}`)
        state = preflight({ id, seed: row.seed })
      }
      run("plugin:enable", `id=${id}`, "filter=community")
      state = preflight()
      if (!state.some(item => item.id === id && item.enabled)) throw new Error(`${id}: enable not verified`)
    }
  }
  if (apply && state.some(row => !row.enabled)) throw new Error("Selected plugins not enabled")
  return [`${version}; restricted mode off`, ...theme, ...state.map(row => {
    const status = row.enabled ? "enabled" : row.installed ? "installed, disabled" : "not installed"
    return `${row.id}: ${status}${row.version ? ` (${row.version})` : ""}; ${row.conflict ?? "settings OK"}`
  })].join("\n")
}
