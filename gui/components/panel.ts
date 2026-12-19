import ui from "@opencode/ui"
import type { TranslateFn } from "../i18n"
import type { ModelIconRenderer } from "../model-icons"
import type { IolausController, ScopeState } from "../state"
import type { DagViewNode, DagViewRun, PanelTab, ScopeTarget, WorktreeFilter } from "../types"
import {
  driftDisplay,
  formatDisplayPath,
  hasHostPrompts,
  hasPendingQuestion,
  homeRepoCounts,
  homeRepoSections,
  isActiveRun,
  pendingGateCount,
  pendingQuestionCount,
  runClockText,
  runDisplayTitle,
  runReviewSummary,
  settledCount,
  splitFlowsAndCalls,
  worktreeChangeCount,
  worktreeRowTitle,
  type HomeRepoRow,
} from "../view-model"
import {
  renderNoticeBanner,
  renderReviewChip,
  renderRunSummaryHeader,
  renderStatusPill,
} from "./common"
import { renderDagGraph, renderNodeList } from "./graph"

export interface PanelRenderDeps {
  readonly controller: IolausController
  readonly icons: ModelIconRenderer
  readonly t: TranslateFn
  readonly now: () => number
  readonly onToggleCompact: () => void
}

function renderPendingGateCard(
  scope: ScopeTarget,
  run: DagViewRun,
  gate: DagViewNode,
  disabled: boolean,
  controller: IolausController,
  t: TranslateFn,
  compact: boolean,
): UiNode {
  const reviewNode = run.nodes.find((n) => gate.dependsOn.includes(n.id) && n.review !== undefined && n.status === "completed")
  const nativePending = gate.nativeGatePending === true
  const promptPreview = gate.prompt?.trim()
    ? gate.prompt.trim().replace(/\s+/g, " ").slice(0, compact ? 120 : 220)
    : ""

  return ui.frame(
    {
      direction: "col",
      w: "full",
      px: compact ? 10 : 12,
      py: compact ? 10 : 12,
      gap: 8,
      radius: 10,
      fill: "status-warning-bg",
      border: "status-warning",
      borderWidth: 1,
    },
    [
      ui.row({ w: "full", gap: 6, align: "center", justify: "between" }, [
        ui.row({ gap: 6, align: "center", shrink: true }, [
          ui.icon("gate", { size: 15, color: "status-warning" }),
          ui.text(gate.title?.trim() || t("gate.heading"), {
            size: 13,
            weight: "semibold",
            color: "text-strong",
            truncate: true,
            noWrap: true,
          }),
        ]),
        renderStatusPill("waiting_approval", "gate", t, { onTintedSurface: true }),
      ]),
      promptPreview
        ? ui.text(promptPreview, {
            size: 12,
            color: "text-base",
            wrap: true,
            maxLines: compact ? 2 : 3,
          })
        : null,
      nativePending
        ? ui.text(t("gate.hostFormNotice"), {
            size: 12,
            weight: "medium",
            color: "status-warning",
            wrap: true,
          })
        : ui.text(t("gate.disclaimer"), {
            size: 11,
            color: "text-weak",
            wrap: true,
          }),
      ui.row({ w: "full", gap: 6, align: "center", justify: "between", wrap: true }, [
        reviewNode
          ? ui.button({
              text: t("gate.viewReview"),
              icon: "shield-check",
              variant: "ghost",
              size: "small",
              onPress: () =>
                controller.openInspector(scope, run.runID, reviewNode.id, {
                  tab: "verification",
                  focusReturnKey: "panel:gate-review",
                }),
            })
          : ui.spacer(),
        nativePending
          ? null
          : ui.row({ gap: 6, align: "center", shrink: false }, [
              ui.button({
                key: "panel:gate-reject",
                text: t("gate.reject"),
                variant: "outline",
                size: "small",
                disabled,
                onPress: () => {
                  controller.openInspector(scope, run.runID, gate.id, {
                    tab: "result",
                    focusReturnKey: "panel:gate-reject",
                  })
                  controller.beginGateDecision(scope, run, gate, "reject")
                },
              }),
              ui.button({
                key: "panel:gate-approve",
                text: t("gate.approve"),
                variant: "primary",
                size: "small",
                disabled,
                onPress: () => {
                  controller.openInspector(scope, run.runID, gate.id, {
                    tab: "result",
                    focusReturnKey: "panel:gate-approve",
                  })
                  controller.beginGateDecision(scope, run, gate, "approve")
                },
              }),
            ]),
      ]),
    ],
  )
}

