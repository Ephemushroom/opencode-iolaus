import { isAbsolute } from "node:path"
import { domainKey } from "./knowledge-domains"
import { reviewCheckout } from "./knowledge-review-git"
import type { Note } from "./notes"
import { date, line } from "./tasks"

const alias = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const usage = "Usage: wiki review [--repo ALIAS --checkout ABSOLUTE_LOCAL_GIT_ROOT] | candidate TITLE [--repo ALIAS] [--domain ID] [--source SOURCE] [--no-change]"

function parse([action, ...args]: string[]) {
  const candidate = action === "candidate"
  if (!candidate && action !== "review") throw new Error(usage)
  const value = () => {
    const arg = args.shift()
    if (!line(arg) || arg.startsWith("-") || arg.length > 4096) throw new Error(usage)
    return arg
  }
  const title = candidate ? value() : ""
  const flags = new Map<string, string>()
  while (args.length) {
    const flag = args.shift()!
    if (flags.has(flag)) throw new Error(usage)
    if (candidate && flag === "--no-change") flags.set(flag, "yes")
    else if (flag === "--repo" || (candidate ? ["--domain", "--source"].includes(flag) : flag === "--checkout")) flags.set(flag, value())
    else throw new Error(usage)
  }
  const repo = flags.get("--repo"), checkout = flags.get("--checkout")
  if (repo && !alias.test(repo)) throw new Error(usage)
  if (!candidate && !!repo !== !!checkout) throw new Error(usage)
  if (checkout && (!isAbsolute(checkout) || /^[/\\]{2}/.test(checkout))) throw new Error(usage)
  return { title, repo, checkout, domain: flags.get("--domain"), source: flags.get("--source"), skip: flags.has("--no-change") }
}

function list(items: unknown): string[] {
  return Array.isArray(items) ? items.filter(line) : []
}

// Free text, evidence, checkout addresses and subprocess diagnostics stay private.
function label({ path, data }: Note) {
  const display = (s: string) => /^[\p{L}\p{N} ._()（）/-]{1,200}$/u.test(s) &&
    !/password|passwd|secret|credential|token|authorization|bearer|cookie|api.?key|private.?key|sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-|[a-z0-9_-]{32}|密码|口令|凭证|密钥/iu.test(s) ? s : "[redacted]"
  const id = line(data.id) && /^[\p{L}\p{N}._-]+$/u.test(data.id) ? display(data.id) : ""
  return id ? `${id} (${display(path)})` : display(path)
}

function historical({ data }: Note) {
  return data.status === "superseded" || data.review_policy === "historical"
}

// A repository prefix scopes all semicolon-separated citations in that entry.
// Fragments and line numbers are locators within the file, not tree entry names.
function citations(sources: unknown, repo: string) {
  const refs = new Map<string, string>()
  let invalid = 0
  if (!Array.isArray(sources)) return { refs, invalid: 1 }
  for (const [index, source] of sources.entries()) {
    if (!line(source)) { invalid++; continue }
    if (!source.startsWith(`${repo}:`)) continue
    for (const [part, raw] of source.slice(repo.length + 1).split(";").entries()) {
      const path = raw.split("#", 1)[0].trim().replace(/:\d+(?:[-:]\d+)?$/, "")
      if (/[\\:\ufffd]/.test(path) || path.split("/").some(segment => !segment || segment === "." || segment === "..")) invalid++
      else if (!refs.has(path)) refs.set(path, `source ${index + 1} file ${part + 1}`)
    }
  }
  return { refs, invalid }
}

function sameSource(source: string, repo: string | undefined, sources: string[]) {
  if (sources.some(s => s.trim() === source.trim())) return true
  if (source.includes("://")) return false
  const prefix = /^([\w.-]+):/.exec(source)?.[1]
  const scope = prefix ?? repo
  if (!scope || !alias.test(scope)) return false
  const wanted = citations([prefix ? source : `${scope}:${source}`], scope).refs
  for (const path of citations(sources, scope).refs.keys()) if (wanted.has(path)) return true
  return false
}

function candidate(notes: Note[], { title, repo, domain, source, skip }: ReturnType<typeof parse>) {
  const heading = "Candidate preview only · no writes"
  if (skip) return `${heading}\nskip: --no-change (no new durable knowledge)`
  const query = domainKey(title)
  const matches = [], context = []
  for (const note of notes) {
    const { data, path } = note
    const reasons = []
    const stem = path.slice(path.lastIndexOf("/") + 1, -3)
    const h1 = /^\s*#[ \t]+(.+)/.exec(note.body)?.[1]
    if ([data.title, stem, h1].some(s => line(s) && domainKey(s) === query)) reasons.push("title")
    if (list(data.aliases).some(s => domainKey(s) === query)) reasons.push("alias")
    if (source && sameSource(source, repo, list(data.sources))) reasons.push("source")
    const strong = reasons.length > 0 && !historical(note)
    if (repo && list(data.repos).includes(repo)) reasons.push("repo")
    if (domain && line(data.domain) && domainKey(data.domain) === domainKey(domain)) reasons.push("domain")
    if (!reasons.length) continue
    if (historical(note)) reasons.push("historical")
    const row = `${label(note)} · ${reasons.join(", ")}`
    if (strong) matches.push(`match: ${row}`)
    else context.push(`context only: ${row}`)
  }
  const decision = matches.length ? "update: inspect existing evidence before editing" : "create: no active title, alias or source match"
  return [heading, decision, ...(matches.length > 1 ? ["Ambiguous matches; compare before choosing a page."] : []), ...matches, ...context].join("\n")
}

