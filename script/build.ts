import { copyFile, mkdir, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { desktopFiles, localPackage } from "./desktop-package"
import solidPlugin from "@opentui/solid/bun-plugin"

await mkdir("dist", { recursive: true })
const metadata = []
for (const [entry, output] of [["./src/index.ts", "index.js"], ["./src/verify/model/worker.ts", "model-worker.js"], ["./src/prompts/index.ts", "prompts.js"], ["./src/tui.tsx", "tui.js"], ["./src/workspace/cli.ts", "workspace.js"]]) {
  const result = await Bun.build({
    entrypoints: [entry],
    outdir: "dist",
    naming: output,
    target: "node",
    format: "esm",
    external: ["@opencode/plugin", "@opencode/plugin/*", "@opentui/core", "@opentui/core/*", "@opentui/solid", "solid-js", "solid-js/*", "effect", "effect/*"],
    packages: "bundle",
    loader: { ".md": "text" },
    plugins: entry.endsWith(".tsx") ? [solidPlugin] : [],
    metafile: true,
  })
  if (!result.success) throw new AggregateError(result.logs, "Iolaus build failed")
  metadata.push(result.metafile)
}
await writeFile("dist/metafile.json", JSON.stringify(metadata, null, 2))
// The manifest directory is a trust boundary. Keep server/TUI bundles out of the
// Desktop loader's source scan even when users point OpenCode directly at dist/.
for (const file of desktopFiles("gui")) {
  const target = join("dist/gui", file)
  await mkdir(dirname(target), { recursive: true })
  await copyFile(join("gui", file), target)
}
await writeFile("dist/package.json", JSON.stringify(localPackage, null, 2) + "\n")
console.log("Built Iolaus server, TUI, Desktop, prompts and workspace CLI.")
