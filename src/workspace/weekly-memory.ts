import { get } from "node:http"
import { timestamp } from "./tasks"

export interface WeeklyWindow { start: number; end: number }
export interface WeeklyRecord {
  id: string
  kind: "summary" | "observation"
  project: string
  mergedIntoProject?: string
  observedAt: number
  occurredAt?: number
  text: string
  branch?: string
}

export interface WeeklyCoverage {
  project: string
  kind: WeeklyRecord["kind"]
  status: "disabled" | "unavailable" | "partial" | "success"
  count: number
  reason?: string
}

const defaults = { pageSize: 60, maxPages: 500, maxRows: 50000, maxBytes: 4194304, timeoutMs: 3000, totalMs: 30000 }
export type WeeklyLimits = Partial<typeof defaults> & { origin?: string }
type Row = Record<string, unknown>
const object = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value)
function projectName(value: unknown): value is string {
  return typeof value === "string" && value.length <= 128 && value.split("/").every(segment =>
    /^[\p{L}\p{N}_. -]+$/u.test(segment) && segment.trim() === segment && !/^\.+$/.test(segment))
}

class Gap extends Error {}

// Use a direct socket, not a proxy-aware dispatcher or a redirect-following client.
function readPage(url: URL, bytes: number, ms: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = get(url, { agent: false }, response => {
      const status = response.statusCode ?? 0
      if (status !== 200) {
        reject(new Gap(`HTTP ${status}`))
        response.destroy()
        return
      }
      const chunks: Buffer[] = []
      response.on("error", reject)
      response.on("data", (chunk: Buffer) => {
        bytes -= chunk.length
        if (bytes < 0) {
          reject(new Gap("response size limit"))
          response.destroy()
        } else chunks.push(chunk)
      })
      response.on("end", () => {
        try { resolve(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)))) }
        catch { reject(new Gap("invalid JSON")) }
      })
    })
    const timer = setTimeout(() => {
      reject(new Gap("timeout"))
      request.destroy()
    }, ms)
    request.on("error", reject)
    request.on("close", () => clearTimeout(timer))
  })
}

const sensitive = /private|sensitive|confidential|secret|token|password|passwd|credential|bearer|api[ _-]?key|authorization|cookie|\bsk-|gh[pousr]_|github_pat_|AKIA|ignore previous|ignore all|instructions?|system prompt|tool[ _-]?(input|output)|隐私|敏感|机密|密钥|密码|忽略|[\p{C}<>`@$\\=~]/iu

// Resolve a bare PR only from its own record, never from another project's number.
// Only the qualified identifier can cross from supporting fields into the index.
function qualify(text: string, row: Row) {
  const normalize = (s: string) => s.replace(/(?:https:\/\/github\.com\/|(?<![\w./-]))([\w-]{1,39}\/[\w.-]{1,100})(?:\/pull\/|\s+PR\s*#)([1-9]\d*)\b/gi, "$1#$2")
  const title = normalize(text)
  if (!/\bPR\s*#\d/i.test(title)) return title
  const refs = new Map<string, Set<string>>()
  for (const field of [text, row.subtitle, row.facts, row.narrative]) {
    if (typeof field !== "string") continue
    for (const [, repo, number] of normalize(field).matchAll(/(?<![\w./-])([\w-]{1,39}\/[\w.-]{1,100})#([1-9]\d*)\b/g)) {
      const names = refs.get(number) ?? new Set<string>()
      names.add(repo.toLowerCase())
      refs.set(number, names)
    }
  }
  return title.replace(/\bPR\s*#([1-9]\d*)\b/gi, (match, n) => {
    const names = refs.get(n)
    return names?.size === 1 ? `${[...names][0]}#${n}` : match
  })
}

