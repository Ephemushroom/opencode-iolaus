import { resolveModelFamily } from "./model-icons.generated"
import type {
  DagViewNode,
  DagViewRun,
  HomeRepoBindingView,
  HomeRepoRepoView,
  HomeRepoView,
  HomeRepoWorktreeView,
  InspectorTab,
  WorktreeFilter,
} from "./types"

export type SemanticTone = "success" | "warning" | "danger" | "info" | "accent" | "muted"

export type GuiSemanticToken =
  | "status-success"
  | "status-warning"
  | "status-danger"
  | "status-info"
  | "accent"
  | "text-weak"
  | "status-success-bg"
  | "status-warning-bg"
  | "status-danger-bg"
  | "status-info-bg"
  | "accent-subtle"
  | "surface-2"
  | "border-strong"

export type GuiIconName =
  | "gate"
  | "circle-check"
  | "clock"
  | "speech-bubble"
  | "circle-x"
  | "circle-exclamation"
  | "arrow-right"
  | "shield"
  | "shield-check"
  | "shield-x"
  | "shield-alert"

export interface GuiCanvasShape {
  readonly kind: "line" | "polyline"
  readonly from?: number[]
  readonly to?: number[]
  readonly points?: number[][]
  readonly color: GuiSemanticToken
  readonly width: number
  readonly cap?: "round"
  readonly join?: "round"
  readonly dash?: number[]
}

export function isActiveRun(run: Pick<DagViewRun, "status">): boolean {
  return run.status === "running" || run.status === "paused"
}

export function hasPendingQuestion(node: Pick<DagViewNode, "question">): boolean {
  return node.question?.phase === "awaiting_answer"
}

export function hasHostPrompts(node: Pick<DagViewNode, "hostPrompts">): boolean {
  return (node.hostPrompts?.length ?? 0) > 0
}

export function isActionableNode(node: Pick<DagViewNode, "status" | "question" | "hostPrompts">): boolean {
  return (
    node.status === "waiting_approval" ||
    node.status === "waiting_input" ||
    hasPendingQuestion(node) ||
    hasHostPrompts(node)
  )
}

export function pendingQuestionCount(run: Pick<DagViewRun, "nodes">): number {
  let count = 0
  for (let i = 0; i < run.nodes.length; i++) {
    const node = run.nodes[i]
    if (node.status === "waiting_input" || hasPendingQuestion(node)) count += 1
  }
  return count
}

export function pendingGateCount(run: Pick<DagViewRun, "nodes">): number {
  let count = 0
  for (let i = 0; i < run.nodes.length; i++) {
    if (run.nodes[i].status === "waiting_approval") count += 1
  }
  return count
}

export function hostPromptCount(run: Pick<DagViewRun, "nodes">): number {
  let count = 0
  for (let i = 0; i < run.nodes.length; i++) {
    count += run.nodes[i].hostPrompts?.length ?? 0
  }
  return count
}

export function hasActionableRun(run: Pick<DagViewRun, "status" | "nodes">): boolean {
  return run.status === "paused" || run.nodes.some(isActionableNode)
}

export function settledCount(run: Pick<DagViewRun, "nodes">): number {
  let count = 0
  for (let i = 0; i < run.nodes.length; i++) {
    const s = run.nodes[i].status
    if (s === "completed" || s === "reused" || s === "skipped") count += 1
  }
  return count
}

export function nodeDisplayStatus(node: Pick<DagViewNode, "status" | "question">): string {
  return node.question?.phase === "awaiting_answer" && node.status === "running"
    ? "waiting_input"
    : node.status
}

export function statusTone(status: string): SemanticTone {
  switch (status) {
    case "completed":
    case "reused":
      return "success"
    case "running":
    case "starting":
    case "ready":
    case "interrupted":
    case "needs_retry":
      return "warning"
    case "waiting_input":
      return "info"
    case "waiting_approval":
    case "paused":
      return "warning"
    case "failed":
    case "blocked":
    case "rejected":
    case "cancelled":
    case "cancel_requested":
      return "danger"
    default:
      return "muted"
  }
}

export function toneColorToken(tone: SemanticTone): GuiSemanticToken {
  switch (tone) {
    case "success":
      return "status-success"
    case "warning":
      return "status-warning"
    case "danger":
      return "status-danger"
    case "info":
      return "status-info"
    case "accent":
      return "accent"
    default:
      return "text-weak"
  }
}

export function toneBgToken(tone: SemanticTone): GuiSemanticToken {
  switch (tone) {
    case "success":
      return "status-success-bg"
    case "warning":
      return "status-warning-bg"
    case "danger":
      return "status-danger-bg"
    case "info":
      return "status-info-bg"
    case "accent":
      return "accent-subtle"
    default:
      return "surface-2"
  }
}

export function toneBadgeVariant(tone: SemanticTone): "neutral" | "accent" | "subtle" | "warning" | "danger" | "success" {
  switch (tone) {
    case "success":
      return "success"
    case "warning":
      return "warning"
    case "danger":
      return "danger"
    case "accent":
    case "info":
      return "accent"
    default:
      return "neutral"
  }
}