function renderRunPicker(
  scope: ScopeTarget,
  state: ScopeState,
  runs: readonly DagViewRun[],
  activeRun: DagViewRun | undefined,
  controller: IolausController,
  t: TranslateFn,
): UiNode | null {
  if (runs.length <= 1 && !state.nextCursor) return null
  const options: UiSelectOption[] = runs.map((run) => {
    const done = settledCount(run)
    const activeMark = isActiveRun(run) ? "● " : ""
    const label = `${activeMark}${runDisplayTitle(run)} (${done}/${run.nodes.length})`
    return { value: run.runID, label }
  })

  return ui.row({ w: "full", gap: 6, align: "center" }, [
    runs.length > 1
      ? ui.select({
          key: `panel:run-select:${state.tab}`,
          grow: 1,
          shrink: true,
          value: activeRun?.runID,
          placeholder: t("run.selectPlaceholder"),
          options,
          onChange: (ev) => {
            if (ev.value) controller.selectRun(scope, ev.value)
          },
        })
      : ui.spacer(),
    state.total > state.runs.length
      ? ui.text(t("run.loadedCount", { loaded: state.runs.length, total: state.total }), {
          size: 11,
          mono: true,
          color: "text-weaker",
          noWrap: true,
        })
      : null,
    state.nextCursor
      ? ui.button({
          text: state.loadingOlder ? t("run.loadingOlder") : t("run.loadOlder"),
          size: "small",
          variant: "ghost",
          disabled: state.loadingOlder,
          onPress: () => {
            void controller.loadOlder(scope)
          },
        })
      : null,
  ])
}

