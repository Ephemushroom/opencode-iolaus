import { isMap, parseDocument, stringify } from "yaml"

export interface Note {
  path: string
  data: Record<string, unknown>
  body: string
}

function split(path: string, text: string) {
  const match = /^(\uFEFF?---\r?\n)([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(text)
  if (!match || match.index) throw new Error(`${path}: expected YAML frontmatter`)
  const doc = parseDocument(match[2])
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) throw new Error(`${path}: invalid or ambiguous YAML mapping`)
  return { doc, opening: match[1], body: text.slice(match[0].length) }
}

export function parseNote(path: string, text: string): Note {
  const { doc, body } = split(path, text)
  return { path, data: doc.toJS({ maxAliasCount: 0 }), body }
}

export function serializeNote(note: Note, original?: string): string {
  if (original === undefined) return `---\n${stringify(note.data)}---\n${note.body}`
  const { doc, opening } = split(note.path, original)
  const old = doc.toJS({ maxAliasCount: 0 })
  for (const key of Object.keys(old)) if (!Object.hasOwn(note.data, key)) doc.delete(key)
  for (const [key, value] of Object.entries(note.data)) {
    if (JSON.stringify(old[key]) !== JSON.stringify(value)) doc.set(key, value)
  }
  const newline = opening.endsWith("\r\n") ? "\r\n" : "\n"
  return opening + doc.toString().replaceAll("\n", newline) + "---" + newline + note.body
}