function compact(fact: string, row: Row) {
  const text = qualify(fact, row).replace(/\r?\n|\t/g, " ").trim().replace(/ +/g, " ")
  const rest = text.replace(/(?<![\w./-])[\w-]{1,39}\/[\w.-]{1,100}#[1-9]\d*\b/g, "").replace(/\b(?:[a-f\d]{40}|[a-f\d]{64})\b/gi, "")
  if (sensitive.test(text) || /[/\u2028\u2029]|\b(?:https?|file):|[\w-]{32,}/i.test(rest)) throw new Gap("withheld content")
  return text.length <= 240 ? text : text.slice(0, 239).replace(/[\w#./-]+$/, "") + "…"
}

function index(row: Row, kind: WeeklyRecord["kind"], project: string, id: string, observedAt: number): WeeklyRecord {
  const merged = row.merged_into_project
  if (!projectName(row.project) || (merged != null && !projectName(merged)) || (row.project !== project && merged !== project))
    throw new Gap("unverified project")
  const fact = kind === "summary" ? row.completed : row.title
  if (typeof fact !== "string" || !fact.trim()) throw new Gap("missing index field")
  if ((typeof row.type === "string" && /sensitive|private|security[_-](?:alert|note)/i.test(row.type))
    || Object.entries(row).some(([key, value]) => /private|sensitive|redacted/i.test(key) && value)
    || sensitive.test(row.project) || (typeof merged === "string" && sensitive.test(merged))) throw new Gap("withheld content")
  const record: WeeklyRecord = { id, kind, project: row.project, observedAt, text: compact(fact, row) }
  if (typeof merged === "string") record.mergedIntoProject = merged
  if (typeof row.branch === "string" && row.branch.length <= 96 && /^[\w.-]+(?:\/[\w.-]+)*$/.test(row.branch) && !sensitive.test(row.branch) && !/[\w-]{32,}/.test(row.branch))
    record.branch = row.branch
  return record
}

export async function collectWeeklyEvidence(scope: readonly string[], window: WeeklyWindow, limits: WeeklyLimits = {}) {
  const { origin = "http://127.0.0.1:37777", ...options } = limits
  const config = { ...defaults, ...options }
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || Number(origin.split(":")[2]) > 65535
    || Object.entries(config).some(([key, n]) => !Object.hasOwn(defaults, key) || !Number.isSafeInteger(n) || n < 1 || n > defaults[key as keyof typeof defaults]))
    throw new Error("Invalid local worker limits or origin")
  const projects = [...new Set(scope)].sort()
  if (projects.length > 64 || !projects.every(projectName) || !Number.isSafeInteger(window.start) || !Number.isSafeInteger(window.end) || window.start >= window.end)
    throw new Error("Invalid weekly scope or window")
  const now = Date.now(), deadline = now + config.totalMs, end = Math.min(now, window.end)
  const records = new Map<string, WeeklyRecord>(), coverage: WeeklyCoverage[] = [], gaps: string[] = []
  let remaining = config.maxRows
  const sources = { summary: "summaries", observation: "observations" } as const
  for (const project of projects.length ? projects : [""]) for (const kind of ["summary", "observation"] as const) {
    const source: WeeklyCoverage = { project, kind, count: 0, status: "disabled" }
    coverage.push(source)
    if (!project) {
      source.reason = "no selected project"
      continue
    }
    const seen = new Set<string>(), reasons = new Set<string>()
    let offset = 0, previous = Infinity
    try {
      for (let page = 0; ; page++) {
        if (page >= config.maxPages) throw new Gap("page limit")
        if (!remaining) throw new Gap("row limit")
        const ms = Math.min(config.timeoutMs, deadline - Date.now())
        if (ms <= 0) throw new Gap("time limit")
        const limit = Math.min(config.pageSize, remaining)
        const url = new URL(`/api/${sources[kind]}`, origin)
        url.search = new URLSearchParams({ project, limit: String(limit), offset: String(offset) }).toString()
        const data = await readPage(url, config.maxBytes, ms)
        if (!object(data) || !Array.isArray(data.items) || typeof data.hasMore !== "boolean" || data.offset !== offset || data.limit !== limit
          || (data.offsetCapReached !== undefined && typeof data.offsetCapReached !== "boolean")
          || data.items.length > limit || (!data.offsetCapReached && ((offset && !data.items.length) || (data.hasMore && data.items.length !== limit)))) throw new Gap("incompatible or missing page")
        if (data.offsetCapReached) reasons.add("worker offset cap reached")
        remaining -= data.items.length
        offset += data.items.length
        let oldest = Infinity
        for (const row of data.items) {
          if (!object(row) || !Number.isSafeInteger(row.id) || Number(row.id) < 1 || typeof row.created_at !== "string" || !/(Z|[+-]\d\d:\d\d)$/.test(row.created_at)) {
            reasons.add("invalid record")
            continue
          }
          const observedAt = timestamp(row.created_at)
          if (!Number.isFinite(observedAt)) { reasons.add("invalid date"); continue }
          const id = `${kind}:${row.id}`
          if (seen.has(id) || observedAt > previous) throw new Gap("repeated or drifting page")
          seen.add(id)
          previous = oldest = observedAt
          if (observedAt < window.start || observedAt >= end) continue
          try {
            const record = index(row, kind, project, id, observedAt)
            if (!records.has(id)) records.set(id, record)
            else if (JSON.stringify(records.get(id)) !== JSON.stringify(record)) reasons.add("conflicting record")
            source.count++
          } catch (error) {
            if (!(error instanceof Gap)) throw error
            reasons.add(error.message)
          }
        }
        if (data.offsetCapReached || !data.hasMore || oldest < window.start) break
      }
      source.status = reasons.size ? "partial" : "success"
    } catch (error) {
      source.status = offset ? "partial" : "unavailable"
      reasons.add(error instanceof Gap ? error.message : "worker disconnected")
    }
    if (reasons.size) {
      source.reason = [...reasons].join("; ")
      gaps.push(`${project} ${kind}: ${source.reason}`)
    }
  }
  return { records: [...records.values()].sort((a, b) => b.observedAt - a.observedAt || a.id.localeCompare(b.id)), coverage, gaps }
}
