import ui from "@opencode/ui"
import type { TranslateFn } from "../i18n"
import type { IolausController, ScopeState } from "../state"
import type { ScopeTarget } from "../types"
import {
  driftDisplay, formatDisplayPath, homeRepoCounts, homeRepoSections,
  worktreeChangeCount, worktreeRowTitle, type HomeRepoRow,
} from "../view-model"
import { renderNoticeBanner } from "./common"
import type { PanelRenderDeps } from "./panel"

function renderWorktreeRow(
  scope: ScopeTarget,
  row: HomeRepoRow,
  preview: boolean,
  controller: IolausController,
  t: TranslateFn,
): UiNode {
  const title = worktreeRowTitle(row)
  const target = {
    key: row.id, focusable: true, cursor: "pointer" as const,
    onPress: () => controller.openWorktreeModal(scope, row.id),
  }
  if (row.kind === "stale") {
    return ui.frame({
      ...target, direction: "row", w: "full", px: 10, py: 8, gap: 8, radius: 8,
      fill: "status-danger-bg", hover: "surface-hover", border: "status-danger", borderWidth: 1, align: "center",
    }, [
      ui.icon("circle-exclamation", { size: 14, color: "status-danger", shrink: false }),
      ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, [
        ui.text(title, { size: 12, weight: "medium", color: "status-danger", truncate: true, noWrap: true }),
        ui.text(formatDisplayPath(row.binding.boundPath), {
          size: 11, mono: true, color: "text-weak", truncate: true, noWrap: true,
        }),
      ]),
      ui.badge({ text: t("worktrees.staleBinding"), variant: "danger" }),
      ui.icon("chevron-right", { size: 12, color: "icon-weak" }),
    ])
  }

  const wt = row.worktree
  const isRoot = wt.role === "main"
  const changes = worktreeChangeCount(row)
  const changeBadge = preview || changes === undefined
    ? ui.badge({ text: "?", variant: "subtle", help: t(preview ? "worktrees.unverified" : "worktrees.changesUnknown") })
    : changes > 0
      ? ui.badge({ text: `±${changes}`, variant: "warning", help: t("worktrees.changes", { count: changes }) })
      : null
  const ahead = driftDisplay(wt, "ahead")
  const behind = driftDisplay(wt, "behind")
  const driftLabel = !row.repo.prodBranch ? "" : preview ? "↑? ↓?"
    : ahead === "0" && behind === "0" ? "=" : `↑${ahead} ↓${behind}`
  const danger = wt.missing || wt.prunable
  return ui.frame({
    ...target, direction: "row", w: "full", px: 10, py: 8, gap: 8, radius: 8,
    fill: "surface-1", hover: "surface-hover", press: "surface-press",
    border: row.warning ? "status-warning" : "border-weak", borderWidth: 1, align: "center",
  }, [
    ui.icon(danger ? "circle-exclamation" : row.warning ? "warning" : isRoot ? "folder" : "branch", {
      size: 14, shrink: false,
      color: danger ? "status-danger" : row.warning ? "status-warning" : isRoot ? "accent" : "icon-base",
    }),
    ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, [
      ui.row({ gap: 6, align: "center" }, [
        isRoot ? ui.badge({ text: t("worktrees.root"), variant: "accent", mono: true }) : null,
        ui.text(title, {
          size: 12, weight: isRoot || wt.branch === row.repo.prodBranch ? "semibold" : "medium",
          color: "text-strong", truncate: true, noWrap: true, shrink: true,
        }),
      ]),
      ui.row({ gap: 6, align: "center", wrap: true }, [
        wt.worktreeSet ? ui.badge({ text: `set:${wt.worktreeSet}`, variant: "subtle", mono: true }) : null,
        wt.bindings.length ? ui.badge({
          text: wt.bindings.length === 1 && wt.bindings[0].scopeKey.length <= 28 ? `${wt.bindings[0].scopeKind}:${wt.bindings[0].scopeKey}` : `${t("worktrees.field.bindings")} ${wt.bindings.length}`,
          help: wt.bindings.map(b => `${b.scopeKind}:${b.scopeKey}`).join("\n"),
          variant: wt.bindings.some((b) => b.stale) ? "danger" : "neutral",
        }) : null,
        wt.claims.length ? ui.badge({ text: `plan:${wt.claims[0].plan}`, variant: "accent" }) : null,
        !preview && !isRoot && wt.mergedInProd && !wt.ahead && row.repo.prodBranch ? ui.badge({
          text: "HEAD✓", variant: "subtle", help: t("worktrees.headIncludedNote", { ref: `origin/${row.repo.prodBranch}` }),
        }) : null,
      ]),
    ]),
    ui.row({ gap: 6, align: "center", shrink: false }, [
      changeBadge,
      driftLabel ? ui.text(driftLabel, {
        size: 11, mono: true, tabular: true, color: driftLabel.includes("?") ? "text-weaker" : "text-weak", noWrap: true,
      }) : null,
      ui.icon("chevron-right", { size: 12, color: "icon-weak" }),
    ]),
  ])
}

