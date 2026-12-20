import ui from "@opencode/ui"
import type { TranslateFn } from "../i18n"
import type { ModelIconRenderer } from "../model-icons"
import type { IolausController } from "../state"
import type { DagViewNode, DagViewRun, InspectorTab } from "../types"
import {
  breakableDisplayPath,
  describeNodeReview,
  dialogNodes,
  displayNodeName,
  nodeDisplayStatus,
  nodeNeighbors,
  nodeReceiptItems,
  nodeResult,
  nodeSessionReuseLabel,
  nodeWorktreeHydrationSummary,
  nodeWorktreeProvenance,
  resolveInspectorKeyAction,
  runClockText,
  runDialogReviewSummary,
  runDisplayTitle,
  settledCount,
  type NodeReceiptItem,
} from "../view-model"
import {
  renderModelFallbackChain,
  renderModelIdentity,
  renderNoticeBanner,
  renderReviewChip,
  renderStatusPill,
} from "./common"
import { renderDagGraph, renderNodeList } from "./graph"
import { inspectorLayout, type GraphControls } from "../graph-layout"

export interface InspectorRenderDeps {
  readonly windowWidth: number
  readonly splitRatio: number
  readonly resize: (ratio: number) => void
  readonly graph: GraphControls
  readonly reading: boolean
  readonly toggleReading: () => void
  readonly controller: IolausController
  readonly icons: ModelIconRenderer
  readonly t: TranslateFn
  readonly now: () => number
  readonly narrow: boolean
  readonly dark: boolean
  readonly noteEditor: Editor
  readonly copyText: (text: string) => void
  readonly formatTime: (ms: number) => string
  readonly notifyToast: (kind: "info" | "success" | "error", title: string, description?: string) => void
}

function renderKV(label: string, value: UiNode | string): UiNode {
  return ui.row({ w: "full", gap: 10, align: "start" }, [
    ui.text(label, { w: 76, size: 12, color: "text-weak", shrink: false }),
    ui.col({ grow: 1, shrink: true, minW: 0 }, [
      typeof value === "string"
        ? ui.text(value, { w: "full", size: 12, color: "text-base", wrap: true, selectable: true })
        : value,
    ]),
  ])
}

function renderReceiptPill(
  item: NodeReceiptItem,
  t: TranslateFn,
  onPress?: () => void,
  highlighted = false,
): UiNode {
  let label = item.label
  if (item.kind === "missing_claims") {
    label = t("receipt.missingClaims", { claims: item.claims?.join(", ") ?? item.label })
  } else if (item.kind === "checker_failed") {
    label = t("receipt.checkerFailed", { checker: item.checker ?? item.label, count: item.count ?? 1 })
  } else if (item.kind === "checker_issues") {
    label = t("receipt.checkerIssues", { checker: item.checker ?? item.label, count: item.count ?? 1 })
  } else if (item.kind === "verify_issues") {
    label = t("receipt.verifyIssues", { count: item.count ?? 1 })
  }

  const fill: SemanticToken =
    item.tone === "success"
      ? "status-success-bg"
      : item.tone === "danger"
        ? "status-danger-bg"
        : "status-warning-bg"
  const color: SemanticToken =
    item.tone === "success"
      ? "status-success"
      : item.tone === "danger"
        ? "status-danger"
        : "status-warning"
  const icon: IconName =
    item.tone === "success"
      ? "circle-check"
      : item.tone === "danger"
        ? "circle-x"
        : "warning"

  return ui.frame(
    {
      key: `receipt:${item.id}`,
      direction: "row",
      px: 7,
      py: 3,
      gap: 4,
      radius: 99,
      fill,
      border: highlighted ? "accent" : color,
      borderWidth: highlighted ? 1.5 : 1,
      align: "center",
      cursor: onPress ? "pointer" : "default",
      onPress: onPress ? () => onPress() : undefined,
    },
    [
      ui.icon(icon, { size: 12, color }),
      ui.text(label, { size: 11, weight: "medium", color, wrap: true }),
    ],
  )
}

function buildCopyText(run: DagViewRun, node: DagViewNode, tab: InspectorTab, t: TranslateFn): string {
  const name = displayNodeName(node, Boolean(run.observed))
  const header = `${runDisplayTitle(run)} / ${name.heading}`
  if (tab === "task") {
    return `${header}\n\n${node.kind === "gate" ? node.prompt ?? "" : node.task ?? ""}`.trim()
  }
  if (tab === "verification") {
    const parts = [header]
    const review = describeNodeReview(node)
    if (review) parts.push(`Review: ${review.state}${review.round ? ` (R${review.round})` : ""}`)
    if (node.receipt) parts.push(JSON.stringify(node.receipt, null, 2))
    return parts.join("\n\n")
  }
  if (tab === "execution") {
    const lines = [
      header,
      `${t("meta.nodeId")}: ${node.id}`,
      `${t("meta.run")}: ${run.runID} (gen ${run.generation})`,
      ...(node.sessionID ? [`${t("meta.sessionId")}: ${node.sessionID}`] : []),
      ...(node.model ? [`${t("meta.model")}: ${node.model}`] : []),
      ...(node.directory ? [`${t("meta.directory")}: ${node.directory}`] : []),
      ...(node.branch ? [`${t("meta.worktree")}: ${node.branch}`] : []),
      ...(node.error ? [`${t("inspector.errorHeading")}: ${node.error}`] : []),
      ...(node.timeline?.length
        ? ["", ...node.timeline.map((ev) => `${new Date(ev.createdAt).toISOString()}  ${ev.type}`)]
        : []),
    ]
    return lines.join("\n")
  }
  const body = node.kind === "gate"
    ? node.prompt ?? ""
    : node.result
      ? nodeResult(node.result).text
      : node.error ?? ""
  return `${header}\n\n${body}`.trim()
}

