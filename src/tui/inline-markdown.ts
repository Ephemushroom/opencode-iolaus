export interface InlineMarkdownSegment {
  readonly text: string
  readonly bold?: boolean
  readonly italic?: boolean
  readonly code?: boolean
  readonly strike?: boolean
  readonly link?: string
}

export interface InlineMarkdownPart {
  readonly text: string
  readonly markdown?: boolean
}

const punctuation = /[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]/
const word = /[\p{L}\p{N}]/u
const space = /\s/
const singleLine = (text: string) => text.replace(/\r?\n/g, " ")

function codeSpan(text: string, start: number): { text: string; end: number } | undefined {
  const marker = /^`+/.exec(text.slice(start))![0]
  const runs = /`+/g
  runs.lastIndex = start + marker.length
  for (let match = runs.exec(text); match; match = runs.exec(text)) {
    if (match[0].length !== marker.length) continue
    let content = text.slice(start + marker.length, match.index)
    if (content.startsWith(" ") && content.endsWith(" ") && /[^ ]/.test(content)) content = content.slice(1, -1)
    return { text: content, end: match.index + marker.length }
  }
}

function linkSpan(text: string, start: number): { label: string; url: string; end: number } | undefined {
  let depth = 1
  let cursor = start + 1
  for (; cursor < text.length; cursor++) {
    if (text[cursor] === "\\" && punctuation.test(text[cursor + 1] ?? "")) { cursor++; continue }
    if (text[cursor] === "`") {
      const code = codeSpan(text, cursor)
      if (code) { cursor = code.end - 1; continue }
    }
    if (text[cursor] === "[") depth++
    if (text[cursor] === "]" && --depth === 0) break
  }
  if (depth || text[cursor + 1] !== "(") return undefined
  const label = text.slice(start + 1, cursor)
  cursor += 2
  while (space.test(text[cursor] ?? "")) cursor++
  const angle = text[cursor] === "<"
  if (angle) cursor++
  let url = ""
  depth = 0
  for (; cursor < text.length; cursor++) {
    const char = text[cursor]
    if (char === "\\" && punctuation.test(text[cursor + 1] ?? "")) { url += text[++cursor]; continue }
    if (angle ? char === ">" : (char === ")" && depth === 0) || space.test(char)) break
    if (!angle && char === "(") depth++
    if (!angle && char === ")") depth--
    if (angle && char === "<") return undefined
    url += char
  }
  if (!url || depth || (angle && text[cursor++] !== ">")) return undefined
  const beforeSpace = cursor
  while (space.test(text[cursor] ?? "")) cursor++
  if (cursor > beforeSpace && text[cursor] === '"') {
    cursor++
    for (; cursor < text.length && text[cursor] !== '"'; cursor++) {
      if (text[cursor] === "\\" && punctuation.test(text[cursor + 1] ?? "")) cursor++
    }
    if (text[cursor++] !== '"') return undefined
    while (space.test(text[cursor] ?? "")) cursor++
  }
  return text[cursor] === ")" ? { label, url, end: cursor + 1 } : undefined
}

export function parseInlineMarkdown(source: string): InlineMarkdownSegment[] {
  const text = singleLine(source)
  const failures = new Map<string, Set<string>>()
  type Style = Omit<InlineMarkdownSegment, "text">
  const append = (segments: InlineMarkdownSegment[], segment: InlineMarkdownSegment) => {
    if (!segment.text) return
    const previous = segments.at(-1)
    if (previous && previous.bold === segment.bold && previous.italic === segment.italic && previous.code === segment.code && previous.strike === segment.strike && previous.link === segment.link) {
      segments[segments.length - 1] = { ...previous, text: previous.text + segment.text }
    } else segments.push(segment)
  }
  const parse = (input: string, start: number, style: Style, stop = "", links = true): { segments: InlineMarkdownSegment[]; end: number; closed: boolean } => {
    const key = `${start}:${stop}:${links}`
    let failed = failures.get(input)
    if (!failed) { failed = new Set(); failures.set(input, failed) }
    if (failed.has(key)) return { segments: [], end: input.length, closed: false }
    const segments: InlineMarkdownSegment[] = []
    let cursor = start
    while (cursor < input.length) {
      const char = input[cursor]
      if (stop && input.startsWith(stop, cursor) && cursor > start && !space.test(input[cursor - 1]) &&
        (stop[0] !== "_" || !word.test(String.fromCodePoint(input.codePointAt(cursor + stop.length) ?? 0)))) {
        return { segments, end: cursor + stop.length, closed: true }
      }
      if (char === "\\" && punctuation.test(input[cursor + 1] ?? "")) {
        append(segments, { ...style, text: input[cursor + 1] }); cursor += 2; continue
      }
      if (char === "`") {
        const code = codeSpan(input, cursor)
        if (code) { append(segments, { ...style, code: true, text: code.text }); cursor = code.end; continue }
        const marker = /^`+/.exec(input.slice(cursor))![0]
        append(segments, { ...style, text: marker }); cursor += marker.length; continue
      }
      if (char === "[" && links) {
        const link = linkSpan(input, cursor)
        if (link) {
          for (const segment of parse(link.label, 0, { ...style, link: link.url }, "", false).segments) append(segments, segment)
          cursor = link.end; continue
        }
      }
      if (char === "*" || char === "_" || (char === "~" && input[cursor + 1] === "~")) {
        const run = new RegExp(`^\\${char}+`).exec(input.slice(cursor))![0]
        const previous = Array.from(input.slice(0, cursor)).at(-1) ?? ""
        let matched = false
        if (char !== "_" || !word.test(previous)) {
          for (const length of char === "~" ? [2] : [3, 2, 1]) {
            if (length > run.length || space.test(input[cursor + length] ?? " ")) continue
            const marker = char.repeat(length)
            const innerStyle = char === "~" ? { ...style, strike: true }
              : { ...style, ...(length >= 2 ? { bold: true } : {}), ...(length !== 2 ? { italic: true } : {}) }
            const inner = parse(input, cursor + length, innerStyle, marker, links)
            if (!inner.closed) continue
            for (const segment of inner.segments) append(segments, segment)
            cursor = inner.end; matched = true; break
          }
        }
        if (matched) continue
        append(segments, { ...style, text: run }); cursor += run.length; continue
      }
      append(segments, { ...style, text: char })
      cursor++
    }
    if (stop) failed.add(key)
    return { segments, end: cursor, closed: !stop }
  }
  return parse(text, 0, {}).segments
}

export function inlineMarkdownPlainText(text: string): string {
  return parseInlineMarkdown(text).map((segment) => segment.text).join("")
}

export function inlinePartsText(parts: readonly InlineMarkdownPart[], plain = false): string {
  return parts.map((part) => plain ? (part.markdown ? inlineMarkdownPlainText(part.text) : singleLine(part.text)) : part.text).join("")
}
