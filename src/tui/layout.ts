export type DetailLayoutMode = "graph" | "split" | "page"

export interface DetailLayout {
  readonly mode: DetailLayoutMode
  readonly graphWidth: number
  readonly detailWidth: number
}

export const SPLIT_MIN_WIDTH = 92
export const SPLIT_GAP = 1
/** Width of the host's `xlarge` dialog, the widest preset OpenCode offers a plugin. */
export const HOST_DIALOG_WIDTH = 116
const DIALOG_SIDE_MARGIN = 4
const DIALOG_MAX_WIDTH = 200
const SPLIT_GRAPH_MIN = 34
const SPLIT_GRAPH_MAX = 56

/**
 * Outer width of the Flow dialogs: the host's xlarge width on ordinary terminals, growing on wide ones while keeping a
 * few columns of backdrop on each side, capped for readable lines and never wider than the host allows (width - 2).
 */
export function dialogWidth(terminalWidth: number): number {
  const total = Math.max(0, Math.floor(terminalWidth))
  const wide = Math.min(DIALOG_MAX_WIDTH, total - 2 * DIALOG_SIDE_MARGIN)
  return Math.max(0, Math.min(total - 2, Math.max(HOST_DIALOG_WIDTH, wide)))
}

/**
 * Available scrollable body rows inside a centered dialog so the dialog keeps ~88% max terminal height
 * (at least 3 clear rows of top/bottom breathing room on normal terminals, scaling gently on short terminals).
 */
export function dialogBodyHeight(terminalHeight: number, chromeRows: number): number {
  const total = Math.max(0, Math.floor(terminalHeight))
  const chrome = Math.max(0, Math.ceil(chromeRows))
  const margin = total >= 28
    ? Math.max(6, Math.ceil(total * 0.12))
    : Math.min(4, Math.max(2, Math.floor(total * 0.12)))
  const maxTotal = total - margin
  return Math.max(4, maxTotal - chrome)
}

/**
 * Responsive layout for the Flow dialog:
 * - graph-only when details are closed
 * - side-by-side split (~34% graph, 34-56 columns / 1-col gap / the rest for details) when contentWidth >= 92
 * - full-width detail page replacing the graph when contentWidth < 92
 */
export function detailLayout(contentWidth: number, detailOpen: boolean): DetailLayout {
  const width = Math.max(0, Math.floor(contentWidth))
  if (!detailOpen) return { mode: "graph", graphWidth: width, detailWidth: 0 }
  if (width >= SPLIT_MIN_WIDTH) {
    const graphWidth = Math.min(SPLIT_GRAPH_MAX, Math.max(SPLIT_GRAPH_MIN, Math.floor(width * 0.34)))
    const detailWidth = Math.max(1, width - graphWidth - SPLIT_GAP)
    return { mode: "split", graphWidth, detailWidth }
  }
  return { mode: "page", graphWidth: 0, detailWidth: width }
}

/**
 * Card width scaled to the widest wave in the flow so 1- and 2-column flows use available horizontal space
 * cleanly while wide parallel waves stay compact and symmetrical. A pane too narrow for two cards side by side
 * stacks them one per row, so each card takes the single-column width.
 */
export function adaptiveCardWidth(graphWidth: number, maxWaveCount: number): number {
  const available = Math.max(1, Math.floor(graphWidth))
  const single = Math.min(available, 44)
  if (maxWaveCount <= 1) return single
  const width = maxWaveCount === 2
    ? Math.min(available, Math.min(Math.max(24, Math.floor((available - 1) / 2)), 38))
    : Math.min(available, available < 90 ? 26 : 30)
  return 2 * width + 1 > available ? single : width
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