// A gate has no agent receipt of its own. Show the immediate dependencies as
// evidence, without treating a review verdict as the user's decision.
function gateEvidence(run: DagViewRun, node: DagViewNode, deps: InspectorRenderDeps): UiNode | null {
  const { t, controller } = deps
  const { upstream } = nodeNeighbors(run, node.id)
  const scope = controller.getInspector().scope
  if (!scope || !upstream.length) return null
  return ui.col({ w: "full", gap: 8 }, [
    ui.text(t("inspector.upstream"), { size: 12, weight: "semibold", color: "text-weak" }),
    ...upstream.map(parent => {
      const review = describeNodeReview(parent)
      const previous = parent.resultAttempt !== undefined && parent.resultAttempt !== parent.attempt
      const text = parent.result && !previous ? nodeResult(parent.result).text : undefined
      return ui.frame({ key: `evidence:${parent.id}`, w: "full", gap: 7, pad: 10, fill: "surface-1", radius: 9,
        border: "border-weak", borderWidth: 1, hover: "surface-hover", cursor: "pointer", focusable: true, role: "button",
        label: displayNodeName(parent, false).primary, help: t("inspector.upstreamHint"),
        onPress: () => controller.selectNode(scope, run.runID, parent.id),
      }, [
        ui.row({ w: "full", align: "center", gap: 7 }, [
          ui.text(displayNodeName(parent, false).primary, { size: 13, grow: 1, shrink: true, truncate: true, noWrap: true, weight: "medium" }),
          review ? renderReviewChip(review, t, { detailed: true, totalRounds: run.reviewRounds }) : null,
          ui.icon("arrow-right", { size: 13, color: "icon-weak" }),
        ]),
        ui.text(previous ? t("inspector.prevAttemptResult", { attempt: parent.resultAttempt! }) :
          text ? text.slice(0, 320) + (text.length > 320 || parent.truncatedResult ? "…" : "") : t("inspector.noResult"),
          { w: "full", size: 12, color: "text-base", wrap: true, maxLines: 4 }),
      ])
    }),
  ])
}

function renderResultTab(
  run: DagViewRun,
  node: DagViewNode,
  defaultDirectory: string | undefined,
  deps: InspectorRenderDeps,
): UiNode {
  const { controller, icons, dark, t } = deps
  const isGate = node.kind === "gate"
  const receipts = nodeReceiptItems(node)
  const fallbackChain = renderModelFallbackChain(node, icons, dark, t)
  const dir = node.directory ?? run.directory ?? defaultDirectory
  const showPrevAttempt = node.resultAttempt !== undefined && node.resultAttempt < node.attempt
  const parsedResult = node.result ? nodeResult(node.result) : undefined
  const showSummaryCard = Boolean(
    fallbackChain ||
      (!isGate && node.kind !== "judge" && (dir || node.worktree || node.branch)) ||
      receipts.length > 0,
  )

  return ui.col({ w: "full", gap: 12 }, [
    // Previous attempt disclaimer: old results MUST NOT masquerade as current attempt output
    showPrevAttempt
      ? renderNoticeBanner(
          "warning",
          "warning",
          t("inspector.prevAttemptResult", { attempt: node.resultAttempt! }),
        )
      : null,
    // Execution error
    node.error
      ? renderNoticeBanner("danger", "circle-x", `${t("inspector.errorHeading")}: ${node.error}`)
      : null,
    // Child question visibility
    node.question
      ? ui.frame(
          {
            direction: "col",
            w: "full",
            pad: 12,
            gap: 6,
            radius: 10,
            fill: "status-info-bg",
            border: "status-info",
            borderWidth: 1,
          },
          [
            ui.row({ w: "full", gap: 6, align: "center", justify: "between" }, [
              ui.row({ gap: 6, align: "center" }, [
                ui.icon("speech-bubble", { size: 14, color: "status-info" }),
                ui.text(t("question.heading"), { size: 12, weight: "semibold", color: "status-info" }),
              ]),
              ui.badge({
                text:
                  node.question.phase === "awaiting_answer"
                    ? t("question.awaiting")
                    : node.question.phase === "answer_received"
                      ? t("question.recorded")
                      : node.question.phase === "resuming"
                        ? t("question.resuming")
                        : t("question.unresolved"),
                variant: node.question.phase === "unresolved" ? "danger" : "accent",
              }),
            ]),
            ui.markdown({ source: node.question.text, size: "small", selectable: true }),
            ui.text(t("question.handoff"), { size: 11, color: "text-weak", wrap: true }),
          ],
        )
      : null,
    // Host prompts visibility
    node.hostPrompts && node.hostPrompts.length > 0
      ? ui.frame(
          {
            direction: "col",
            w: "full",
            pad: 12,
            gap: 6,
            radius: 10,
            fill: "status-warning-bg",
            border: "status-warning",
            borderWidth: 1,
          },
          [
            ui.row({ gap: 6, align: "center" }, [
              ui.icon("warning", { size: 14, color: "status-warning" }),
              ui.text(t("prompt.heading", { count: node.hostPrompts.length }), {
                size: 12,
                weight: "semibold",
                color: "status-warning",
              }),
            ]),
            ...node.hostPrompts.map((prompt, idx) =>
              ui.col({ key: `hp:${idx}`, gap: 2 }, [
                ui.text(
                  prompt.kind === "permission"
                    ? t("prompt.permission", { action: prompt.action })
                    : t("prompt.form", { title: prompt.title }),
                  { size: 12, weight: "medium", color: "text-strong" },
                ),
                prompt.kind === "permission" && prompt.resources.length > 0
                  ? ui.text(prompt.resources.join(", "), { size: 11, mono: true, color: "text-weak", wrap: true })
                  : null,
                prompt.kind === "permission" && prompt.message
                  ? ui.text(prompt.message, { size: 11, color: "text-weak", wrap: true })
                  : null,
              ]),
            ),
            ui.text(t("prompt.handoff"), { size: 11, color: "text-weak", wrap: true }),
          ],
        )
      : null,
    // Compact metadata summary card
    showSummaryCard
      ? ui.frame(
          {
            direction: "col",
            w: "full",
            pad: 12,
            gap: 8,
            radius: 10,
            fill: "surface-1",
            border: "border-weak",
            borderWidth: 1,
          },
          [
            fallbackChain ? renderKV(t("meta.fallback"), fallbackChain) : null,
            !isGate && node.kind !== "judge" && dir
              ? renderKV(
                  t("meta.directory"),
                  ui.text(
                    `${node.reference ? `@${node.reference}: ` : ""}${breakableDisplayPath(dir)}${node.worktreeState === "removed" ? " (removed)" : ""}`,
                    { w: "full", size: 12, mono: true, color: "text-base", selectable: true, wrap: true },
                  ),
                )
              : null,
            !isGate && node.kind !== "judge" && (node.worktree || node.branch)
              ? renderKV(
                  t("meta.worktree"),
                  ui.row({ gap: 6, align: "center", wrap: true }, [
                    ui.icon("branch", { size: 12, color: "status-info" }),
                    ui.text(node.branch || "worktree", { size: 12, mono: true, color: "text-base" }),
                  ]),
                )
              : null,
            receipts.length > 0
              ? renderKV(
                  t("meta.checks"),
                  ui.row(
                    { gap: 6, wrap: true, align: "center" },
                    receipts.map((item) =>
                      renderReceiptPill(item, t, () => controller.setInspectorTab("verification", item.id)),
                    ),
                  ),
                )
              : null,
          ],
        )
      : null,
    // Truncation banner if result excerpt was truncated by server
    node.truncatedResult
      ? renderNoticeBanner("info", "info", t("inspector.truncatedResult"))
      : null,
    // Main output / approval prompt
    isGate ? gateEvidence(run, node, deps) : null,
    isGate
      ? node.prompt
        ? ui.col({ w: "full", gap: 6 }, [
            ui.text(t("gate.promptHeading"), { size: 12, weight: "semibold", color: "text-weak" }),
            ui.markdown({ source: node.prompt, size: "normal", selectable: true }),
          ])
        : ui.text(t("inspector.noResult"), { size: 13, color: "text-weak" })
      : parsedResult
        ? parsedResult.markdown
          ? ui.markdown({ source: parsedResult.text, size: "normal", selectable: true })
          : ui.code({ content: parsedResult.text, language: "json", wrap: true })
        : !node.error && !node.question && !(node.hostPrompts?.length)
          ? ui.text(t("inspector.noResult"), { size: 13, color: "text-weak" })
          : null,
  ])
}

