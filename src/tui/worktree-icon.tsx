import { NativeImage, type CliRenderer, type RGBA } from "@opentui/core"
import { Show, createMemo, createSignal, onCleanup } from "solid-js"
import {
  createImageCache,
  modelIconBackdrop,
  modelIconCanvas,
  modelIconGeometry,
  pixelSupport,
  type NativeImageLease,
  type RGB,
} from "./model-icon"
import type { ThemeMode } from "./view"
import { fileDiffDistance } from "./file-diff-stroke"

export type WorktreeIconKind =
  | "repo"
  | "home"
  | "branch"
  | "warn"
  | "link"
  | "file-diff"
  | "merge"
  | "layers"
  | "clipboard"
  | "layers-ready"
  | "ahead"
  | "behind"
  | "commit"
  | "error"
  | "help"
  | "check-circle"
  | "wrench"
  | "refresh"
  | "project"
  | "focus"
  | "team"

export const WORKTREE_ICON_FALLBACK: Readonly<Record<WorktreeIconKind, string>> = {
  repo: "▣",
  home: "⌂",
  branch: "├",
  warn: "!",
  link: "∞",
  "file-diff": "±",
  merge: "⑂",
  layers: "▦",
  clipboard: "≡",
  "layers-ready": "✓",
  ahead: "↑",
  behind: "↓",
  commit: "○",
  error: "×",
  help: "?",
  "check-circle": "✓",
  wrench: "!",
  refresh: "↻",
  project: "◫",
  focus: "◆",
  team: "◈",
}

export const worktreeIconCanvas = modelIconCanvas
export const worktreeIconGeometry = modelIconGeometry

const clamp01 = (value: number) => Math.max(0, Math.min(1, value))
const PI = Math.PI
const HALF_PI = PI / 2
const QUARTER_PI = PI / 4

type Point = readonly [number, number]

function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax, dy = by - ay
  const lengthSq = dx * dx + dy * dy
  const along = lengthSq > 0 ? clamp01(((px - ax) * dx + (py - ay) * dy) / lengthSq) : 0
  return Math.hypot(px - ax - along * dx, py - ay - along * dy)
}

function polylineDistance(px: number, py: number, points: readonly Point[]) {
  let best = Infinity
  for (let index = 1; index < points.length; index++) {
    const start = points[index - 1]!, end = points[index]!
    best = Math.min(best, segmentDistance(px, py, start[0], start[1], end[0], end[1]))
  }
  return best
}

function ringDistance(px: number, py: number, cx: number, cy: number, radius: number) {
  return Math.abs(Math.hypot(px - cx, py - cy) - radius)
}

function arcDistance(px: number, py: number, cx: number, cy: number, radius: number, midAngle: number, halfSweep: number) {
  const dx = px - cx, dy = py - cy
  const cos = Math.cos(midAngle), sin = Math.sin(midAngle)
  const rx = dx * cos + dy * sin
  const ry = Math.abs(-dx * sin + dy * cos)
  const sweepCos = Math.cos(halfSweep), sweepSin = Math.sin(halfSweep)
  if (sweepSin * rx >= sweepCos * ry) return Math.abs(Math.hypot(rx, ry) - radius)
  return Math.hypot(rx - radius * sweepCos, ry - radius * sweepSin)
}

function roundedRectStroke(px: number, py: number, x: number, y: number, width: number, height: number, radius: number) {
  const dx = Math.abs(px - (x + width / 2)) - width / 2 + radius
  const dy = Math.abs(py - (y + height / 2)) - height / 2 + radius
  return Math.abs(Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - radius)
}

function roundedTriangleStroke(px: number, py: number, top: Point, right: Point, left: Point, radius: number) {
  const edge = Math.min(
    segmentDistance(px, py, top[0], top[1], right[0], right[1]),
    segmentDistance(px, py, right[0], right[1], left[0], left[1]),
    segmentDistance(px, py, left[0], left[1], top[0], top[1]),
  )
  const c1 = (right[0] - top[0]) * (py - top[1]) - (right[1] - top[1]) * (px - top[0])
  const c2 = (left[0] - right[0]) * (py - right[1]) - (left[1] - right[1]) * (px - right[0])
  const c3 = (top[0] - left[0]) * (py - left[1]) - (top[1] - left[1]) * (px - left[0])
  const signed = c1 >= 0 && c2 >= 0 && c3 >= 0 ? -edge : edge
  return Math.abs(signed - radius)
}

function sampleCubic(p0: Point, p1: Point, p2: Point, p3: Point, steps = 12): readonly Point[] {
  const points: Point[] = []
  for (let index = 0; index <= steps; index++) {
    const t = index / steps, u = 1 - t
    const x = u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0]
    const y = u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]
    points.push([x, y])
  }
  return points
}

