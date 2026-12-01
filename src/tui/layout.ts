export type DetailLayoutMode = "graph" | "split" | "page"

export interface DetailLayout {
  readonly mode: DetailLayoutMode
  readonly graphWidth: number
  readonly detailWidth: number
}

export const SPLIT_MIN_WIDTH = 92
export const SPLIT_GAP = 1

/**
 * Available scrollable body rows inside a centered dialog so the dialog keeps ~78-80% max terminal height
 * (at least 4-6 clear rows of top/bottom breathing room on normal terminals, scaling gently on short terminals).
 */
export function dialogBodyHeight(terminalHeight: number, chromeRows: number): number {
  const total = Math.max(0, Math.floor(terminalHeight))
  const chrome = Math.max(0, Math.ceil(chromeRows))
  const margin = total >= 28
    ? Math.max(8, Math.ceil(total * 0.2))
    : Math.min(4, Math.max(2, Math.floor(total * 0.12)))
  const maxTotal = total - margin
  return Math.max(4, maxTotal - chrome)
}

/**
 * Responsive layout for the Flow dialog:
 * - graph-only when details are closed
 * - side-by-side split (~45% graph / 1-col gap / ~55% details, min 34-col graph) when contentWidth >= 92
 * - full-width detail page replacing the graph when contentWidth < 92
 */
export function detailLayout(contentWidth: number, detailOpen: boolean): DetailLayout {
  const width = Math.max(0, Math.floor(contentWidth))
  if (!detailOpen) return { mode: "graph", graphWidth: width, detailWidth: 0 }
  if (width >= SPLIT_MIN_WIDTH) {
    const graphWidth = Math.max(34, Math.floor(width * 0.45))
    const detailWidth = Math.max(1, width - graphWidth - SPLIT_GAP)
    return { mode: "split", graphWidth, detailWidth }
  }
  return { mode: "page", graphWidth: 0, detailWidth: width }
}

/**
 * Card width scaled to the widest wave in the flow so 1- and 2-column flows use available horizontal space
 * cleanly while wide parallel waves stay compact and symmetrical.
 */
export function adaptiveCardWidth(graphWidth: number, maxWaveCount: number): number {
  const available = Math.max(1, Math.floor(graphWidth))
  if (maxWaveCount <= 1) return Math.min(available, 44)
  if (maxWaveCount === 2) return Math.min(available, Math.min(Math.max(24, Math.floor((available - 1) / 2)), 38))
  return Math.min(available, available < 90 ? 26 : 30)
}

/**
 * Scroll offset that brings a child into a viewport. `childTop` is the child's top edge relative to the viewport's
 * top edge at the current `scrollTop`. A child that fits is revealed whole by the nearest edge; a child at least as
 * tall as the viewport is aligned to the top so its heading stays readable. OpenTUI's scrollChildIntoView leaves a
 * child exactly as tall as the viewport where it is, so the offset is computed here.
 */
export function revealScroll(scrollTop: number, childTop: number, childHeight: number, viewportHeight: number) {
  if (childTop < 0 || childHeight >= viewportHeight) return scrollTop + childTop
  const overflow = childTop + childHeight - viewportHeight
  return overflow > 0 ? scrollTop + overflow : scrollTop
}