function renderTaskTab(
  run: DagViewRun,
  node: DagViewNode,
  deps: InspectorRenderDeps,
): UiNode {
  const { controller, t } = deps
  const isGate = node.kind === "gate"
  const source = isGate ? node.prompt : node.task
  const { upstream } = nodeNeighbors(run, node.id)
  const scope = controller.getInspector().scope

  return ui.col({ w: "full", gap: 12 }, [
    !isGate && node.truncatedTask
      ? renderNoticeBanner("info", "info", t("inspector.truncatedTask"))
      : null,
    source?.trim()
      ? ui.frame(
          {
            direction: "col",
            w: "full",
            pad: 12,
            radius: 10,
            fill: "surface-1",
            border: "border-weak",
            borderWidth: 1,
          },
          [ui.markdown({ source, size: "normal", selectable: true })],
        )
      : ui.text(t("inspector.noTask"), { size: 13, color: "text-weak" }),
    upstream.length > 0 && scope
      ? ui.col({ w: "full", gap: 6 }, [
          ui.text(t("inspector.upstream"), { size: 12, weight: "semibold", color: "text-weak" }),
          ui.row(
            { w: "full", gap: 6, wrap: true },
            upstream.map((parent) =>
              ui.button({
                key: `task:up:${parent.id}`,
                text: displayNodeName(parent, Boolean(run.observed)).primary,
                icon: "arrow-left",
                size: "small",
                variant: "outline",
                help: t("inspector.upstreamHint"),
                onPress: () => controller.selectNode(scope, run.runID, parent.id),
              }),
            ),
          ),
        ])
      : null,
  ])
}

function renderVerificationTab(
  run: DagViewRun,
  node: DagViewNode,
  highlightId: string | undefined,
  deps: InspectorRenderDeps,
): UiNode {
  const { t } = deps
  const review = describeNodeReview(node)
  const receipt = node.receipt
  const items = nodeReceiptItems(node)

  if (!review && !receipt) {
    if (node.kind === "gate") {
      const evidence = gateEvidence(run, node, deps)
      if (evidence) return evidence
    }
    return ui.col({ w: "full", gap: 8, py: 8 }, [
      renderNoticeBanner("muted", "info", t("inspector.noVerification")),
    ])
  }

  return ui.col({ w: "full", gap: 12 }, [
    review
      ? ui.frame(
          {
            direction: "col",
            w: "full",
            pad: 12,
            gap: 8,
            radius: 10,
            fill: "surface-1",
            border: "border-weak",
            borderWidth: 1,
          },
          [
            ui.row({ w: "full", gap: 8, align: "center", justify: "between" }, [
              renderReviewChip(review, t, { detailed: true, totalRounds: run.reviewRounds }),
              review.round !== undefined
                ? ui.text(
                    run.reviewRounds !== undefined
                      ? t("review.roundOf", { round: review.round, total: run.reviewRounds })
                      : t("review.roundDetail", { round: review.round }),
                    { size: 11, mono: true, color: "text-weak" },
                  )
                : null,
            ]),
          ],
        )
      : null,
    review && node.result && (node.resultAttempt === undefined || node.resultAttempt === node.attempt)
      ? ui.markdown({ source: nodeResult(node.result).text, size: "small", selectable: true })
      : null,
    node.truncatedResult && review ? renderNoticeBanner("info", "info", t("inspector.truncatedResult")) : null,
    receipt
      ? ui.frame(
          {
            direction: "col",
            w: "full",
            pad: 12,
            gap: 10,
            radius: 10,
            fill: "surface-1",
            border: "border-weak",
            borderWidth: 1,
          },
          [
            ui.row({ w: "full", gap: 8, align: "center", justify: "between" }, [
              ui.badge({
                text:
                  receipt.status === "clean"
                    ? t("receipt.clean")
                    : receipt.status === "verified"
                      ? t("receipt.verified")
                      : t("receipt.unverified"),
                variant: receipt.status === "unverified" ? "warning" : "success",
              }),
              receipt.status === "unverified" && receipt.nudges && receipt.nudges > 0
                ? ui.text(t("receipt.rechecked", { count: receipt.nudges }), {
                    size: 11,
                    color: "text-weak",
                  })
                : null,
            ]),
            items.length > 0
              ? ui.row(
                  { w: "full", gap: 6, wrap: true },
                  items.map((item) => renderReceiptPill(item, t, undefined, item.id === highlightId)),
                )
              : null,
            ui.text(t("receipt.scopeNote"), { size: 11, color: "text-weaker", wrap: true }),
          ],
        )
      : null,
  ])
}

