import assert from "node:assert/strict"
import { mock } from "bun:test"
import type { CliRenderer } from "@opentui/core"

const mode = process.argv[2]
const calls: { text: string; options: unknown }[] = []
const inert: unknown = new Proxy(() => {}, { apply: () => inert })
mock.module("@opentui/core", () => ({
  measureEditText: mode === "missing" ? undefined : (text: string, options: unknown) => {
    calls.push({ text, options })
    if (mode === "numeric") return text === "a" ? 1 : text === "invalid" ? NaN : 37
    if (mode === "nonfinite") return Infinity
    return inert
  },
}))
const { measureCellWidth } = await import("../../src/tui/measure")
let widthReads = 0
const renderer: Pick<CliRenderer, "widthMethod"> = { get widthMethod(): CliRenderer["widthMethod"] { widthReads++; return "unicode" } }
if (mode === "numeric") {
  assert.equal(measureCellWidth("native", renderer), 37)
  assert.deepEqual(calls.at(-1), { text: "native", options: { widthMethod: "unicode" } })
  assert.equal(measureCellWidth("invalid", renderer), 7)
  assert.equal(widthReads, 2)
} else {
  const savedWidth = Object.getOwnPropertyDescriptor(Bun, "stringWidth")!
  if (mode === "no-bun") Object.defineProperty(Bun, "stringWidth", { value: undefined })
  try {
    for (const [text, width] of [["", 0], ["ASCII", 5], ["\uE0B6", 1], ["\u2387", 1], ["\u2501", 1], ["\u4e2d\u6587", 4], ["\u{1f600}", 2], ["e\u0301", 1]] as const) {
      assert.equal(measureCellWidth(text, renderer), width, `${mode}: ${text}`)
    }
    assert.equal(widthReads, 0)
    assert.equal(calls.length, mode === "missing" ? 0 : 1)
  } finally {
    if (mode === "no-bun") Object.defineProperty(Bun, "stringWidth", savedWidth)
  }
}
console.log(`MEASURE_CELL_WIDTH_PASS: ${mode}`)