function renderFlowsContent(
  scope: ScopeTarget,
  state: ScopeState,
  flows: readonly DagViewRun[],
  width: number,
  compact: boolean,
  dark: boolean,
  deps: PanelRenderDeps,
): UiNode {
  const { controller, icons, t } = deps
  const offline = controller.isOffline()
  const now = deps.now()

  if (state.status === "loading" && flows.length === 0) {
    return ui.col({ w: "full", pad: 20, gap: 8, align: "center" }, [
      ui.loader({ size: 18 }),
      ui.text(t("run.loading"), { size: 12, color: "text-weak" }),
    ])
  }

  if (state.status === "error" && flows.length === 0) {
    return ui.col({ w: "full", pad: 12, gap: 10 }, [
      renderNoticeBanner("danger", "circle-exclamation", state.error || t("run.error")),
      ui.button({
        text: t("view.refresh"),
        icon: "refresh",
        size: "small",
        variant: "outline",
        onPress: () => {
          void controller.refreshList(scope, { force: true })
        },
      }),
    ])
  }

  if (flows.length === 0) {
    return ui.col({ w: "full", px: 16, py: 24, gap: 6, align: "center" }, [
      ui.icon("iolaus", { size: 22, color: "icon-weaker" }),
      ui.text(t("run.empty"), { size: 13, weight: "medium", color: "text-weak", textAlign: "center" }),
      renderRunPicker(scope, state, flows, undefined, controller, t),
      ui.text(t("run.emptyHint"), { size: 12, color: "text-weaker", textAlign: "center", wrap: true }),
    ])
  }

  const resolvedRun = controller.getResolvedRun(scope, flows.some((f) => f.runID === state.selectedRunId) ? state.selectedRunId : flows[0].runID) ?? flows[0]
  const selectedNode = controller.getSelectedNode(scope, resolvedRun)
  const pendingGate = resolvedRun.nodes.find((n) => n.status === "waiting_approval")
  const pendingQuestion = resolvedRun.nodes.find((n) => n.status === "waiting_input" || hasPendingQuestion(n))
  const pendingHostNode = resolvedRun.nodes.find(hasHostPrompts)
  const autoList = compact || width < 360
  const showGraph = !autoList && state.flowMode === "graph"

  const modeSwitch = autoList
    ? null
    : ui.segmented({
        key: "panel:flow-mode",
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
      })

  const openNode = (nodeId: string, key?: string) => {
    controller.openInspector(scope, resolvedRun.runID, nodeId, {
      narrow: width < 520,
      focusReturnKey: key ?? `panel:${resolvedRun.runID}:${showGraph ? "node" : "row"}:${nodeId}`,
    })
  }

  return ui.col({ w: "full", gap: compact ? 8 : 12 }, [
    !compact ? renderRunPicker(scope, state, flows, resolvedRun, controller, t) : null,
    renderRunSummaryHeader(resolvedRun, now, icons, dark, t, {
      compact,
      rightControl: modeSwitch,
      wide: width >= 460,
    }),
    state.detailLoadingRunId === resolvedRun.runID && !state.detailByRunId.has(resolvedRun.runID)
      ? ui.row({ gap: 6, align: "center" }, [
          ui.loader({ size: 12 }),
          ui.text(t("run.detailLoading"), { size: 11, color: "text-weaker" }),
        ])
      : null,
    showGraph
      ? renderDagGraph(resolvedRun, selectedNode?.id, scope.directory, icons, dark, t, openNode, {
          keyPrefix: `panel:${resolvedRun.runID}`,
          availableWidth: Math.max(240, width - 28),
        })
      : renderNodeList(resolvedRun, selectedNode?.id, scope.directory, icons, dark, t, openNode, {
          keyPrefix: `panel:${resolvedRun.runID}`,
          compact,
          prioritizeActionable: compact,
          maxVisible: compact ? 5 : undefined,
        }),
    pendingGate
      ? renderPendingGateCard(
          scope,
          resolvedRun,
          pendingGate,
          offline || state.stale || state.detailErrorByRunId.has(resolvedRun.runID) || !state.detailByRunId.has(resolvedRun.runID),
          controller,
          t,
          compact,
        )
      : null,
    pendingQuestion
      ? renderNoticeBanner(
          "info",
          "speech-bubble",
          `${t("question.heading")}: ${pendingQuestion.title?.trim() || pendingQuestion.id} — ${t("question.handoff")}`,
          ui.button({
            text: t("view.inspect"),
            size: "small",
            variant: "ghost",
            onPress: () => openNode(pendingQuestion.id),
          }),
        )
      : null,
    pendingHostNode
      ? renderNoticeBanner(
          "warning",
          "warning",
          `${t("prompt.heading", { count: pendingHostNode.hostPrompts?.length ?? 1 })} — ${t("prompt.handoff")}`,
          ui.button({
            text: t("view.inspect"),
            size: "small",
            variant: "ghost",
            onPress: () => openNode(pendingHostNode.id),
          }),
        )
      : null,
  ])
}

function renderCallsContent(
  scope: ScopeTarget,
  state: ScopeState,
  calls: readonly DagViewRun[],
  dark: boolean,
  deps: PanelRenderDeps,
): UiNode {
  const { controller, icons, t } = deps
  const now = deps.now()

  if (calls.length === 0) {
    return ui.col({ w: "full", px: 16, py: 24, gap: 6, align: "center" }, [
      ui.icon("speech-bubble", { size: 20, color: "icon-weaker" }),
      ui.text(t("calls.empty"), { size: 13, weight: "medium", color: "text-weak", textAlign: "center" }),
      renderRunPicker(scope, state, calls, undefined, controller, t),
      ui.text(t("calls.readonlyHint"), { size: 12, color: "text-weaker", textAlign: "center", wrap: true }),
    ])
  }

  const activeCall =
    controller.getResolvedRun(
      scope,
      calls.some((c) => c.runID === state.selectedRunId) ? state.selectedRunId : calls[0].runID,
    ) ?? calls[0]
  const selectedNode = controller.getSelectedNode(scope, activeCall)

  const openNode = (nodeId: string) => {
    controller.openInspector(scope, activeCall.runID, nodeId, {
      focusReturnKey: `calls:${activeCall.runID}:row:${nodeId}`,
    })
  }

  return ui.col({ w: "full", gap: 10 }, [
    ui.row({ w: "full", gap: 6, align: "center", justify: "between" }, [
      ui.text(t("calls.readonlyHeader"), { size: 11, weight: "medium", color: "text-weak" }),
      ui.text(runClockText(activeCall, now), { size: 11, mono: true, color: "text-weaker" }),
    ]),
    renderRunPicker(scope, state, calls, activeCall, controller, t),
    renderRunSummaryHeader(activeCall, now, icons, dark, t, { compact: false }),
    renderNodeList(activeCall, selectedNode?.id, scope.directory, icons, dark, t, openNode, {
      keyPrefix: `calls:${activeCall.runID}`,
    }),
  ])
}