function renderExecutionTab(
  run: DagViewRun,
  node: DagViewNode,
  defaultDirectory: string | undefined,
  deps: InspectorRenderDeps,
): UiNode {
  const { icons, dark, t, formatTime } = deps
  const dir = node.directory ?? run.directory ?? defaultDirectory
  const provenance = nodeWorktreeProvenance(node)
  const hydration = nodeWorktreeHydrationSummary(node)
  const reuse = nodeSessionReuseLabel(node)
  const fallback = renderModelFallbackChain(node, icons, dark, t)
  const timeline = node.timeline

  return ui.col({ w: "full", gap: 12 }, [
    ui.frame(
      {
        direction: "col",
        w: "full",
        pad: 12,
        gap: 8,
        radius: 10,
        fill: "surface-1",
        border: "border-weak",
        borderWidth: 1,
      },
      [
        renderKV(t("meta.nodeId"), ui.text(node.id, { w: "full", size: 12, mono: true, color: "text-base", selectable: true, wrap: true })),
        renderKV(
          t("meta.run"),
          ui.text(`${run.runID} · ${t("run.gen", { gen: run.generation })}`, {
            w: "full",
            size: 12,
            mono: true,
            color: "text-base",
            selectable: true,
            wrap: true,
          }),
        ),
        node.sessionID
          ? renderKV(
              t("meta.sessionId"),
              ui.text(node.sessionID, { w: "full", size: 12, mono: true, color: "text-base", selectable: true, wrap: true }),
            )
          : null,
        node.kind !== "gate" && node.model
          ? renderKV(t("meta.model"), renderModelIdentity(node.model, icons, dark, 14) ?? node.model)
          : null,
        node.attempt > 1 ? renderKV(t("meta.status"), t("inspector.attempt", { attempt: node.attempt })) : null,
        fallback ? renderKV(t("meta.fallback"), fallback) : null,
        reuse ? renderKV(t("meta.session"), reuse) : null,
        dir
          ? renderKV(
              t("meta.directory"),
              ui.text(
                `${node.reference ? `@${node.reference}: ` : ""}${breakableDisplayPath(dir)}${node.worktreeState === "removed" ? " (removed)" : ""}`,
                { w: "full", size: 12, mono: true, color: "text-base", selectable: true, wrap: true },
              ),
            )
          : null,
        node.worktree || node.branch
          ? renderKV(
              t("meta.worktree"),
              ui.text(`${node.branch || "worktree"}${node.worktreeState === "removed" ? " (removed)" : ""}`, {
                size: 12,
                mono: true,
                color: "text-base",
              }),
            )
          : null,
        provenance ? renderKV(provenance.kind === "target" ? t("meta.target") : t("meta.base"), provenance.text) : null,
        node.worktreeSet ? renderKV(t("meta.set"), node.worktreeSet) : null,
        node.worktreeState === "jj-colocated" ? renderKV(t("meta.vcs"), "jj (colocated)") : null,
        hydration ? renderKV(t("meta.hydrate"), hydration.text) : null,
        node.error
          ? renderKV(
              t("inspector.errorHeading"),
              ui.text(node.error, { size: 12, color: "status-danger", wrap: true, selectable: true }),
            )
          : null,
      ],
    ),
    // Real durable timeline events (current generation, up to latest 200 run events filtered to this node)
    ui.col({ w: "full", gap: 6 }, [
      ui.text(t("timeline.heading"), { size: 12, weight: "semibold", color: "text-strong" }),
      ui.text(t("timeline.note"), { size: 11, color: "text-weaker", wrap: true }),
      timeline && timeline.length > 0
        ? ui.frame(
            {
              direction: "col",
              w: "full",
              pad: 10,
              gap: 6,
              radius: 10,
              fill: "surface-1",
              border: "border-weak",
              borderWidth: 1,
            },
            timeline.map((event, idx) =>
              ui.row({ key: `tl:${idx}:${event.createdAt}`, w: "full", gap: 10, align: "center" }, [
                ui.text(formatTime(event.createdAt), {
                  w: 72,
                  size: 11,
                  mono: true,
                  tabular: true,
                  color: "text-weaker",
                  shrink: false,
                }),
                ui.text(event.type, {
                  size: 12,
                  mono: true,
                  color: event.type.includes("fail") || event.type.includes("reject")
                    ? "status-danger"
                    : event.type.includes("complete") || event.type.includes("approv")
                      ? "status-success"
                      : "text-base",
                  grow: 1,
                  shrink: true,
                  wrap: true,
                }),
              ]),
            ),
          )
        : ui.text(t("inspector.noTimeline"), { size: 12, color: "text-weak" }),
    ]),
  ])
}