const BRANCH_CURVE = sampleCubic([18.5, 7.6], [18.5, 16.6], [8.0, 10.6], [5.5, 16.4])
const MERGE_CURVE = sampleCubic([6, 8], [6, 12], [11, 16], [15.5, 16])
const LINK_ARC_RADIUS = Math.hypot(3.5, 3.5)

function baseDistance(kind: WorktreeIconKind, x: number, y: number): number {
  switch (kind) {
    case "repo":
      return Math.min(
        segmentDistance(x, y, 4, 19, 4, 4.5),
        arcDistance(x, y, 6, 4.5, 2, -3 * QUARTER_PI, QUARTER_PI),
        segmentDistance(x, y, 6, 2.5, 19, 2.5),
        segmentDistance(x, y, 19, 2.5, 19, 21.5),
        segmentDistance(x, y, 19, 16.5, 6.5, 16.5),
        arcDistance(x, y, 6.5, 19, 2.5, PI, HALF_PI),
        segmentDistance(x, y, 6.5, 21.5, 9, 21.5),
        segmentDistance(x, y, 16, 21.5, 20, 21.5),
        segmentDistance(x, y, 8, 6, 8, 10),
      )
    case "home":
      return Math.min(
        polylineDistance(x, y, [[3.5, 19], [3.5, 10], [12, 3], [20.5, 10], [20.5, 19]]),
        arcDistance(x, y, 18.5, 19, 2, QUARTER_PI, QUARTER_PI),
        segmentDistance(x, y, 18.5, 21, 5.5, 21),
        arcDistance(x, y, 5.5, 19, 2, 3 * QUARTER_PI, QUARTER_PI),
        polylineDistance(x, y, [[9, 21], [9, 13], [15, 13], [15, 21]]),
      )
    case "branch":
      return Math.min(
        ringDistance(x, y, 5.5, 5, 2.6),
        ringDistance(x, y, 5.5, 19, 2.6),
        ringDistance(x, y, 18.5, 5, 2.6),
        segmentDistance(x, y, 5.5, 7.6, 5.5, 16.4),
        polylineDistance(x, y, BRANCH_CURVE),
      )
    case "warn":
      return Math.min(
        roundedTriangleStroke(x, y, [12, 5.1], [20, 19], [4, 19], 2),
        segmentDistance(x, y, 12, 9.2, 12, 13.4),
        Math.hypot(x - 12, y - 16.9) - 0.15,
      )
    case "link":
      return Math.min(
        segmentDistance(x, y, 8, 16, 16, 8),
        segmentDistance(x, y, 7, 10, 4, 13),
        arcDistance(x, y, 7.5, 16.5, LINK_ARC_RADIUS, 3 * QUARTER_PI, HALF_PI),
        segmentDistance(x, y, 11, 20, 14, 17),
        segmentDistance(x, y, 17, 14, 20, 11),
        arcDistance(x, y, 16.5, 7.5, LINK_ARC_RADIUS, -QUARTER_PI, HALF_PI),
        segmentDistance(x, y, 13, 4, 10, 7),
      )
    case "file-diff":
      return fileDiffDistance(x, y)
    case "help":
      return Math.min(
        ringDistance(x, y, 12, 12, 10),
        arcDistance(x, y, 12, 9.5, 2.75, -QUARTER_PI, 0.7 * PI),
        polylineDistance(x, y, [[12.5, 12.2], [12, 12.6], [12, 13.5]]),
        Math.hypot(x - 12, y - 17) - 0.2,
      )
    case "merge":
      return Math.min(
        ringDistance(x, y, 6, 5, 2.5),
        ringDistance(x, y, 6, 19, 2.5),
        ringDistance(x, y, 18, 16, 2.5),
        segmentDistance(x, y, 6, 7.5, 6, 16.5),
        polylineDistance(x, y, MERGE_CURVE),
      )
    case "layers":
      return Math.min(
        polylineDistance(x, y, [[2, 7], [12, 2], [22, 7], [12, 12], [2, 7]]),
        polylineDistance(x, y, [[2, 12], [12, 17], [22, 12]]),
        polylineDistance(x, y, [[2, 17], [12, 22], [22, 17]]),
      )
    case "clipboard":
      return Math.min(
        roundedRectStroke(x, y, 8, 2, 8, 5, 1.5),
        segmentDistance(x, y, 8, 4, 5, 4),
        arcDistance(x, y, 5, 5, 1, -3 * QUARTER_PI, QUARTER_PI),
        polylineDistance(x, y, [[4, 5], [4, 21], [20, 21], [20, 5]]),
        arcDistance(x, y, 19, 5, 1, -QUARTER_PI, QUARTER_PI),
        segmentDistance(x, y, 19, 4, 16, 4),
        segmentDistance(x, y, 8, 12, 16, 12),
        segmentDistance(x, y, 8, 16, 13, 16),
      )
    case "layers-ready":
      return Math.min(
        polylineDistance(x, y, [[2, 7], [12, 2], [22, 7], [12, 12], [2, 7]]),
        segmentDistance(x, y, 2, 12, 11, 16.5),
        segmentDistance(x, y, 2, 17, 10, 21),
      )
    case "ahead":
      return Math.min(
        segmentDistance(x, y, 12, 20, 12, 4),
        polylineDistance(x, y, [[6, 10], [12, 4], [18, 10]]),
      )
    case "behind":
      return Math.min(
        segmentDistance(x, y, 12, 4, 12, 20),
        polylineDistance(x, y, [[6, 14], [12, 20], [18, 14]]),
      )
    case "commit":
      return Math.min(
        ringDistance(x, y, 12, 12, 5),
        segmentDistance(x, y, 2, 12, 7, 12),
        segmentDistance(x, y, 17, 12, 22, 12),
      )
    case "error":
      return Math.min(
        segmentDistance(x, y, 5, 5, 19, 19),
        segmentDistance(x, y, 5, 19, 19, 5),
      )
    case "check-circle":
      return Math.min(
        ringDistance(x, y, 12, 12, 9.5),
        polylineDistance(x, y, [[8.2, 12.2], [10.8, 14.8], [16.0, 9.4]]),
      )
    case "wrench":
      return Math.min(
        arcDistance(x, y, 15.2, 8.8, 4.5, 1.175 * PI, 0.295 * PI),
        arcDistance(x, y, 15.2, 8.8, 4.5, 0.325 * PI, 0.295 * PI),
        polylineDistance(x, y, [[14.81, 4.32], [14.3, 7.6], [16.4, 9.7], [19.68, 9.19]]),
        segmentDistance(x, y, 11.03, 10.49, 4.56, 16.96),
        segmentDistance(x, y, 13.51, 12.97, 7.04, 19.44),
        arcDistance(x, y, 5.8, 18.2, 1.75, 3 * QUARTER_PI, HALF_PI),
      )
    case "refresh":
      return Math.min(
        arcDistance(x, y, 12, 12, 8.2, 0.925 * PI, 0.825 * PI),
        polylineDistance(x, y, [[17.8, 2.6], [17.8, 6.2], [14.2, 6.2]]),
      )
    case "focus":
      return Math.min(ringDistance(x, y, 12, 12, 8), ringDistance(x, y, 12, 12, 3),
        segmentDistance(x, y, 12, 1.5, 12, 5.5), segmentDistance(x, y, 12, 18.5, 12, 22.5),
        segmentDistance(x, y, 1.5, 12, 5.5, 12), segmentDistance(x, y, 18.5, 12, 22.5, 12))
    case "project":
      return Math.min(
        segmentDistance(x, y, 2, 18.5, 2, 5.5),
        arcDistance(x, y, 4, 5.5, 2, -3 * QUARTER_PI, QUARTER_PI),
        segmentDistance(x, y, 4, 3.5, 8.2, 3.5),
        segmentDistance(x, y, 8.2, 3.5, 11, 6.5),
        segmentDistance(x, y, 11, 6.5, 20, 6.5),
        arcDistance(x, y, 20, 8.5, 2, -QUARTER_PI, QUARTER_PI),
        segmentDistance(x, y, 22, 8.5, 22, 18.5),
        arcDistance(x, y, 20, 18.5, 2, QUARTER_PI, QUARTER_PI),
        segmentDistance(x, y, 20, 20.5, 4, 20.5),
        arcDistance(x, y, 4, 18.5, 2, 3 * QUARTER_PI, QUARTER_PI),
        segmentDistance(x, y, 7.5, 10.5, 7.5, 15),
        segmentDistance(x, y, 12, 10.5, 12, 13),
        segmentDistance(x, y, 16.5, 10.5, 16.5, 16.5),
      )
    case "team":
      return Math.min(
        ringDistance(x, y, 9, 7, 3.8),
        segmentDistance(x, y, 2.5, 20.5, 2.5, 18.5),
        arcDistance(x, y, 6.5, 18.5, 4, -3 * QUARTER_PI, QUARTER_PI),
        segmentDistance(x, y, 6.5, 14.5, 11.5, 14.5),
        arcDistance(x, y, 11.5, 18.5, 4, -QUARTER_PI, QUARTER_PI),
        segmentDistance(x, y, 15.5, 18.5, 15.5, 20.5),
        arcDistance(x, y, 15.5, 7, 3.8, 0, 0.36 * PI),
        arcDistance(x, y, 17.5, 18.5, 4, -0.21 * PI, 0.21 * PI),
        segmentDistance(x, y, 21.5, 18.5, 21.5, 20.5),
      )
  }
}

