import { describe, expect, test } from "bun:test"
import type { HomeRepoBindingView, HomeRepoRepoView, HomeRepoView, HomeRepoWorktreeView } from "../src/dag/rpc"
import { createDagQuery, createHomeRepoQuery, type DagState, type HomeRepoState } from "../src/tui/data"
import {
  bindingScopeLabel,
  compactBadges,
  worktreeColumns,
  driftText,
  fitWorktreeBadges,
  hasRepoWarning,
  hasWorktreeWarning,
  homeRepoCounts,
  homeRepoSections,
  homeRepoSelectableRows,
  homeRepoSelection,
  isWorktreeBound,
  nextHomeRepoFilter,
  repoHeader,
  rowPrimaryLabel,
  rowSecondaryLine,
  rowIcon,
  rowUnbindableBindings,
  buildRepoRows,
} from "../src/tui/homerepo-view"
import { nodeWorktreeProvenance } from "../src/tui/view"

function wt(overrides: Partial<HomeRepoWorktreeView> = {}): HomeRepoWorktreeView {
  return {
    path: "/repos/web-wt/feat",
    role: "linked",
    branch: "feat/demo",
    headOid: "afd39bc1234567890abcdef1234567890abcdef1",
    detached: false,
    missing: false,
    outsideContainer: false,
    dirtyCount: 0,
    mergedInProd: false,
    bindings: [],
    claims: [],
    ...overrides,
  }
}

function binding(overrides: Partial<HomeRepoBindingView> = {}): HomeRepoBindingView {
  return {
    scopeKind: "task",
    scopeKey: "auth-fix",
    boundPath: "/repos/web-wt/feat",
    branch: "feat/demo",
    worktreeGitDir: "/repos/web/.git/worktrees/feat",
    stale: false,
    ...overrides,
  }
}

function repo(overrides: Partial<HomeRepoRepoView> = {}): HomeRepoRepoView {
  return {
    alias: "web",
    commonDir: "/repos/web/.git",
    mainRoot: "/repos/web",
    containerDir: "/repos/web-wt",
    prodBranch: "main",
    mainBranch: "main",
    mainOffProd: false,
    mainDirtyCount: 0,
    worktrees: [],
    staleBindings: [],
    ...overrides,
  }
}

describe("nodeWorktreeProvenance", () => {
  test("returns undefined when no meaningful base or target provenance exists", () => {
    expect(nodeWorktreeProvenance({})).toBeUndefined()
    expect(nodeWorktreeProvenance({
      planTarget: { ownership: "current", cleanupEligible: false, reviewBaseOid: "a".repeat(40) },
    })).toBeUndefined()
    expect(nodeWorktreeProvenance({
      planTarget: { ownership: "created", cleanupEligible: true, reviewBaseOid: "b".repeat(40) },
    })).toBeUndefined()
  })

  test("formats Flow worktree base ref and 7-char OID", () => {
    expect(nodeWorktreeProvenance({
      worktree: true,
      createdFromRef: "origin/main",
      createdFromOid: "afd39bc1234567890",
    })).toEqual({ label: "Base", text: "origin/main @ afd39bc", tone: "neutral" })
    expect(nodeWorktreeProvenance({ worktree: true, createdFromRef: "origin/main" }))
      .toEqual({ label: "Base", text: "origin/main", tone: "neutral" })
    expect(nodeWorktreeProvenance({ worktree: true, createdFromOid: "afd39bc1234567890" }))
      .toEqual({ label: "Base", text: "afd39bc", tone: "neutral" })
  })

  test("formats /start-work borrowed target with optional PR base branch", () => {
    expect(nodeWorktreeProvenance({
      planTarget: { ownership: "borrowed", cleanupEligible: false },
    })).toEqual({ label: "Target", text: "borrowed · kept on ship", tone: "info" })
    expect(nodeWorktreeProvenance({
      planTarget: { ownership: "borrowed", cleanupEligible: false, prBaseBranch: "main" },
    })).toEqual({ label: "Target", text: "borrowed · kept on ship · PR → main", tone: "info" })
  })

  test("formats /start-work created target with pinned base and/or PR base branch", () => {
    expect(nodeWorktreeProvenance({
      planTarget: {
        ownership: "created",
        cleanupEligible: true,
        baseRef: "origin/master",
        reviewBaseOid: "81b19acdeadbeef12345",
        prBaseBranch: "master",
      },
    })).toEqual({ label: "Target", text: "origin/master @ 81b19ac · PR → master", tone: "neutral" })

    expect(nodeWorktreeProvenance({
      createdFromRef: "origin/dev",
      createdFromOid: "1234567890abcdef",
      planTarget: { ownership: "created", cleanupEligible: true, baseRef: "origin/dev", prBaseBranch: "dev" },
    })).toEqual({ label: "Target", text: "origin/dev @ 1234567 · PR → dev", tone: "neutral" })

    expect(nodeWorktreeProvenance({
      planTarget: { ownership: "created", cleanupEligible: true, prBaseBranch: "main" },
    })).toEqual({ label: "Target", text: "created · PR → main", tone: "neutral" })

    expect(nodeWorktreeProvenance({
      createdFromRef: "origin/release",
      planTarget: { ownership: "created", cleanupEligible: true, baseRef: "origin/main", reviewBaseOid: "81b19acdeadbeef" },
    })).toEqual({ label: "Target", text: "origin/release", tone: "neutral" })
  })
})