export function statusIcon(status: string, kind?: string): GuiIconName {
  if (kind === "gate" && (status === "waiting_approval" || status === "pending" || status === "ready")) {
    return "gate"
  }
  switch (status) {
    case "completed":
    case "reused":
      return "circle-check"
    case "running":
    case "starting":
      return "clock"
    case "waiting_approval":
    case "paused":
      return "gate"
    case "waiting_input":
      return "speech-bubble"
    case "failed":
    case "blocked":
    case "rejected":
    case "cancelled":
    case "cancel_requested":
      return "circle-x"
    case "interrupted":
    case "needs_retry":
      return "circle-exclamation"
    case "skipped":
      return "arrow-right"
    default:
      return "clock"
  }
}

export function depths(run: Pick<DagViewRun, "nodes">): Map<string, number> {
  const byID = new Map<string, DagViewNode>()
  for (let i = 0; i < run.nodes.length; i++) {
    byID.set(run.nodes[i].id, run.nodes[i])
  }
  const memo = new Map<string, number>()
  const depth = (id: string, seen: Set<string>): number => {
    const cached = memo.get(id)
    if (cached !== undefined) return cached
    if (seen.has(id)) return 0
    seen.add(id)
    const node = byID.get(id)
    let value = 0
    if (node && node.dependsOn.length > 0) {
      let maxParent = 0
      for (let i = 0; i < node.dependsOn.length; i++) {
        const d = depth(node.dependsOn[i], seen)
        if (d > maxParent) maxParent = d
      }
      value = 1 + maxParent
    }
    memo.set(id, value)
    return value
  }
  for (let i = 0; i < run.nodes.length; i++) {
    depth(run.nodes[i].id, new Set<string>())
  }
  return memo
}

export function topologyNodes(run: Pick<DagViewRun, "nodes">): DagViewNode[] {
  const levels = depths(run)
  return [...run.nodes].sort((a, b) => (levels.get(a.id) ?? 0) - (levels.get(b.id) ?? 0))
}

export function waves(run: Pick<DagViewRun, "nodes">): DagViewNode[][] {
  const levels = depths(run)
  const grouped: DagViewNode[][] = []
  for (let i = 0; i < run.nodes.length; i++) {
    const node = run.nodes[i]
    const level = levels.get(node.id) ?? 0
    if (!grouped[level]) grouped[level] = []
    grouped[level].push(node)
  }
  return grouped.filter((wave) => wave !== undefined && wave.length > 0)
}

export function dialogLayers(run: Pick<DagViewRun, "observed" | "nodes">): DagViewNode[][] {
  return run.observed ? [run.nodes.slice()] : waves(run)
}

export function dialogNodes(run: Pick<DagViewRun, "observed" | "nodes">): DagViewNode[] {
  const layers = dialogLayers(run)
  const flat: DagViewNode[] = []
  for (let i = 0; i < layers.length; i++) {
    for (let j = 0; j < layers[i].length; j++) {
      flat.push(layers[i][j])
    }
  }
  return flat
}

export function orderNodes(run: Pick<DagViewRun, "observed" | "nodes">): DagViewNode[] {
  if (run.observed) return [...run.nodes]
  const rank = (n: DagViewNode) =>
    isActionableNode(n) ? 0 : n.status === "running" || n.status === "starting" ? 1 : 2
  return topologyNodes(run).sort((a, b) => rank(a) - rank(b))
}

export interface NodeReviewDisplay {
  readonly state: "passed" | "failed" | "no_verdict" | "running" | "pending"
  readonly round?: number
  readonly tone: SemanticTone
  readonly attention: boolean
  readonly icon: GuiIconName
}

export function describeNodeReview(node: Pick<DagViewNode, "status" | "review">): NodeReviewDisplay | undefined {
  const review = node.review
  if (!review) return undefined
  if (node.status === "completed") {
    if (review.verdict === "fail") {
      return { state: "failed", round: review.round, tone: "danger", attention: true, icon: "shield-x" }
    }
    if (review.verdict === "pass") {
      return { state: "passed", round: review.round, tone: "success", attention: false, icon: "shield-check" }
    }
    return { state: "no_verdict", round: review.round, tone: "warning", attention: true, icon: "shield-alert" }
  }
  if (node.status === "running" || node.status === "starting") {
    return { state: "running", round: review.round, tone: "warning", attention: true, icon: "shield" }
  }
  if (node.status === "pending" || node.status === "ready") {
    return { state: "pending", round: review.round, tone: "muted", attention: false, icon: "shield" }
  }
  return undefined
}

export interface RunReviewSummary {
  readonly variant?: "waiting" | "reused"
  readonly state: "failed" | "passed" | "no_verdict" | "running" | "pending" | "error" | "cancelled" | "skipped"
  readonly round?: number
  readonly totalRounds?: number
  readonly tone: SemanticTone
  readonly icon: GuiIconName
}