function renderGateFooter(
  run: DagViewRun,
  node: DagViewNode,
  deps: InspectorRenderDeps,
): UiNode | null {
  const { controller, noteEditor, t, notifyToast } = deps
  const insp = controller.getInspector()
  const scope = insp.scope
  if (!scope || run.observed || node.status !== "waiting_approval") return null

  const state = controller.getScope(scope)
  const detailLoaded = state.detailByRunId.has(run.runID)
  const offlineOrStale = controller.isOffline(scope) || state.stale || !detailLoaded
  const submitting = Boolean(insp.submittingKey)
  const confirm = insp.confirm
  const nativePending = node.nativeGatePending === true

  if (nativePending) {
    return ui.frame(
      {
        direction: "row",
        w: "full",
        px: 16,
        py: 10,
        gap: 8,
        align: "center",
        fill: "status-warning-bg",
        border: "status-warning",
        borderSides: [1, 0, 0, 0],
      },
      [
        ui.icon("gate", { size: 14, color: "status-warning", shrink: false }),
        ui.text(t("gate.hostFormNotice"), {
          size: 12,
          weight: "medium",
          color: "status-warning",
          wrap: true,
          grow: 1,
          shrink: true,
        }),
      ],
    )
  }

  if (confirm && confirm.runID === run.runID && confirm.nodeID === node.id) {
    const isApprove = confirm.decision === "approve"
    return ui.frame(
      {
        direction: "col",
        w: "full",
        px: 16,
        py: 12,
        gap: 8,
        fill: isApprove ? "status-success-bg" : "status-danger-bg",
        border: isApprove ? "status-success" : "status-danger",
        borderSides: [1, 0, 0, 0],
      },
      [
        ui.text(isApprove ? t("gate.confirmApproveTitle") : t("gate.confirmRejectTitle"), {
          size: 13,
          weight: "semibold",
          color: "text-strong",
        }),
        ui.text(
          isApprove
            ? t("gate.confirmApproveBody", {
                run: confirm.runName,
                gen: confirm.generation,
                node: confirm.nodeTitle,
                attempt: confirm.attempt,
              })
            : t("gate.confirmRejectBody", {
                run: confirm.runName,
                gen: confirm.generation,
                node: confirm.nodeTitle,
                attempt: confirm.attempt,
              }),
          { size: 12, color: "text-base", wrap: true },
        ),
        ui.field({
          key: "inspector:gate-note",
          editor: noteEditor,
          placeholder: t("gate.notePlaceholder"),
          size: "small",
          disabled: submitting,
        }),
        ui.row({ w: "full", gap: 8, align: "center", justify: "between" }, [
          ui.text(t("gate.disclaimer"), { size: 11, color: "text-weak", wrap: true, grow: 1, shrink: true }),
          ui.row({ gap: 8, shrink: false }, [
            ui.button({
              key: "inspector:gate-cancel",
              text: t("gate.cancel"),
              variant: "outline",
              size: "small",
              disabled: submitting,
              onPress: () => {
                if (controller.getInspector().confirm !== confirm) return
                noteEditor.SetText("")
                controller.cancelGateDecision()
              },
            }),
            ui.button({
              key: "inspector:gate-confirm",
              text: submitting
                ? t("gate.submitting")
                : isApprove
                  ? t("gate.confirmApprove")
                  : t("gate.confirmReject"),
              variant: isApprove ? "primary" : "danger",
              size: "small",
              loading: submitting,
              disabled: submitting || offlineOrStale,
              onPress: async () => {
                if (controller.getInspector().confirm !== confirm) return
                const note = noteEditor.Text()
                const outcome = await controller.submitGateDecision(note)
                if (outcome.ok) {
                  noteEditor.SetText("")
                  notifyToast("success", isApprove ? t("gate.approvedToast") : t("gate.rejectedToast"))
                } else if (outcome.scopeChanged) {
                  notifyToast("info", t("gate.scopeChanged"))
                } else if (outcome.stale) {
                  notifyToast("info", t("gate.staleConflict"), outcome.message)
                } else if (outcome.message) {
                  notifyToast("error", t("gate.actionFailed", { reason: outcome.message }))
                }
              },
            }),
          ]),
        ]),
      ],
    )
  }

  return ui.frame(
    {
      direction: "col",
      w: "full",
      px: 16,
      py: 10,
      gap: 6,
      fill: "surface-1",
      border: "border-weak",
      borderSides: [1, 0, 0, 0],
    },
    [
      insp.actionError
        ? ui.text(t("gate.actionFailed", { reason: insp.actionError }), { size: 11, color: "status-danger", wrap: true })
        : null,
      ui.row({ w: "full", gap: 8, align: "center", justify: "between", wrap: true }, [
        ui.text(t("gate.disclaimer"), { size: 11, color: "text-weak", wrap: true, grow: 1, shrink: true }),
        ui.row({ gap: 8, shrink: false }, [
          ui.button({
            key: "inspector:reject-btn",
            text: t("gate.reject"),
            variant: "outline",
            size: "small",
            disabled: offlineOrStale || submitting,
            onPress: () => {
              noteEditor.SetText("")
              controller.beginGateDecision(scope, run, node, "reject")
            },
          }),
          ui.button({
            key: "inspector:approve-btn",
            text: t("gate.approve"),
            variant: "primary",
            size: "small",
            disabled: offlineOrStale || submitting,
            onPress: () => {
              noteEditor.SetText("")
              controller.beginGateDecision(scope, run, node, "approve")
            },
          }),
        ]),
      ]),
    ],
  )
}

