import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { desktopFiles, localPackage } from "./desktop-package"

const root = process.cwd()
const packageFiles = ["dist/index.js", "dist/model-worker.js", "dist/prompts.js", "dist/tui.js", "dist/workspace.js", "dist/package.json", "dist/gui", "README.md", "LICENSE.md", "NOTICE.md"]
const entrypoints = { ".": "./dist/index.js", "./prompts": "./dist/prompts.js", "./tui": "./dist/tui.js", "./gui-experimental": "./dist/gui/plugin.toml" }
const requiredExports = [
  "AGENT_NAMES", "CATEGORY_NAMES", "MODE_NAMES", "PRIMARY_AGENTS", "agentID", "agentName",
  "categoryID", "categoryName", "explicitMode", "modeMarker", "renderAgent", "renderCategory",
  "renderMode", "bindNative", "resolveVariant",
]
const hostSingletons = ["@opencode/plugin", "@opentui/core", "@opentui/solid", "solid-js", "effect"]
const singletonFor = (path: string) => hostSingletons.find((name) =>
  path === name || path.startsWith(`${name}/`) || path.includes(`/node_modules/${name}/`) || path.startsWith(`node_modules/${name}/`))

for (const file of [...packageFiles, "dist/metafile.json"]) {
  if (!existsSync(join(root, file))) throw new Error(`Missing package file: ${file}`)
}
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
assert.deepEqual([...pkg.files].sort(), [...packageFiles].sort(), "Unexpected package files allowlist")
assert.deepEqual(pkg.exports, entrypoints, "Unexpected public package entrypoints")
assert.equal(pkg.main, entrypoints["."], "Unexpected main entrypoint")
assert.deepEqual(pkg.bin, { "iolaus-workspace": "./dist/workspace.js" })
assert.deepEqual(JSON.parse(readFileSync("dist/package.json", "utf8")), localPackage, "Invalid local dist exports")
const gui = desktopFiles("dist/gui")
assert.deepEqual(gui, desktopFiles("gui"), "Unexpected or missing Desktop assets; check stale build outputs")
// OpenCode 2.6.6 serves the entire folder to Web and remote Desktop clients.
assert.ok(gui.length <= 512, "Remote GUI bundle exceeds 512 files")
let guiBytes = 0
for (const file of gui) {
  const data = readFileSync(join("dist/gui", file))
  assert.ok(data.length < 2 * 1024 * 1024 && data.equals(readFileSync(join("gui", file))), `Invalid Desktop asset: ${file}`)
  guiBytes += data.length
}
assert.ok(guiBytes <= 16 * 1024 * 1024, "Remote GUI bundle exceeds 16 MiB")
const desktop = Bun.TOML.parse(readFileSync(entrypoints["./gui-experimental"], "utf8")) as Record<string, unknown>
assert.equal(desktop.id, "iolaus")
assert.equal(desktop.contract, "1.22")
assert.deepEqual(desktop.capabilities, ["server-rpc"], "Unexpected Desktop permissions")
assert.ok(typeof desktop.entry === "string" && gui.includes(desktop.entry) && /\.[jt]sx?$/.test(desktop.entry), "Missing Desktop entry")

type BuildImport = { path: string; external?: boolean }
type BuildMetadata = {
  inputs: Record<string, { imports: BuildImport[] }>
  outputs: Record<string, { inputs: Record<string, unknown>; imports: BuildImport[]; entryPoint: string }>
}
const metadataText = readFileSync(join(root, "dist/metafile.json"), "utf8")
assert.ok(!metadataText.includes("reference/"), "Reference source entered the build graph")
const metadata: BuildMetadata[] = JSON.parse(metadataText)
assert.ok(Array.isArray(metadata) && metadata.length === 5, "Expected five build metadata records")
const outputs = metadata.flatMap((build) => Object.entries(build.outputs))
assert.deepEqual(outputs.map(([path]) => path.replace(/^\.\//, "")).sort(), ["index.js", "model-worker.js", "prompts.js", "tui.js", "workspace.js"], "Unexpected build outputs")
const expectedSources: Record<string, string> = { "index.js": "src/index.ts", "model-worker.js": "src/verify/model/worker.ts", "prompts.js": "src/prompts/index.ts", "tui.js": "src/tui.tsx", "workspace.js": "src/workspace/cli.ts" }
const externalSingletons = new Set<string>()
for (const build of metadata) {
  for (const path of Object.keys(build.inputs)) {
    assert.ok(!singletonFor(path), `Host singleton bundled as build input: ${path}`)
  }
  for (const [path, output] of Object.entries(build.outputs)) {
    assert.equal(output.entryPoint, expectedSources[path.replace(/^\.\//, "")], `Unexpected source entrypoint: ${path}`)
    for (const input of Object.keys(output.inputs)) {
      assert.ok(!singletonFor(input), `Host singleton bundled into ${path}: ${input}`)
    }
  }
  for (const entry of [...Object.values(build.inputs), ...Object.values(build.outputs)]) {
    for (const imported of entry.imports) {
      const singleton = singletonFor(imported.path)
      if (!singleton) continue
      assert.equal(imported.external, true, `Host singleton import is not external: ${imported.path}`)
      externalSingletons.add(singleton)
    }
  }
}
assert.deepEqual([...externalSingletons].sort(), [...hostSingletons].sort(), "Missing host-singleton external imports")

const forbidden = ["reference/", "omo-opencode2", "omo-0p3nc0d32", "task-tools"]
const distFiles = existsSync(join(root, "dist")) ? readdirSync(join(root, "dist"), { recursive: true }) : []
for (const file of distFiles) {
  if (typeof file !== "string" || !file.endsWith(".js")) continue
  const text = readFileSync(join(root, "dist", file), "utf8")
  for (const token of forbidden) if (text.includes(token)) throw new Error(`Forbidden reference token in dist/${file}: ${token}`)
  if (/iolaus_dag(?![_a-z0-9])/i.test(text)) throw new Error(`Retired tool name iolaus_dag in dist/${file}`)
}

const prompts = await import(pathToFileURL(join(root, "dist/prompts.js")).href)
const tuiImports = new Bun.Transpiler({ loader: "js" }).scanImports(readFileSync(join(root, "dist/tui.js"), "utf8")).map((entry) => entry.path)
assert.ok(tuiImports.includes("@opencode/plugin/rpc"), "TUI RPC must use the compat-safe subpath")
assert.ok(!tuiImports.some((path) => path === "@opencode/plugin" || path === "effect" || path.startsWith("effect/")), "TUI must not load the Effect-backed plugin barrel")
for (const name of requiredExports) assert.ok(Object.hasOwn(prompts, name), `Missing public prompt export: ${name}`)
console.log(JSON.stringify({ packageFiles, entrypoints, promptExports: requiredExports, hostSingletons, verdict: "PASS" }, null, 2))