export function runReviewSummary(run: Pick<DagViewRun, "observed" | "reviewRounds" | "nodes">): RunReviewSummary | undefined {
  if (run.observed) return undefined
  const reviews = run.nodes.filter((node) => node.review !== undefined)
  if (reviews.length === 0) return undefined
  const nodeDepths = depths(run)
  const rank = (node: DagViewNode) => (nodeDepths.get(node.id) ?? 0) * 10000 + (node.review?.round ?? 0)
  let maxRank = -1
  for (let i = 0; i < reviews.length; i++) {
    const r = rank(reviews[i])
    if (r > maxRank) maxRank = r
  }
  const latest = reviews.filter((node) => rank(node) === maxRank)
  const round = latest.find((node) => node.review?.round !== undefined)?.review?.round
  const totalRounds = run.reviewRounds
  const make = (
    state: RunReviewSummary["state"],
    tone: SemanticTone,
    icon: GuiIconName,
    variant?: "waiting" | "reused",
  ): RunReviewSummary => ({
    state,
    tone,
    icon,
    ...(round !== undefined ? { round } : {}),
    ...(totalRounds !== undefined ? { totalRounds } : {}),
    ...(variant !== undefined ? { variant } : {}),
  })
  if (latest.some((node) => node.status === "running" || node.status === "starting")) {
    return make("running", "warning", "shield")
  }
  if (latest.some((node) => node.status === "waiting_input" || node.status === "waiting_approval")) {
    return make("running", "warning", "shield", "waiting")
  }
  if (latest.some((node) => node.status === "completed" && node.review?.verdict === "fail")) {
    return make("failed", "danger", "shield-x")
  }
  if (latest.some((node) => node.status === "completed" && node.review?.verdict === undefined)) {
    return make("no_verdict", "warning", "shield-alert")
  }
  if (latest.some((node) => node.status === "pending" || node.status === "ready")) {
    return make("pending", "muted", "shield")
  }
  if (latest.every((node) => node.status === "completed" && node.review?.verdict === "pass")) {
    return make("passed", "success", "shield-check")
  }
  const statuses = latest.map((node) => node.status)
  const error = statuses
    .filter((status) => status !== "completed" && status !== "cancelled" && status !== "skipped" && status !== "reused")
    .sort()[0]
  if (error) return make("error", "danger", "shield-alert")
  if (statuses.includes("cancelled")) return make("cancelled", "danger", "shield-x")
  return statuses.includes("skipped")
    ? make("skipped", "muted", "shield")
    : make("skipped", "muted", "shield", "reused")
}

export function runDialogReviewSummary(run: Pick<DagViewRun, "observed" | "reviewRounds" | "nodes">): RunReviewSummary | undefined {
  const summary = runReviewSummary(run)
  return summary?.state === "pending" ? undefined : summary
}

export function shortModelId(model: string): string {
  if (!model) return ""
  const slash = model.indexOf("/")
  return slash >= 0 ? model.slice(slash + 1) : model
}

export function runModelFamilies(run: Pick<DagViewRun, "nodes">): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (let i = 0; i < run.nodes.length; i++) {
    const node = run.nodes[i]
    if (node.kind === "gate" || !node.model) continue
    const family = resolveModelFamily(node.model)
    if (!family || seen.has(family)) continue
    seen.add(family)
    result.push(node.model)
  }
  return result
}

