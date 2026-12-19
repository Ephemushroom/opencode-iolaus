import type { DagViewNode, DagViewRun } from "./types"
import { dialogLayers, formatDuration, nodeCardLocation, runSharedWorktree } from "./view-model"

export interface GraphControls {
  zoom: number // zero follows available space
  setZoom: (value: number) => void
}

export function inspectorLayout(windowWidth: number, ratio: number) {
  const width = Math.max(1, windowWidth - 32) // fullscreen dialog insets
  const min = 288, max = Math.max(min, width - 420)
  return { width, min, max, size: Math.min(max, Math.max(min, Math.round(width * ratio))) }
}

// Events are bounded and may not include the start. Never use run creation time
// for a node, or label a previous attempt's interval as the current duration.
export function nodeDuration(node: DagViewNode, now: number): string | undefined {
  if (node.kind === "gate" || !node.timeline?.length) return
  if (node.status !== "completed" && node.status !== "running") return
  if (node.status === "completed" && node.resultAttempt !== undefined && node.resultAttempt !== node.attempt) return
  let start: number | undefined
  let elapsed: string | undefined
  for (const event of node.timeline) {
    if (event.type === "node.started" || event.type === "node.retrying" || event.type === "node.failed") {
      start = event.type === "node.started" ? event.createdAt : undefined
      elapsed = undefined
    } else if (event.type === "node.completed") {
      if (start !== undefined && event.createdAt >= start) elapsed = formatDuration(start, event.createdAt)
      start = undefined
    }
  }
  if (node.status === "completed") return elapsed
  return start !== undefined && now >= start ? formatDuration(start, now) : undefined
}

interface Point { x: number; y: number }
interface Wire { from: string; to: string; d: string; waiting: boolean; active: boolean }

// Round every bend, leaving the ends at the card boundary. A non-adjacent
// dependency takes a side lane rather than crossing an intervening card.
function roundPath(points: Point[]) {
  let path = `M${points[0].x} ${points[0].y}`
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1], b = points[i], c = points[i + 1]
    const r = Math.min(14, (Math.abs(b.x - a.x) + Math.abs(b.y - a.y)) / 2, (Math.abs(c.x - b.x) + Math.abs(c.y - b.y)) / 2)
    const dx = Math.sign(a.x - b.x) * r, dy = Math.sign(a.y - b.y) * r
    const ex = Math.sign(c.x - b.x) * r, ey = Math.sign(c.y - b.y) * r
    path += ` L${b.x + dx} ${b.y + dy} Q${b.x} ${b.y} ${b.x + ex} ${b.y + ey}`
  }
  const end = points[points.length - 1]
  return path + ` L${end.x} ${end.y}`
}

export function graphLayout(run: DagViewRun, available: number, zoom: number, selected?: string, directory?: string) {
  const layers = dialogLayers(run)
  const parallel = layers.length === 1 && layers[0].length > 1 && !run.observed
  const depth = new Map<string, number>()
  let widest = 1
  layers.forEach((layer, i) => {
    widest = Math.max(widest, layer.length)
    for (const node of layer) depth.set(node.id, i)
  })
  const skips = run.nodes.some(n => n.dependsOn.some(p => (depth.get(n.id) ?? 0) - (depth.get(p) ?? 0) > 1))
  const inset = skips ? 30 : available < 420 ? 8 : 16
  const usable = Math.max(1, available - inset * 2)
  const columns = parallel ? Math.min(widest, Math.max(1, Math.floor((usable + 20) / ((zoom ? 224 * zoom : 200) + 20)))) : widest
  const gap = Math.max(14, Math.min(42, Math.round(usable / columns * .1)))
  const fit = Math.floor((usable - (columns - 1) * gap) / columns)
  const card = zoom ? Math.round(224 * zoom) : Math.max(columns > 3 ? 184 : 160, Math.min(232, fit))
  const scale = Math.max(.84, zoom || Math.min(1, card / 208))
  const span = (count: number) => count * card + (count - 1) * gap
  const width = Math.max(available, span(columns) + inset * 2)
  const spacing = parallel ? 18 : Math.round(Math.min(80, Math.max(48, (layers.length > 5 ? 52 : 68) * scale)))
  const shared = Boolean(runSharedWorktree(run))
  const rows: { nodes: DagViewNode[]; height: number }[] = []
  const positions = new Map<string, { x: number; top: number; bottom: number; row: number }>()
  let y = 20
  for (const layer of layers) {
    for (let i = 0; i < layer.length; i += columns) {
      const nodes = layer.slice(i, i + columns)
      const location = nodes.some(n => nodeCardLocation(n, directory, { omitSharedWorktree: shared }))
      const height = Math.round((location ? 94 : 76) * scale)
      const left = (width - span(nodes.length)) / 2
      nodes.forEach((node, k) => positions.set(node.id, { x: left + k * (card + gap) + card / 2, top: y, bottom: y + height, row: rows.length }))
      rows.push({ nodes, height })
      y += height + spacing
    }
  }
  const wires: Wire[] = []
  if (!run.observed) for (const child of run.nodes) {
    const b = positions.get(child.id)
    if (!b) continue
    for (const parent of child.dependsOn) {
      const a = positions.get(parent)
      if (!a || a.row >= b.row) continue
      const first = { x: a.x, y: a.bottom }, last = { x: b.x, y: b.top }
      const mid = (a.bottom + b.top) / 2
      const points = [first]
      if (b.row - a.row > 1) {
        const clearance = Math.min(12 + 5 * (a.row % 3), inset - 4)
        const lane = a.x + b.x < width ? clearance : width - clearance
        const exit = a.bottom + spacing * .32, enter = b.top - spacing * .32
        points.push({ x: a.x, y: exit }, { x: lane, y: exit }, { x: lane, y: enter }, { x: b.x, y: enter })
      } else if (a.x !== b.x) points.push({ x: a.x, y: mid }, { x: b.x, y: mid })
      points.push(last)
      wires.push({ from: parent, to: child.id, d: roundPath(points), waiting: child.status === "waiting_approval" || child.status === "waiting_input",
        active: selected === parent || selected === child.id })
    }
  }
  return { width, height: y - (rows.length ? spacing : 0) + 20, gap, spacing, rows, card, scale, wires, parallel, shared }
}