function renderKeyHint(text: string): UiNode {
  const space = text.indexOf(" ")
  const keys = space > 0 ? text.slice(0, space) : text
  const action = space > 0 ? text.slice(space + 1) : ""
  return ui.row({ gap: 5, align: "center", shrink: false }, [
    ...keys.split("/").map(key => ui.frame(
      {
        direction: "row",
        px: 5,
        py: 1,
        radius: 4,
        fill: "surface-2",
        border: "border-base",
        borderWidth: 1,
        align: "center",
      },
      [
        ui.text(key, { size: 11, weight: "medium", mono: true, color: "text-strong", noWrap: true }),
      ],
    )),
    action ? ui.text(action, { size: 11, color: "text-weak", noWrap: true }) : null,
  ])
}

function renderKeyline(
  canApproveReject: boolean,
  hasSession: boolean,
  narrow: boolean,
  mapOnly: boolean,
  t: TranslateFn,
): UiNode | null {
  if (narrow) return null
  const items: (UiNode | null)[] = [
    renderKeyHint(t("keys.select")),
    !mapOnly ? renderKeyHint(t("keys.tab")) : null,
    !mapOnly && hasSession ? renderKeyHint(t("keys.session")) : null,
    !mapOnly && canApproveReject ? renderKeyHint(t("keys.approve")) : null,
    !mapOnly && canApproveReject ? renderKeyHint(t("keys.reject")) : null,
  ]

  return ui.frame(
    {
      direction: "row",
      w: "full",
      px: 16,
      py: 8,
      gap: 14,
      fill: "surface-1",
      border: "border-weak",
      borderSides: [1, 0, 0, 0],
      align: "center",
      justify: "between",
    },
    [
      ui.row({ gap: 14, align: "center", wrap: true, shrink: true }, items),
      renderKeyHint(t("keys.close")),
    ],
  )
}