function renderWorktreeRow(
  scope: ScopeTarget,
  row: HomeRepoRow,
  preview: boolean,
  controller: IolausController,
  t: TranslateFn,
): UiNode {
  const title = worktreeRowTitle(row)
  if (row.kind === "stale") {
    return ui.frame(
      {
        key: row.id,
        direction: "row",
        w: "full",
        px: 10,
        py: 8,
        gap: 8,
        radius: 8,
        fill: "status-danger-bg",
        hover: "surface-hover",
        border: "status-danger",
        borderWidth: 1,
        align: "center",
        focusable: true,
        cursor: "pointer",
        onPress: () => controller.openWorktreeModal(scope, row.id),
      },
      [
        ui.icon("circle-exclamation", { size: 14, color: "status-danger", shrink: false }),
        ui.col({ grow: 1, shrink: true, gap: 2 }, [
          ui.text(title, { size: 12, weight: "medium", color: "status-danger", truncate: true, noWrap: true }),
          ui.text(formatDisplayPath(row.binding.boundPath), {
            size: 11,
            mono: true,
            color: "text-weak",
            truncate: true,
            noWrap: true,
          }),
        ]),
        ui.badge({ text: t("worktrees.staleBinding"), variant: "danger" }),
        ui.icon("chevron-right", { size: 12, color: "icon-weak" }),
      ],
    )
  }

  const wt = row.worktree
  const isRoot = wt.role === "main"
  const changes = worktreeChangeCount(row)
  const changeBadge = preview
    ? ui.badge({ text: "?", variant: "subtle", help: t("worktrees.unverified") })
    : changes === undefined
      ? ui.badge({ text: "?", variant: "subtle", help: t("worktrees.changesUnknown") })
      : changes > 0
        ? ui.badge({ text: `±${changes}`, variant: "warning", help: t("worktrees.changes", { count: changes }) })
        : null

  const ahead = driftDisplay(wt, "ahead")
  const behind = driftDisplay(wt, "behind")
  const driftKnown = !(wt.ahead === undefined && wt.behind === undefined && wt.mergedInProd === undefined)
  const driftLabel = !row.repo.prodBranch
    ? ""
    : preview || !driftKnown
      ? "↑? ↓?"
      : wt.ahead || wt.behind
        ? `↑${ahead} ↓${behind}`
        : "="

  return ui.frame(
    {
      key: row.id,
      direction: "row",
      w: "full",
      px: 10,
      py: 8,
      gap: 8,
      radius: 8,
      fill: "surface-1",
      hover: "surface-hover",
      press: "surface-press",
      border: row.warning ? "status-warning" : "border-weak",
      borderWidth: 1,
      align: "center",
      focusable: true,
      cursor: "pointer",
      onPress: () => controller.openWorktreeModal(scope, row.id),
    },
    [
      ui.icon(
        wt.missing || wt.prunable ? "circle-exclamation" : row.warning ? "warning" : isRoot ? "folder" : "branch",
        {
          size: 14,
          color: wt.missing || wt.prunable ? "status-danger" : row.warning ? "status-warning" : isRoot ? "accent" : "icon-base",
          shrink: false,
        },
      ),
      ui.col({ grow: 1, shrink: true, gap: 2 }, [
        ui.row({ gap: 6, align: "center" }, [
          isRoot
            ? ui.badge({ text: t("worktrees.root"), variant: "accent", mono: true })
            : null,
          ui.text(title, {
            size: 12,
            weight: isRoot || wt.branch === row.repo.prodBranch ? "semibold" : "medium",
            color: "text-strong",
            truncate: true,
            noWrap: true,
            shrink: true,
          }),
        ]),
        ui.row({ gap: 6, align: "center", wrap: true }, [
          wt.worktreeSet ? ui.badge({ text: `set:${wt.worktreeSet}`, variant: "subtle", mono: true }) : null,
          wt.bindings.length > 0
            ? ui.badge({
                text: wt.bindings.length === 1 ? `${wt.bindings[0].scopeKind}:${wt.bindings[0].scopeKey}` : `${wt.bindings.length} bindings`,
                variant: wt.bindings.some((b) => b.stale) ? "danger" : "neutral",
              })
            : null,
          wt.claims.length > 0
            ? ui.badge({ text: `plan:${wt.claims[0].plan}`, variant: "accent" })
            : null,
          wt.role === "linked" && wt.mergedInProd && !wt.ahead
            ? ui.badge({
                text: "HEAD✓",
                variant: "subtle",
                help: t("worktrees.headIncludedNote", { ref: `origin/${row.repo.prodBranch ?? "main"}` }),
              })
            : null,
        ]),
      ]),
      ui.row({ gap: 6, align: "center", shrink: false }, [
        changeBadge,
        driftLabel
          ? ui.text(driftLabel, {
              size: 11,
              mono: true,
              tabular: true,
              color: driftLabel.includes("?") ? "text-weaker" : "text-weak",
              noWrap: true,
            })
          : null,
        ui.icon("chevron-right", { size: 12, color: "icon-weak" }),
      ]),
    ],
  )
}

