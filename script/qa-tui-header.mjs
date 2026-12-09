import assert from "node:assert/strict"
import { cellStyle } from "./qa-tui-controls.mjs"

export function assertH2(screen, title, { singleRow, review, alert } = {}) {
  const lines = screen.split("\n")
  const nav = lines.findIndex((line) => /‹ All flows +✕/.test(line))
  assert.ok(nav >= 0, "H2 keeps navigation and outer close")
  const titleRow = nav + 1
  assert.ok(lines[titleRow].includes(title), "H2 title directly follows navigation")
  const metadataRow = lines.findIndex((line, index) => index >= titleRow && /━{6} \d+\/\d+/.test(line))
  assert.ok(metadataRow === titleRow || metadataRow === titleRow + 1, "H2 metadata stays on one row or the immediate fallback row")
  if (singleRow !== undefined) assert.equal(metadataRow === titleRow, singleRow, "H2 responsive row count")
  if (metadataRow === titleRow) {
    const beforeProgress = lines[titleRow].slice(0, lines[titleRow].indexOf("━━━━━━"))
    assert.equal(beforeProgress.length - beforeProgress.trimEnd().length, 2, "L2 title and progress have exactly two cells between them")
  }
  if (lines[metadataRow].includes("⎇")) {
    const rightEdge = lines[nav].indexOf("✕") + 2
    const capsuleEnd = lines[metadataRow].trimEnd().length
    assert.ok(rightEdge - capsuleEnd >= 0 && rightEdge - capsuleEnd <= 3, "L2 shared capsules stay at the right edge")
  }
  const header = lines.slice(titleRow, metadataRow + 1).join("\n")
  assert.doesNotMatch(header, /Flow ·|running ·|Awaiting review|models|gpt-|claude-/i)
  if (review) assert.ok(header.includes(review), "non-pending review remains in the header")
  if (alert) assert.match(lines[metadataRow + 1], alert, "actionable/failure alert is directly below H2")
  else assert.equal(lines[metadataRow + 1].trim(), "", "ordinary runs have no secondary doing/models row")
  return { header, titleRow, metadataRow }
}

export function assertC3(screen, ansi, title) {
  const line = screen.split("\n").find((line) => line.includes(title) && / · \d+\/\d+ · /.test(line))
  assert.ok(line, "C3 has a title, numeric count and activity on one row")
  assert.doesNotMatch(line, /Flow ·|running|━|ctrl\+x d/i)
  assert.match(line, /waiting \d+(?:s|m(?: \d+s)?)\s*$/)
  const titleStyle = cellStyle(ansi, `${title} ·`)
  const count = cellStyle(ansi, line.match(/\d+\/\d+/)[0])
  const clock = cellStyle(ansi, line.match(/waiting \d+(?:s|m(?: \d+s)?)/)[0])
  const action = cellStyle(ansi, "awaiting approval:")
  assert.ok(titleStyle.bold, "C3 title is bold")
  assert.notEqual(titleStyle.fg, count.fg, "C3 title and muted count have distinct hierarchy")
  assert.equal(count.fg, clock.fg, "C3 count and clock share muted color")
  assert.notEqual(action.fg, count.fg, "C3 blocking action carries semantic color")
  for (const style of [titleStyle, count, clock]) {
    assert.match(style.fg, /^\d+,\d+,\d+$/)
    const channels = style.fg.split(",").map(Number)
    assert.ok(Math.max(...channels) - Math.min(...channels) <= 20, "C3 non-action text is grayscale")
  }
}
