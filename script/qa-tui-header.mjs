import assert from "node:assert/strict"
import { cellStyle, contrast } from "./qa-tui-controls.mjs"

export function assertH2(screen, title, { singleRow, review, alert } = {}) {
  const lines = screen.split("\n")
  const nav = lines.findIndex((line) => /‹ All flows[\uE0B4 ]+✕/.test(line))
  assert.ok(nav >= 0, "H2 keeps navigation and outer close")
  const divider = /─{20,}/.exec(lines[nav + 1])
  assert.ok(divider, "H2 divider directly follows navigation")
  const titleRow = nav + 2
  assert.ok(lines[titleRow].includes(title), "H2 title directly follows the divider")
  assert.match(lines[titleRow], /◈ Flow|↳ Calls/, "H2 title carries the K1 kind capsule")
  const content = (index) => lines[index].slice(divider.index, divider.index + divider[0].length)
  const metadataRow = [titleRow, titleRow + 1].find((index) => /\d+\/\d+[\uE0B4 ]*$/.test(content(index)))
  assert.ok(metadataRow === titleRow || metadataRow === titleRow + 1, "H2 metadata stays on one row or the immediate fallback row")
  if (singleRow !== undefined) assert.equal(metadataRow === titleRow, singleRow, "H2 responsive row count")
  const metadata = content(metadataRow)
  assert.match(metadata, /\d+[smh]\b.*\d+\/\d+[\uE0B4 ]{0,3}$/, "duration precedes right-aligned progress")
  const header = Array.from({ length: metadataRow - titleRow + 1 }, (_, i) => content(titleRow + i)).join("\n")
  assert.doesNotMatch(header, /Flow ·|Calls ·|running ·|done in|Awaiting review|models|gpt-|claude-/i)
  if (review) assert.ok(content(titleRow).split(title)[0].includes(review), "review is grouped with kind before the title")
  // The terminal capture includes sidebar content outside the dialog's divider.
  const secondary = lines[metadataRow + 1].slice(divider.index, divider.index + divider[0].length)
  if (alert) assert.match(secondary, alert, "actionable/failure alert is directly below H2")
  else assert.equal(secondary.trim(), "", "ordinary runs have no secondary doing/models row")
  return { header, titleRow, metadataRow }
}

export function assertC2(screen, ansi, title) {
  const line = screen.split("\n").find((line) => line.includes(title) && /[▶⏸?] \d+\/\d+/.test(line))
  assert.ok(line, "C2 has kind, title, semantic progress and clock on one row")
  assert.match(line, /◈ Flow|↳ Calls/)
  assert.doesNotMatch(line, /Flow ·|running|━|ctrl\+x d/i)
  assert.match(line, /waiting \d+(?:s|m(?: \d+s)?) +⏸ \d+\/\d+\s*$/)
  const titleStyle = cellStyle(ansi, title)
  const count = cellStyle(ansi, line.match(/\d+\/\d+/)[0])
  const clock = cellStyle(ansi, line.match(/waiting \d+(?:s|m(?: \d+s)?)/)[0])
  assert.ok(titleStyle.bold, "C2 title is bold")
  assert.ok(contrast(count.fg, count.bg) >= 4.5, "P1 progress meets AA")
  assert.notEqual(count.bg, clock.bg, "P1 progress uses a tinted capsule")
  for (const style of [titleStyle, clock]) {
    assert.match(style.fg, /^\d+,\d+,\d+$/)
    const channels = style.fg.split(",").map(Number)
    assert.ok(Math.max(...channels) - Math.min(...channels) <= 20, "C2 title and clock remain neutral")
  }
}
