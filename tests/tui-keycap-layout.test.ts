import { expect, test } from "bun:test"
import { approvalHint, fitHints, pageHint, selectHint, shortcutKeys, type Hint } from "../src/tui/keycap-layout"

const measure = (text: string) => Bun.stringWidth(text)

test("shortcuts keep chords whole and separate sequential keys, or disappear as a unit", () => {
  expect(shortcutKeys("  ctrl+x   d ", 12, measure)).toEqual(["ctrl+x", "d"])
  expect(shortcutKeys("ctrl+x d", 11, measure)).toEqual([])
  expect(shortcutKeys("alt+中", 8, measure)).toEqual(["alt+中"])
  expect(shortcutKeys("alt+中", 7, measure)).toEqual([])
  expect(shortcutKeys("", 40, measure)).toEqual([])
})

test("preserve open before navigation, and actions before aliases", () => {
  const open = { keys: ["Enter"], aliases: [["o"]], action: "open", priority: 1 }
  const hints = [selectHint(), open, { keys: ["f"], action: "filter", priority: 3 }, pageHint()]
  const fit = (width: number) => fitHints(hints, width, measure, "close").groups
  expect(fit(25).map(h => h.action)).toEqual(["open"])
  expect(fit(40).map(h => h.action)).toEqual(["select", "open"])
  expect(fit(50).flatMap(h => h.aliases)).toEqual([])
  expect(fit(120).flatMap(h => h.aliases)).toEqual([["j", "k"], ["o"]])
})

test("never split decisions, aliases, or the current Escape target across width changes", () => {
  const hints = [selectHint("node"), approvalHint, pageHint()]
  const caps = (keys: string[]) => keys.map(key => ` ${key} `).join("")
  const group = (h: Hint) => [h.keys, ...h.aliases ?? []].map(caps).join(" / ") + (h.action ? ` ${h.action}` : "")
  for (let width = 0; width <= 160; width++) {
    const { groups, end } = fitHints(hints, width, measure, "close details")
    const actions = groups.map(h => h.action)
    expect(actions.includes("approve")).toBe(actions.includes("reject"))
    expect(actions.includes("approve")).toBe(width >= 44)
    expect(end?.action).toBe(width >= 19 ? "close details" : width >= 5 ? "" : undefined)
    const rendered = [...groups, ...end ? [end] : []].map(group).join("  ")
    expect(measure(rendered)).toBeLessThanOrEqual(width)
  }
})
