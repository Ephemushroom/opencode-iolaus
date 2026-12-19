import ui from "@opencode/ui"
import type { TranslateFn } from "../i18n"
import type { ModelIconRenderer } from "../model-icons"
import type { DagViewNode, DagViewRun } from "../types"
import {
  describeNodeReview,
  isActiveRun,
  nodeModelChain,
  runClockText,
  runDisplayTitle,
  runModelFamilies,
  runObservedSuffix,
  runReviewSummary,
  runSharedWorktree,
  runSharedWorktreeSet,
  settledCount,
  shortModelId,
  statusIcon,
  statusTone,
  toneBadgeVariant,
  toneBgToken,
  toneColorToken,
  type NodeReviewDisplay,
  type RunReviewSummary,
  type SemanticTone,
} from "../view-model"

export function statusText(status: string, t: TranslateFn): string {
  const key = `status.${status}`
  const translated = t(key)
  return translated === key ? status.replaceAll("_", " ") : translated
}

export function reviewStateText(
  review: Pick<RunReviewSummary, "state" | "variant"> | Pick<NodeReviewDisplay, "state">,
  t: TranslateFn,
): string {
  if ("variant" in review && review.variant === "waiting") return t("review.waiting")
  if ("variant" in review && review.variant === "reused") return t("review.reused")
  switch (review.state) {
    case "passed":
      return t("review.passed")
    case "failed":
      return t("review.failed")
    case "running":
      return t("review.running")
    case "no_verdict":
      return t("review.noVerdict")
    case "pending":
      return t("review.pending")
    case "error":
      return t("review.error")
    case "cancelled":
      return t("review.cancelled")
    case "skipped":
      return t("review.skipped")
  }
}

export function renderStatusPill(
  status: string,
  kind: string | undefined,
  t: TranslateFn,
  options?: { readonly onTintedSurface?: boolean },
): UiNode {
  const tone = statusTone(status)
  return ui.frame(
    {
      direction: "row",
      gap: 4,
      px: 7,
      py: 2,
      radius: 99,
      fill: options?.onTintedSurface ? "surface-2" : toneBgToken(tone),
      border: options?.onTintedSurface ? toneColorToken(tone) : undefined,
      borderWidth: options?.onTintedSurface ? 1 : 0,
      align: "center",
      shrink: false,
    },
    [
      ui.icon(statusIcon(status, kind), {
        size: 12,
        color: toneColorToken(tone),
      }),
      ui.text(statusText(status, t), {
        size: 11,
        weight: "medium",
        color: toneColorToken(tone),
        noWrap: true,
      }),
    ],
  )
}

export function renderReviewChip(
  review: RunReviewSummary | NodeReviewDisplay | undefined,
  t: TranslateFn,
  options?: { readonly detailed?: boolean; readonly totalRounds?: number },
): UiNode | null {
  if (!review) return null
  const label = reviewStateText(review, t)
  const round = review.round
  const total = options?.totalRounds ?? ("totalRounds" in review ? review.totalRounds : undefined)
  const shortText =
    round !== undefined
      ? review.state === "passed" || review.state === "failed"
        ? t("review.round", { round })
        : `${t("review.round", { round })} · ${label}`
      : label
  const fullText =
    round !== undefined
      ? total !== undefined
        ? `${label} · ${t("review.roundOf", { round, total })}`
        : `${label} · ${t("review.roundDetail", { round })}`
      : label

  return ui.row(
    {
      gap: 4,
      px: 7,
      py: 2,
      radius: 99,
      fill: toneBgToken(review.tone),
      align: "center",
      shrink: false,
      help: fullText,
    },
    [
      ui.icon(review.icon, {
        size: 12,
        color: toneColorToken(review.tone),
      }),
      ui.text(options?.detailed ? fullText : shortText, {
        size: 11,
        weight: "medium",
        color: toneColorToken(review.tone),
        noWrap: true,
      }),
    ],
  )
}

export function renderModelFamilySet(
  models: readonly string[],
  icons: ModelIconRenderer,
  dark: boolean,
  size = 14,
): UiNode | null {
  if (models.length === 0) return null
  const items: UiNode[] = []
  for (let i = 0; i < models.length; i++) {
    const node = icons.render(models[i], dark, size)
    if (node) items.push(node)
  }
  if (items.length === 0) return null
  return ui.row({ gap: 5, align: "center", shrink: false }, items)
}