function flattenOver(color: RGBA, backdrop: RGB): RGB {
  const [red, green, blue, alpha] = color.toInts()
  if (alpha === 255) return [red, green, blue]
  const opacity = alpha / 255
  return [
    Math.round(red * opacity + backdrop[0] * (1 - opacity)),
    Math.round(green * opacity + backdrop[1] * (1 - opacity)),
    Math.round(blue * opacity + backdrop[2] * (1 - opacity)),
  ]
}

export function rasterizeWorktreeIcon(kind: WorktreeIconKind, width: number, height: number, bg: RGB, fg: RGB) {
  const { size } = modelIconGeometry(width, height)
  const arrow = kind === "ahead" || kind === "behind"
  const badge = ["link", "clipboard", "merge", "layers", "layers-ready", "file-diff", "commit"].includes(kind)
  const scale = size * (arrow ? 0.77 : badge ? 0.81 : 0.89) / 24
  const cx = width / 2, cy = height / 2
  const halfStrokePx = Math.max(1.1, (arrow ? 1.95 : 1.8) * scale) / 2
  const halfAccentPx = Math.max(1.25, 2.25 * scale) / 2
  const pixels = new Uint8Array(width * height * 4)
  const basePixel = [bg[0], bg[1], bg[2], 255]
  for (let offset = 0; offset < pixels.length; offset += 4) pixels.set(basePixel, offset)
  const minCol = Math.max(0, Math.floor(cx - size / 2) - 1)
  const maxCol = Math.min(width, Math.ceil(cx + size / 2) + 1)
  const minRow = Math.max(0, Math.floor(cy - size / 2) - 1)
  const maxRow = Math.min(height, Math.ceil(cy + size / 2) + 1)
  for (let row = minRow; row < maxRow; row++) {
    const vy = 12 + (row + 0.5 - cy) / scale
    for (let column = minCol; column < maxCol; column++) {
      const vx = 12 + (column + 0.5 - cx) / scale
      let sdfPx = baseDistance(kind, vx, vy) * scale - halfStrokePx
      if (kind === "layers-ready") {
        const checkPx = polylineDistance(vx, vy, [[13.6, 17.5], [16.3, 20.2], [21.7, 14.3]]) * scale - halfAccentPx
        sdfPx = Math.min(sdfPx, checkPx)
      }
      const alpha = clamp01(0.5 - sdfPx)
      if (alpha <= 0) continue
      const offset = (row * width + column) * 4
      for (let channel = 0; channel < 3; channel++) {
        pixels[offset + channel] = Math.round(bg[channel] + (fg[channel] - bg[channel]) * alpha)
      }
    }
  }
  return pixels
}

