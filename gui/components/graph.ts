import ui from "@opencode/ui"
import { graphLayout, nodeDuration, type GraphControls } from "../graph-layout"
import type { TranslateFn } from "../i18n"
import type { ModelIconRenderer } from "../model-icons"
import type { DagViewNode, DagViewRun } from "../types"
import {
  describeNodeReview,
  dialogLayers,
  displayNodeName,
  hasHostPrompts,
  hasPendingQuestion,
  nodeCardLocation,
  nodeDisplayStatus,
  orderNodes,
  runSharedWorktree,
  statusIcon,
  statusTone,
  toneBgToken,
  toneColorToken,
} from "../view-model"
import { renderReviewChip, statusText } from "./common"

function renderNodeCard(
  run: DagViewRun,
  node: DagViewNode,
  selected: boolean,
  defaultDirectory: string | undefined,
  omitSharedWorktree: boolean,
  icons: ModelIconRenderer,
  dark: boolean,
  t: TranslateFn,
  onSelect: (nodeId: string) => void,
  keyPrefix: string,
  width: number,
  height: number,
  scale: number,
  now: number,
): UiNode {
  const name = displayNodeName(node, Boolean(run.observed))
  const displayStatus = nodeDisplayStatus(node)
  const isGate = node.kind === "gate"
  const review = describeNodeReview(node)
  const waitingGate = node.status === "waiting_approval"
  const waitingQuestion = hasPendingQuestion(node)
  const pendingHostPrompts = hasHostPrompts(node)
  const failed = node.status === "failed" || node.status === "blocked" || node.status === "rejected"
  const running = node.status === "running" || node.status === "starting"

  const tone = waitingQuestion
    ? "info"
    : waitingGate
      ? "warning"
      : pendingHostPrompts && !failed
        ? "warning"
        : review
          ? review.tone
          : statusTone(displayStatus)

  const border: Color = waitingGate || pendingHostPrompts
      ? "status-warning"
      : selected ? ui.hex(dark ? "#b5a1ff" : "#8064c9")
      : waitingQuestion
        ? "status-info"
        : failed || review?.tone === "danger"
          ? "status-danger"
          : running
            ? "status-warning"
            : "border-base"

  const fill: Color = waitingGate ? ui.hex(dark ? "#342b20" : "#fff8e9")
    : selected ? ui.hex(dark ? "#292638" : "#f4f0ff") : "surface-1"

  const location = nodeCardLocation(node, defaultDirectory, { omitSharedWorktree })
  const showAttempt = node.attempt > 1
  const modelIcon = !isGate && node.model ? icons.render(node.model, dark, Math.round(15 * scale)) : null
  const duration = nodeDuration(node, now)
  const roleLabel = isGate
    ? t("kind.gate")
    : node.agent.trim() || t("kind.unassigned")

  const statusTag = waitingGate
    ? t("status.waiting_approval")
    : waitingQuestion
      ? t("status.waiting_input")
      : pendingHostPrompts
        ? t("prompt.heading", { count: node.hostPrompts?.length ?? 1 })
        : running && duration ? duration : displayStatus !== "completed" ? statusText(displayStatus, t) : undefined

  return ui.frame(
    {
      key: `${keyPrefix}:node:${node.id}`,
      direction: "col",
      w: width, h: height, shrink: false,
      px: Math.round(12 * scale),
      py: 5,
      justify: "center",
      gap: Math.round(5 * scale),
      radius: 10,
      fill,
      hover: selected ? fill : "surface-hover",
      press: "surface-press",
      border,
      borderWidth: selected ? 1.5 : 1,
      focusable: true,
      cursor: "pointer",
      role: "button",
      label: `${name.primary} (${statusText(displayStatus, t)})`,
      help: [name.primary, roleLabel, node.model, statusText(displayStatus, t), location?.reference, location?.worktree, location?.path].filter(Boolean).join(" · "),
      onPress: () => onSelect(node.id),
    },
    [
      // Row 1: status icon + node title + optional review/attempt mark
      ui.row({ w: "full", gap: 6, align: "center" }, [
        ui.icon(review ? review.icon : statusIcon(displayStatus, node.kind), {
          size: Math.round(15 * scale),
          color: toneColorToken(tone),
          shrink: false,
        }),
        ui.text(name.primary, {
          size: Math.max(11, Math.round(13 * scale)),
          weight: "semibold",
          color: failed ? "status-danger" : waitingGate ? "status-warning" : "text-strong",
          wrap: true,
          maxLines: 2,
          minW: 0,
          grow: 1,
          shrink: true,
        }),
        showAttempt
          ? ui.row(
              {
                gap: 2,
                px: 5,
                py: 1,
                radius: 99,
                fill: "status-warning-bg",
                align: "center",
                shrink: false,
                help: t("inspector.attempt", { attempt: node.attempt }),
              },
              [
                ui.icon("reset", { size: 10, color: "status-warning" }),
                ui.text(String(node.attempt), {
                  size: 10,
                  weight: "semibold",
                  mono: true,
                  color: "status-warning",
                  noWrap: true,
                }),
              ],
            )
          : null,
      ]),
      // Optional Row 2: repository / worktree location when mixed or not hoisted
      location && (location.reference || location.worktree || location.path)
        ? ui.row({ w: "full", gap: 4, align: "center" }, [
            ui.icon(location.worktree ? "branch" : "folder", {
              size: 11,
              color: location.reference ? "accent" : "status-info",
              shrink: false,
            }),
            ui.text(
              [location.reference, location.worktree, location.path].filter(Boolean).join(" · "),
              {
                size: 11,
                mono: true,
                color: "text-weak",
                truncate: true,
                noWrap: true,
                grow: 1,
                shrink: true,
              },
            ),
          ])
        : null,
      // Row 3: model icon + agent name (gate has no model) + status/error cue
      ui.row({ w: "full", gap: 6, align: "center", justify: "between" }, [
        ui.row({ gap: 5, align: "center", grow: 1, shrink: true }, [
          modelIcon,
          ui.text(review?.round ? `${roleLabel} · R${review.round}` : roleLabel, {
            size: Math.max(10, Math.round(12 * scale)),
            color: "text-base",
            truncate: true,
            noWrap: true,
            shrink: true,
          }),
        ]),
        review && review.state !== "passed" && review.state !== "pending" && !showAttempt && !statusTag
          ? renderReviewChip(review, t)
          : statusTag
          ? ui.text(statusTag, {
              size: 10,
              weight: "medium",
              color: toneColorToken(tone),
              noWrap: true,
              shrink: false,
            })
          : duration ? ui.text(duration, {
              size: Math.max(10, Math.round(11 * scale)),
              mono: true,
              color: "text-base",
              noWrap: true,
              shrink: false,
            }) : null,
      ]),
    ],
  )
}