export function renderModelIdentity(
  model: string | undefined,
  icons: ModelIconRenderer,
  dark: boolean,
  size = 14,
): UiNode | null {
  if (!model?.trim()) return null
  const icon = icons.render(model, dark, size)
  return ui.row({ gap: 5, align: "center", shrink: true }, [
    icon,
    ui.text(model, {
      size: 12,
      mono: true,
      color: "text-base",
      truncate: true,
      noWrap: true,
      help: model,
    }),
  ])
}

export function renderModelFallbackChain(
  node: Pick<DagViewNode, "model" | "status" | "fallbackModels" | "failedModels" | "rescued">,
  icons: ModelIconRenderer,
  dark: boolean,
  t: TranslateFn,
): UiNode | null {
  const steps = nodeModelChain(node)
  if (steps.length === 0) return null
  const children: UiNode[] = []
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]
    if (i > 0) {
      children.push(ui.icon("arrow-right", { size: 12, color: "text-weaker" }))
    }
    const short = shortModelId(step.model)
    const icon = icons.render(step.model, dark, 13)
    const stateGlyph =
      step.state === "failed"
        ? "✗"
        : step.state === "completed"
          ? "✓"
          : step.state === "active"
            ? "▶"
            : "·"
    const stateColor: SemanticToken =
      step.state === "failed"
        ? "status-danger"
        : step.state === "completed"
          ? "status-success"
          : step.state === "active"
            ? "status-warning"
            : "text-weak"

    children.push(
      ui.row({ gap: 4, align: "center", shrink: false, help: step.model }, [
        ui.text(stateGlyph, { size: 11, weight: "semibold", color: stateColor, noWrap: true }),
        icon,
        ui.rich(
          [
            {
              text: short,
              mono: true,
              size: 11,
              color: step.state === "failed" ? "status-danger" : step.state === "pending" ? "text-weak" : "text-strong",
              bold: step.state === "active" || step.state === "completed",
              strike: step.state === "failed",
            },
            ...(step.rescued
              ? [{ text: ` (${t("meta.rescued")})`, size: 11, color: "status-warning" as SemanticToken }]
              : []),
          ],
          { noWrap: true },
        ),
      ]),
    )
  }
  return ui.row({ gap: 6, wrap: true, align: "center" }, children)
}

export function renderLocationPill(text: string, tone: "reference" | "worktree" | "set" = "worktree"): UiNode {
  const iconName: IconName = tone === "reference" ? "folder" : "branch"
  const color: SemanticToken = tone === "reference" ? "accent" : tone === "set" ? "status-info" : "text-weak"
  return ui.row(
    {
      gap: 4,
      px: 6,
      py: 2,
      radius: 6,
      fill: "surface-2",
      align: "center",
      shrink: true,
    },
    [
      ui.icon(iconName, { size: 11, color }),
      ui.text(text, {
        size: 11,
        mono: true,
        color: tone === "reference" ? "accent" : "text-base",
        truncate: true,
        noWrap: true,
      }),
    ],
  )
}

export function renderNoticeBanner(
  tone: SemanticTone,
  icon: IconName,
  text: string,
  action?: UiNode,
): UiNode {
  return ui.frame(
    {
      direction: "row",
      w: "full",
      px: 10,
      py: 7,
      gap: 8,
      radius: 8,
      fill: toneBgToken(tone),
      border: toneColorToken(tone),
      borderWidth: 1,
      align: "center",
    },
    [
      ui.icon(icon, { size: 14, color: toneColorToken(tone), shrink: false }),
      ui.text(text, { size: 12, color: "text-base", wrap: true, grow: 1, shrink: true }),
      action ?? null,
    ],
  )
}