describe("Home Repo filter, badges, grouping and selection", () => {
  const row = (tree: HomeRepoWorktreeView, repository = repo()) => buildRepoRows({ ...repository, worktrees: [tree] })[0]
  test("sets are bound independently from task, plan and session bindings", () => {
    expect(isWorktreeBound(wt({ worktreeSet: "rollout" }))).toBe(true)
    const tree = wt({ worktreeSet: "rollout", ahead: 2, behind: 1, bindings: [
      binding({ scopeKey: "rollout" }), binding({ scopeKey: "other" }), binding({ scopeKind: "plan", scopeKey: "rollout" }),
      binding({ scopeKind: "session" }), binding({ scopeKey: "rollout", stale: true }),
    ] })
    expect(compactBadges(row(tree))).toEqual([{ kind: "error", text: "stale" }, { kind: "link", text: "4" }, { kind: "layers", text: "" }])
    expect(driftText(tree, "ahead", 4)).toBe("2")
    expect(driftText(tree, "behind", 4)).toBe("1")
    expect(repoHeader(repo({ mainDirtyCount: undefined })).statusText).toBe("")
    expect(repoHeader(repo({ colocatedJj: true, worktrunkReady: true }))).toEqual({ label: "@web", statusText: "", statusTone: "muted" })
  })
  test("nextHomeRepoFilter cycles all -> warnings -> bound -> all", () => {
    expect(nextHomeRepoFilter("all")).toBe("warnings")
    expect(nextHomeRepoFilter("warnings")).toBe("bound")
    expect(nextHomeRepoFilter("bound")).toBe("all")
  })

  test("compact badges stay quiet on clean checkouts and distinguish unknown status", () => {
    const cleanLinked = wt()
    expect(compactBadges(row(cleanLinked))).toEqual([])
    expect(compactBadges(row(wt({ dirtyCount: undefined })))).toEqual([{ kind: "file-diff", text: "?" }])
    expect(rowIcon(row(wt({ dirtyCount: 2 })))).toBe("warn")

    const cleanMain = wt({ path: "/repos/web", role: "main", branch: "main" })
    expect(compactBadges(row(cleanMain))).toEqual([])
    const release = repo({ prodBranch: "release" })
    expect(compactBadges(row(wt({ branch: "release" }), release))).toEqual([])
    expect(rowIcon(row(wt({ branch: "release", detached: true }), release))).toBe("warn")
    expect(compactBadges(row(wt({ branch: "main" }), release))).toEqual([])

    const noisyMain = wt({ path: "/repos/web", role: "main", branch: "wip", dirtyCount: 3 })
    expect(compactBadges(row(noisyMain))).toEqual([
      { kind: "file-diff", text: "3" },
    ])

    const richLinked = wt({
      detached: true,
      branch: undefined,
      locked: "in use",
      prunable: "gitdir missing",
      missing: true,
      outsideContainer: true,
      dirtyCount: 2,
      mergedInProd: true,
      bindings: [
        binding({ scopeKind: "task", scopeKey: "t1" }),
        binding({ scopeKind: "plan", scopeKey: "p1" }),
        binding({ scopeKind: "session", scopeKey: "ses_123" }),
        binding({ scopeKind: "task", scopeKey: "bad", stale: true }),
      ],
      claims: [{ plan: "deploy", status: "active", homeRoot: "/home" }],
    })
    expect(rowIcon(row(richLinked))).toBe("error")
    expect(compactBadges(row(richLinked))).toEqual([
      { kind: "error", text: "stale" },
      { kind: "file-diff", text: "2" },
      { kind: "link", text: "3" },
      { kind: "clipboard", text: "" },
      { kind: "merge", text: "" },
    ])
    expect(bindingScopeLabel(binding({ scopeKind: "session", scopeKey: "ses_abc" }))).toBe("session")
  })

  test("warning and bound classification accurately distinguish main, linked, stale and errored repos", () => {
    const offProdRepo = repo({ mainOffProd: true, mainBranch: "feat/x" })
    const mainWt = wt({ path: "/repos/web", role: "main", branch: "feat/x" })
    const cleanLinked = wt({ path: "/repos/web-wt/clean", role: "linked", branch: "task/clean" })
    const claimedLinked = wt({
      path: "/repos/web-wt/claimed",
      claims: [{ plan: "p1", status: "active", homeRoot: "/home" }],
    })
    expect(hasWorktreeWarning(mainWt, offProdRepo)).toBe(true)
    expect(hasWorktreeWarning(cleanLinked, offProdRepo)).toBe(false)
    expect(hasWorktreeWarning(wt({ dirtyCount: 1 }))).toBe(true)
    expect(hasWorktreeWarning(wt({ detached: true }))).toBe(true)
    expect(hasWorktreeWarning(wt({ locked: true }))).toBe(true)
    expect(hasWorktreeWarning(wt({ prunable: true }))).toBe(true)
    expect(hasWorktreeWarning(wt({ missing: true }))).toBe(true)
    expect(hasWorktreeWarning(wt({ outsideContainer: true }))).toBe(true)
    const cleanMainOutside = wt({ path: "/repos/web", role: "main", branch: "main", outsideContainer: true })
    expect(hasWorktreeWarning(cleanMainOutside, repo({ mainOffProd: false, mainDirtyCount: 0 }))).toBe(false)
    expect(compactBadges(row(cleanMainOutside))).toEqual([])
    expect(isWorktreeBound(cleanLinked)).toBe(false)
    expect(isWorktreeBound(claimedLinked)).toBe(true)
    expect(hasRepoWarning(repo({ error: "git failed" }))).toBe(true)
    expect(hasRepoWarning(repo({ staleBindings: [binding({ stale: true })] }))).toBe(true)
    expect(hasRepoWarning(repo({ worktrees: [cleanLinked] }))).toBe(false)
  })

  test("groups repos, computes F2 counts, filters cleanly, and preserves selection", () => {
    const mainClean = wt({ path: "/repos/api", role: "main", branch: "main" })
    const linkedBound = wt({
      path: "/repos/api-wt/live",
      branch: "task/live",
      mergedInProd: true,
      bindings: [binding({ boundPath: "/repos/api-wt/live", branch: "task/live" })],
    })
    const staleB = binding({
      scopeKind: "plan",
      scopeKey: "old-plan",
      boundPath: "/repos/api-wt/gone",
      branch: "iolaus/old-plan",
      stale: true,
    })
    const dirtyMain = wt({ path: "/repos/web", role: "main", branch: "feat/tmp", dirtyCount: 2 })
    const detachedWt = wt({ path: "/repos/web-wt/det", branch: undefined, detached: true, headOid: "deadbeef12345" })
    const view: HomeRepoView = {
      homeRoot: "/home",
      isHomeRepo: true,
      syncStatus: "ok",
      observedAt: 1000,
      repositories: [
        repo({
          alias: "api",
          commonDir: "/repos/api/.git",
          mainRoot: "/repos/api",
          containerDir: "/repos/api-wt",
          worktrees: [mainClean, linkedBound],
          staleBindings: [staleB],
        }),
        repo({
          alias: undefined,
          commonDir: "/repos/web/.git",
          mainRoot: "/repos/web",
          containerDir: "/repos/web-wt",
          mainBranch: "feat/tmp",
          mainOffProd: true,
          mainDirtyCount: 2,
          worktrees: [dirtyMain, detachedWt],
          staleBindings: [],
        }),
        repo({
          alias: "broken",
          commonDir: "/repos/broken/.git",
          mainRoot: "/repos/broken",
          containerDir: "/repos/broken-wt",
          error: "not a git repo",
          worktrees: [],
          staleBindings: [],
        }),
      ],
    }

    expect(homeRepoCounts(view)).toEqual({ all: 5, warnings: 3, bound: 2 })

    const allSections = homeRepoSections(view, "all")
    expect(allSections.map((s) => s.label)).toEqual(["@api", "web", "@broken"])
    expect(allSections[0].statusText).toBe("")
    expect(allSections[1].statusText).toBe("")
    expect(repoHeader(allSections[1].repo, false).statusText).toBe("⚠ @root on feat/tmp · @root changes 2")
    expect(allSections[2].statusText).toBe("✗ not a git repo")

    const allRows = homeRepoSelectableRows(allSections)
    expect(allRows.map((r) => r.id)).toEqual([
      "wt:/repos/api/.git:/repos/api",
      "wt:/repos/api/.git:/repos/api-wt/live",
      "stale:/repos/api/.git:plan:old-plan",
      "wt:/repos/web/.git:/repos/web",
      "wt:/repos/web/.git:/repos/web-wt/det",
    ])

    // Status glyphs & primary/secondary labels
    expect(allRows.map(rowIcon)).toEqual(["home", "branch", "error", "warn", "warn"])
    expect(compactBadges(allRows[1]).map(b => b.kind)).toEqual(["link", "merge"])
    expect(compactBadges(allRows[2])).toEqual([{ kind: "link", text: "stale" }])
    expect(compactBadges(allRows[3])).toEqual([{ kind: "file-diff", text: "2" }])
    expect(rowPrimaryLabel(allRows[4])).toBe("(detached deadbee)")
    expect(rowSecondaryLine(allRows[2]).detail).toBe("stale binding")
    expect(rowUnbindableBindings(allRows[0])).toHaveLength(0)
    expect(rowUnbindableBindings(allRows[1])).toHaveLength(1)
    expect(rowUnbindableBindings(allRows[2])).toHaveLength(1)

    // Warnings filter includes errored repo section and warning rows only
    const warnSections = homeRepoSections(view, "warnings")
    expect(warnSections.map((s) => s.label)).toEqual(["@api", "web", "@broken"])
    expect(homeRepoSelectableRows(warnSections).map((r) => r.id)).toEqual([
      "stale:/repos/api/.git:plan:old-plan",
      "wt:/repos/web/.git:/repos/web",
      "wt:/repos/web/.git:/repos/web-wt/det",
    ])

    // Bound filter hides errored/unbound repos
    const boundSections = homeRepoSections(view, "bound")
    expect(boundSections.map((s) => s.label)).toEqual(["@api"])
    expect(homeRepoSelectableRows(boundSections).map((r) => r.id)).toEqual([
      "wt:/repos/api/.git:/repos/api-wt/live",
      "stale:/repos/api/.git:plan:old-plan",
    ])

    // Selection preservation
    expect(homeRepoSelection(undefined, "stale:/repos/api/.git:plan:old-plan")).toBe("stale:/repos/api/.git:plan:old-plan")
    expect(homeRepoSelection(allRows, "wt:/repos/web/.git:/repos/web")).toBe("wt:/repos/web/.git:/repos/web")
    expect(homeRepoSelection(homeRepoSelectableRows(boundSections), "wt:/repos/web/.git:/repos/web")).toBe("wt:/repos/api/.git:/repos/api-wt/live")
    expect(homeRepoSelection([], "any")).toBeUndefined()

    expect(repoHeader(repo({ alias: "solo", prodBranch: undefined }))).toEqual({
      label: "@solo", statusText: "", statusTone: "muted",
    })
  })

  test("drift distinguishes unavailable counts from zero and caps oversized counts", () => {
    expect(driftText(wt({ mergedInProd: undefined }), "behind", 4)).toBe("?")
    expect([undefined, 0, 1, 1293, 10000].map(ahead => driftText(wt({ ahead }), "ahead", 4))).toEqual(["", "", "1", "1293", "999+"])
  })

  test("fixed tracks reserve room for identifiers and keep drift widths independent of row contents", () => {
    expect(worktreeColumns(148)).toEqual({ prefix: 6, digits: 4, drift: 7, gap: 0, status: 13 })
    for (const width of [30, 31, 35, 38, 42, 48, 54, 61, 90, 148]) {
      const { prefix, drift, gap, status } = worktreeColumns(width)
      expect(width - prefix - status - 2 * drift - gap).toBeGreaterThanOrEqual(12)
    }
  })

  test("compact badge fitting reserves the full FileDiff pill, gap and overflow cells", () => {
    const measure = (text: string) => Bun.stringWidth(text)
    const tags = [
      { kind: "file-diff", text: "19" },
      { kind: "link", text: "" },
      { kind: "clipboard", text: "" },
    ] as const
    const wide = fitWorktreeBadges(tags, 12, measure)
    expect(wide.visible.map((t) => t.kind)).toEqual(["link", "clipboard", "file-diff"])
    expect(wide.hidden).toBe(0)

    const medium = fitWorktreeBadges(tags, 9, measure)
    expect(medium.visible.map((t) => t.text)).toEqual(["19"])
    expect(medium.hidden).toBe(2)
    expect(medium.showHidden).toBe(true)
    expect(fitWorktreeBadges(tags, 8, measure)).toEqual({ visible: [tags[0]], hidden: 2, showHidden: false })
    expect(fitWorktreeBadges(tags.slice(0, 2), 8, measure, 0).hidden).toBe(0)

    const tiny = fitWorktreeBadges(tags, 3, measure)
    expect(tiny.visible).toEqual([])
    expect(tiny.hidden).toBe(3)
    expect(tiny.showHidden).toBe(true)

    const zero = fitWorktreeBadges(tags, 1, measure)
    expect(zero.visible).toEqual([])
    expect(zero.showHidden).toBe(false)
  })
})

