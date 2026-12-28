/** Check the decoded names before allowing a later field to silently override a guard. */
export function parseUniqueJson(text: string, duplicate = "Duplicate JSON field"): unknown {
  const value: unknown = JSON.parse(text)
  const stack: Set<string>[] = []
  for (const [token, key] of text.matchAll(/("(?:[^"\\]|\\.)*")(?:\s*:)?|[{}]/g)) {
    if (token === "{") stack.push(new Set())
    else if (token === "}") stack.pop()
    else if (token.endsWith(":")) {
      const keys = stack[stack.length - 1]!
      const name = JSON.parse(key!) as string
      if (keys.has(name)) throw new TypeError(duplicate)
      keys.add(name)
    }
  }
  return value
}
