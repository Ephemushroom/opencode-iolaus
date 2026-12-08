import assert from "node:assert/strict"

export function cellStyle(ansi, label, offset = 0) {
  let fg = "default", bg = "default", bold = false, strikethrough = false
  for (const raw of ansi.split("\n")) {
    let text = ""
    const cells = []
    for (const part of raw.split(/(\x1b\[[0-9;:]*m)/)) {
      if (part.startsWith("\x1b[")) {
        const codes = part.slice(2, -1).split(/[;:]/).map(Number)
        for (let index = 0; index < codes.length; index++) {
          if (codes[index] === 0) { fg = "default"; bg = "default"; bold = false; strikethrough = false }
          else if (codes[index] === 1) bold = true
          else if (codes[index] === 9) strikethrough = true
          else if (codes[index] === 29) strikethrough = false
          else if (codes[index] === 22) bold = false
          else if (codes[index] === 39) fg = "default"
          else if (codes[index] === 49) bg = "default"
          else if (codes[index] === 38 && codes[index + 1] === 2) { fg = codes.slice(index + 2, index + 5).join(","); index += 4 }
          else if (codes[index] === 48 && codes[index + 1] === 2) { bg = codes.slice(index + 2, index + 5).join(","); index += 4 }
        }
      } else for (const char of part) { text += char; cells.push({ fg, bg, bold, strikethrough }) }
    }
    const at = text.indexOf(label)
    if (at >= 0) return cells[[...text.slice(0, at)].length + offset]
  }
  throw new Error(`${label} is not on the screen`)
}

export function contrast(first, second) {
  const luminance = (rgb) => {
    assert.match(rgb, /^\d+,\d+,\d+$/)
    const values = rgb.split(",").map((value) => Number(value) / 255).map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722
  }
  const left = luminance(first), right = luminance(second)
  return (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05)
}

export function assertNeutralHover(idle, hover, error) {
  assert.ok(contrast(hover.bg, idle.bg) >= 1.05, "collapse hover visibly differs from idle")
  assert.ok(contrast(hover.fg, hover.bg) >= 4.5, "collapse hover meets AA")
  assert.notEqual(hover.fg, error.fg, "collapse hover is not the error foreground")
  assert.notEqual(hover.bg, error.bg, "collapse hover is not the error background")
}

export function assertFilterPills(ansi, active) {
  const starts = { All: 0, Flows: 6, Calls: 14 }
  const styleAt = (label, offset = 1) => cellStyle(ansi, " All   Flows   Calls ", starts[label] + offset)
  for (const label of ["All", "Flows", "Calls"]) {
    const style = styleAt(label)
    assert.equal(style.bold, label === active)
    for (const offset of [0, label.length + 1]) assert.deepEqual(styleAt(label, offset), style, "pill padding shares its style")
    if (label === active) {
      assert.ok(contrast(style.fg, style.bg) >= 4.5)
      const other = styleAt(label === "All" ? "Flows" : "All")
      assert.notEqual(style.bg, other.bg, "active filter uses inverted background")
    }
  }
  assert.doesNotMatch(ansi, /\[(?:All|Flows|Calls)\]/)
}