export function runDisplayTitle(run: Pick<DagViewRun, "name" | "observed" | "observedBatch" | "nodes">): string {
  if (!run.observed) return run.name
  const firstWithTitle = run.nodes.find((node) => node.title?.trim())
  const title = firstWithTitle?.title?.replace(/\s+/g, " ").trim().replace(/^#\d+\s+/, "")
  if (title) {
    return run.nodes.length > 1 ? `${title} (+${run.nodes.length - 1})` : title
  }
  return run.observedBatch ? `${run.observedBatch.kind} ${run.observedBatch.id.slice(-8)}` : "Historical aggregate"
}

export function runObservedSuffix(run: Pick<DagViewRun, "name" | "observed" | "observedBatch" | "nodes">): string {
  if (!run.observed || !run.observedBatch) return ""
  const short = run.observedBatch.id.slice(-8)
  return runDisplayTitle(run).includes(short) ? "" : short
}

export function displayNodeName(
  node: Pick<DagViewNode, "id" | "title" | "dependsOn">,
  observed = false,
): { readonly primary: string; readonly secondary?: string; readonly heading: string } {
  const trimmedTitle = node.title?.trim()
  const sameAsID = Boolean(trimmedTitle && trimmedTitle.toLowerCase() === node.id.toLowerCase())
  const match = observed && trimmedTitle ? /^(\d+)-(.+)$/.exec(node.id) : null
  const slug =
    trimmedTitle
      ?.toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "subagent"
  if (match && match[2] === slug) {
    const heading = `#${match[1]} ${trimmedTitle}`
    return { primary: heading, heading }
  }
  if (trimmedTitle && !sameAsID) {
    return { primary: trimmedTitle, secondary: node.id, heading: `${node.id} · ${trimmedTitle}` }
  }
  return {
    primary: node.id,
    secondary: node.dependsOn.length > 0 ? `← ${node.dependsOn.join(", ")}` : undefined,
    heading: node.id,
  }
}

export function formatDuration(since: number | undefined, until: number): string {
  if (!since || until < since) return "0s"
  const s = Math.max(0, Math.round((until - since) / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) {
    const m = Math.floor(s / 60)
    const rem = s % 60
    return rem ? `${m}m ${rem}s` : `${m}m`
  }
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return `${h}h ${m}m`
}

export function runClockText(run: Pick<DagViewRun, "status" | "createdAt" | "updatedAt">, now: number): string {
  const start = run.status === "paused" ? run.updatedAt : run.createdAt
  const end = isActiveRun(run) ? now : run.updatedAt
  return formatDuration(start, end)
}

export function formatDisplayPath(path: string): string {
  if (!path) return ""
  const macHome = /^\/Users\/[^/]+(\/.*)?$/.exec(path)
  if (macHome) return `~${macHome[1] ?? ""}`
  const linuxHome = /^\/home\/[^/]+(\/.*)?$/.exec(path)
  if (linuxHome) return `~${linuxHome[1] ?? ""}`
  return path
}

/** Insert zero-width break opportunities after path separators so long unspaced paths wrap inside narrow metadata cards. */
export function breakableDisplayPath(path: string): string {
  return formatDisplayPath(path).replace(/([/\\])/g, "$1\u200B")
}

export function pathBasename(path: string): string {
  const clean = path.replace(/[\\/]+$/, "")
  const idx = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"))
  return idx >= 0 ? clean.slice(idx + 1) : clean
}

export function runSharedWorktree(
  run: Pick<DagViewRun, "nodes">,
): { readonly reference?: string; readonly branch: string } | undefined {
  const agents = run.nodes.filter((node) => node.kind !== "gate" && node.kind !== "judge")
  const first = agents[0]
  if (
    agents.length < 2 ||
    !agents.every(
      (node) =>
        node.worktree === true &&
        node.worktreeState !== "removed" &&
        (node.reference ?? "") === (first.reference ?? "") &&
        (node.branch ?? "") === (first.branch ?? ""),
    )
  ) {
    return undefined
  }
  return {
    reference: first.reference ? `@${first.reference}` : undefined,
    branch: first.branch || "worktree",
  }
}

export function runSharedWorktreeSet(
  run: Pick<DagViewRun, "nodes">,
): { readonly set: string; readonly count: number; readonly branch?: string } | undefined {
  if (runSharedWorktree(run)) return undefined
  const agents = run.nodes.filter((n) => n.kind === "agent")
  const first = agents[0]
  if (
    agents.length < 2 ||
    !first.worktreeSet?.trim() ||
    !agents.every((n) => n.worktree && n.worktreeState !== "removed" && n.worktreeSet === first.worktreeSet)
  ) {
    return undefined
  }
  const refs = new Set(agents.map((n) => n.reference).filter(Boolean))
  const dirs = new Set(agents.map((n) => n.directory).filter(Boolean))
  if (refs.size < 2 && dirs.size < 2) return undefined
  const sameBranch = Boolean(first.branch && agents.every((n) => n.branch === first.branch))
  return {
    set: first.worktreeSet,
    count: agents.length,
    ...(sameBranch ? { branch: first.branch } : {}),
  }
}

export function nodeCardLocation(
  node: Pick<DagViewNode, "kind" | "reference" | "directory" | "worktree" | "branch" | "worktreeState">,
  defaultDirectory?: string,
  options?: { readonly omitSharedWorktree?: boolean },
): { readonly reference?: string; readonly worktree?: string; readonly path?: string } | undefined {
  if (node.kind === "gate" || node.kind === "judge") return undefined
  if (options?.omitSharedWorktree && node.worktree) return undefined
  if (node.reference || node.worktree) {
    const wt = node.worktree
      ? node.worktreeState === "removed"
        ? node.branch
          ? `${node.branch} (removed)`
          : "removed"
        : node.branch || "worktree"
      : undefined
    return {
      reference: node.reference ? `@${node.reference}` : undefined,
      worktree: wt,
    }
  }
  if (node.directory && node.directory !== defaultDirectory) {
    return { path: formatDisplayPath(node.directory) }
  }
  return undefined
}

export function nodeWorktreeBaseLabel(
  node: Pick<DagViewNode, "worktree" | "createdFromRef" | "createdFromOid">,
): string | undefined {
  if (!node.worktree) return undefined
  const ref = node.createdFromRef
  const oid = node.createdFromOid
  if (!oid) return ref || undefined
  if (!ref || (/^[a-f0-9]{4,64}$/i.test(ref) && oid.toLowerCase().startsWith(ref.toLowerCase()))) {
    return oid.slice(0, 7)
  }
  return `${ref} @ ${oid.slice(0, 7)}`
}

export function nodeWorktreeProvenance(
  node: Pick<DagViewNode, "worktree" | "createdFromRef" | "createdFromOid" | "planTarget">,
): { readonly kind: "target" | "base"; readonly text: string; readonly tone: SemanticTone } | undefined {
  const target = node.planTarget
  const prBase = target?.prBaseBranch?.trim()
  if (target?.ownership === "borrowed") {
    return {
      kind: "target",
      text: prBase ? `borrowed · kept on ship · PR → ${prBase}` : "borrowed · kept on ship",
      tone: "info",
    }
  }
  if (target?.ownership === "created") {
    const nodeRef = node.createdFromRef?.trim()
    const targetRef = target.baseRef?.trim()
    const ref = nodeRef || targetRef
    const oid =
      node.createdFromOid?.trim() ||
      (targetRef && (!nodeRef || nodeRef === targetRef) ? target.reviewBaseOid?.trim() : undefined)
    const base = nodeWorktreeBaseLabel({ worktree: true, createdFromRef: ref, createdFromOid: oid })
    if (!base && !prBase) return undefined
    const text = base && prBase ? `${base} · PR → ${prBase}` : base ?? `created · PR → ${prBase}`
    return { kind: "target", text, tone: "muted" }
  }
  const base = nodeWorktreeBaseLabel(node)
  if (target) return prBase ? { kind: "target", text: `PR → ${prBase}`, tone: "muted" } : undefined
  if (base) return { kind: "base", text: base, tone: "muted" }
  return undefined
}

export function nodeWorktreeHydrationSummary(
  node: Pick<DagViewNode, "worktreeHydration">,
): { readonly text: string; readonly tone: SemanticTone } | undefined {
  const hydration = node.worktreeHydration
  if (!hydration) return undefined
  const parts: string[] = []
  if (hydration.files) {
    parts.push(`${hydration.files} ${hydration.files === 1 ? "file" : "files"}${hydration.reflinked ? ` (${hydration.reflinked} reflinked)` : ""}`)
  }
  if (hydration.hooks) parts.push(`hooks ${hydration.hooks}`)
  if (hydration.status !== "ok") {
    if (hydration.error) parts.push(hydration.error)
    return { text: `worktrunk · ${hydration.status}${parts.length ? ` (${parts.join("; ")})` : ""}`, tone: "warning" }
  }
  if (!parts.length) return undefined
  return { text: `worktrunk · ${parts.join(" · ")}`, tone: "success" }
}

export interface NodeModelStep {
  readonly model: string
  readonly state: "failed" | "active" | "completed" | "pending"
  readonly rescued?: boolean
}

export function nodeModelChain(
  node: Pick<DagViewNode, "model" | "status" | "fallbackModels" | "failedModels" | "rescued">,
): readonly NodeModelStep[] {
  if (!node.failedModels?.length && !node.rescued) return []
  const normalize = (model: string) => model.replace(/#default$/, "")
  const steps: NodeModelStep[] = (node.failedModels ?? []).map((model) => ({ model, state: "failed" }))
  const shown = new Set(steps.map((step) => normalize(step.model)))
  if (node.model && !(node.status === "failed" && shown.has(normalize(node.model)))) {
    steps.push({
      model: node.model,
      state: node.status === "completed" || node.status === "reused" ? "completed" : "active",
      ...(node.rescued ? { rescued: true } : {}),
    })
    shown.add(normalize(node.model))
  }
  for (const model of node.fallbackModels ?? []) {
    if (shown.has(normalize(model))) continue
    steps.push({ model, state: "pending" })
    shown.add(normalize(model))
  }
  return steps
}

export function nodeSessionReuseLabel(
  node: Pick<DagViewNode, "sessionReusedFrom" | "sessionReuseFallback">,
): string | undefined {
  const reused = node.sessionReusedFrom
  if (!reused) return node.sessionReuseFallback ? `fresh (${node.sessionReuseFallback})` : undefined
  const parts = [`reused from ${reused.nodeID}`]
  if (reused.switchedAgent) parts.push(`${reused.switchedAgent.from} → ${reused.switchedAgent.to}`)
  if (reused.switchedModel) parts.push(`${shortModelId(reused.switchedModel.from)} → ${shortModelId(reused.switchedModel.to)}`)
  if (reused.movedDirectory) {
    parts.push(`moved ${formatDisplayPath(reused.movedDirectory.from)} → ${formatDisplayPath(reused.movedDirectory.to)}`)
  }
  return parts.join(" · ")
}

export interface NodeReceiptItem {
  readonly id: string
  readonly tone: "success" | "warning" | "danger"
  readonly kind: "passed" | "missing_claims" | "checker_failed" | "checker_issues" | "verify_issues" | "unverified"
  readonly label: string
  readonly checker?: string
  readonly count?: number
  readonly claims?: readonly string[]
}

export function nodeReceiptItems(node: Pick<DagViewNode, "receipt">): readonly NodeReceiptItem[] {
  const receipt = node.receipt
  if (!receipt) return []
  const items: NodeReceiptItem[] = []
  for (let i = 0; i < receipt.checksPassed.length; i++) {
    items.push({
      id: `pass-${i}`,
      tone: "success",
      kind: "passed",
      label: receipt.checksPassed[i],
    })
  }
  if (receipt.status === "unverified") {
    const warnBefore = items.length
    if (receipt.unverifiedClaims?.length) {
      items.push({
        id: "missing-claims",
        tone: "warning",
        kind: "missing_claims",
        label: receipt.unverifiedClaims.join(", "),
        claims: receipt.unverifiedClaims,
      })
    }
    if (receipt.unresolvedVerifyDetails?.length) {
      for (let i = 0; i < receipt.unresolvedVerifyDetails.length; i++) {
        const detail = receipt.unresolvedVerifyDetails[i]
        items.push({
          id: `verify-${i}`,
          tone: detail.kind === "failed" ? "danger" : "warning",
          kind: detail.kind === "failed" ? "checker_failed" : "checker_issues",
          label: detail.checker,
          checker: detail.checker,
          count: detail.count,
        })
      }
    } else if (receipt.unresolvedVerifyIssues && receipt.unresolvedVerifyIssues > 0) {
      items.push({
        id: "verify-issues",
        tone: "warning",
        kind: "verify_issues",
        label: String(receipt.unresolvedVerifyIssues),
        count: receipt.unresolvedVerifyIssues,
      })
    }
    if (items.length === warnBefore) {
      items.push({
        id: "unverified",
        tone: "warning",
        kind: "unverified",
        label: "unverified",
      })
    }
  }
  return items
}

export function nodeResult(result: string): { readonly text: string; readonly markdown: boolean } {
  let value: unknown
  try {
    value = JSON.parse(result)
  } catch {
    return { text: result, markdown: false }
  }
  if (value !== null && typeof value === "object" && "text" in value && typeof (value as { text?: unknown }).text === "string") {
    return { text: (value as { text: string }).text, markdown: true }
  }
  try {
    return { text: JSON.stringify(value, null, 2), markdown: false }
  } catch {
    return { text: result, markdown: false }
  }
}

export function mergeRunPages(loaded: readonly DagViewRun[], older: readonly DagViewRun[]): DagViewRun[] {
  const seen = new Set(loaded.map((run) => run.runID))
  const merged = [...loaded]
  for (let i = 0; i < older.length; i++) {
    if (!seen.has(older[i].runID)) {
      seen.add(older[i].runID)
      merged.push(older[i])
    }
  }
  return merged
}

export function orderRunsForList(runs: readonly DagViewRun[]): DagViewRun[] {
  return [...runs].sort((a, b) => {
    const activeDiff = Number(isActiveRun(b)) - Number(isActiveRun(a))
    if (activeDiff !== 0) return activeDiff
    const updatedDiff = b.updatedAt - a.updatedAt
    if (updatedDiff !== 0) return updatedDiff
    return b.createdAt - a.createdAt
  })
}

export function splitFlowsAndCalls(runs: readonly DagViewRun[]): {
  readonly flows: DagViewRun[]
  readonly calls: DagViewRun[]
} {
  const ordered = orderRunsForList(runs)
  const flows: DagViewRun[] = []
  const calls: DagViewRun[] = []
  for (let i = 0; i < ordered.length; i++) {
    if (ordered[i].observed) calls.push(ordered[i])
    else flows.push(ordered[i])
  }
  return { flows, calls }
}

export function preferredActiveRun(runs: readonly DagViewRun[]): DagViewRun | undefined {
  const flows = runs.filter((run) => !run.observed)
  const actionable = flows.find(hasActionableRun)
  if (actionable) return actionable
  const active = flows.find(isActiveRun)
  if (active) return active
  return flows[0] ?? runs[0]
}

export function preferredInitialNode(run: DagViewRun): DagViewNode | undefined {
  const actionable = run.nodes.find(isActionableNode)
  if (actionable) return actionable
  const running = run.nodes.find((n) => n.status === "running" || n.status === "starting")
  if (running) return running
  const failed = run.nodes.find((n) => n.status === "failed" || n.status === "rejected")
  if (failed) return failed
  const ordered = dialogNodes(run)
  return ordered[ordered.length - 1] ?? run.nodes[0]
}

export function nodeNeighbors(
  run: Pick<DagViewRun, "nodes">,
  nodeID: string,
): { readonly upstream: DagViewNode[]; readonly downstream: DagViewNode[] } {
  const byID = new Map<string, DagViewNode>()
  for (let i = 0; i < run.nodes.length; i++) byID.set(run.nodes[i].id, run.nodes[i])
  const current = byID.get(nodeID)
  const upstream: DagViewNode[] = []
  if (current) {
    for (let i = 0; i < current.dependsOn.length; i++) {
      const parent = byID.get(current.dependsOn[i])
      if (parent) upstream.push(parent)
    }
  }
  const downstream = run.nodes.filter((candidate) => candidate.dependsOn.includes(nodeID))
  return { upstream, downstream }
}

// GPU canvas connector computation between adjacent DAG waves (viewBox 1000 x height).
export function computeWaveConnectorShapes(
  upperWave: readonly DagViewNode[],
  lowerWave: readonly DagViewNode[],
  selectedNodeId: string | undefined,
  height = 28,
): GuiCanvasShape[] {
  if (upperWave.length === 0 || lowerWave.length === 0) return []
  const centerX = (index: number, count: number) => Math.round(((index + 0.5) / count) * 1000)
  const upperPos = new Map<string, number>()
  for (let i = 0; i < upperWave.length; i++) {
    upperPos.set(upperWave[i].id, centerX(i, upperWave.length))
  }

  const edges: { fromX: number; toX: number; accent: boolean; waiting: boolean }[] = []
  for (let j = 0; j < lowerWave.length; j++) {
    const child = lowerWave[j]
    const toX = centerX(j, lowerWave.length)
    for (let d = 0; d < child.dependsOn.length; d++) {
      const fromX = upperPos.get(child.dependsOn[d])
      if (fromX !== undefined) {
        edges.push({
          fromX,
          toX,
          accent: child.id === selectedNodeId || child.dependsOn[d] === selectedNodeId,
          waiting: child.status === "waiting_approval" || child.status === "waiting_input",
        })
      }
    }
  }

  const midY = Math.round(height / 2)
  const endY = height - 4
  const shapes: GuiCanvasShape[] = []
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i]
    const color: GuiSemanticToken = edge.accent
      ? "accent"
      : edge.waiting
        ? "status-warning"
        : "border-strong"
    const dash = edge.waiting ? [6, 5] : undefined
    if (Math.abs(edge.fromX - edge.toX) < 4) {
      shapes.push({
        kind: "line",
        from: [edge.fromX, 0],
        to: [edge.toX, endY],
        color,
        width: edge.accent ? 2 : 1.5,
        ...(dash ? { dash } : {}),
      })
    } else {
      shapes.push({
        kind: "polyline",
        points: [
          [edge.fromX, 0],
          [edge.fromX, midY],
          [edge.toX, midY],
          [edge.toX, endY],
        ],
        color,
        width: edge.accent ? 2 : 1.5,
        join: "round",
        ...(dash ? { dash } : {}),
      })
    }
    // Small crisp downward chevron arrowhead.
    shapes.push({
      kind: "polyline",
      points: [
        [edge.toX - 8, endY - 5],
        [edge.toX, endY],
        [edge.toX + 8, endY - 5],
      ],
      color,
      width: edge.accent ? 2 : 1.5,
      cap: "round",
      join: "round",
    })
  }
  return shapes
}

// Home Repo Worktrees read-only projection (matching src/tui/homerepo-view.ts & worktree-detail-view.ts).
export interface WorktreeListRow {
  readonly kind: "worktree"
  readonly id: string
  readonly repo: HomeRepoRepoView
  readonly worktree: HomeRepoWorktreeView
  readonly warning: boolean
  readonly bound: boolean
}

export interface StaleBindingListRow {
  readonly kind: "stale"
  readonly id: string
  readonly repo: HomeRepoRepoView
  readonly binding: HomeRepoBindingView
  readonly warning: true
  readonly bound: true
}

export type HomeRepoRow = WorktreeListRow | StaleBindingListRow

export interface HomeRepoSectionView {
  readonly commonDir: string
  readonly repo: HomeRepoRepoView
  readonly label: string
  readonly warningText?: string
  readonly errorText?: string
  readonly rows: readonly HomeRepoRow[]
}

function baselineWarning(health: HomeRepoRepoView["baseline"]): string | undefined {
  if (health?.error) return health.rewritten ? "History rewritten" : "Baseline fetch failed"
  if (health?.localSync === "diverged") return "Production diverged"
  if (health?.integrationSync === "diverged") return "Integration diverged"
  if (health?.integrationSync?.includes("rewritten")) return "Integration rewritten"
  return undefined
}

export function hasWorktreeWarning(
  wt: HomeRepoWorktreeView,
  repo?: Pick<HomeRepoRepoView, "mainOffProd" | "mainDirtyCount" | "baseline">,
): boolean {
  if (wt.role === "main" && (repo?.mainOffProd || (repo?.mainDirtyCount ?? 0) > 0)) return true
  if (wt.role === "main" && Boolean(baselineWarning(repo?.baseline))) return true
  return Boolean(
    (wt.dirtyCount ?? 0) > 0 ||
      wt.detached ||
      wt.prunable ||
      wt.locked ||
      wt.missing ||
      (wt.role === "linked" && wt.outsideContainer) ||
      wt.bindings.some((b) => b.stale),
  )
}

export function isWorktreeBound(wt: Pick<HomeRepoWorktreeView, "bindings" | "claims" | "worktreeSet">): boolean {
  return wt.bindings.length > 0 || wt.claims.length > 0 || Boolean(wt.worktreeSet)
}

export function buildRepoRows(repo: HomeRepoRepoView): HomeRepoRow[] {
  const rows: HomeRepoRow[] = []
  for (let i = 0; i < repo.worktrees.length; i++) {
    const worktree = repo.worktrees[i]
    rows.push({
      kind: "worktree",
      id: `wt:${repo.commonDir}:${worktree.path}`,
      repo,
      worktree,
      warning: hasWorktreeWarning(worktree, repo),
      bound: isWorktreeBound(worktree),
    })
  }
  for (let i = 0; i < repo.staleBindings.length; i++) {
    const binding = repo.staleBindings[i]
    rows.push({
      kind: "stale",
      id: `stale:${repo.commonDir}:${binding.scopeKind}:${binding.scopeKey}`,
      repo,
      binding,
      warning: true,
      bound: true,
    })
  }
  return rows
}

export function homeRepoCounts(view: HomeRepoView | undefined): {
  readonly all: number
  readonly warnings: number
  readonly bound: number
} {
  if (!view) return { all: 0, warnings: 0, bound: 0 }
  let all = 0
  let warnings = 0
  let bound = 0
  for (let i = 0; i < view.repositories.length; i++) {
    const rows = buildRepoRows(view.repositories[i])
    for (let j = 0; j < rows.length; j++) {
      all += 1
      if (rows[j].warning) warnings += 1
      if (rows[j].bound) bound += 1
    }
  }
  return { all, warnings, bound }
}

export function homeRepoSections(view: HomeRepoView | undefined, filter: WorktreeFilter = "all"): HomeRepoSectionView[] {
  if (!view) return []
  const sections: HomeRepoSectionView[] = []
  for (let i = 0; i < view.repositories.length; i++) {
    const repo = view.repositories[i]
    const allRows = buildRepoRows(repo)
    const rows = allRows.filter((row) =>
      filter === "warnings" ? row.warning : filter === "bound" ? row.bound : true,
    )
    if (rows.length === 0 && !(repo.error && filter !== "bound")) continue
    const label = repo.alias ? `@${repo.alias}` : pathBasename(repo.mainRoot)
    const rootVisible = rows.some((row) => row.kind === "worktree" && row.worktree.role === "main")
    const warnings: string[] = []
    const bw = baselineWarning(repo.baseline)
    if (bw) warnings.push(bw)
    if (!rootVisible && repo.mainOffProd) warnings.push(`@root on ${repo.mainBranch ?? "detached"}`)
    if (!rootVisible && (repo.mainDirtyCount ?? 0) > 0) warnings.push(`@root changes ${repo.mainDirtyCount}`)
    sections.push({
      commonDir: repo.commonDir,
      repo,
      label,
      ...(repo.error ? { errorText: repo.error.replace(/\s+/g, " ").trim() } : {}),
      ...(warnings.length ? { warningText: warnings.join(" · ") } : {}),
      rows,
    })
  }
  return sections
}

export function worktreeRowTitle(row: HomeRepoRow): string {
  if (row.kind === "stale") {
    return row.binding.branch || `${row.binding.scopeKind}:${row.binding.scopeKey}`
  }
  if (row.worktree.branch) return row.worktree.branch
  const short = row.worktree.headOid?.slice(0, 7)
  if (row.worktree.detached) return short ? `(detached ${short})` : "(detached)"
  return short ? `(${short})` : "(no branch)"
}

export function worktreeChangeCount(row: WorktreeListRow): number | undefined {
  return row.worktree.dirtyCount ?? (row.worktree.role === "main" ? row.repo.mainDirtyCount : undefined)
}

/** Unknown comparison MUST NOT display as zero. */
export function driftDisplay(
  wt: Pick<HomeRepoWorktreeView, "ahead" | "behind" | "mergedInProd">,
  direction: "ahead" | "behind",
): string {
  const count = wt[direction]
  if (count === undefined && wt.mergedInProd === undefined) return "?"
  if (!count) return "0"
  return String(count)
}

const GIT_STATUS_CODES: Record<string, string> = {
  M: "Modified",
  T: "Type change",
  A: "Added",
  D: "Deleted",
  R: "Renamed",
  C: "Copied",
  U: "Unmerged",
}

export function changeLabel(status: string): string {
  if (status === "??") return "Untracked"
  if (status.includes("U") || status === "AA" || status === "DD") return "Conflict"
  const index = status[0] ?? " "
  const tree = status[1] ?? " "
  if (index === " ") return GIT_STATUS_CODES[tree] ?? status
  const staged = `Staged ${(GIT_STATUS_CODES[index] ?? index).toLowerCase()}`
  return tree === " " ? staged : `${staged} + ${(GIT_STATUS_CODES[tree] ?? tree).toLowerCase()}`
}

// Pure keyboard action resolver for the Inspector modal.
export type InspectorKeyAction =
  | { readonly type: "step"; readonly delta: -1 | 1 }
  | { readonly type: "toggleTab" }
  | { readonly type: "openSession" }
  | { readonly type: "approve" }
  | { readonly type: "reject" }
  | { readonly type: "back" }
  | { readonly type: "none" }

export interface InspectorKeyContext {
  readonly narrow: boolean
  readonly mapOnly: boolean
  readonly confirming: boolean
  readonly canApproveReject: boolean
  readonly hasSession: boolean
  readonly activeTab: InspectorTab
}

export function resolveInspectorKeyAction(keyName: string, ctx: InspectorKeyContext): InspectorKeyAction {
  const key = keyName.toLowerCase()
  if (key === "escape") return { type: "back" }
  if (ctx.confirming) return { type: "none" }
  if (key === "arrowdown" || key === "j") return { type: "step", delta: 1 }
  if (key === "arrowup" || key === "k") return { type: "step", delta: -1 }
  if (key === "backspace" || key === "h") return { type: "back" }
  if (ctx.narrow && ctx.mapOnly) return { type: "none" }
  if (key === "t") return { type: "toggleTab" }
  if (key === "o" || key === "enter") return ctx.hasSession ? { type: "openSession" } : { type: "none" }
  if (key === "a") return ctx.canApproveReject ? { type: "approve" } : { type: "none" }
  if (key === "r") return ctx.canApproveReject ? { type: "reject" } : { type: "none" }
  return { type: "none" }
}