const acquireCachedWorktreeImage = createImageCache("Worktree images require a native scene")

export function acquireWorktreeImage(
  renderer: CliRenderer,
  kind: WorktreeIconKind,
  mode: ThemeMode,
  options: { readonly fg: RGBA; readonly bg?: RGBA; readonly width?: number; readonly height?: number },
): NativeImageLease {
  const target = modelIconCanvas(renderer)
  const width = options.width ?? target.width
  const height = options.height ?? target.height
  const bg = modelIconBackdrop(options.bg, mode)
  const fg = flattenOver(options.fg, bg)
  const key = [kind, width, height, ...bg, ...fg].join(":")
  return acquireCachedWorktreeImage(renderer, key, (owner) =>
    NativeImage.fromRgba(rasterizeWorktreeIcon(kind, width, height, bg, fg), width, height, width * 4, { owner }),
  )
}

export function WorktreeIcon(props: {
  readonly kind: WorktreeIconKind
  readonly fallback?: string
  readonly renderer: CliRenderer
  readonly mode: ThemeMode
  readonly fg: RGBA
  readonly bg?: RGBA
}) {
  const pixel = pixelSupport(props.renderer)
  const image = createMemo(() => {
    const state = pixel()
    if (!state.supported) return undefined
    try {
      const lease = acquireWorktreeImage(props.renderer, props.kind, props.mode, {
        fg: props.fg,
        bg: props.bg,
        width: state.width,
        height: state.height,
      })
      onCleanup(lease.release)
      return lease.image
    } catch {
      return undefined
    }
  })
  const [failed, setFailed] = createSignal<NativeImage>()
  return (
    <Show
      when={image() && failed() !== image() && image()}
      fallback={
        <text width={2} height={1} wrapMode="none" flexShrink={0} fg={props.fg} bg={props.bg}>
          {props.fallback ?? WORKTREE_ICON_FALLBACK[props.kind]}
        </text>
      }
    >
      {(source) => <image source={source()} width={2} height={1} fit="fill" flexShrink={0} onError={() => setFailed(source())} />}
    </Show>
  )
}