export function renderDagGraph(
  run: DagViewRun,
  selectedNodeId: string | undefined,
  defaultDirectory: string | undefined,
  icons: ModelIconRenderer,
  dark: boolean,
  t: TranslateFn,
  onSelect: (nodeId: string) => void,
  options: GraphControls & { readonly keyPrefix: string; readonly availableWidth: number; readonly now: number },
): UiNode {
  const { keyPrefix, zoom, setZoom } = options
  const layout = graphLayout(run, Math.floor(options.availableWidth), zoom, selectedNodeId, defaultDirectory)
  const { width, height, card, rows, wires, scale } = layout
  const dots: CanvasOp[] = []
  const pitch = Math.max(17, Math.ceil(width / 240))
  for (let x = 8; x < width; x += pitch) {
    dots.push({ kind: "line", from: [x, 8], to: [x, height], cap: "round", width: 1.35, dash: [0.75, pitch - .75], color: dark ? "border-base" : "border-weak" })
  }
  const paths: CanvasOp[] = wires.sort((a, b) => Number(a.active) - Number(b.active)).map(edge => ({
    kind: "path", d: edge.d, stroke: edge.waiting ? "status-warning" : edge.active ? ui.hex(dark ? "#b5a1ff" : "#8064c9") : "text-weak",
    strokeWidth: edge.active ? 1.8 : 1.3, cap: "round", ...(edge.waiting ? { dash: [4, 5] } : {}),
  }))
  const pct = Math.round(card / 224 * 100)
  const controls = ui.row({ w: "full", align: "center", gap: 4, wrap: true }, [
    layout.parallel ? ui.text(t("graph.parallel", {count: run.nodes.length}), {size: 12, weight: "medium", color: "text-base"}) : null,
    ui.spacer(),
    ui.iconButton({ key: `${keyPrefix}:out`, icon: "minus", label: t("graph.out"), help: t("graph.out"), size: "small", disabled: pct <= 65, onPress: () => setZoom(Math.max(.65, (pct - 10) / 100)) }),
    ui.button({ key: `${keyPrefix}:fit`, text: zoom ? `${pct}% · ${t("graph.fit")}` : t("graph.fit"), help: t("graph.fit"), size: "small", variant: "ghost", onPress: () => setZoom(0) }),
    ui.iconButton({ key: `${keyPrefix}:in`, icon: "plus", label: t("graph.in"), help: t("graph.in"), size: "small", disabled: pct >= 140, onPress: () => setZoom(Math.min(1.4, (pct + 10) / 100)) }),
  ])
  const cards = ui.col({ w: width, h: height, py: 20, gap: layout.spacing }, rows.map((row, i) =>
    ui.row({ key: `${keyPrefix}:wave:${i}`, w: width, h: row.height, gap: layout.gap, justify: "center", shrink: false },
      row.nodes.map(node => renderNodeCard(run, node, node.id === selectedNodeId, defaultDirectory, layout.shared,
        icons, dark, t, onSelect, keyPrefix, card, row.height, scale, options.now)))))
  let content = cards
  for (let i = paths.length; i > 0; i -= 350) content = ui.canvas({ w: width, h: height, shapes: paths.slice(Math.max(0, i - 350), i) }, [content])
  return ui.col({ w: "full", gap: 6, shrink: false }, [controls,
    ui.frame({ key: `${keyPrefix}:viewport`, w: "full", h: height, scrollX: true, clip: true, radius: 10, fill: "bg-weak", border: "border-weak", borderWidth: 1 }, [
      ui.canvas({ key: `${keyPrefix}:canvas`, w: width, h: height, shrink: false, shapes: dots }, [content]),
    ]),
  ])
}