describe("TUI data query propagation for Home Repo", () => {
  test("createDagQuery propagates homeRepo summary only when present", async () => {
    const states: DagState[] = []
    let withHome = false
    const query = createDagQuery(async () => ({
      total: 0,
      runs: [],
      ...(withHome ? { homeRepo: { references: 2, bindings: 1 } } : {}),
    }), (state) => states.push(state))
    await query.refresh({ sessionID: "s1", directory: "/p" })
    expect(states.at(-1)).toEqual({ status: "ready", runs: [], total: 0 })
    withHome = true
    await query.refresh({ sessionID: "s1", directory: "/p" })
    expect(states.at(-1)).toEqual({ status: "ready", runs: [], total: 0, homeRepo: { references: 2, bindings: 1 } })
  })

  test("createHomeRepoQuery handles refresh, stale discard, apply, and error fallback", async () => {
    const states: HomeRepoState[] = []
    const first = Promise.withResolvers<HomeRepoView>()
    const second = Promise.withResolvers<HomeRepoView>()
    let count = 0
    const sample = (observedAt: number): HomeRepoView => ({
      homeRoot: "/home", isHomeRepo: true, syncStatus: "ok", observedAt, repositories: [],
    })
    const query = createHomeRepoQuery(() => {
      count += 1
      if (count === 1) return first.promise
      if (count === 2) return second.promise
      return Promise.reject(new Error("git timeout"))
    }, (state) => states.push(state))

    const p1 = query.refresh({ sessionID: "s1", directory: "/home" })
    const p2 = query.refresh({ sessionID: "s1", directory: "/home" })
    second.resolve(sample(2))
    await p2
    first.resolve(sample(1))
    await p1
    expect(states.at(-1)).toEqual({ status: "ready", view: sample(2), refreshing: false })

    // Error during subsequent refresh retains last loaded view
    await query.refresh({ sessionID: "s1", directory: "/home" })
    expect(states.at(-1)).toEqual({ status: "ready", view: sample(2), refreshing: false, error: "git timeout" })

    // Direct apply replaces state cleanly
    query.apply(sample(3))
    expect(states.at(-1)).toEqual({ status: "ready", view: sample(3), refreshing: false })
  })
})