function renderWorktreesContent(
  scope: ScopeTarget,
  state: ScopeState,
  deps: PanelRenderDeps,
): UiNode {
  const { controller, t } = deps
  const view = state.homeRepoView

  if (state.homeRepoStatus === "loading" && !view) {
    return ui.col({ w: "full", pad: 20, gap: 8, align: "center" }, [
      ui.loader({ size: 18 }),
      ui.text(t("worktrees.loading"), { size: 12, color: "text-weak" }),
    ])
  }

  if (state.homeRepoStatus === "error" && !view) {
    return ui.col({ w: "full", pad: 12, gap: 10 }, [
      renderNoticeBanner("danger", "circle-exclamation", state.homeRepoError || t("worktrees.unavailable")),
      ui.button({
        text: t("view.refresh"),
        icon: "refresh",
        size: "small",
        variant: "outline",
        onPress: () => {
          void controller.refreshHomeRepo(scope, { force: true })
        },
      }),
    ])
  }

  if (view && view.syncStatus !== "ok") {
    return ui.col({ w: "full", pad: 12, gap: 8 }, [
      renderNoticeBanner(
        "warning",
        "warning",
        view.syncStatus === "disabled" ? t("worktrees.disabled") : t("worktrees.unavailable"),
      ),
    ])
  }

  const counts = homeRepoCounts(view)
  const sections = homeRepoSections(view, state.worktreeFilter)

  const filterBar = ui.tabs({
    key: "worktrees:filter",
    value: state.worktreeFilter,
    variant: "pill",
    size: "small",
    items: [
      { id: "all", label: t("worktrees.filter.all", { count: counts.all }) },
      { id: "warnings", label: t("worktrees.filter.warnings", { count: counts.warnings }) },
      { id: "bound", label: t("worktrees.filter.bound", { count: counts.bound }) },
    ],
    onChange: (ev) => {
      if (ev.value === "all" || ev.value === "warnings" || ev.value === "bound") {
        controller.setWorktreeFilter(scope, ev.value as WorktreeFilter)
      }
    },
  })

  return ui.col({ w: "full", gap: 10 }, [
    ui.row({ w: "full", gap: 6, align: "center", justify: "between" }, [
      ui.text(t("worktrees.readonlyBanner"), { size: 11, color: "text-weak", wrap: true, grow: 1, shrink: true }),
      state.homeRepoRefreshing
        ? ui.loader({ size: 12 })
        : ui.iconButton({
            icon: "refresh",
            size: "small",
            label: t("view.refresh"),
            help: t("view.refresh"),
            onPress: () => {
              void controller.refreshHomeRepo(scope, { force: true })
            },
          }),
    ]),
    filterBar,
    state.homeRepoError
      ? renderNoticeBanner("warning", "warning", state.homeRepoError)
      : null,
    sections.length === 0
      ? ui.col({ w: "full", py: 20, align: "center" }, [
          ui.text(t("worktrees.empty"), { size: 12, color: "text-weak" }),
        ])
      : ui.col(
          { w: "full", gap: 12 },
          sections.map((section) =>
            ui.col({ key: `repo:${section.commonDir}`, w: "full", gap: 5 }, [
              ui.row({ w: "full", gap: 6, align: "center", justify: "between" }, [
                ui.row({ gap: 5, align: "center", shrink: true }, [
                  ui.icon("folder", { size: 12, color: "icon-weak" }),
                  ui.text(section.label, { size: 12, weight: "semibold", color: "text-strong", noWrap: true }),
                  ui.text(`(${section.rows.length})`, { size: 11, mono: true, color: "text-weaker", noWrap: true }),
                ]),
                ui.row({ gap: 5, align: "center", shrink: false }, [
                  section.repo.worktrunkReady
                    ? ui.badge({ text: "wt", variant: "subtle", mono: true, help: t("worktrees.ready") })
                    : null,
                  section.repo.colocatedJj
                    ? ui.badge({ text: "jj", variant: "subtle", mono: true })
                    : null,
                ]),
              ]),
              section.errorText
                ? ui.text(section.errorText, { size: 11, color: "status-danger", wrap: true })
                : section.warningText
                  ? ui.text(section.warningText, { size: 11, color: "status-warning", wrap: true })
                  : null,
              ...section.rows.map((row) => renderWorktreeRow(scope, row, state.homeRepoPreview, controller, t)),
            ]),
          ),
        ),
  ])
}

