import { isAlias, isMap, isScalar, isSeq, parseDocument, visit } from "yaml"
import { taskFilters } from "./task-filter"

const types = {
  tasks: "tasknotesTaskList",
  kanban: "tasknotesKanban",
  calendar: "tasknotesCalendar",
  agenda: "tasknotesCalendar",
  "mini-calendar": "tasknotesMiniCalendar",
}
const relationships = new Map([
  ["Subtasks", types.kanban], ["Occurrences", types.tasks],
  ["Blocked By", types.tasks], ["Blocking", types.kanban],
])
const localized = new Map([["子任务", "Subtasks"], ["重复实例", "Occurrences"], ["受阻于", "Blocked By"], ["阻塞其他任务", "Blocking"], ["项目", "Projects"]])
const identities = new Set(['file.hasTag("task")', 'list(note["type"]).contains("task")', taskFilters.and[2]])

function manual(reason: string): never {
  throw new Error(`TaskNotes: ${reason}; review manually`)
}

function validateGroup(group: unknown): void {
  if (isScalar(group) && typeof group.value === "string" && group.value.trim()) return
  if (!isMap(group) || group.items.length !== 1) manual("invalid nested filter")
  const key = ["and", "or", "not"].find(key => group.has(key))
  const children = key && group.get(key, true)
  if (!isSeq(children) || !children.items.length) manual("invalid nested filter group")
  children.items.forEach(validateGroup)
}

function filterEdit(filters: unknown, raw: string) {
  if (!isMap(filters) || filters.items.length !== 1) manual("expected filters.and")
  const and = filters.get("and", true)
  if (!isSeq(and) || and.flow) manual("expected block filters.and")
  const present = new Set<string>()
  let target: [number, number] | undefined
  for (const item of and.items) {
    if (isMap(item)) {
      validateGroup(item)
      continue
    }
    if (!isScalar(item) || typeof item.value !== "string" || !item.range) manual("unsupported filter")
    const value = item.value.trim()
    if (identities.has(value)) {
      if (target) manual("ambiguous task identity")
      target = [item.range[0], item.range[1]]
    } else if (!taskFilters.and.includes(value)) {
      // TaskNotes emits negative exclusions alongside the task identity.
      const exclusion = /^file\.inFolder\("([^"\\]+)"\) != true$/.exec(value)
      if (exclusion && !/^\/?work(?:\/tasks)?\/?$/.test(exclusion[1])) continue
      if (!value || /\bfile\s*(?:\.\s*(?:folder|ext|inFolder)\b|\[)|\btype\b|file\.hasTag\("task"\)/.test(value)) manual(`conflicting filter: ${value}`)
      continue
    }
    if (present.has(value)) manual("duplicate task filter")
    present.add(value)
  }
  if (!target) manual("missing task identity")
  const missing = taskFilters.and.filter(value => !present.has(value))
  if (!missing.length) return
  // Splice only the scalar range, leaving the comment and all other YAML bytes intact.
  const [start, end] = target
  const prefix = raw.slice(raw.lastIndexOf("\n", start - 1) + 1, start)
  if (!/^ *- +$/.test(prefix) || /[\r\n]/.test(raw.slice(start, end))) manual("unsupported identity layout")
  const newline = raw.includes("\r\n") ? "\r\n" : "\n"
  const replacement = [...missing.filter(value => value !== taskFilters.and[2]), taskFilters.and[2]].join(newline + prefix)
  return { start, end, replacement }
}

export function analyzeFilters(kind: keyof typeof types | "relationships", raw: string) {
  const doc = parseDocument(raw)
  const root = doc.contents
  if (doc.errors.length || doc.warnings.length || !isMap(root)) manual("invalid YAML")
  visit(doc, (_, node) => {
    if (isAlias(node) || ((isMap(node) || isSeq(node) || isScalar(node)) && node.anchor)) manual("unsupported YAML reference")
  })
  const entries = root.get("views", true)
  if (!isSeq(entries) || !entries.items.length) manual("missing views")
  const views: string[] = []
  const groups = new Map<string, unknown>()
  for (const entry of entries.items) {
    if (!isMap(entry)) manual("invalid view")
    const name = entry.get("name")
    const type = entry.get("type")
    if (typeof name !== "string" || !name.trim() || /[\x00-\x1f]/.test(name) || views.includes(name)) manual("missing or duplicate view name")
    views.push(name)
    const key = localized.get(name) ?? name
    const expected = kind === "relationships" ? relationships.get(key) : types[kind]
    if (kind === "relationships" && key === "Projects" && type !== types.tasks) manual("invalid Projects view type")
    if (typeof type !== "string" || !type.trim() || (expected && type !== expected)) manual(`invalid view type for ${name}`)
    if (kind === "relationships" && expected) {
      if (groups.has(key)) manual("duplicate relationship view")
      groups.set(key, entry.get("filters", true))
    }
  }
  if (kind !== "relationships") groups.set(kind, root.get("filters", true))
  else if (root.has("filters") || groups.size !== relationships.size) manual("unexpected relationship filters or missing views")

  const edits = [...groups.values()].map(group => filterEdit(group, raw)).filter(edit => edit !== undefined)
  let text = raw
  for (const { start, end, replacement } of edits.reverse()) text = text.slice(0, start) + replacement + text.slice(end)
  return { text, changes: edits.length, views }
}
