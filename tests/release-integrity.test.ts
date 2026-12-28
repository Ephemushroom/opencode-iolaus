import { expect, test } from "bun:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { localPackage } from "../script/desktop-package"
import * as prompts from "../src/prompts"

const root = resolve(import.meta.dir, "..")
const checker = join(root, "script/check-package.ts")
const packageJSON = readFileSync(join(root, "package.json"), "utf8")
const singletons = ["@opencode/plugin", "@opentui/core", "@opentui/solid", "solid-js", "effect"]

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "iolaus-package-check-"))
  mkdirSync(join(directory, "dist"))
  const files: Record<string, string> = {
    "package.json": packageJSON,
    "dist/package.json": JSON.stringify(localPackage),
    "README.md": "readme", "LICENSE.md": "license", "NOTICE.md": "notice",
    "dist/index.js": 'export default {}; const metadataKey = "iolaus_dag_run"',
    "dist/workspace.js": '#!/usr/bin/env node\n',
    "dist/model-worker.js": "self.onmessage = () => {}",
    "dist/tui.js": 'import { Rpc } from "@opencode/plugin/rpc"; export default {}',
    "dist/prompts.js": Object.keys(prompts).map((name) => `export const ${name} = true`).join("\n"),
  }
  for (const dir of ["gui", "dist/gui"]) {
    files[`${dir}/plugin.toml`] = 'id="iolaus"\nentry="init.ts"\ncontract="1.22"\ncapabilities=["server-rpc"]\n'
    files[`${dir}/init.ts`] = 'export default {}'
  }
  const metadata = [
    ["index.js", "src/index.ts"], ["prompts.js", "src/prompts/index.ts"], ["tui.js", "src/tui.tsx"],
    ["workspace.js", "src/workspace/cli.ts"],
    ["model-worker.js", "src/verify/model/worker.ts"],
  ].map(([output, source]) => ({
    inputs: { [source]: { imports: singletons.map((path) => ({ path, external: true })) } },
    outputs: { [`./${output}`]: { entryPoint: source, inputs: { [source]: { bytesInOutput: 1 } }, imports: [] } },
  }))
  files["dist/metafile.json"] = JSON.stringify(metadata)
  return { directory, files, metadata }
}

function check(mutate?: (value: ReturnType<typeof fixture>) => void) {
  const value = fixture()
  try {
    mutate?.(value)
    for (const [path, content] of Object.entries(value.files)) {
      mkdirSync(dirname(join(value.directory, path)), { recursive: true })
      writeFileSync(join(value.directory, path), content)
    }
    return execFileSync(process.execPath, [checker], { cwd: value.directory, encoding: "utf8", stdio: "pipe" })
  } finally {
    rmSync(value.directory, { recursive: true, force: true })
  }
}

test("release checker accepts the public surface and retained metadata key prefix", () => {
  expect(JSON.parse(check()).verdict).toBe("PASS")
})

test("published TUI entrypoint exposes only default", () => {
  const output = execFileSync(process.execPath, ["-e", 'console.log(JSON.stringify(Object.keys(await import("./dist/tui.js"))))'], { cwd: root, encoding: "utf8" })
  expect(JSON.parse(output)).toEqual(["default"])
})

test("release checker enforces compat-safe TUI imports", () => {
  expect(() => check(({ files }) => { files["dist/tui.js"] = "export default {}" })).toThrow("TUI RPC must use the compat-safe subpath")
  for (const path of ["@opencode/plugin", "effect", "effect/Effect"]) {
    expect(() => check(({ files }) => { files["dist/tui.js"] += `\nimport ${JSON.stringify(path)}` })).toThrow("TUI must not load the Effect-backed plugin barrel")
  }
})

test("Desktop package rejects permission drift, missing source, stale assets and broken local exports", () => {
  expect(() => check(({ files }) => {
    for (const dir of ["gui", "dist/gui"]) files[`${dir}/plugin.toml`] = files[`${dir}/plugin.toml`].replace("server-rpc", "server-write")
  })).toThrow("Unexpected Desktop permissions")
  expect(() => check(({ files }) => { delete files["dist/gui/init.ts"] })).toThrow("Unexpected or missing Desktop assets")
  expect(() => check(({ files }) => { files["dist/gui/retired.ts"] = "" })).toThrow("Unexpected or missing Desktop assets")
  expect(() => check(({ files }) => { files["dist/package.json"] = "{}" })).toThrow("Invalid local dist exports")
})