export function renderNodeInspectorDialog(deps: InspectorRenderDeps): UiNode {
  const { controller, icons, dark, t, narrow, now } = deps
  const insp = controller.getInspector()
  const scope = insp.scope

  if (!insp.open || !scope || !insp.runID) {
    return ui.col({ pad: 16, gap: 8 }, [
      ui.dialogHeader({ title: t("inspector.title") }),
      ui.text(t("run.empty"), { size: 13, color: "text-weak" }),
    ])
  }

  const state = controller.getScope(scope)
  const run = controller.getResolvedRun(scope, insp.runID)
  if (!run) {
    return ui.col({ pad: 16, gap: 8 }, [
      ui.dialogHeader({ title: t("inspector.title") }),
      state.detailLoadingRunId === insp.runID
        ? ui.row({ gap: 8, align: "center" }, [ui.loader({ size: 14 }), ui.text(t("run.detailLoading"), { size: 12, color: "text-weak" })])
        : renderNoticeBanner("warning", "warning", state.detailErrorByRunId.get(insp.runID) || t("run.detailUnavailable")),
    ])
  }

  const ordered = dialogNodes(run)
  const node =
    (insp.nodeID ? run.nodes.find((n) => n.id === insp.nodeID) : undefined) ??
    ordered[0]
  if (!node) {
    return ui.col({ pad: 16, gap: 8 }, [
      ui.dialogHeader({ title: runDisplayTitle(run) }),
      ui.text(t("run.empty"), { size: 13, color: "text-weak" }),
    ])
  }

  const nodeIndex = Math.max(0, ordered.findIndex((n) => n.id === node.id))
  const name = displayNodeName(node, Boolean(run.observed))
  const isGate = node.kind === "gate"
  const review = describeNodeReview(node)
  const runReview = runDialogReviewSummary(run)
  const done = settledCount(run)
  const total = run.nodes.length
  const offline = controller.isOffline(scope)
  const detailLoaded = state.detailByRunId.has(run.runID)
  const canApproveReject =
    !offline &&
    !state.stale &&
    detailLoaded &&
    !run.observed &&
    node.status === "waiting_approval" &&
    node.nativeGatePending !== true &&
    !insp.submittingKey
  const hasSession = Boolean(node.sessionID)
  const { upstream, downstream } = nodeNeighbors(run, node.id)

  const handleKey = (ev: UiEvent) => {
    const keyName = ev.keyName
    if (!keyName) return
    const action = resolveInspectorKeyAction(keyName, {
      narrow,
      mapOnly: insp.mapOnly,
      confirming: Boolean(insp.confirm),
      canApproveReject,
      hasSession,
      activeTab: insp.tab,
    })
    switch (action.type) {
      case "step":
        controller.stepInspectorNode(action.delta)
        break
      case "toggleTab":
        controller.setInspectorTab(insp.tab === "task" ? "result" : "task")
        break
      case "openSession":
        controller.openChildSession(scope, run, node)
        break
      case "approve":
        deps.noteEditor.SetText("")
        controller.beginGateDecision(scope, run, node, "approve")
        break
      case "reject":
        deps.noteEditor.SetText("")
        controller.beginGateDecision(scope, run, node, "reject")
        break
      case "back":
        if (insp.confirm) {
          deps.noteEditor.SetText("")
          controller.cancelGateDecision()
        } else if (narrow && !insp.mapOnly) {
          controller.setInspectorMapOnly(true)
        } else {
          controller.closeInspector()
        }
        break
    }
  }

  // Left pane: Execution path (graph/list + neighbor jumps)
  const split = inspectorLayout(deps.windowWidth, deps.splitRatio)
  const leftPane = ui.col({ w: "full", h: "full", fill: "bg-weak" }, [
    ui.frame(
      {
        direction: "row",
        w: "full",
        px: 12,
        py: 9,
        gap: 8,
        align: "center",
        justify: "between",
        fill: "bg-weak",
        border: "border-weak",
        borderSides: [0, 0, 1, 0],
      },
      [
        ui.row({ gap: 6, align: "center" }, [
          ui.icon("branch", { size: 13, color: "icon-weak" }),
          ui.text(t("inspector.path"), { size: 12, weight: "semibold", color: "text-strong" }),
        ]),
        ui.segmented({
          key: "inspector:map-mode",
          value: state.flowMode,
          items: [
            { id: "graph", icon: "iolaus", label: t("view.graph") },
            { id: "list", icon: "bullet-list", label: t("view.list") },
          ],
          onChange: (ev) => {
            if (ev.value === "graph" || ev.value === "list") {
              controller.setFlowMode(scope, ev.value)
            }
          },
        }),
      ],
    ),
    ui.col({ w: "full", grow: 1, shrink: true, minH: 0, scrollY: true, pad: 12, gap: 8 }, [
      state.flowMode === "graph"
        ? renderDagGraph(
            run,
            node.id,
            scope.directory,
            icons,
            dark,
            t,
            (id) => controller.selectNode(scope, run.runID, id),
            { keyPrefix: `insp:${run.runID}`, availableWidth: Math.max(180, (narrow ? split.width : split.size) - 26), now: now(), ...deps.graph },
          )
        : renderNodeList(
            run,
            node.id,
            scope.directory,
            icons,
            dark,
            t,
            (id) => controller.selectNode(scope, run.runID, id),
            { keyPrefix: `insp:${run.runID}` },
          ),
    ]),
    upstream.length > 0 || downstream.length > 0
      ? ui.frame(
          {
            direction: "row",
            w: "full",
            px: 12,
            py: 8,
            gap: 6,
            wrap: true,
            align: "center",
            fill: "surface-1",
            border: "border-weak",
            borderSides: [1, 0, 0, 0],
          },
          [
            ui.text(t("inspector.relations"), { size: 11, color: "text-weak", noWrap: true }),
            ...upstream.map((up) =>
              ui.button({
                key: `nav:up:${up.id}`,
                text: displayNodeName(up, Boolean(run.observed)).primary,
                icon: "chevron-left",
                size: "small",
                variant: "outline",
                onPress: () => controller.selectNode(scope, run.runID, up.id),
              }),
            ),
            ...downstream.map((down) =>
              ui.button({
                key: `nav:down:${down.id}`,
                text: displayNodeName(down, Boolean(run.observed)).primary,
                icon: "chevron-right",
                size: "small",
                variant: "outline",
                onPress: () => controller.selectNode(scope, run.runID, down.id),
              }),
            ),
          ],
        )
      : null,
  ])

  // Right pane: Node Reader
  const readerTabs: UiTabItem[] = [
    { id: "result", label: isGate ? t("inspector.tab.approval") : t("inspector.tab.result") },
    { id: "task", label: isGate ? t("inspector.tab.request") : t("inspector.tab.task") },
    { id: "verification", label: t("inspector.tab.verification") },
    { id: "execution", label: t("inspector.tab.execution") },
  ]

  const sessionUnavailableReason =
    insp.sessionError === "gate"
      ? t("inspector.sessionGateReason")
      : insp.sessionError === "judge"
        ? t("inspector.sessionJudgeReason")
        : insp.sessionError === "missing"
          ? t("inspector.sessionMissingReason")
          : insp.sessionError?.startsWith("failed:")
            ? t("inspector.sessionOpenFailed", { id: insp.sessionError.slice("failed:".length) })
            : undefined

  const tabBody =
    insp.tab === "task"
      ? renderTaskTab(run, node, deps)
      : insp.tab === "verification"
        ? renderVerificationTab(run, node, insp.highlightReceiptId, deps)
        : insp.tab === "execution"
          ? renderExecutionTab(run, node, scope.directory, deps)
          : renderResultTab(run, node, scope.directory, deps)

  const rightPane = ui.col({ key: "reader-root", focusable: true, w: "full", h: "full", fill: "bg-base" }, [
    // Reader header
    ui.col({ w: "full", px: 16, pt: 12, pb: 8, gap: 6 }, [
      narrow
        ? ui.button({
            key: "inspector:back-to-path",
            text: t("view.backToPath"),
            icon: "chevron-left",
            size: "small",
            variant: "ghost",
            onPress: () => controller.setInspectorMapOnly(true),
          })
        : null,
      ui.row({ w: "full", gap: 8, align: "center", justify: "between" }, [
        ui.row({ gap: 8, align: "center", wrap: true, grow: 1, shrink: true }, [
          ui.text(name.primary, { size: 16, weight: "semibold", color: "text-strong", wrap: true }),
          review ? renderReviewChip(review, t, { detailed: false, totalRounds: run.reviewRounds }) : renderStatusPill(nodeDisplayStatus(node), node.kind, t),
        ]),
        hasSession
          ? ui.button({
              key: "inspector:open-session",
              text: t("inspector.openSession"),
              icon: "arrow-up-right",
              size: "small",
              variant: "outline",
              onPress: () => {
                controller.openChildSession(scope, run, node)
              },
            })
          : isGate ? null : ui.text(t("inspector.sessionUnavailable"), {
              size: 11,
              color: "text-weaker",
              help: isGate
                ? t("inspector.sessionGateReason")
                : node.kind === "judge"
                  ? t("inspector.sessionJudgeReason")
                  : t("inspector.sessionMissingReason"),
            }),
      ]),
      // Role + Full Execution Model ID + Attempt (only >1)
      !isGate
        ? ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
            ui.text(node.agent.trim() || t("kind.unassigned"), { size: 12, weight: "medium", color: "text-weak" }),
            node.model ? ui.text("·", { size: 12, color: "text-weaker" }) : null,
            renderModelIdentity(node.model, icons, dark, 14),
            node.attempt > 1
              ? ui.badge({ text: t("inspector.attempt", { attempt: node.attempt }), variant: "warning" })
              : null,
          ])
        : null,
      sessionUnavailableReason
        ? renderNoticeBanner("warning", "info", sessionUnavailableReason)
        : null,
    ]),
    // Tabs + Copy action
    ui.frame(
      {
        direction: "row",
        w: "full",
        px: 16,
        py: 0,
        align: "center",
        justify: "between",
        fill: "bg-base",
        border: "border-weak",
        borderSides: [0, 0, 1, 0],
      },
      [
        ui.tabs({
          key: "inspector:tabs",
          value: insp.tab,
          variant: "underline",
          size: "small",
          items: readerTabs,
          onChange: (ev) => {
            if (ev.value === "result" || ev.value === "task" || ev.value === "verification" || ev.value === "execution") {
              controller.setInspectorTab(ev.value)
            }
          },
        }),
        ui.button({
          key: "inspector:copy",
          text: insp.copied ? t("inspector.copied") : t("inspector.copy"),
          icon: insp.copied ? "check" : "copy",
          size: "small",
          variant: "ghost",
          onPress: () => {
            deps.copyText(buildCopyText(run, node, insp.tab, t))
            controller.markCopied()
          },
        }),
      ],
    ),
    // Scrollable reading surface — key changes ONLY on node/tab switch so scroll resets on switch but NOT on background refresh!
    ui.col(
      {
        key: `detail-body:${run.runID}:${node.id}:${insp.tab}`,
        w: "full",
        grow: 1,
        shrink: true,
        minH: 0,
        scrollY: true,
        px: 16,
        py: 14,
        gap: 10,
      },
      [
        state.detailLoadingRunId === run.runID && !state.detailByRunId.has(run.runID)
          ? ui.row({ gap: 6, align: "center" }, [
              ui.loader({ size: 12 }),
              ui.text(t("run.detailLoading"), { size: 11, color: "text-weaker" }),
            ])
          : null,
        tabBody,
      ],
    ),
    renderGateFooter(run, node, deps),
  ])

  const body = narrow
    ? insp.mapOnly
      ? leftPane
      : rightPane
    : deps.reading ? ui.col({ w: "full", grow: 1, shrink: true, minH: 0 }, [rightPane]) : ui.splitPane(
        {
          key: "inspector:split",
          dir: "horizontal",
          w: "full",
          grow: 1,
          shrink: true,
          minH: 0,
          size: split.size,
          minSize: split.min,
          maxSize: split.max,
          onResize: ev => {
            if (ev.size && Math.abs(ev.size - split.size) >= 1) deps.resize(ev.size / split.width)
          },
        },
        [leftPane, rightPane],
      )

  return ui.frame(
    {
      key: "inspector:root",
      direction: "col",
      w: "full",
      h: "full",
      fill: "bg-base",
      focusable: true,
      focusReturn: insp.focusReturnKey,
      keys: [
        "ArrowDown",
        "ArrowUp",
        "j",
        "k",
        "t",
        "o",
        "Enter",
        "a",
        "r",
        "Backspace",
        "h",
        "Escape",
      ],
      onKey: handleKey,
    },
    [
      // Top Inspector chrome bar
      ui.frame(
        {
          direction: "row",
          w: "full",
          px: 14,
          py: 9,
          gap: 10,
          align: "center",
          justify: "between",
          fill: "surface-1",
          border: "border-weak",
          borderSides: [0, 0, 1, 0],
        },
        [
          ui.row({ gap: 7, align: "center", grow: 1, shrink: true }, [
            ui.icon("iolaus", { size: 16, color: "accent", shrink: false }),
            ui.text(runDisplayTitle(run), {
              size: 13,
              weight: "semibold",
              color: "text-strong",
              truncate: true,
              noWrap: true,
              shrink: true,
            }),
            runReview ? renderReviewChip(runReview, t) : null,
          ]),
          ui.row({ gap: 8, align: "center", shrink: false }, [
            !narrow ? ui.iconButton({
              key: "inspector:toggle-map", icon: deps.reading ? "iolaus" : "collapse", size: "small",
              label: t(deps.reading ? "graph.show" : "graph.hide"), help: t(deps.reading ? "graph.show" : "graph.hide"),
              onPress: deps.toggleReading,
            }) : null,
            !narrow
              ? ui.row({ gap: 6, align: "center", help: t("run.progressTooltip") }, [
                  ui.icon("clock", { size: 12, color: "text-weaker" }),
                  ui.text(runClockText(run, now()), { size: 11, mono: true, tabular: true, color: "text-weak" }),
                  ui.text(`${done}/${total}`, { size: 11, weight: "semibold", mono: true, tabular: true, color: "text-strong" }),
                ])
              : null,
            ui.divider({ vertical: true, h: 14 }),
            // Node index stepper (#N), clearly distinct from run progress (done/total)
            ui.row({ gap: 2, align: "center", help: t("run.nodeIndexTooltip", { index: nodeIndex + 1, total: ordered.length }) }, [
              ui.iconButton({
                key: "inspector:prev-node",
                icon: "chevron-left",
                size: "small",
                disabled: nodeIndex <= 0,
                label: "Previous node",
                onPress: () => controller.stepInspectorNode(-1),
              }),
              ui.text(`#${nodeIndex + 1}`, { size: 11, weight: "semibold", mono: true, tabular: true, color: "text-base" }),
              ui.iconButton({
                key: "inspector:next-node",
                icon: "chevron-right",
                size: "small",
                disabled: nodeIndex >= ordered.length - 1,
                label: "Next node",
                onPress: () => controller.stepInspectorNode(1),
              }),
            ]),
            ui.iconButton({
              key: "inspector:close",
              icon: "close",
              size: "small",
              label: t("view.close"),
              onPress: () => controller.closeInspector(),
            }),
          ]),
        ],
      ),
      offline
        ? ui.box({ px: 14, pt: 8 }, [renderNoticeBanner("danger", "circle-exclamation", t("run.offlineBanner"))])
        : state.stale
          ? ui.box({ px: 14, pt: 8 }, [renderNoticeBanner("warning", "warning", t("run.staleBanner"))])
          : null,
      body,
      !insp.confirm ? renderKeyline(canApproveReject, hasSession, narrow, insp.mapOnly, t) : null,
    ],
  )
}