export function renderIolausPanel(
  scope: ScopeTarget,
  props: PanelProps,
  dark: boolean,
  deps: PanelRenderDeps,
): UiNode {
  const { controller, t } = deps
  const state = controller.getScope(scope)
  const offline = controller.isOffline()
  const compact = Boolean(props.compact)
  const { flows, calls } = splitFlowsAndCalls(state.runs)
  const hasHomeRepo = (state.homeRepo?.references ?? 0) > 0
  const visible = !compact && state.tab === "calls" ? calls : flows
  const choice = visible.find(run => run.runID === state.selectedRunId) ?? visible[0]
  const activeFlow = choice && (controller.getResolvedRun(scope, choice.runID) ?? choice)
  const activeReview = activeFlow ? runReviewSummary(activeFlow) : undefined
  if (props.width < 210) {
    return ui.col({ w: "full", h: "full", align: "center", py: 8, gap: 8 }, [
      ui.iconButton({ icon: "layout-right", label: t("view.expand"), help: t("view.expand"), onPress: deps.onToggleCompact }),
      activeFlow ? ui.iconButton({ icon: "iolaus", label: t("view.inspect"), help: t("view.inspect"),
        onPress: () => controller.openInspector(scope, activeFlow.runID) }) : null,
    ])
  }

  const tabItems: UiTabItem[] = [
    {
      id: "flows",
      label: t("tab.flows"),
      ...(flows.length > 0 ? { badge: String(flows.length) } : {}),
    },
    {
      id: "calls",
      label: t("tab.calls"),
      ...(calls.length > 0 ? { badge: String(calls.length) } : {}),
    },
    ...(hasHomeRepo
      ? [
          {
            id: "worktrees",
            label: t("tab.worktrees"),
            badge: String(state.homeRepo?.references ?? 0),
          },
        ]
      : []),
  ]

  const headerStatus = activeFlow
    ? renderStatusPill(
        pendingGateCount(activeFlow) > 0
          ? "waiting_approval"
          : pendingQuestionCount(activeFlow) > 0
            ? "waiting_input"
            : activeFlow.status,
        undefined,
        t,
      )
    : null

  const body = compact
    ? renderFlowsContent(scope, state, flows, props.width, true, dark, deps)
    : state.tab === "worktrees" && hasHomeRepo
      ? renderWorktreesContent(scope, state, deps)
      : state.tab === "calls"
        ? renderCallsContent(scope, state, calls, dark, deps)
        : renderFlowsContent(scope, state, flows, props.width, false, dark, deps)

  return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
    // Top panel header bar
    ui.frame(
      {
        direction: "row",
        w: "full",
        px: compact ? 10 : 14,
        py: 9,
        gap: 8,
        align: "center",
        justify: "between",
        fill: "bg-base",
        border: "border-weak",
        borderSides: [0, 0, 1, 0],
      },
      [
        ui.row({ gap: 7, align: "center", grow: 1, shrink: true }, [
          ui.icon("iolaus", { size: 16, color: "accent", shrink: false }),
          ui.text(t("plugin.title"), { size: 13, weight: "semibold", color: "text-strong", noWrap: true }),
          !compact && state.tab !== "worktrees" && props.width >= 340 ? headerStatus : null,
          compact && activeReview && activeReview.state !== "pending" ? renderReviewChip(activeReview, t) : null,
        ]),
        ui.row({ gap: 2, align: "center", shrink: false }, [
          activeFlow
            ? ui.iconButton({
                key: "panel:open-inspector",
                icon: "expand",
                size: "small",
                label: t("view.inspect"),
                help: t("view.inspect"),
                onPress: () => {
                  const selected = controller.getSelectedNode(scope, activeFlow)
                  controller.openInspector(scope, activeFlow.runID, selected?.id, {
                    narrow: props.width < 520,
                    focusReturnKey: "panel:open-inspector",
                  })
                },
              })
            : null,
          ui.iconButton({
            key: "panel:toggle-compact",
            icon: compact ? "layout-right" : "collapse",
            size: "small",
            label: compact ? t("view.expand") : t("view.compact"),
            help: compact ? t("view.expand") : t("view.compact"),
            onPress: () => deps.onToggleCompact(),
          }),
          ui.iconButton({
            key: "panel:refresh",
            icon: "refresh",
            size: "small",
            label: t("view.refresh"),
            help: t("view.refresh"),
            onPress: () => {
              void controller.refreshList(scope, { force: true })
              if (state.tab === "worktrees" && hasHomeRepo) {
                void controller.refreshHomeRepo(scope, { force: true })
              }
            },
          }),
        ]),
      ],
    ),
    // Tabs bar (hidden in compact mode so compact stays ultra-focused)
    !compact
      ? ui.frame(
          {
            direction: "row",
            w: "full",
            px: 12,
            py: 0,
            fill: "bg-base",
            border: "border-weak",
            borderSides: [0, 0, 1, 0],
          },
          [
            ui.tabs({
              key: "panel:tabs",
              value: state.tab,
              variant: "underline",
              size: "small",
              items: tabItems,
              onChange: (ev) => {
                if (ev.value === "flows" || ev.value === "calls" || ev.value === "worktrees") {
                  controller.setTab(scope, ev.value as PanelTab)
                }
              },
            }),
          ],
        )
      : null,
    // Scrollable main region
    ui.col(
      {
        w: "full",
        grow: 1,
        shrink: true,
        minH: 0,
        scrollY: true,
        px: compact ? 10 : 14,
        py: compact ? 10 : 12,
        gap: 10,
      },
      [
        offline
          ? renderNoticeBanner("danger", "circle-exclamation", t("run.offlineBanner"))
          : state.stale
            ? renderNoticeBanner("warning", "warning", t("run.staleBanner"))
            : null,
        body,
      ],
    ),
  ])
}
