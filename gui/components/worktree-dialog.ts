import ui from "@opencode/ui"
import type { TranslateFn } from "../i18n"
import type { IolausController } from "../state"
import {
  buildRepoRows,
  changeLabel,
  driftDisplay,
  pathBasename,
  worktreeChangeCount,
  worktreeRowTitle,
  type HomeRepoRow,
} from "../view-model"

// Rune will not wrap a long, unbroken token just because it has wrap:true.
function wrapTokens(text: string) {
  return text.replace(/[^\s/\\]{32}(?=[^\s/\\])|[/\\]/gu, "$&\u200b")
}

function renderPropRow(label: string, value: UiNode | string): UiNode {
  return ui.row({ w: "full", gap: 8, align: "start", wrap: true }, [
    ui.text(label, { w: 104, size: 12, color: "text-weak", shrink: false, wrap: true }),
    ui.col({ grow: 1, shrink: true, minW: 0 }, [
      typeof value === "string"
        ? ui.text(wrapTokens(value), { w: "full", size: 12, color: "text-base", wrap: true, selectable: true })
        : value,
    ]),
  ])
}

export function renderWorktreeDetailDialog(
  controller: IolausController,
  t: TranslateFn,
  formatDate: (ms: number) => string,
): UiNode {
  const modal = controller.getWorktreeModal()
  function dialog(body: (UiNode | null)[], heading = t("worktrees.detailTitle")): UiNode {
    return ui.col({ w: "full", h: "full", minH: 0 }, [
      ui.dialogHeader({ key: "worktree:header", title: heading, shrink: false }),
      ui.col({ key: `worktree:body:${modal.rowId}`, w: "full", grow: 1, shrink: true, minH: 0, scrollY: true, px: 16, gap: 10 }, body),
      ui.row({ w: "full", shrink: false, justify: "end", pad: 16 }, [
        ui.button({ key: "worktree:close", text: t("view.close"), variant: "outline", size: "small", onPress: () => controller.closeWorktreeModal() }),
      ]),
    ])
  }
  const empty = () => dialog([ui.text(t("worktrees.empty"), { size: 13, color: "text-weak", wrap: true })])
  if (!modal.open || !modal.scope || !modal.rowId) {
    return empty()
  }

  const state = controller.getScope(modal.scope)
  const view = state.homeRepoView
  let matched: HomeRepoRow | undefined
  if (view) {
    for (let i = 0; i < view.repositories.length; i++) {
      const found = buildRepoRows(view.repositories[i]).find((row) => row.id === modal.rowId)
      if (found) {
        matched = found
        break
      }
    }
  }

  if (!matched) {
    return empty()
  }

  const repoName = matched.repo.alias ? `@${matched.repo.alias}` : pathBasename(matched.repo.mainRoot)
  const title = worktreeRowTitle(matched)
  const heading = `${repoName} · ${title.length > 60 ? title.slice(0, 59) + "…" : title}`

  if (matched.kind === "stale") {
    return dialog([
      ui.text(t("worktrees.staleBinding"), { size: 13, color: "status-danger" }),
      renderPropRow(t("worktrees.field.repo"), repoName),
      renderPropRow(t("worktrees.field.branch"), matched.binding.branch || "—"),
      renderPropRow(t("worktrees.field.path"), matched.binding.boundPath),
      renderPropRow(t("worktrees.field.bindings"), `${matched.binding.scopeKind}:${matched.binding.scopeKey}`),
    ], heading)
  }

  const wt = matched.worktree
  const preview = state.homeRepoPreview
  const isRoot = wt.role === "main"
  const changes = worktreeChangeCount(matched)
  const statusStr = preview
    ? t("worktrees.unverified")
    : wt.missing
      ? t("worktrees.missing")
      : changes === undefined
        ? t("worktrees.changesUnknown")
        : changes === 0
          ? t("worktrees.noChanges")
          : t("worktrees.changes", { count: changes })

  const prodRef = matched.repo.prodBranch ? `origin/${matched.repo.prodBranch}` : undefined
  const compareText = !prodRef
    ? t("worktrees.comparisonUnknown")
    : preview || (wt.mergedInProd === undefined && wt.ahead === undefined && wt.behind === undefined)
      ? t("worktrees.comparisonUnknown")
      : !wt.ahead && !wt.behind
        ? t("worktrees.sameCommit", { ref: prodRef })
        : t("worktrees.aheadBehind", {
            ahead: driftDisplay(wt, "ahead"),
            behind: driftDisplay(wt, "behind"),
          })

  const flags: string[] = []
  if (wt.detached) flags.push(t("worktrees.detached"))
  if (isRoot && matched.repo.mainOffProd) flags.push(t("worktrees.mainOffProd"))
  if (!isRoot && wt.outsideContainer) flags.push(t("worktrees.outsideContainer"))
  if (wt.locked) flags.push(typeof wt.locked === "string" ? `${t("worktrees.locked")}: ${wt.locked}` : t("worktrees.locked"))
  if (wt.prunable) flags.push(typeof wt.prunable === "string" ? `${t("worktrees.prunable")}: ${wt.prunable}` : t("worktrees.prunable"))

  const bindingsText =
    wt.bindings.length > 0
      ? wt.bindings.map((b) => `${b.scopeKind}:${b.scopeKey}${b.stale ? ` (${t("worktrees.staleBinding")})` : ""}`).join("\n")
      : t("worktrees.none")

  const claimsText =
    wt.claims.length > 0
      ? wt.claims.map((c) => `${c.plan} (${c.status})`).join(", ")
      : t("worktrees.none")

  const baseline = matched.repo.baseline
  const baselineText = baseline
    ? [
        baseline.freshness,
        baseline.remoteOid?.slice(0, 10),
        baseline.verifiedAt ? formatDate(baseline.verifiedAt) : undefined,
        baseline.localSync ? `local: ${baseline.localSync}` : undefined,
        baseline.integrationSync ? `integration: ${baseline.integrationSync}` : undefined,
        baseline.error ? `error: ${baseline.error}` : undefined,
      ]
        .filter(Boolean)
        .join(" · ")
    : undefined

  return dialog([
      ui.frame(
        { direction: "col", w: "full", shrink: false, pad: 12, gap: 8, radius: 10, fill: "surface-1", border: "border-weak", borderWidth: 1 },
        [
          renderPropRow(t("worktrees.field.repo"), repoName),
          renderPropRow(t("worktrees.field.branch"), title),
          renderPropRow(t("worktrees.field.checkout"), isRoot ? t("worktrees.main") : t("worktrees.linked")),
          renderPropRow(
            t("worktrees.field.path"),
            ui.text(wrapTokens(wt.path), { w: "full", size: 12, mono: true, color: "text-base", selectable: true, wrap: true }),
          ),
          renderPropRow(t("worktrees.field.status"), statusStr),
          renderPropRow(t("worktrees.field.compare"), compareText),
          !preview && prodRef && wt.mergedInProd !== undefined
            ? renderPropRow(
                t("worktrees.field.history"),
                ui.col({ gap: 3 }, [
                  ui.text(
                    wt.mergedInProd
                      ? t("worktrees.headIncluded", { ref: prodRef })
                      : t("worktrees.headNotIncluded", { ref: prodRef }),
                    { size: 12, weight: "medium", color: "text-base" },
                  ),
                  wt.mergedInProd
                    ? ui.text(t("worktrees.headIncludedNote", { ref: prodRef }), {
                        size: 11,
                        color: "text-weak",
                        wrap: true,
                      })
                    : null,
                ]),
              )
            : null,
          wt.commitSubject
            ? renderPropRow(
                t("worktrees.field.commit"),
                `${wt.headOid ? `${wt.headOid.slice(0, 8)} · ` : ""}${wt.commitSubject}${wt.commitTime ? ` (${formatDate(wt.commitTime)})` : ""}`,
              )
            : null,
          baselineText ? renderPropRow(t("worktrees.field.baseline"), baselineText) : null,
          wt.createdFrom
            ? renderPropRow(
                t("worktrees.field.createdFrom"),
                `${wt.createdFrom.ref.replace(/^refs\/remotes\//, "")} @ ${wt.createdFrom.oid.slice(0, 10)}`,
              )
            : null,
          renderPropRow(t("worktrees.field.bindings"), bindingsText),
          wt.worktreeSet ? renderPropRow(t("worktrees.field.set"), wt.worktreeSet) : null,
          renderPropRow(t("worktrees.field.claims"), claimsText),
          matched.repo.worktrunkReady ? renderPropRow(t("worktrees.field.worktrunk"), t("worktrees.ready")) : null,
          matched.repo.colocatedJj ? renderPropRow(t("worktrees.field.vcs"), "jj (colocated)") : null,
          flags.length > 0 ? renderPropRow(t("worktrees.field.flags"), flags.join(" · ")) : null,
        ],
      ),
      wt.changes && wt.changes.length > 0
        ? ui.frame(
            { direction: "col", w: "full", shrink: false, pad: 12, gap: 6, radius: 10, fill: "surface-1", border: "border-weak", borderWidth: 1 },
            [
              ui.text(t("worktrees.field.localFiles"), { size: 12, weight: "semibold", color: "text-strong" }),
              ...wt.changes.map((entry, idx) =>
                ui.row({ key: `chg:${idx}`, w: "full", gap: 8, align: "start" }, [
                  ui.badge({ text: changeLabel(entry.status), variant: "warning" }),
                  ui.col({ minW: 0, grow: 1, shrink: true }, [
                    ui.text(wrapTokens(entry.from ? `${entry.from} → ${entry.path}` : entry.path), {
                      w: "full", size: 11, mono: true, color: "text-base", wrap: true, selectable: true,
                    }),
                  ]),
                ]),
              ),
            ],
          )
        : null,
  ], heading)
}
