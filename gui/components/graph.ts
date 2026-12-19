import ui from "@opencode/ui"
import type { TranslateFn } from "../i18n"
import type { ModelIconRenderer } from "../model-icons"
import type { DagViewNode, DagViewRun } from "../types"
import {
  computeWaveConnectorShapes,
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

  const border: SemanticToken = selected
    ? "accent"
    : waitingGate || pendingHostPrompts
      ? "status-warning"
      : waitingQuestion
        ? "status-info"
        : failed || review?.tone === "danger"
          ? "status-danger"
          : running
            ? "status-warning"
            : "border-base"

  const fill: SemanticToken = selected
    ? "surface-selected"
    : waitingGate
      ? "status-warning-bg"
      : "surface-1"

  const location = nodeCardLocation(node, defaultDirectory, { omitSharedWorktree })
  const showAttempt = node.attempt > 1
  const modelIcon = !isGate && node.model ? icons.render(node.model, dark, 14) : null
  const roleLabel = isGate
    ? t("kind.gate")
    : node.agent.trim() || t("kind.unassigned")

  const statusTag = waitingGate
    ? t("status.waiting_approval")
    : waitingQuestion
      ? t("status.waiting_input")
      : pendingHostPrompts
        ? t("prompt.heading", { count: node.hostPrompts?.length ?? 1 })
        : undefined

  return ui.frame(
    {
      key: `${keyPrefix}:node:${node.id}`,
      direction: "col",
      grow: 1,
      shrink: true,
      minW: 120,
      maxW: 260,
      px: 10,
      py: 8,
      gap: 4,
      radius: 10,
      fill,
      hover: selected ? "surface-selected" : "surface-hover",
      press: "surface-press",
      border,
      borderWidth: selected ? 1.5 : 1,
      focusable: true,
      cursor: "pointer",
      role: "button",
      label: `${name.primary} (${statusText(displayStatus, t)})`,
      onPress: () => onSelect(node.id),
    },
    [
      // Row 1: status icon + node title + optional review/attempt mark
      ui.row({ w: "full", gap: 6, align: "center" }, [
        ui.icon(review ? review.icon : statusIcon(displayStatus, node.kind), {
          size: 14,
          color: toneColorToken(tone),
          shrink: false,
        }),
        ui.text(name.primary, {
          size: 12,
          weight: "semibold",
          color: failed ? "status-danger" : waitingGate ? "status-warning" : "text-strong",
          truncate: true,
          noWrap: true,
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
          : review && review.state !== "pending"
            ? renderReviewChip(review, t)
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
          ui.text(roleLabel, {
            size: 11,
            color: "text-weak",
            truncate: true,
            noWrap: true,
            shrink: true,
          }),
        ]),
        statusTag
          ? ui.text(statusTag, {
              size: 10,
              weight: "medium",
              color: toneColorToken(tone),
              noWrap: true,
              shrink: false,
            })
          : ui.text(statusText(displayStatus, t), {
              size: 10,
              color: failed ? "status-danger" : "text-weaker",
              noWrap: true,
              shrink: false,
            }),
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
  options?: { readonly keyPrefix?: string; readonly availableWidth?: number },
): UiNode {
  const keyPrefix = options?.keyPrefix ?? "graph"
  const layers = dialogLayers(run)
  const shared = runSharedWorktree(run)
  const omitSharedWorktree = Boolean(shared)

  // Automatically fall back to clean list view when the pane is too narrow for multi-node wave rows.
  const maxWaveSize = layers.reduce((max, wave) => Math.max(max, wave.length), 0)
  if ((options?.availableWidth ?? 500) < 300 || (maxWaveSize > 2 && (options?.availableWidth ?? 500) < maxWaveSize * 145)) {
    return renderNodeList(run, selectedNodeId, defaultDirectory, icons, dark, t, onSelect, {
      keyPrefix: `${keyPrefix}:narrow`,
      compact: (options?.availableWidth ?? 500) < 340,
    })
  }

  const children: UiNode[] = []
  for (let i = 0; i < layers.length; i++) {
    const wave = layers[i]
    children.push(
      ui.row(
        {
          key: `${keyPrefix}:wave:${i}`,
          w: "full",
          gap: 10,
          justify: "center",
          align: "stretch",
        },
        // Equal-width slots keep card centers aligned with the canvas on large panels,
        // even after individual cards hit their maxW.
        wave.map((node) => ui.row({ grow: 1, w: 0, minW: 120, justify: "center" }, [
          renderNodeCard(
            run,
            node,
            node.id === selectedNodeId,
            defaultDirectory,
            omitSharedWorktree,
            icons,
            dark,
            t,
            onSelect,
            keyPrefix,
          ),
        ])),
      ),
    )
    if (i < layers.length - 1) {
      const shapes = computeWaveConnectorShapes(wave, layers[i + 1], selectedNodeId, 28)
      if (shapes.length > 0) {
        children.push(
          ui.canvas({
            key: `${keyPrefix}:wire:${i}`,
            w: "full",
            h: 28,
            viewBox: [1000, 28],
            shapes,
          }),
        )
      }
    }
  }

  return ui.frame(
    {
      direction: "col",
      w: "full",
      px: 12,
      py: 14,
      gap: 0,
      radius: 10,
      fill: "bg-weak",
      border: "border-weak",
      borderWidth: 1,
    },
    children,
  )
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
