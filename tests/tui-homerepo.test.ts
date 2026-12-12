import { describe, expect, test } from "bun:test"
import type { HomeRepoBindingView, HomeRepoRepoView, HomeRepoView, HomeRepoWorktreeView } from "../src/dag/rpc"
import { createDagQuery, createHomeRepoQuery, type DagState, type HomeRepoState } from "../src/tui/data"
import {
  bindingScopeLabel,
  fitWorktreeTags,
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
  rowStatusDisplay,
  rowUnbindableBindings,
  worktreeTags,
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

describe("Home Repo filter, tags, grouping and selection", () => {
  test("sets are bound without bindings, suppress only duplicate task tags, and show positive drift", () => {
    expect(isWorktreeBound(wt({ worktreeSet: "rollout" }))).toBe(true)
    const tags = worktreeTags(wt({ worktreeSet: "rollout", ahead: 2, behind: 1, bindings: [
      binding({ scopeKey: "rollout" }), binding({ scopeKey: "other" }), binding({ scopeKind: "plan", scopeKey: "rollout" }),
      binding({ scopeKind: "session" }), binding({ scopeKey: "rollout", stale: true }),
    ] }))
    expect(tags.map(t => t.label)).toEqual(["stale", "set:rollout", "task:other", "plan:rollout", "session", "↑2↓1"])
    expect(worktreeTags(wt({ ahead: 0, behind: 0 }))).toEqual([])
    expect(worktreeTags(wt({ ahead: 2 }))).toEqual([{ label: "↑2", tone: "muted" }])
    expect(worktreeTags(wt({ behind: 1 }))).toEqual([{ label: "↓1", tone: "muted" }])
    expect(repoHeader(repo({ mainDirtyCount: undefined })).statusText).toBe("…")
    expect(repoHeader(repo({ colocatedJj: true, worktrunkReady: true }))).toEqual({ label: "@web · prod:main · jj · wt", statusText: "✓", statusTone: "muted" })
  })
  test("nextHomeRepoFilter cycles all -> warnings -> bound -> all", () => {
    expect(nextHomeRepoFilter("all")).toBe("warnings")
    expect(nextHomeRepoFilter("warnings")).toBe("bound")
    expect(nextHomeRepoFilter("bound")).toBe("all")
  })

  test("worktreeTags stays quiet on clean linked worktrees and emits only non-default signals", () => {
    const cleanLinked = wt()
    expect(worktreeTags(cleanLinked)).toEqual([])
    expect(worktreeTags(cleanLinked).map((t) => t.label)).not.toContain("clean")
    expect(worktreeTags(cleanLinked).map((t) => t.label)).not.toContain("linked")

    const cleanMain = wt({ path: "/repos/web", role: "main", branch: "main" })
    expect(worktreeTags(cleanMain, repo())).toEqual([{ label: "primary", tone: "primary" }, { label: "prod", tone: "prod" }])
    const release = repo({ prodBranch: "release" })
    expect(worktreeTags(wt({ branch: "release" }), release)).toEqual([{ label: "prod", tone: "prod" }])
    expect(worktreeTags(wt({ branch: "release", detached: true }), release)).toEqual([{ label: "detached", tone: "warning" }])
    expect(worktreeTags(wt({ branch: "main" }), release)).toEqual([])

    const noisyMain = wt({ path: "/repos/web", role: "main", branch: "wip", dirtyCount: 3 })
    expect(worktreeTags(noisyMain, { mainOffProd: true })).toEqual([
      { label: "off-prod", tone: "warning" },
      { label: "dirty(3)", tone: "warning" },
      { label: "primary", tone: "primary" },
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
    expect(worktreeTags(richLinked)).toEqual([
      { label: "missing", tone: "error" },
      { label: "prunable", tone: "error" },
      { label: "stale", tone: "error" },
      { label: "detached", tone: "warning" },
      { label: "locked", tone: "warning" },
      { label: "outside", tone: "warning" },
      { label: "dirty(2)", tone: "warning" },
      { label: "task:t1", tone: "reference" },
      { label: "plan:p1", tone: "reference" },
      { label: "session", tone: "reference" },
      { label: "claim:deploy", tone: "info" },
      { label: "merged", tone: "muted" },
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
    expect(worktreeTags(cleanMainOutside, { mainOffProd: false })).toEqual([{ label: "primary", tone: "primary" }])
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
    expect(allSections.map((s) => s.label)).toEqual(["@api · prod:main", "web · prod:main", "@broken · prod:main"])
    expect(allSections[0].statusText).toBe("✓")
    expect(allSections[1].statusText).toBe("⚠ primary on feat/tmp · primary dirty(2)")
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
    expect(rowStatusDisplay(allRows[0])).toEqual({ glyph: "●", tone: "muted" })
    expect(rowStatusDisplay(allRows[1])).toEqual({ glyph: "⎇", tone: "worktree" })
    expect(rowStatusDisplay(allRows[2])).toEqual({ glyph: "×", tone: "error" })
    expect(rowStatusDisplay(allRows[3])).toEqual({ glyph: "⚠", tone: "warning" })
    expect(rowPrimaryLabel(allRows[4])).toBe("(detached deadbee)")
    expect(rowSecondaryLine(allRows[2]).detail).toBe("stale binding")
    expect(rowUnbindableBindings(allRows[0])).toHaveLength(0)
    expect(rowUnbindableBindings(allRows[1])).toHaveLength(1)
    expect(rowUnbindableBindings(allRows[2])).toHaveLength(1)

    // Warnings filter includes errored repo section and warning rows only
    const warnSections = homeRepoSections(view, "warnings")
    expect(warnSections.map((s) => s.label)).toEqual(["@api · prod:main", "web · prod:main", "@broken · prod:main"])
    expect(homeRepoSelectableRows(warnSections).map((r) => r.id)).toEqual([
      "stale:/repos/api/.git:plan:old-plan",
      "wt:/repos/web/.git:/repos/web",
      "wt:/repos/web/.git:/repos/web-wt/det",
    ])

    // Bound filter hides errored/unbound repos
    const boundSections = homeRepoSections(view, "bound")
    expect(boundSections.map((s) => s.label)).toEqual(["@api · prod:main"])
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
      label: "@solo", statusText: "✓", statusTone: "muted",
    })
  })

  test("fitWorktreeTags bounds tags to available width without overflow", () => {
    const measure = (text: string) => text.length
    const tags = [
      { label: "dirty(2)", tone: "warning" as const },
      { label: "task:feature-auth", tone: "reference" as const },
      { label: "claim:plan-1", tone: "info" as const },
    ]
    const wide = fitWorktreeTags(tags, 60, measure)
    expect(wide.visible.map((t) => t.label)).toEqual(["dirty(2)", "task:feature-auth", "claim:plan-1"])
    expect(wide.hidden).toBe(0)

    const medium = fitWorktreeTags(tags, 16, measure)
    expect(medium.visible.map((t) => t.label)).toEqual(["dirty(2)"])
    expect(medium.hidden).toBe(2)
    expect(medium.showHidden).toBe(true)

    const tiny = fitWorktreeTags(tags, 3, measure)
    expect(tiny.visible).toEqual([])
    expect(tiny.hidden).toBe(3)
    expect(tiny.showHidden).toBe(true)

    const zero = fitWorktreeTags(tags, 1, measure)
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
