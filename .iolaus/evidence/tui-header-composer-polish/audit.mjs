import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { join, resolve } from "node:path"
import { assertC3, assertH2 } from "../../../script/qa-tui-header.mjs"
import { cellStyle } from "../../../script/qa-tui-controls.mjs"

const evidence = fileURLToPath(new URL(".", import.meta.url))
const root = resolve(evidence, "../../..")
const suites = ["qa-tui-dark", "qa-tui-light", "qa-tui-responsive", "qa-home-repo", "qa-dag-recover"]
const inventory = []
const colors = []
const read = (suite, name) => readFileSync(join(evidence, suite, name), "utf8")
for (const suite of suites) {
  assert.equal(JSON.parse(read(suite, "receipt.json")).verdict, "PASS")
  for (const name of readdirSync(join(evidence, suite)).filter((name) => name.endsWith(".txt")).sort()) {
    const screen = read(suite, name)
    assert.ok(screen.trim(), `${suite}/${name}: empty capture`)
    assert.ok(!screen.includes("\ufffd"), `${suite}/${name}: replacement character`)
    const lines = screen.split("\n")
    const navigation = lines.findIndex((line) => line.includes("‹ All flows"))
    const header = navigation < 0 ? [] : lines.slice(navigation + 1, navigation + 3)
    const metadata = header.findIndex((line) => /━{6} \d+\/\d+/.test(line))
    if (metadata >= 0) {
      assert.doesNotMatch(header.slice(0, metadata + 1).join("\n"), /Flow ·|running ·|Awaiting review|models|gpt-|claude-/i)
      assert.equal((lines[navigation].match(/✕/g) ?? []).length, 1, `${suite}/${name}: duplicate close control`)
    }
    const composer = lines.filter((line) => / · \d+\/\d+ · /.test(line) && !/[│┃]/.test(line))
    for (const line of composer) assert.doesNotMatch(line, /Flow ·|running|━|ctrl\+x d/i)
    inventory.push({ file: `${suite}/${name}`, rows: lines.length - 1, header: metadata < 0 ? [] : header.slice(0, metadata + 1).map((line) => line.trim()), composer: composer.map((line) => line.trim()) })
  }
}
for (const suite of ["qa-tui-dark", "qa-tui-light"]) {
  const title = "plan-review: IOLAUS_TUI_TASK"
  assertH2(read(suite, "02-dialog-while-running.txt"), title, { singleRow: true })
  assertH2(read(suite, "02-graph-reviewing.txt"), title, { singleRow: true, review: "Reviewing 1/3" })
  const gate = read(suite, "03-dag-dialog-graph.txt")
  assertH2(gate, title, { singleRow: true, review: "Review passed 2/3", alert: /Awaiting approval: approve · Approve the plan/ })
  assert.match(gate, /4\/6 · gen 2 · waiting approval/)
  for (const name of ["03-narrow-composer-status", "03-manual-hidden-sidebar"]) {
    const ansi = read(suite, `${name}.ansi`)
    assertC3(read(suite, `${name}.txt`), ansi, title)
    const clock = read(suite, `${name}.txt`).match(/waiting \d+(?:s|m(?: \d+s)?)/)[0]
    colors.push({ suite, screen: name, title: cellStyle(ansi, `${title} ·`), count: cellStyle(ansi, "4/6"), action: cellStyle(ansi, "awaiting approval:"), clock: cellStyle(ansi, clock) })
  }
}
for (const [name, singleRow, capsule] of [["tui-shared-header", true, true], ["tui-shared-narrow", false, true], ["tui-shared-tight", false, false]]) {
  const screen = read("qa-home-repo", `${name}.txt`)
  const result = assertH2(screen, "Shared worktree header", { singleRow, review: "Review passed", alert: /Awaiting approval: accept/ })
  assert.equal(result.header.includes("⎇"), capsule)
}
assertC3(read("qa-home-repo", "tui-composer-shared-wide.txt"), read("qa-home-repo", "tui-composer-shared-wide.ansi"), "Shared worktree header")
const before = readFileSync(join(evidence, "build-sha256.txt"), "utf8").trim().split("\n")
const hashes = Object.fromEntries(before.map((line) => {
  const [expected, path] = line.split(/\s+/)
  const actual = createHash("sha256").update(readFileSync(join(root, path))).digest("hex")
  assert.equal(actual, expected, `Build changed during QA: ${path}`)
  return [path, actual]
}))
const result = { verdict: "PASS", screenCount: inventory.length, hashes, colors, inventory }
writeFileSync(join(evidence, "screen-audit.json"), `${JSON.stringify(result, null, 2)}\n`)
console.log(JSON.stringify({ verdict: result.verdict, screenCount: result.screenCount, colors }, null, 2))