export function renderRunSummaryHeader(
  run: DagViewRun,
  now: number,
  icons: ModelIconRenderer,
  dark: boolean,
  t: TranslateFn,
  options?: {
    readonly compact?: boolean
    readonly rightControl?: UiNode | null
    readonly wide?: boolean
  },
): UiNode {
  const title = runDisplayTitle(run)
  const suffix = runObservedSuffix(run)
  const review = runReviewSummary(run)
  const active = isActiveRun(run)
  const done = settledCount(run)
  const total = run.nodes.length
  const clock = runClockText(run, now)
  const modelFamilies = runModelFamilies(run)
  const sharedWt = runSharedWorktree(run)
  const sharedSet = runSharedWorktreeSet(run)
  const progressTone: "accent" | "success" | "warning" | "danger" | "neutral" =
    run.status === "failed" || run.status === "rejected" || run.status === "cancelled"
      ? "danger"
      : run.status === "paused"
        ? "accent"
        : active
          ? "warning"
          : "neutral"

  const leftMeta: (UiNode | null)[] = [
    ui.badge({
      text: run.observed ? t("kind.calls") : t("kind.flow"),
      variant: run.observed ? "subtle" : "accent",
    }),
    review && review.state !== "pending" ? renderReviewChip(review, t) : null,
    renderModelFamilySet(modelFamilies, icons, dark, 14),
    sharedWt?.reference ? renderLocationPill(sharedWt.reference, "reference") : null,
    sharedWt?.branch ? renderLocationPill(sharedWt.branch, "worktree") : null,
    !sharedWt && sharedSet ? renderLocationPill(`set:${sharedSet.set}`, "set") : null,
  ]

  const rightMeta: (UiNode | null)[] = [
    run.generation > 1
      ? ui.text(t("run.gen", { gen: run.generation }), { size: 11, mono: true, color: "text-weaker", noWrap: true })
      : null,
    ui.row({ gap: 4, align: "center", shrink: false }, [
      ui.icon("clock", { size: 12, color: "text-weaker" }),
      ui.text(clock, { size: 11, mono: true, tabular: true, color: "text-weak", noWrap: true }),
    ]),
    // Progress bar ONLY while running/paused — NEVER leave a full bar after completion.
    active && !options?.compact && total > 0
      ? ui.progressBar({
          w: 56,
          height: 5,
          value: done,
          max: total,
          tone: progressTone,
          label: t("run.progressTooltip"),
        })
      : null,
    ui.text(`${done}/${total}`, {
      size: 11,
      weight: "semibold",
      mono: true,
      tabular: true,
      color:
        run.status === "failed" || run.status === "rejected"
          ? "status-danger"
          : active
            ? "text-strong"
            : "text-weak",
      noWrap: true,
      help: t("run.progressTooltip"),
    }),
  ]

  return ui.col({ w: "full", gap: options?.compact ? 6 : 8 }, [
    ui.row({ w: "full", gap: 8, align: "center", justify: "between" }, [
      ui.row({ gap: 6, align: "center", grow: 1, shrink: true }, [
        ui.text(suffix ? `${title} · ${suffix}` : title, {
          size: options?.compact ? 14 : 15,
          weight: "semibold",
          color: run.status === "failed" ? "status-danger" : "text-strong",
          truncate: true,
          maxLines: options?.compact ? 1 : 2,
          grow: 1,
          shrink: true,
        }),
      ]),
      options?.rightControl ?? null,
    ]),
    ui.row({ w: "full", gap: 8, align: "center", justify: "between", wrap: true }, [
      ui.row({ gap: 6, align: "center", wrap: true, shrink: true }, leftMeta),
      ui.row({ gap: 8, align: "center", shrink: false }, rightMeta),
    ]),
  ])
}

export function describeNodeShortStatus(node: DagViewNode, t: TranslateFn): {
  readonly label: string
  readonly tone: SemanticTone
  readonly icon: IconName
} {
  const review = describeNodeReview(node)
  if (review) {
    const label =
      review.round !== undefined
        ? `${reviewStateText(review, t)} · ${t("review.round", { round: review.round })}`
        : reviewStateText(review, t)
    return { label, tone: review.tone, icon: review.icon }
  }
  const st = node.question?.phase === "awaiting_answer" && node.status === "running" ? "waiting_input" : node.status
  return {
    label: statusText(st, t),
    tone: statusTone(st),
    icon: statusIcon(st, node.kind),
  }
}

export function badgeVariantForTone(tone: SemanticTone): "neutral" | "accent" | "subtle" | "warning" | "danger" | "success" {
  return toneBadgeVariant(tone)
}