function reminder(value: unknown, today: string) {
  if (value == null) return ""
  if (line(value)) {
    try {
      date(value)
      return value <= today ? `review_after due: ${value}` : `review_after scheduled: ${value}`
    } catch { /* Invalid dates are not overdue. */ }
  }
  return "review_after unknown: invalid date"
}

function policy(note: Note) {
  if (historical(note)) return "historical"
  const value = note.data.review_policy
  if (value === undefined || value === "on-change") return "on-change"
  return value === "manual" ? "manual" : "unknown policy"
}

function dependents(notes: Note[]) {
  const targets = Map.groupBy(notes, note => note.path.toLowerCase())
  const incoming = new Map<Note, Set<Note>>()
  for (const note of notes) {
    if (policy(note) !== "on-change") continue
    for (const link of list(note.data.depends_on)) {
      const path = /^\[\[(wiki\/[^\[\]#|]+)(?:#[^\[\]|]+)?(?:\|[^\[\]]+)?\]\]$/.exec(link)?.[1]
      const matches = path && targets.get(path.toLowerCase().replace(/\.md$/, "") + ".md")
      if (!matches || matches.length !== 1) continue
      const target = matches[0]
      if (!incoming.has(target)) incoming.set(target, new Set())
      incoming.get(target)!.add(note)
    }
  }
  return incoming
}

export function reviewKnowledge(notes: Note[], args: string[], today: string): string {
  const options = parse(args)
  const topics = notes.filter(n => n.data.type === "knowledge" && /^wiki\/.+\.md$/.test(n.path) && !["wiki/Index.md", "wiki/Log.md"].includes(n.path))
  if (options.title) return candidate(topics, options)
  date(today)
  const { repo, checkout } = options
  const wanted = new Set<string>()
  const rows = new Map<Note, string[]>()
  const checks = []
  for (const note of topics) {
    const { data } = note
    const repos = list(data.repos)
    if (repo && !repos.includes(repo)) continue
    const mode = policy(note)
    const reasons: string[] = [mode]
    if (mode !== "historical") reasons.push(reminder(data.review_after, today))
    rows.set(note, reasons)
    if (mode !== "on-change" || !repo || !checkout) {
      reasons.push("Git not checked")
      continue
    }
    if (repos.some(other => other !== repo)) reasons.push("other repos not checked")
    const pins = new Set(list(data.revisions).filter(s => s.startsWith(`${repo}@`)).map(s => s.slice(repo.length + 1)))
    if (pins.size !== 1) {
      reasons.push("unknown: missing or ambiguous revision")
      continue
    }
    const { refs, invalid } = citations(data.sources, repo)
    for (const path of refs.keys()) wanted.add(path)
    checks.push({ note, reasons, revision: [...pins][0], refs, invalid })
  }

  const pending = new Set<Note>()
  if (checkout && checks.length) {
    const compare = reviewCheckout(checkout, wanted)
    for (const { note, reasons, revision, refs, invalid } of checks) {
      const result = compare(revision, [...refs.keys()])
      if (result.drift !== undefined) reasons.push(result.drift ? "repo drift" : "revision matches HEAD")
      if ("unknown" in result) { reasons.push(`unknown: ${result.unknown}`); continue }
      if (result.changed.length) {
        reasons.push(`source file changed: ${result.changed.length} · review ${result.changed.map(path => refs.get(path)).join(", ")}`)
        pending.add(note)
      } else if (refs.size && !invalid && !result.missing) reasons.push("cited files unchanged")
      if (!refs.size || invalid || result.missing) reasons.push("unknown: missing or invalid file citations")
    }
  }

  // Only observed source changes seed the dependency queue. A reminder, a
  // different HEAD or a navigation link is not evidence of changed behavior.
  if (pending.size) {
    const incoming = dependents(topics)
    for (const changed of pending) for (const note of incoming.get(changed) ?? []) {
      if (pending.has(note)) continue
      pending.add(note)
      if (!rows.has(note)) rows.set(note, [policy(note), reminder(note.data.review_after, today), "Git not checked"])
      rows.get(note)!.push(`review: depends_on ${label(changed)}`)
    }
  }
  const output = ["Review preview · local commits only · no status changes"]
  for (const [note, reasons] of rows) output.push(`${label(note)} · ${reasons.filter(Boolean).join(" · ")}`)
  if (!rows.size) output.push("No matches")
  return output.join("\n")
}