for (const path of [...JSON.parse(packageJSON).files, "dist/metafile.json"]) {
  test(`release checker rejects missing ${path}`, () => {
    expect(() => check(({ files }) => {
      for (const name of Object.keys(files)) if (name === path || name.startsWith(path + "/")) delete files[name]
    })).toThrow(`Missing package file: ${path}`)
  })
}

for (const singleton of singletons) {
  test(`release checker rejects bundled ${singleton}`, () => {
    expect(() => check(({ files, metadata }) => {
      metadata[0].inputs[`node_modules/.bun/store/node_modules/${singleton}/index.js`] = { imports: [] }
      files["dist/metafile.json"] = JSON.stringify(metadata)
    })).toThrow("Host singleton bundled as build input")
  })
}

for (const token of ["reference/", "omo-opencode2", "omo-0p3nc0d32", "task-tools", "iolaus_dag"]) {
  test(`release checker rejects forbidden bundle token ${token}`, () => {
    expect(() => check(({ files }) => { files["dist/tui.js"] += `\nconst retired = ${JSON.stringify(token)}` })).toThrow(token)
  })
}

test("release checker rejects missing exports, leaked package paths and invalid build metadata", () => {
  expect(() => check(({ files }) => { files["dist/prompts.js"] = "export const renderAgent = true" })).toThrow("Missing public prompt export")
  for (const path of ["reference/archive.js", "packages/internal.js"]) {
    expect(() => check(({ files }) => {
      const pkg = JSON.parse(files["package.json"])
      pkg.files.push(path)
      files["package.json"] = JSON.stringify(pkg)
    })).toThrow("Unexpected package files allowlist")
    expect(() => check(({ files }) => {
      const pkg = JSON.parse(files["package.json"])
      pkg.exports["./internal"] = `./${path}`
      files["package.json"] = JSON.stringify(pkg)
    })).toThrow("Unexpected public package entrypoints")
  }
  expect(() => check(({ files }) => { files["dist/metafile.json"] = "[]" })).toThrow("Expected five build metadata records")
  expect(() => check(({ files, metadata }) => {
    metadata[0].inputs["reference/archive.ts"] = { imports: [] }
    files["dist/metafile.json"] = JSON.stringify(metadata)
  })).toThrow("Reference source entered the build graph")
  expect(() => check(({ files, metadata }) => {
    metadata[0].inputs["src/index.ts"].imports[0].external = false
    files["dist/metafile.json"] = JSON.stringify(metadata)
  })).toThrow("Host singleton import is not external")
  expect(() => check(({ files, metadata }) => {
    metadata[0].outputs = {}
    files["dist/metafile.json"] = JSON.stringify(metadata)
  })).toThrow("Unexpected build outputs")
})

test("steering QA version sanity accepts supported branding and rejects incompatible hosts", () => {
  const source = readFileSync(join(root, "script/qa-flow-steering.mjs"), "utf8")
  const start = source.indexOf("  sdk = ")
  const end = source.indexOf("  server = spawn", start)
  expect(start).toBeGreaterThan(0)
  expect(end).toBeGreaterThan(start)
  const checkVersion = new Function("version", "root", "readFileSync", "join", "assert", `let sdk;\n${source.slice(start, end)}`)
  const sdk = JSON.parse(packageJSON).devDependencies["@opencode/plugin"]
  const [major, minor, patch] = sdk.split(".").map(Number)
  for (const version of [`opencode v${sdk}`, `0p3nc0d3 v${sdk}`, `opencode v${major}.${minor}.${patch + 1}`, `opencode v${major}.${minor + 1}.0`]) {
    expect(() => checkVersion(version, root, readFileSync, join, assert)).not.toThrow()
  }
  const older = patch ? `${major}.${minor}.${patch - 1}` : `${major}.${minor - 1}.99`
  for (const version of [`opencode v${older}`, `opencode v${major - 1}.9.0`, `opencode v${major + 1}.0.0`, "unversioned"]) {
    expect(() => checkVersion(version, root, readFileSync, join, assert)).toThrow()
  }
})