export function renderNodeList(
  run: DagViewRun,
  selectedNodeId: string | undefined,
  defaultDirectory: string | undefined,
  icons: ModelIconRenderer,
  dark: boolean,
  t: TranslateFn,
  onSelect: (nodeId: string) => void,
  options?: { readonly keyPrefix?: string; readonly compact?: boolean; readonly maxVisible?: number; readonly prioritizeActionable?: boolean },
): UiNode {
  const keyPrefix = options?.keyPrefix ?? "list"
  const ordered = options?.prioritizeActionable ? orderNodes(run) : dialogLayers(run).flat()
  const limit = options?.maxVisible && options.maxVisible > 0 ? options.maxVisible : ordered.length
  const visible = ordered.slice(0, limit)
  const hiddenCount = Math.max(0, ordered.length - visible.length)
  const shared = runSharedWorktree(run)

  const rows: UiNode[] = visible.map((node) => {
    const selected = node.id === selectedNodeId
    const name = displayNodeName(node, Boolean(run.observed))
    const displayStatus = nodeDisplayStatus(node)
    const isGate = node.kind === "gate"
    const review = describeNodeReview(node)
    const waitingGate = node.status === "waiting_approval"
    const waitingQuestion = hasPendingQuestion(node)
    const pendingHost = hasHostPrompts(node)
    const failed = node.status === "failed" || node.status === "blocked" || node.status === "rejected"
    const tone = waitingQuestion
      ? "info"
      : waitingGate || pendingHost
        ? "warning"
        : review
          ? review.tone
          : statusTone(displayStatus)
    const location = nodeCardLocation(node, defaultDirectory, { omitSharedWorktree: Boolean(shared) })
    const modelIcon = !isGate && node.model ? icons.render(node.model, dark, 13) : null
    const roleLabel = isGate ? t("kind.gate") : node.agent.trim() || t("kind.unassigned")

    return ui.frame(
      {
        key: `${keyPrefix}:row:${node.id}`,
        direction: "row",
        w: "full",
        px: options?.compact ? 8 : 10,
        py: options?.compact ? 7 : 9,
        gap: 8,
        radius: 8,
        fill: selected ? "surface-selected" : waitingGate ? "status-warning-bg" : "surface-1",
        hover: selected ? "surface-selected" : "surface-hover",
        press: "surface-press",
        border: selected ? "accent" : waitingGate ? "status-warning" : "border-weak",
        borderWidth: 1,
        align: "center",
        focusable: true,
        cursor: "pointer",
        role: "button",
        label: `${name.primary} (${statusText(displayStatus, t)})`,
        onPress: () => onSelect(node.id),
      },
      [
        ui.icon(review ? review.icon : statusIcon(displayStatus, node.kind), {
          size: 14,
          color: toneColorToken(tone),
          shrink: false,
        }),
        ui.col({ grow: 1, shrink: true, gap: 2 }, [
          ui.row({ w: "full", gap: 6, align: "center" }, [
            ui.text(name.primary, {
              size: options?.compact ? 12 : 13,
              weight: "medium",
              color: failed ? "status-danger" : "text-strong",
              truncate: true,
              noWrap: true,
              grow: 1,
              shrink: true,
            }),
            node.attempt > 1
              ? ui.text(`×${node.attempt}`, {
                  size: 10,
                  weight: "semibold",
                  mono: true,
                  color: "status-warning",
                  noWrap: true,
                  help: t("inspector.attempt", { attempt: node.attempt }),
                })
              : null,
          ]),
          ui.row({ w: "full", gap: 6, align: "center", wrap: false }, [
            modelIcon,
            ui.text(roleLabel, { size: 11, color: "text-weak", truncate: true, noWrap: true, shrink: true }),
            location?.reference
              ? ui.text(location.reference, { size: 11, mono: true, color: "accent", noWrap: true, shrink: false })
              : null,
            location?.worktree
              ? ui.text(location.worktree, { size: 11, mono: true, color: "text-weaker", truncate: true, noWrap: true, shrink: true })
              : null,
          ]),
        ]),
        ui.row({ gap: 6, align: "center", shrink: false }, [
          review && review.state !== "pending"
            ? renderReviewChip(review, t)
            : ui.text(statusText(displayStatus, t), {
                size: 11,
                weight: waitingGate || waitingQuestion || pendingHost ? "medium" : "regular",
                color: toneColorToken(tone),
                noWrap: true,
              }),
          ui.icon("chevron-right", { size: 12, color: "icon-weak" }),
        ]),
      ],
    )
  })

  if (hiddenCount > 0) {
    rows.push(
      ui.frame(
        {
          key: `${keyPrefix}:more`,
          direction: "row",
          w: "full",
          px: 10,
          py: 6,
          radius: 7,
          fill: toneBgToken("muted"),
          hover: "surface-hover",
          justify: "center",
          align: "center",
          cursor: "pointer",
          onPress: () => onSelect(ordered[0].id),
        },
        [
          ui.text(t("run.moreNodes", { count: hiddenCount }), {
            size: 11,
            weight: "medium",
            color: "text-weak",
          }),
        ],
      ),
    )
  }

  return ui.col({ w: "full", gap: 5 }, rows)
}
