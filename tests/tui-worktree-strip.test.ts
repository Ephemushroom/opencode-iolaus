import { expect, test } from "bun:test"
import { rasterizeCapsule } from "../src/tui/capsule-raster"
import type { WorktreeBadge } from "../src/tui/homerepo-view"
import { buildRepoRows, worktreeStatusLayout } from "../src/tui/homerepo-view"
import type { RGB } from "../src/tui/model-icon"
import { rasterizeWorktreeIcon } from "../src/tui/worktree-icon"
import { createWorktreeStrip } from "../src/tui/worktree-strip"

const black: RGB = [0, 0, 0]
const white: RGB = [255, 255, 255]
const count = (text: string): WorktreeBadge => ({ kind: "file-diff", text })
const merge: WorktreeBadge = { kind: "merge", text: "" }
const link: WorktreeBadge = { kind: "link", text: "" }
const triple: WorktreeBadge[] = [link, { kind: "clipboard", text: "" }, count("2")]
const rows = [[count("4"), merge], [count("15"), merge], [count("5"), merge], [link, merge], triple]

test("status width follows the widest filtered group and leaves one clear cell before drift", () => {
  const binding = { scopeKind: "task" as const, scopeKey: "alerts", boundPath: "/wt/live", branch: "live", worktreeGitDir: "/repo/.git/worktrees/live", stale: false }
  const list = buildRepoRows({ mainRoot: "/repo", commonDir: "/repo/.git", containerDir: "/wt", staleBindings: [],
    worktrees: [4, 15, 5, 0, 2].map((dirtyCount, i) => ({
      path: `/wt/${i}`, role: "linked", dirtyCount, mergedInProd: i !== 4, bindings: i >= 3 ? [binding] : [],
      claims: i === 4 ? [{ plan: "deploy", status: "active", homeRoot: "/home" }] : [],
    })),
  })
  const { columns } = createWorktreeStrip(13, 34)
  const measure = (text: string) => Bun.stringWidth(text)
  const rail = worktreeStatusLayout(list, 13, measure, columns)
  expect(rail.width).toBe(8)
  expect([...rail.items.values()].map(item => item.pixelWidth)).toEqual([6, 6, 6, 3, 7])
  expect(rail.items.get(list[4])?.visible).toEqual(triple)
  expect(worktreeStatusLayout(list.slice(0, 4), 13, measure, columns).width).toBe(7)
  expect(worktreeStatusLayout([], 13, measure, columns).width).toBe(0)
  expect(worktreeStatusLayout(list, 13, measure).width).toBe(10)
  expect(worktreeStatusLayout(list, 6, measure).items.get(list[1])?.visible).toEqual([count("15")])
})

test("binding counts and unknown change markers are not lost when packed", () => {
  const strip = createWorktreeStrip(13, 34)
  for (const kind of ["link", "clipboard", "file-diff"] as const) {
    const label = (text: string) => strip.render([{ kind, text }, merge], black, [white, white], [75, 54, 28]).pixels
    expect(new Set(["2", "3", "?"].map(text => Buffer.from(label(text)).toString("base64"))).size).toBe(3)
  }
})

for (const cell of [13, 11, 12.75]) test(`strip preserves native ink at ${cell}px per cell`, () => {
  const strip = createWorktreeStrip(cell, 34)
  expect(strip.columns([])).toBe(0)
  if (cell === 13) expect(rows.map(strip.columns)).toEqual([6, 6, 6, 3, 7])
  for (const badges of rows) {
    const expected: number[] = []
    for (const { kind, text } of badges) {
      const width = Math.round(cell * (text ? text.length + 4 : 2))
      const raw = text ? rasterizeCapsule(text, "±", width, 34, black, white, white, white, "left")
        : rasterizeWorktreeIcon(kind, width, 34, black, white)
      const ink = Array.from({ length: width }, (_, x) => Math.max(...Array.from({ length: 34 }, (_, y) => raw[(y * width + x) * 4])))
      if (expected.length) expected.push(...Array(Math.round(cell / 2)).fill(0))
      expected.push(...ink.slice(ink.findIndex(v => v > 20), ink.findLastIndex(v => v > 20) + 1))
    }
    const { pixels, width, height } = strip.render(badges, black, badges.map(() => white), white)
    expect(width).toBe(Math.round(Math.ceil(expected.length / cell) * cell))
    expect(height).toBe(34)
    while (expected.length < width) expected.push(0)
    expect(Array.from({ length: width }, (_, x) => Math.max(...Array.from({ length: height }, (_, y) => pixels[(y * width + x) * 4])))).toEqual(expected)
  }
})

test("cached masks repaint on selection and survive count churn", () => {
  const strip = createWorktreeStrip(13, 34)
  const surface: RGB = [21, 37, 58]
  const colors: RGB[] = [[251, 212, 101], [73, 233, 163], [212, 218, 255]]
  const pill: RGB = [47, 65, 94]
  const selected = () => strip.render(triple, surface, colors, pill).pixels
  const first = selected()
  const palette = new Set<string>()
  for (let i = 0; i < first.length; i += 4) palette.add(first.subarray(i, i + 4).join())
  for (const rgb of [surface, ...colors, pill]) expect(palette.has([...rgb, 255].join())).toBe(true)
  expect(first.every((v, i) => i % 4 !== 3 || v === 255)).toBe(true)
  expect(strip.render(triple, black, [white, white, white], white).pixels).not.toEqual(first)
  expect(selected()).toEqual(first)
  for (let i = 10; i < 150; i++) strip.columns([count(String(i))])
  expect(selected()).toEqual(first)
})
