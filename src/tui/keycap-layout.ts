export interface Hint {
  keys: string[]
  action: string
  aliases?: string[][]
  priority: number
  pair?: Hint
  onPress?: () => void
}

export const selectHint = (action = "select"): Hint => ({ keys: ["↑", "↓"], aliases: [["j", "k"]], action, priority: 2 })
export const pageHint = (action = "scroll"): Hint => ({ keys: ["PgUp", "PgDn"], action, priority: 4 })
export const replyHint: Hint = { keys: ["i"], action: "reply", priority: 0 }
export const promptHint: Hint = { keys: ["p"], action: "prompt", priority: 0 }
export const approvalHint: Hint = {
  keys: ["a"], action: "approve", priority: 0,
  pair: { keys: ["r"], action: "reject", priority: 0 },
}

type Measure = (text: string) => number
export function shortcutKeys(shortcut: string, width: number, measure: Measure) {
  const keys = shortcut.trim().split(/\s+/).filter(Boolean)
  return measure(keys.map(key => ` ${key} `).join(" ")) <= width ? keys : []
}

export function fitHints(hints: Hint[], width: number, measure: Measure, exit?: string, note = "", pixel?: (keys: string[]) => number | undefined) {
  const caps = (keys: string[]) => pixel?.(keys) ?? keys.reduce((sum, key) => sum + measure(key) + 2, 0)
  const size = (hint: Hint) => caps(hint.keys) + (hint.action ? 1 + measure(hint.action) : 0)
  const escape: Hint = { keys: ["Esc"], action: exit ?? "", priority: 0 }
  if (size(escape) > width) escape.action = ""
  const end = exit && size(escape) <= width ? escape : undefined
  let room = width - (end ? size(end) : 0)
  let gap = end ? 2 : 0
  const primarySpace = note ? hints.reduce((sum, h) => h.priority === 0 && h.onPress ? sum + size(h) + 2 : sum, 0) : 0
  const label = note && measure(note) + gap + primarySpace <= room ? note : ""
  if (label) {
    room -= measure(label) + gap
    gap = 2
  }
  const chosen = new Map<Hint, Hint[]>()
  const ordered = [...hints].sort((a, b) => a.priority - b.priority)
  for (const hint of ordered) {
    const cost = gap + size(hint) + (hint.pair ? 2 + size(hint.pair) : 0)
    if (cost > room) continue
    room -= cost
    gap = 2
    chosen.set(hint, [{ ...hint, aliases: [] }, ...(hint.pair ? [hint.pair] : [])])
  }
  // Aliases are optional only after every action fits, including both gate decisions.
  if (chosen.size === hints.length) {
    for (const [hint, group] of chosen) {
      for (const keys of hint.aliases ?? []) {
        const cost = caps(keys) + 3
        if (cost > room) break
        group[0].aliases!.push(keys)
        room -= cost
      }
    }
  }
  return { label, groups: hints.flatMap(hint => chosen.get(hint) ?? []), end }
}