export function renderWorktreesContent(scope: ScopeTarget, state: ScopeState, deps: PanelRenderDeps): UiNode {
  const { controller, t } = deps
  const view = state.homeRepoView
  const refresh = () => { void controller.refreshHomeRepo(scope, { force: true }) }
  if (state.homeRepoStatus === "loading" && !view) {
    return ui.col({ w: "full", pad: 20, gap: 8, align: "center" }, [
      ui.loader({ size: 18 }), ui.text(t("worktrees.loading"), { size: 12, color: "text-weak" }),
    ])
  }
  if (state.homeRepoStatus === "error" && !view) {
    return ui.col({ w: "full", pad: 12, gap: 10 }, [
      renderNoticeBanner("danger", "circle-exclamation", state.homeRepoError || t("worktrees.unavailable")),
      ui.button({ key: "worktrees:refresh", text: t("view.refresh"), icon: "refresh", size: "small", variant: "outline", onPress: refresh }),
    ])
  }
  if (view && view.syncStatus !== "ok") {
    return renderNoticeBanner("warning", "warning", t(view.syncStatus === "disabled" ? "worktrees.disabled" : "worktrees.unavailable"))
  }

  const counts = homeRepoCounts(view)
  const sections = homeRepoSections(view, state.worktreeFilter)
  const dirs = sections.map((section) => section.commonDir)
  const collapsed = state.collapsedWorktreeRepos
  return ui.col({ w: "full", gap: 10 }, [
    ui.row({ w: "full", gap: 6, align: "center", justify: "between" }, [
      ui.text(t("worktrees.readonlyBanner"), { size: 11, color: "text-weak", wrap: true, grow: 1, shrink: true }),
      state.homeRepoRefreshing ? ui.loader({ size: 12 }) : ui.iconButton({
        key: "worktrees:refresh", icon: "refresh", size: "small", label: t("view.refresh"), help: t("view.refresh"), onPress: refresh,
      }),
    ]),
    ui.tabs({
      key: "worktrees:filter", value: state.worktreeFilter, variant: "pill", size: "small",
      items: [
        { id: "all", label: t("worktrees.filter.all", { count: counts.all }) },
        { id: "warnings", label: t("worktrees.filter.warnings", { count: counts.warnings }) },
        { id: "bound", label: t("worktrees.filter.bound", { count: counts.bound }) },
      ],
      onChange: ({ value }) => {
        if (value === "all" || value === "warnings" || value === "bound") controller.setWorktreeFilter(scope, value)
      },
    }),
    state.homeRepoError ? renderNoticeBanner("warning", "warning", state.homeRepoError) : null,
    dirs.length ? ui.row({ w: "full", gap: 6, wrap: true }, [
      ui.button({
        key: "worktrees:collapse-all", text: t("worktrees.collapseAll"), variant: "outline", size: "small",
        disabled: dirs.every((dir) => collapsed.has(dir)), onPress: () => controller.setWorktreeReposCollapsed(scope, dirs, true),
      }),
      ui.button({
        key: "worktrees:expand-all", text: t("worktrees.expandAll"), variant: "outline", size: "small",
        disabled: dirs.every((dir) => !collapsed.has(dir)), onPress: () => controller.setWorktreeReposCollapsed(scope, dirs, false),
      }),
    ]) : ui.text(t("worktrees.empty"), { size: 12, color: "text-weak" }),
    ...sections.map(({ commonDir, label, rows, repo, errorText, warningText }) => {
      const folded = collapsed.has(commonDir)
      const warnings = rows.filter((row) => row.warning).length
      return ui.col({ key: `repo:${commonDir}`, w: "full", gap: 5 }, [
        ui.frame({
          key: `worktrees:toggle:${commonDir}`, direction: "row", w: "full", gap: 6, py: 6, px: 4,
          role: "button", label: `${label} (${rows.length})`,
          align: "center", radius: 6, hover: "surface-hover", cursor: "pointer", focusable: true,
          onPress: () => controller.setWorktreeReposCollapsed(scope, [commonDir], !folded),
        }, [
          ui.icon(folded ? "chevron-right" : "chevron-down", { size: 12, color: "icon-weak" }),
          ui.text(label, { size: 12, weight: "semibold", color: "text-strong", noWrap: true, truncate: true, shrink: true }),
          ui.text(`(${rows.length})`, { size: 11, mono: true, color: "text-weaker", noWrap: true }),
          warnings ? ui.badge({ text: `⚠ ${warnings}`, variant: "warning", help: t("worktrees.filter.warnings", { count: warnings }) }) : null,
          repo.worktrunkReady ? ui.badge({ text: "wt", variant: "subtle", mono: true, help: t("worktrees.ready") }) : null,
          repo.colocatedJj ? ui.badge({ text: "jj", variant: "subtle", mono: true }) : null,
        ]),
        errorText ? ui.text(errorText, { size: 11, color: "status-danger", wrap: true })
          : warningText ? ui.text(warningText, { size: 11, color: "status-warning", wrap: true }) : null,
        folded ? null : ui.col({ w: "full", pl: 16, gap: 5 }, rows.map((row) => renderWorktreeRow(scope, row, state.homeRepoPreview, controller, t))),
      ])
    }),
  ])
}
