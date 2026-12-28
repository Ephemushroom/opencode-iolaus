// Priority is independent of keyword order or frequency. Only catalog text reaches the prompt.
const rules = [
  {
    id: "security",
    match: /\b(?:security|auth[zn]?|oauth2?|authentication|authori[sz]ation|permissions?|access control|secrets?|credentials?|sandbox|injection|path traversal|xss|csrf)\b|安全|认证|鉴权|授权|权限|越权|凭据|密钥|沙箱|注入|路径穿越/i,
    focus: "Security: Which identity and authority reach the sensitive effect? Where is untrusted input rejected?",
  },
  {
    id: "concurrency",
    match: /\b(?:concurren(?:t(?:ly)?|cy)|parallel(?:ism)?|races?|interleavings?|deadlocks?|mutex|locking|scheduler|scheduling|cancell?(?:ation|ed|ing)?s?)\b|并发(?!布|起|送)|并行|竞态|竞争条件|互斥|死锁|加锁|调度|取消/i,
    focus: "Concurrency: Can interleaved requests or late completions bypass ownership, cancellation or ordering guards?",
  },
  {
    id: "recovery",
    match: /\b(?:recover(?:y|ing)?|restarts?|crash(?:es)?|retr(?:y|ies|ied|ying)|idempoten(?:t|cy|ce)|failover|rollback|replay)\b|恢复|重启|崩溃|重试|幂等|故障转移|回滚|重放/i,
    focus: "Recovery: What survives interruption? Can retry skip or duplicate an effect?",
  },
  {
    id: "state",
    match: /^(?:state|状态)$|\b(?:stateful|state (?:machines?|transitions?|management|store|sync)|(?:persistent|durable|shared) state|transaction(?:s|al)?|atomicity|persistence|quotas?|payments?|ledger)\b|状态(?:机|转移|迁移|转换|流转|管理|同步|一致性)|事务|原子性|持久化|配额|支付|扣费|余额/i,
    focus: "State: Which transitions preserve the invariant? Can valid work reach completion without getting stuck?",
  },
  {
    id: "compatibility",
    match: /\b(?:(?:in)?compatib(?:le|ility)|legacy|migrations?|migrate|schemas?|breaking changes?|public api|abi|upgrades?)\b|兼容|(?<!状态)迁移|旧版|老版本|升级|破坏性变更/i,
    focus: "Compatibility: What happens to older callers and stored data during rollout and rollback?",
  },
  {
    id: "performance",
    match: /\b(?:perf|performance|latency|throughput|slow(?:down)?|memory leaks?|bottlenecks?|benchmarks?|complexity|scalability|optimi[sz](?:e|ation))\b|性能|延迟|吞吐|缓慢|卡顿|内存泄漏|瓶颈|基准测试|复杂度/i,
    focus: "Performance: Which cost grows with load, and what comparable baseline supports the claimed improvement?",
  },
  {
    id: "ux",
    match: /\b(?:ux|ui|tui|usability|accessibility|a11y|keyboard|screen reader|layout|responsive|buttons?|dialogs?)\b|界面|交互|用户体验|无障碍|可访问性|键盘|布局|按钮|弹窗/i,
    focus: "UX: Can users complete the task and recover from errors on the target surface, including by keyboard?",
  },
  {
    id: "architecture",
    match: /\b(?:architectur(?:e|al)|refactor(?:ing)?|coupling|decouple|module boundaries|dependency inversion|cross domain)\b|架构|重构|耦合|模块边界|依赖倒置/i,
    focus: "Architecture: Who owns the behavior, and which dependencies must change together?",
  },
  {
    id: "tests",
    match: /\b(?:tests?|testing|coverage|assertions?|flaky|e2e)\b|测试|单测|覆盖率|断言/i,
    focus: "Tests: Which assertion would fail for the original bug or a plausible broken implementation?",
  },
] as const

export type ReviewLens = (typeof rules)[number]["id"]

const select = (accept: (rule: (typeof rules)[number]) => boolean) => rules.filter(accept).slice(0, 3)
const stateful = (lens: ReviewLens) => lens === "concurrency" || lens === "recovery" || lens === "state"

export function selectReviewLenses(task: string): ReviewLens[] {
  const text = task.trim().replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[\s_-]+/g, " ")
    // A control's label alone is not evidence of a lifecycle change.
    .replace(/\b(?:cancel|retry|restart|recovery) (?=button|label|icon)|(?:取消|重试|重启|恢复)(?=按钮|文案|标签|图标)/gi, "")
  return select(rule => rule.match.test(text)).map(rule => rule.id)
}

export function highRisk(lenses: readonly ReviewLens[]): boolean {
  return lenses.some(lens => lens === "security" || stateful(lens))
}

export function reviewLensText(lenses: readonly ReviewLens[], inspect: boolean): string {
  const selected = select(rule => lenses.includes(rule.id))
  if (!selected.length) return ""
  const lines = ["Review focus within scope:", ...selected.map(rule => rule.focus)]
  if (inspect && selected.some(rule => stateful(rule.id))) {
    lines.push("Only on explicit opt-in, if permitted and available: restricted, bounded model checking with data only, never submitted code. Map steps to real guards and writes. Check safety, reachable success and progress assumptions. Report bounds, not proof of implementation. Replay counterexamples on actual paths before reporting defects.")
  }
  return lines.join("\n")
}
