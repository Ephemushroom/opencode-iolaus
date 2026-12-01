import { describe, expect, test } from "bun:test"
import { SPLIT_GAP, SPLIT_MIN_WIDTH, adaptiveCardWidth, detailLayout, dialogBodyHeight, revealScroll } from "../src/tui/layout"

describe("dialog breathing room height", () => {
  test("normal terminals keep at least 8 total margin rows (4+ top and bottom) and cap total height near 80%", () => {
    for (const [terminalHeight, chromeRows] of [
      [30, 9],
      [30, 6],
      [40, 9],
      [45, 9],
      [45, 6],
      [50, 9],
      [60, 6],
    ] as const) {
      const body = dialogBodyHeight(terminalHeight, chromeRows)
      const total = body + chromeRows
      const margin = terminalHeight - total
      expect(body).toBeGreaterThanOrEqual(4)
      expect(margin).toBeGreaterThanOrEqual(8)
      expect(total / terminalHeight).toBeLessThanOrEqual(0.81)
    }
    expect(dialogBodyHeight(45, 10)).toBe(26)
    expect(dialogBodyHeight(45, 7)).toBe(29)
    expect(dialogBodyHeight(30, 10)).toBe(12)
    expect(dialogBodyHeight(30, 7)).toBe(15)
  })

  test("short terminals scale margin gently and always keep at least 4 body rows", () => {
    expect(dialogBodyHeight(24, 10)).toBe(12)
    expect(dialogBodyHeight(24, 7)).toBe(15)
    expect(dialogBodyHeight(20, 10)).toBe(8)
    expect(dialogBodyHeight(12, 10)).toBe(4)
    expect(dialogBodyHeight(0, 10)).toBe(4)
  })
})

describe("responsive detail layout", () => {
  test("closed details keep full width for the graph regardless of screen width", () => {
    for (const width of [60, 76, 91, 92, 114, 160]) {
      expect(detailLayout(width, false)).toEqual({ mode: "graph", graphWidth: width, detailWidth: 0 })
    }
  })

  test("open details split side-by-side at or above 92 columns and switch to a full-width page below 92", () => {
    expect(detailLayout(76, true)).toEqual({ mode: "page", graphWidth: 0, detailWidth: 76 })
    expect(detailLayout(SPLIT_MIN_WIDTH - 1, true)).toEqual({ mode: "page", graphWidth: 0, detailWidth: SPLIT_MIN_WIDTH - 1 })

    for (const width of [SPLIT_MIN_WIDTH, 96, 114, 140, 180]) {
      const layout = detailLayout(width, true)
      expect(layout.mode).toBe("split")
      expect(layout.graphWidth).toBeGreaterThanOrEqual(34)
      expect(layout.detailWidth).toBeGreaterThan(layout.graphWidth)
      expect(layout.graphWidth + SPLIT_GAP + layout.detailWidth).toBe(width)
    }
    expect(detailLayout(114, true)).toEqual({ mode: "split", graphWidth: 51, detailWidth: 62 })
    expect(detailLayout(96, true)).toEqual({ mode: "split", graphWidth: 43, detailWidth: 52 })
  })
})

describe("adaptive card width", () => {
  test("single-column and two-column flows expand up to generous caps while wide waves stay compact", () => {
    expect(adaptiveCardWidth(114, 1)).toBe(44)
    expect(adaptiveCardWidth(50, 1)).toBe(44)
    expect(adaptiveCardWidth(30, 1)).toBe(30)
    expect(adaptiveCardWidth(18, 1)).toBe(18)

    expect(adaptiveCardWidth(114, 2)).toBe(38)
    expect(adaptiveCardWidth(76, 2)).toBe(37)
    expect(adaptiveCardWidth(51, 2)).toBe(25)
    expect(adaptiveCardWidth(43, 2)).toBe(24)
    expect(adaptiveCardWidth(20, 2)).toBe(20)

    expect(adaptiveCardWidth(114, 3)).toBe(30)
    expect(adaptiveCardWidth(90, 7)).toBe(30)
    expect(adaptiveCardWidth(89, 3)).toBe(26)
    expect(adaptiveCardWidth(51, 7)).toBe(26)
    expect(adaptiveCardWidth(20, 3)).toBe(20)
  })

  test("card width never exceeds the available graph width", () => {
    for (const graphWidth of [1, 10, 18, 24, 34, 51, 76, 90, 114, 160]) {
      for (const maxWaveCount of [1, 2, 3, 7]) {
        const width = adaptiveCardWidth(graphWidth, maxWaveCount)
        expect(width).toBeGreaterThanOrEqual(1)
        expect(width).toBeLessThanOrEqual(graphWidth)
      }
    }
  })
})

describe("selected card reveal", () => {
  test("a visible card leaves the scroll position alone", () => {
    expect(revealScroll(0, 0, 5, 18)).toBe(0)
    expect(revealScroll(6, 12, 5, 18)).toBe(6)
  })

  test("a card below the viewport scrolls the minimum distance to its bottom edge", () => {
    // 160x45 QA layout: third wave row (top at 12 rows) inside a 16-row viewport.
    expect(revealScroll(0, 12, 5, 16)).toBe(1)
    expect(revealScroll(3, 20, 5, 16)).toBe(12)
  })

  test("a card above the viewport scrolls back to its top edge", () => {
    expect(revealScroll(12, -12, 5, 16)).toBe(0)
    expect(revealScroll(7, -2, 5, 16)).toBe(5)
  })

  test("a card as tall as the viewport is top-aligned instead of left where it is", () => {
    // 160x24 QA layout: the graph pane is 5 rows and so is a card. OpenTUI's scrollChildIntoView returns 0 here.
    expect(revealScroll(6, 6, 5, 5)).toBe(12)
    expect(revealScroll(0, 12, 5, 5)).toBe(12)
    expect(revealScroll(12, 0, 5, 5)).toBe(12)
    expect(revealScroll(0, 3, 8, 5)).toBe(3)
  })

  test("the reveal is a fixed point once the card is in view", () => {
    for (const viewport of [5, 6, 11, 16, 18]) {
      for (const childTop of [-20, -5, 0, 3, 7, 12, 20]) {
        for (const childHeight of [4, 5, 8]) {
          const first = revealScroll(10, childTop, childHeight, viewport)
          const moved = childTop - (first - 10)
          expect(revealScroll(first, moved, childHeight, viewport)).toBe(first)
          expect(moved).toBeGreaterThanOrEqual(0)
          if (childHeight <= viewport) expect(moved + childHeight).toBeLessThanOrEqual(viewport)
        }
      }
    }
  })
})
